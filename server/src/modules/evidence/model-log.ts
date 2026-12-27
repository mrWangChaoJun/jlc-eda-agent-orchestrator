import { db } from '../../db/client.js';
import { modelRuns } from '../../db/schema.js';
import type { CompletionResult } from '../providers/types.js';

export interface ModelLogInput {
  readonly taskId: string;
  readonly stepId: string;
  readonly completion: CompletionResult;
  /** 供应商单价（微美元/千 token）；不填则成本留空，不猜数字。 */
  readonly costMicros?: number | undefined;
}

/**
 * 模型调用留痕：把一次真实大模型调用的供应商、模型、token 用量与耗时写进 model_runs。
 * 事实边界：成本只在显式给出时写入；没有单价就不写 0，避免"零成本"的假记录。
 */
export async function recordModelRun(input: ModelLogInput): Promise<void> {
  await db.insert(modelRuns).values({
    taskId: input.taskId,
    stepId: input.stepId,
    provider: input.completion.provider.slice(0, 64),
    model: input.completion.model.slice(0, 128),
    promptTokens: input.completion.usage.promptTokens,
    completionTokens: input.completion.usage.completionTokens,
    latencyMs: Math.max(0, Math.round(input.completion.latencyMs)),
    ...(input.costMicros === undefined ? {} : { costMicros: Math.round(input.costMicros) }),
  });
}
