import { desc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { artifacts, evalResults, taskSteps, tasks, testCases } from '../../db/schema.js';
import { saveArtifact } from '../eda/artifacts.js';
import { registerArtifact } from '../artifacts/service.js';
import { createTask, getTask } from '../tasks/service.js';
import { runGeneration } from '../generate/service.js';
import { validateSpec } from '../generate/spec.js';
import { listProviders } from '../providers/openai.js';
import type { CircuitSpec } from '../generate/types.js';
import { AppError } from '../../middleware/error-handler.js';
import { recordStep } from '../evidence/recorder.js';
import { extractSpec } from '../providers/extract.js';

export interface AcceptanceReport {
  readonly taskId: string;
  readonly markdown: string;
  readonly artifact: { readonly relativePath: string; readonly sha256: string };
}

function sha8(value: string): string {
  return value.slice(0, 8);
}

/**
 * 用例 → 复现命令（设计文档 §12 验收表模板要求"可直接拷贝执行"）。
 * 只映射到仓库里真实存在的脚本，不做"理论上可以这样跑"的占位。
 */
const REPRO_COMMANDS: Record<string, string> = {
  'case-generate': 'node server/scripts/smoke/p4-generate.mjs',
  'case-revise': 'node server/scripts/smoke/p3-revise.mjs',
  'case-repair': 'node server/scripts/smoke/p2-repair.mjs',
};

function reproCommandOf(slug: string): string {
  return REPRO_COMMANDS[slug] ?? 'bash docs/demo/demo.sh';
}

/**
 * 由数据库里的评测记录与产物生成验收表。
 * 只搬运事实：每条结果的 provider/model/passed 与产物哈希都来自 eval_results 与 artifacts，
 * 不做任何"看起来通过"的修饰。
 */
export async function buildAcceptanceReport(userId: string, taskId: string): Promise<AcceptanceReport> {
  const task = await getTask(userId, taskId);
  const [results, arts, cases, steps] = await Promise.all([
    db.select().from(evalResults).where(eq(evalResults.taskId, taskId)).orderBy(desc(evalResults.createdAt)),
    db.select().from(artifacts).where(eq(artifacts.taskId, taskId)),
    db.select().from(testCases),
    db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)),
  ]);

  const lines: string[] = [];
  lines.push(`# 验收表：${task.title}`);
  lines.push('');
  lines.push(`- 任务 id：\`${task.id}\``);
  lines.push(`- 生成时任务状态：${task.status}`);
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 客户端版本：v4.1.140.8cc86230（实测环境）`);
  lines.push('');

  lines.push('## 评测结果');
  lines.push('');
  if (results.length === 0) {
    lines.push('_尚无评测记录。_');
  } else {
    lines.push('| 用例 | 供应商 | 模型 | 判定 | 元件数 | 网络数 | ERC error | DRC error | 网表检查 error | PCB | 步骤数 | 复现命令 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const row of results) {
      const details = (row.details ?? {}) as Record<string, unknown>;
      const caseRow = cases.find((c) => c.id === row.caseId);
      const slug = caseRow?.slug ?? row.caseId;
      lines.push(
        `| ${slug} | ${row.provider} | ${row.model} | ${row.passed ? 'PASS' : 'FAIL'} | ${String(details.components ?? '-')} | ${String(details.netCount ?? '-')} | ${String(details.ercErrorCount ?? '-')} | ${String(details.drcErrorCount ?? '-')} | ${String(details.netcheckErrorCount ?? '-')} | ${details.generatesPcb === true ? '已生成' : details.gerberExported === true ? 'Gerber 已导出（布局人工）' : '未生成（人工）'} | ${steps.length} | \`${reproCommandOf(slug)}\` |`,
      );
    }
  }
  lines.push('');

  lines.push('## 产物与哈希（可核对）');
  lines.push('');
  if (arts.length === 0) {
    lines.push('_尚无产物。_');
  } else {
    lines.push('| 类型 | 文件名 | 大小 | sha256（前 8 位） |');
    lines.push('|---|---|---|---|');
    for (const artifact of arts) {
      lines.push(`| ${artifact.kind} | ${artifact.fileName} | ${artifact.size} B | \`${sha8(artifact.sha256)}\` |`);
    }
  }
  lines.push('');
  lines.push('## 未覆盖项（必须如实声明）');
  lines.push('');
  if (arts.some((artifact) => artifact.kind === 'export_gerber')) {
    lines.push('- 本任务已导出 Gerber（见产物哈希）；PCB 布局按既定决策由人工完成。');
  } else {
    lines.push('- PCB 布局按既定决策由人工完成；本任务没有 Gerber 产物。');
  }
  lines.push('- 器件选型来自客户端内置库检索结果，未做供货与成本核价。');
  lines.push('');

  const markdown = lines.join('\n');
  const saved = await saveArtifact({
    operation: 'acceptance_report',
    payload: { fileName: `acceptance-${taskId}.md`, mimeType: 'text/markdown', encoding: 'text', content: markdown },
  });
  await registerArtifact({ taskId, kind: 'acceptance_report', saved });

  return { taskId, markdown, artifact: { relativePath: saved.relativePath, sha256: saved.sha256 } };
}

