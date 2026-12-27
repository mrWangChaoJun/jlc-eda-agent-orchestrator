import type { InferSelectModel } from 'drizzle-orm';
import type { artifacts, taskSteps, tasks } from '../../db/schema.js';

export type TaskRow = InferSelectModel<typeof tasks>;
export type TaskStepRow = InferSelectModel<typeof taskSteps>;
export type ArtifactRow = InferSelectModel<typeof artifacts>;

export type TaskStatus = TaskRow['status'];

// 状态机：只允许这些迁移，其余一律 409。
export const TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running'],
  running: ['succeeded', 'failed', 'aborted'],
  succeeded: [],
  failed: [],
  aborted: [],
};

export const TASK_STATUSES: readonly TaskStatus[] = ['pending', 'running', 'succeeded', 'failed', 'aborted'];

export interface CreateTaskInput {
  readonly userId: string;
  readonly title: string;
  readonly spec?: unknown;
}

export interface ListTasksInput {
  readonly userId: string;
  readonly limit: number;
  readonly offset: number;
}
