import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { artifacts } from '../../db/schema.js';
import type { ArtifactRow } from '../tasks/types.js';
import type { SavedArtifact } from '../eda/artifacts.js';

export interface RegisterArtifactInput {
  readonly taskId: string;
  /** 产物类别，直接用产生它的操作名（export_netlist / export_bom / export_gerber …）。 */
  readonly kind: string;
  readonly saved: SavedArtifact;
}

/**
 * 登记已落盘的产物。
 * `(task_id, sha256)` 有唯一索引：同一任务重复导出相同内容时直接复用已有行，
 * 这样证据表不会因为重跑而膨胀，产物仍各自落盘。
 */
export async function registerArtifact(input: RegisterArtifactInput): Promise<ArtifactRow> {
  const [inserted] = await db
    .insert(artifacts)
    .values({
      taskId: input.taskId,
      kind: input.kind,
      fileName: input.saved.fileName,
      relativePath: input.saved.relativePath,
      size: input.saved.size,
      sha256: input.saved.sha256,
      mimeType: input.saved.mimeType,
    })
    .onConflictDoNothing({ target: [artifacts.taskId, artifacts.sha256] })
    .returning();

  if (inserted) return inserted;

  const [existing] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.taskId, input.taskId), eq(artifacts.sha256, input.saved.sha256)))
    .limit(1);
  if (!existing) {
    throw new Error(`产物登记失败：${input.saved.fileName}（${input.saved.sha256}）`);
  }
  return existing;
}