export interface MatrixEntry {
  readonly provider: string;
  readonly model: string;
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly taskId?: string;
  readonly reason?: string;
  readonly durationMs?: number;
  readonly specExtracted?: boolean;
  readonly modelLatencyMs?: number;
}

function promptFromSpec(spec: CircuitSpec): string {
  return [
    `项目名：${spec.name}`,
    `输入电压 ${spec.inputVoltage}V，锂电池标称电压 ${spec.batteryNominalVoltage}V`,
    `充电电流 ${spec.chargeCurrentMa}mA`,
    `充电指示灯：${spec.chargeIndicator ? '需要' : '不需要'}；呼吸灯：${spec.breathIndicator ? '需要' : '不需要'}`,
    `目标 PCB 层数：${spec.pcbLayers ?? 2}`,
  ].join('；');
}

function sameCircuitSpec(expected: CircuitSpec, actual: CircuitSpec): boolean {
  return expected.inputVoltage === actual.inputVoltage &&
    expected.batteryNominalVoltage === actual.batteryNominalVoltage &&
    expected.chargeCurrentMa === actual.chargeCurrentMa &&
    expected.chargeIndicator === actual.chargeIndicator &&
    expected.breathIndicator === actual.breathIndicator;
}

/**
 * 多模型矩阵：对同一需求逐个供应商跑一遍生成并记录。
 * 未配置密钥的供应商直接标记 skipped 并写明原因，不生成"假通过"记录。
 */
export async function runMatrix(userId: string, rawSpec: unknown): Promise<{ readonly entries: readonly MatrixEntry[]; readonly spec: CircuitSpec }> {
  const validation = validateSpec(rawSpec);
  if (!validation.ok || !validation.spec) {
    throw new AppError(400, `需求信息不足：${validation.issues.map((i) => i.reason).join('；')}`, 'SPEC_INCOMPLETE');
  }

  const entries: MatrixEntry[] = [];
  for (const provider of listProviders()) {
    const status = provider.status();
    if (!status.configured) {
      entries.push({ provider: status.name, model: status.model, status: 'skipped', reason: status.reason });
      continue;
    }
    const startedAt = Date.now();
    const task = await createTask({ userId, title: `matrix-${status.name}-${Date.now()}`, spec: validation.spec });
    try {
      // 供应商标签只有在真实模型调用成功、且抽取结果与矩阵需求一致后才可使用。
      // 生成仍使用同一份矩阵 spec，保证不同厂商比较的是同一电路，而不是各自自由发挥。
      const prompt = promptFromSpec(validation.spec);
      const extracted = await recordStep(
        { taskId: task.id, node: 'spec_extract', input: { prompt, provider: status.name } },
        (handle) => extractSpec({ provider, prompt, handle }),
      );
      if (!extracted.spec) {
        throw new AppError(400, `模型抽取需求不完整：${extracted.issues.map((issue) => issue.reason).join('；')}`, 'SPEC_INCOMPLETE');
      }
      if (!sameCircuitSpec(validation.spec, extracted.spec)) {
        throw new AppError(422, '模型抽取结果与矩阵需求不一致', 'MODEL_SPEC_MISMATCH');
      }
      const summary = await runGeneration(userId, task.id, validation.spec, { provider: status.name, model: status.model });
      entries.push({
        provider: status.name,
        model: status.model,
        status: summary.passed ? 'passed' : 'failed',
        taskId: task.id,
        durationMs: Date.now() - startedAt,
        specExtracted: true,
        modelLatencyMs: extracted.latencyMs,
      });
    } catch (error) {
      entries.push({
        provider: status.name,
        model: status.model,
        status: 'failed',
        taskId: task.id,
        reason: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startedAt,
        specExtracted: false,
      });
    }
  }

  return { entries, spec: validation.spec };
}
