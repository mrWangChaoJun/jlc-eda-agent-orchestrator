import { isArtifactPayload, saveArtifact } from './artifacts.js';
import type { SavedArtifact } from './artifacts.js';
import { runOperation } from './operations.js';
import type { RunOperationInput } from './operations.js';
import { registerArtifact } from '../artifacts/service.js';
import { errorCodeOf, recordToolCall } from '../evidence/tool-log.js';
import type { ArtifactRow } from '../tasks/types.js';

export interface TaskToolContext {
  readonly taskId: string;
  readonly stepId?: string | undefined;
}

export interface TaskToolResult {
  /** 脚本原始返回值。 */
  readonly value: unknown;
  /** 导出类操作落盘后的产物元信息。 */
  readonly artifact: SavedArtifact | null;
  /** 数据库里的产物行（含 id），下载与索引用它。 */
  readonly artifactRow: ArtifactRow | null;
}

/**
 * 带证据的 EDA 操作入口：任务内所有工具调用都必须走这里。
 *
 * 与直接调用 `runOperation` 的区别：
 * 1. 成功与失败都写 `tool_calls`（失败包括"操作名不存在"这种前置校验失败）；
 * 2. 导出类操作的产物落盘后自动登记到 `artifacts`。
 * 业务逻辑仍完全留在 `operations.ts`，本层只做包装，不修改脚本与白名单。
 */
export async function runTaskOperation(
  ctx: TaskToolContext,
  input: RunOperationInput,
): Promise<TaskToolResult> {
  const startedAt = Date.now();
  try {
    const value = await runOperation(input);

    let artifact: SavedArtifact | null = null;
    let artifactRow: ArtifactRow | null = null;
    if (isArtifactPayload(value)) {
      artifact = await saveArtifact({ operation: input.operation, payload: value });
      artifactRow = await registerArtifact({ taskId: ctx.taskId, kind: input.operation, saved: artifact });
    }

    await recordToolCall({
      taskId: ctx.taskId,
      stepId: ctx.stepId,
      tool: input.operation,
      args: input.args,
      ok: true,
      durationMs: Date.now() - startedAt,
    });
    return { value, artifact, artifactRow };
  } catch (error) {
    await recordToolCall({
      taskId: ctx.taskId,
      stepId: ctx.stepId,
      tool: input.operation,
      args: input.args,
      ok: false,
      errorCode: errorCodeOf(error),
      durationMs: Date.now() - startedAt,
    });
    throw error;
  }
}
