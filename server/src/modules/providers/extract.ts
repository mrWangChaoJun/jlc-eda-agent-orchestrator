import { AppError } from '../../middleware/error-handler.js';
import { recordModelRun } from '../evidence/model-log.js';
import type { StepHandle } from '../evidence/recorder.js';
import { validateSpec } from '../generate/spec.js';
import type { CircuitSpec, SpecIssue } from '../generate/types.js';
import type { ChatMessage, CompletionResult, ModelProvider } from './types.js';

/**
 * 需求抽取的系统提示。
 * 纪律：只允许输出一个 JSON 对象；缺信息就留空字段，由服务端校验后如实报缺失项，
 * 不允许模型自行编造电压/电流（这是 P4「缺字段必须中断」的前提）。
 */
export const SPEC_SYSTEM_PROMPT = [
  '你是电路需求抽取器。把用户的自然语言需求转成一个 JSON 对象，不要输出任何解释。',
  '字段（全部必填，缺失就不要猜，直接省略该字段）：',
  '- name: string，项目名称',
  '- inputVoltage: number，输入电压（V），本工具只支持 5V Type-C（4.5-5.5）',
  '- batteryNominalVoltage: number，锂电池标称电压（V），范围 3-4.2',
  '- chargeCurrentMa: number，充电电流（mA），范围 50-1000',
  '- chargeIndicator: boolean，是否需要充电指示灯',
  '- breathIndicator: boolean，是否需要呼吸灯',
  '- pcbLayers: number，可选，目标 PCB 层数',
  '只做抽取，不做设计推断；用户没说的数值一律不要填。',
].join('\n');

function preview(text: string, limit = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/**
 * 从模型输出里取出 JSON 对象：允许 ```json 围栏与前后寒暄，取第一个配平的花括号块。
 * 这是纯函数，便于用固定样本做单元验证（不需要网络与密钥）。
 */
export function parseSpecPayload(text: string): unknown {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new AppError(422, '模型返回内容为空', 'SPEC_UNPARSEABLE');
  }
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1]! : text;
  const start = body.indexOf('{');
  if (start < 0) throw new AppError(422, `模型输出里没有 JSON 对象：${preview(body)}`, 'SPEC_UNPARSEABLE');

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i += 1) {
    const char = body[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = body.slice(start, i + 1);
        try {
          return JSON.parse(candidate) as unknown;
        } catch (error) {
          throw new AppError(422, `模型输出的 JSON 无法解析：${error instanceof Error ? error.message : String(error)}`, 'SPEC_UNPARSEABLE');
        }
      }
    }
  }
  throw new AppError(422, `模型输出的 JSON 未闭合：${preview(body)}`, 'SPEC_UNPARSEABLE');
}

export interface ExtractedSpec {
  /** 校验通过时为 CircuitSpec；缺字段/超范围时为 null，并给出 issues。 */
  readonly spec: CircuitSpec | null;
  readonly issues: readonly SpecIssue[];
  readonly provider: string;
  readonly model: string;
  readonly latencyMs: number;
  readonly rawPreview: string;
}

/**
 * 用大模型把自然语言需求抽成 CircuitSpec，并把这次调用写进 model_runs。
 * 模型输出必须过 validateSpec：缺字段/超范围一律返回 null + issues，绝不替模型补齐。
 */
export async function extractSpec(input: {
  readonly provider: ModelProvider;
  readonly prompt: string;
  readonly handle: StepHandle;
}): Promise<ExtractedSpec> {
  const messages: readonly ChatMessage[] = [
    { role: 'system', content: SPEC_SYSTEM_PROMPT },
    { role: 'user', content: input.prompt },
  ];

  let completion: CompletionResult;
  try {
    completion = await input.provider.complete(messages);
  } catch (error) {
    // 失败也要留痕：记一条零用量记录，便于区分"没调用"与"调用了但失败"。
    await recordModelRun({
      taskId: input.handle.taskId,
      stepId: input.handle.stepId,
      completion: {
        provider: input.provider.name,
        model: input.provider.model,
        text: '',
        latencyMs: 0,
        usage: { promptTokens: null, completionTokens: null },
      },
    });
    throw error;
  }

  await recordModelRun({ taskId: input.handle.taskId, stepId: input.handle.stepId, completion });

  const parsed = parseSpecPayload(completion.text);
  const validation = validateSpec(parsed);

  return {
    spec: validation.spec,
    issues: validation.issues,
    provider: completion.provider,
    model: completion.model,
    latencyMs: completion.latencyMs,
    rawPreview: preview(completion.text),
  };
}
