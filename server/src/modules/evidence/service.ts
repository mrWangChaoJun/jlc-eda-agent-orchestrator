import { asc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { artifacts, modelRuns, taskSteps, toolCalls } from '../../db/schema.js';
import { getTask } from '../tasks/service.js';
import type { ArtifactRow, TaskRow, TaskStepRow } from '../tasks/types.js';

export interface EvidenceBundle {
  readonly task: TaskRow;
  readonly steps: readonly TaskStepRow[];
  readonly toolCalls: readonly Record<string, unknown>[];
  readonly modelRuns: readonly Record<string, unknown>[];
  readonly artifacts: readonly ArtifactRow[];
  readonly exportedAt: string;
}

/**
 * 汇总一个任务的完整证据链，供下载与赛后复核。
 * 只返回数据，不做任何计算，避免"报告里的数字"和库里的记录对不上。
 */
export async function buildEvidenceBundle(userId: string, taskId: string): Promise<EvidenceBundle> {
  const task = await getTask(userId, taskId);

  const [steps, tools, models, arts] = await Promise.all([
    db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.startedAt)),
    db.select().from(toolCalls).where(eq(toolCalls.taskId, taskId)).orderBy(asc(toolCalls.createdAt)),
    db.select().from(modelRuns).where(eq(modelRuns.taskId, taskId)).orderBy(asc(modelRuns.createdAt)),
    db.select().from(artifacts).where(eq(artifacts.taskId, taskId)).orderBy(asc(artifacts.createdAt)),
  ]);

  return {
    task,
    steps,
    toolCalls: tools as unknown as readonly Record<string, unknown>[],
    modelRuns: models as unknown as readonly Record<string, unknown>[],
    artifacts: arts,
    exportedAt: new Date().toISOString(),
  };
}
