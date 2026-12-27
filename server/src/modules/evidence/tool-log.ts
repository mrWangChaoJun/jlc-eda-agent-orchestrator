import { db } from '../../db/client.js';
import { toolCalls } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';

export interface ToolLogInput {
  readonly taskId: string;
  readonly stepId?: string | undefined;
  readonly tool: string;
  readonly args?: unknown;
  readonly ok: boolean;
  readonly errorCode?: string | undefined;
  readonly durationMs: number;
}

/** 工具调用留痕：成功与失败都必须写，否则失败链路无法复盘。 */
export async function recordToolCall(input: ToolLogInput): Promise<void> {
  const args = input.args === undefined ? null : (input.args as Record<string, unknown>);
  await db.insert(toolCalls).values({
    taskId: input.taskId,
    ...(input.stepId === undefined ? {} : { stepId: input.stepId }),
    tool: input.tool.slice(0, 64),
    args,
    ok: input.ok,
    ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode.slice(0, 64) }),
    durationMs: Math.max(0, Math.round(input.durationMs)),
  });
}

/** 从任意异常里提取可入库的错误码，避免把 stack 写进库。 */
export function errorCodeOf(error: unknown): string {
  return error instanceof AppError ? error.code : 'UNKNOWN_ERROR';
}
