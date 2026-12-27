import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { artifacts, taskSteps, tasks } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';
import { TASK_TRANSITIONS } from './types.js';
import type { ArtifactRow, CreateTaskInput, ListTasksInput, TaskRow, TaskStatus, TaskStepRow } from './types.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// 统一在服务层拦非法 id，避免把格式错误透传给 Postgres 变成 500。
export function assertTaskId(taskId: string): string {
  if (!UUID_PATTERN.test(taskId)) {
    throw new AppError(400, `任务 id 格式非法：${taskId}`, 'INVALID_TASK_ID');
  }
  return taskId;
}

export async function createTask(input: CreateTaskInput): Promise<TaskRow> {
  const title = input.title.trim();
  if (title.length === 0 || title.length > 200) {
    throw new AppError(400, 'title 需为 1-200 个字符', 'INVALID_BODY');
  }
  const [row] = await db
    .insert(tasks)
    .values({
      userId: input.userId,
      title,
      ...(input.spec === undefined ? {} : { spec: input.spec }),
    })
    .returning();
  if (!row) throw new AppError(500, '创建任务失败', 'TASK_CREATE_FAILED');
  return row;
}

/** 查询任务；不属于当前用户一律 404，不暴露存在性。 */
export async function getTask(userId: string, taskId: string): Promise<TaskRow> {
  assertTaskId(taskId);
  const [row] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.userId, userId)))
    .limit(1);
  if (!row) throw new AppError(404, `任务不存在：${taskId}`, 'TASK_NOT_FOUND');
  return row;
}

export async function listTasks(input: ListTasksInput): Promise<readonly TaskRow[]> {
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.userId, input.userId))
    .orderBy(desc(tasks.createdAt))
    .limit(input.limit)
    .offset(input.offset);
}

/**
 * 推进任务状态。
 * 先按状态机校验，再用 `where status = 旧状态` 做条件更新：
 * 并发下只有一个请求能命中，另一个拿到 0 行即视为非法迁移。
 */
export async function transitionTask(
  userId: string,
  taskId: string,
  next: TaskStatus,
): Promise<TaskRow> {
  const current = await getTask(userId, taskId);
  const allowed = TASK_TRANSITIONS[current.status];
  if (!allowed.includes(next)) {
    throw new AppError(
      409,
      `不允许的状态迁移：${current.status} → ${next}（允许：${allowed.join(', ') || '无'}）`,
      'INVALID_TRANSITION',
    );
  }

  const [row] = await db
    .update(tasks)
    .set({ status: next, updatedAt: new Date() })
    .where(and(eq(tasks.id, taskId), eq(tasks.status, current.status)))
    .returning();
  if (!row) {
    throw new AppError(409, `任务状态已被并发修改，当前操作已放弃：${taskId}`, 'INVALID_TRANSITION');
  }
  return row;
}

export async function listTaskSteps(userId: string, taskId: string): Promise<readonly TaskStepRow[]> {
  await getTask(userId, taskId);
  return db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.startedAt));
}

export async function listTaskArtifacts(userId: string, taskId: string): Promise<readonly ArtifactRow[]> {
  await getTask(userId, taskId);
  return db.select().from(artifacts).where(eq(artifacts.taskId, taskId)).orderBy(asc(artifacts.createdAt));
}
