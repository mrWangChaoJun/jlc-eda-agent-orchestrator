import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { taskSteps } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';

// 单个错误信息入库前截断，避免超长堆栈写爆行宽
const MAX_ERROR_MESSAGE = 2000;

/** 步骤句柄：交给节点函数内部使用，用于把工具/模型记录挂到同一个步骤上。 */
export interface StepHandle {
  readonly taskId: string;
  readonly stepId: string;
}

export interface RecordStepInput {
  readonly taskId: string;
  readonly node: string;
  /** 仅用于计算 input digest，不落原文，避免把大对象写进证据表。 */
  readonly input?: unknown;
}

/**
 * 稳定序列化：对象键排序，保证同样的输入得到同样的 digest，
 * 这样"同一输入是否复现"可以用哈希直接比对。
 */
function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node as object)) return '[Circular]';
    seen.add(node as object);
    if (Array.isArray(node)) return node.map(walk);
    const entries = Object.entries(node as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, val]) => [key, walk(val)]));
  };
  return JSON.stringify(walk(value));
}

/** 计算证据摘要；undefined 返回 null，其余返回 64 位十六进制 sha256。 */
export function digestOf(value: unknown): string | null {
  if (value === undefined) return null;
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function normalizeNode(node: string): string {
  const trimmed = node.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    throw new AppError(500, `节点名需为 1-64 个字符：${node}`, 'INVALID_STEP_NODE');
  }
  return trimmed;
}

function normalizeError(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message.slice(0, MAX_ERROR_MESSAGE) };
  }
  if (error instanceof Error) {
    return { code: 'UNKNOWN_ERROR', message: (error.message || error.name).slice(0, MAX_ERROR_MESSAGE) };
  }
  return { code: 'UNKNOWN_ERROR', message: String(error).slice(0, MAX_ERROR_MESSAGE) };
}

/**
 * 把一个异步节点包装成带证据的步骤。
 *
 * 纪律：
 * - 节点函数内部**不得**自己写 task_steps，否则会出现重复或乱序记录；
 * - 失败也要留痕：抛错时写 status=failed + errorCode，再把原始异常继续抛给上层；
 * - 进程若在步骤中途崩溃，该步骤会停留在 running，这本身就是可诊断的证据。
 */
export async function recordStep<T>(
  input: RecordStepInput,
  run: (step: StepHandle) => Promise<T>,
): Promise<T> {
  const node = normalizeNode(input.node);

  const [row] = await db
    .insert(taskSteps)
    .values({
      taskId: input.taskId,
      node,
      status: 'running',
      ...(input.input === undefined ? {} : { inputDigest: digestOf(input.input) }),
    })
    .returning({ id: taskSteps.id });

  if (!row) {
    throw new AppError(500, '写入步骤记录失败', 'STEP_CREATE_FAILED');
  }

  const step: StepHandle = { taskId: input.taskId, stepId: row.id };

  try {
    const value = await run(step);
    await db
      .update(taskSteps)
      .set({ status: 'succeeded', outputDigest: digestOf(value), endedAt: new Date() })
      .where(eq(taskSteps.id, step.stepId));
    return value;
  } catch (error) {
    const { code, message } = normalizeError(error);
    await db
      .update(taskSteps)
      .set({ status: 'failed', errorCode: code, errorMessage: message, endedAt: new Date() })
      .where(eq(taskSteps.id, step.stepId));
    throw error;
  }
}
