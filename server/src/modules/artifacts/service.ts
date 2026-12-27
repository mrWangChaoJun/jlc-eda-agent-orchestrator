import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { sep, resolve } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { artifacts } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';
import { artifactRoot } from '../eda/artifacts.js';
import { getTask } from '../tasks/service.js';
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

export async function listTaskArtifactRows(userId: string, taskId: string): Promise<readonly ArtifactRow[]> {
  await getTask(userId, taskId);
  const rows = await db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
  return rows;
}

export interface ResolvedArtifact {
  readonly row: ArtifactRow;
  readonly absolutePath: string;
  /** 下载前复查磁盘内容与登记哈希是否一致，避免"登记的是旧文件"。 */
  readonly sha256: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 解析可下载的产物文件。
 * 安全约束：先验归属，再把相对路径解析到产物根目录内，越界一律 400。
 */
export async function resolveArtifactFile(
  userId: string,
  taskId: string,
  artifactId: string,
): Promise<ResolvedArtifact> {
  await getTask(userId, taskId);
  if (!UUID_PATTERN.test(artifactId)) {
    throw new AppError(400, `产物 id 格式非法：${artifactId}`, 'INVALID_ARTIFACT_ID');
  }

  const [row] = await db
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.taskId, taskId)))
    .limit(1);
  if (!row) throw new AppError(404, `产物不存在：${artifactId}`, 'ARTIFACT_NOT_FOUND');

  const root = resolve(artifactRoot());
  const absolutePath = resolve(root, row.relativePath);
  if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
    throw new AppError(400, '产物路径越界，已拒绝下载', 'ARTIFACT_PATH_INVALID');
  }
  if (!existsSync(absolutePath)) {
    throw new AppError(410, `产物文件已丢失：${row.relativePath}`, 'ARTIFACT_FILE_MISSING');
  }
  return { row, absolutePath, sha256: row.sha256 };
}

/** 计算文件当前哈希，供下载前一致性检查与自检脚本复用。 */
export async function sha256OfFile(absolutePath: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  const buffer = await readFile(absolutePath);
  return createHash('sha256').update(buffer).digest('hex');
}
