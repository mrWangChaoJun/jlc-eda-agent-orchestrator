import { AppError } from '../../middleware/error-handler.js';
import { errorCodeOf } from '../evidence/tool-log.js';
import { recordStep } from '../evidence/recorder.js';
import type { StepHandle } from '../evidence/recorder.js';
import { buildAcceptanceReport, type AcceptanceReport } from '../eval/service.js';
import { runGeneration, type GenerationSummary } from '../generate/service.js';
import type { CircuitSpec, SpecIssue } from '../generate/types.js';
import { extractSpec } from '../providers/extract.js';
import { getProvider, listProviders } from '../providers/openai.js';
import { getTask, transitionTask } from '../tasks/service.js';
import type { TaskRow } from '../tasks/types.js';

/** Agent 固定的阶段顺序；前端按这个顺序渲染流程，不靠猜。 */
export const AGENT_STAGES = [
  { node: 'intake', label: '解析需求与供应商' },
  { node: 'spec_extract', label: '大模型抽取需求' },
  { node: 'spec_check', label: '需求完整性校验' },
  { node: 'generate_sch', label: '生成原理图并自检' },
  { node: 'report', label: '生成验收表' },
] as const;

export interface AgentStage {
  readonly node: string;
  readonly label: string;
  readonly status: 'succeeded' | 'failed';
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface AgentRunResult {
  readonly taskId: string;
  readonly prompt: string;
  readonly provider: string;
  readonly model: string;
  readonly spec: CircuitSpec;
  readonly stages: readonly AgentStage[];
  readonly summary: GenerationSummary;
  readonly acceptance: AcceptanceReport;
  readonly passed: boolean;
  readonly durationMs: number;
}

/** 失败时的下一步动作：错误码本身对用户没有意义，必须给出"该改什么"。 */
export interface AgentNextAction {
  /** 机器可读的动作标识，前端按它决定引导方式（不用解析中文）。 */
  readonly action: string;
  /** 给用户看的一句话指引。 */
  readonly hint: string;
  /** 仅 SPEC_INCOMPLETE 有值：缺哪几个字段。 */
  readonly fields?: readonly string[];
}

/** 失败也带阶段信息：前端必须能指出"卡在哪一步"，而不是只看到一句 500。 */
export interface AgentRunFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly nextAction: AgentNextAction;
  readonly details: Record<string, unknown>;
  readonly stages: readonly AgentStage[];
}

export type AgentRunOutcome =
  | { readonly ok: true; readonly result: AgentRunResult }
  | { readonly ok: false; readonly failure: AgentRunFailure };

export interface AgentRunInput {
  readonly userId: string;
  readonly taskId: string;
  readonly prompt: string;
  readonly providerName?: string | undefined;
}

function labelOf(node: string): string {
  return AGENT_STAGES.find((stage) => stage.node === node)?.label ?? node;
}

/**
 * 错误码 → 下一步动作。纯函数，便于用反例固定住映射，避免前后端各自编文案。
 * 缺字段时把 issues 里的字段名原样带出去，前端可以提示"补哪几项"。
 */
export function nextActionFor(code: string, issues: readonly SpecIssue[] = []): AgentNextAction {
  switch (code) {
    case 'INVALID_BODY':
      return {
        action: 'FILL_PROMPT',
        hint: '在需求框填写 1-2000 字的电路需求，至少写清输入电压、电池标称电压与充电电流。',
      };
    case 'PROVIDER_NOT_CONFIGURED':
      return {
        action: 'CONFIGURE_PROVIDER',
        hint: '在 server/.env 配置 QWEN_API_KEY（阿里云百炼）后重启后端；未配置前不要重试。',
      };
    case 'PROVIDER_UNKNOWN':
      return {
        action: 'PICK_PROVIDER',
        hint: '重新选择下拉里已配置的供应商；可用清单见 GET /api/eval/providers。',
      };
    case 'PROVIDER_ERROR':
    case 'PROVIDER_EMPTY':
      return {
        action: 'RETRY_PROVIDER',
        hint: '模型供应商调用失败，先重试一次；仍失败就换一个供应商或检查额度与网络。',
      };
    case 'SPEC_INCOMPLETE':
      return {
        action: 'FILL_SPEC_FIELDS',
        hint: '需求缺少必填电气参数，补齐后再运行；服务端不会替模型猜这些值。',
        fields: issues.map((item) => item.field),
      };
    case 'SPEC_UNPARSEABLE':
      return {
        action: 'REWRITE_PROMPT',
        hint: '模型没能给出可解析的规格，用一句完整规格重写需求后重试。',
      };
    case 'EDA_CLIENT_NOT_LOGGED_IN':
      return {
        action: 'LOGIN_EDA',
        hint: '在 EDA 客户端完成登录（器件库不可用会卡在生成阶段），然后重新运行 Agent。',
      };
    case 'GENERATE_BAD_RESPONSE':
      return {
        action: 'RETRY_GENERATE',
        hint: '生成脚本没有返回器件清单，确认客户端工程未被手动关闭后重试。',
      };
    case 'TASK_NOT_FOUND':
      return {
        action: 'OPEN_TASK',
        hint: '当前账号看不到该任务，回到任务列表选择自己的任务再运行。',
      };
    default:
      return {
        action: 'INSPECT_STAGE',
        hint: '看下方阶段里第一个失败项的错误信息，按提示处理后重试。',
      };
  }
}

/**
 * Agent 主流程：一句话需求 → 抽取 → 校验 → 生成 → 自检 → 验收表。
 *
 * 纪律：
 * - 每个阶段都通过 recordStep 留痕（成功/失败都写），前端直接读 /steps 就能看到实时进度；
 * - 缺字段、无密钥、跨用户一律提前失败：绝不在没有模型或需求不全时继续跑 EDA；
 * - 只有 `summary.passed` 为真才把任务置为 succeeded，否则置 failed，避免"跑完就算成功"。
 */
export async function runAgent(input: AgentRunInput): Promise<AgentRunOutcome> {
  const startedAt = Date.now();
  const stages: AgentStage[] = [];

  const stage = async <T>(node: string, stepInput: unknown, run: (handle: StepHandle) => Promise<T>): Promise<T> => {
    const stageStartedAt = Date.now();
    try {
      const value = await recordStep({ taskId: input.taskId, node, input: stepInput }, run);
      stages.push({ node, label: labelOf(node), status: 'succeeded', durationMs: Date.now() - stageStartedAt });
      return value;
    } catch (error) {
      stages.push({
        node,
        label: labelOf(node),
        status: 'failed',
        durationMs: Date.now() - stageStartedAt,
        errorCode: errorCodeOf(error),
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  // 缺字段时要把字段名带给前端，因此在阶段外留一份引用。
  let specIssues: readonly SpecIssue[] = [];

  const fail = (error: unknown): AgentRunOutcome => {
    const status = error instanceof AppError ? error.status : 500;
    const code = errorCodeOf(error);
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      failure: { status, code, message, nextAction: nextActionFor(code, specIssues), details: { stages }, stages },
    };
  };

  // 先校验归属：跨用户直接 404，不做任何写入。
  // 失败也必须走 fail()，否则前端拿不到 nextAction（这条链路不抛给全局 errorHandler）。
  let task: TaskRow;
  try {
    task = await getTask(input.userId, input.taskId);
  } catch (error) {
    return fail(error);
  }

  const moveTo = async (next: 'running' | 'succeeded' | 'failed'): Promise<void> => {
    try {
      await transitionTask(input.userId, input.taskId, next);
    } catch (error) {
      // 重复运行或已是终态时迁移会 409，这属于正常情况，不允许把结果改写成失败。
      if (!(error instanceof AppError && error.code === 'INVALID_TRANSITION')) throw error;
    }
  };

  let spec: CircuitSpec;
  let providerName = '';
  let modelName = '';
  let summary: GenerationSummary;
  let acceptance: AcceptanceReport;

  try {
    await moveTo('running');

    const resolved = await stage('intake', { prompt: input.prompt, provider: input.providerName ?? null }, async () => {
      const prompt = input.prompt.trim();
      if (prompt.length === 0 || prompt.length > 2000) {
        throw new AppError(400, 'prompt 需为 1-2000 个字符', 'INVALID_BODY');
      }
      const wanted = input.providerName?.trim();
      const provider = wanted ? getProvider(wanted) : listProviders().find((item) => item.isConfigured());
      if (!provider) {
        throw new AppError(409, '没有可用的模型供应商：请在 server/.env 配置 QWEN_API_KEY 等环境变量', 'PROVIDER_NOT_CONFIGURED');
      }
      if (!provider.isConfigured()) {
        throw new AppError(409, `${provider.name} 未配置密钥，无法调用`, 'PROVIDER_NOT_CONFIGURED');
      }
      return { provider: provider.name, model: provider.model };
    });
    providerName = resolved.provider;
    modelName = resolved.model;

    const extracted = await stage('spec_extract', { prompt: input.prompt, provider: providerName }, async (handle) => {
      const provider = getProvider(providerName);
      // 只给模型一条额外上下文：项目名。电气参数照样只能来自用户需求，
      // 缺字段时仍然如实失败（不由服务端替模型补 name 之外的任何值）。
      const modelPrompt = `${input.prompt.trim()}\n\n（任务标题：${task.title}；如果上面没有给出项目名，就用任务标题作为 name）`;
      const value = await extractSpec({ provider, prompt: modelPrompt, handle });
      // 只把可序列化的字段交给 digest，避免 provider 实例参与哈希。
      return {
        spec: value.spec,
        issues: value.issues,
        provider: value.provider,
        model: value.model,
        latencyMs: value.latencyMs,
        rawPreview: value.rawPreview,
      };
    });
    modelName = extracted.model;
    specIssues = extracted.issues;

    spec = await stage('spec_check', { issueCount: extracted.issues.length }, async () => {
      if (!extracted.spec) {
        const issues: readonly SpecIssue[] = extracted.issues;
        throw new AppError(
          400,
          `模型抽取的需求不完整（${issues.length} 项）：${issues.map((item) => item.reason).join('；')}`,
          'SPEC_INCOMPLETE',
        );
      }
      return extracted.spec;
    });

    summary = await stage('generate_sch', { spec }, () =>
      runGeneration(input.userId, input.taskId, spec, { provider: providerName, model: modelName }),
    );

    acceptance = await stage('report', { passed: summary.passed }, () =>
      buildAcceptanceReport(input.userId, input.taskId),
    );
  } catch (error) {
    await moveTo('failed');
    return fail(error);
  }

  await moveTo(summary.passed ? 'succeeded' : 'failed');

  return {
    ok: true,
    result: {
      taskId: input.taskId,
      prompt: input.prompt,
      provider: providerName,
      model: modelName,
      spec,
      stages,
      summary,
      acceptance,
      passed: summary.passed,
      durationMs: Date.now() - startedAt,
    },
  };
}
