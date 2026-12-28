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

const PREVIEW_MAX_CHARS = 8000;
// 只预览文本；二进制产物（gerber/zip 等）直接拒绝，避免把乱码当前端内容。
const PREVIEWABLE_MIME = /^(text\/|application\/(json|xml))/i;

/**
 * 按 BOM 解码文本。
 * 事实依据：EDA 导出的 bom.csv 是 UTF-16LE 带 BOM（实测），直接按 utf8 读会全是乱码，
 * 因此必须先看 BOM 再决定解码方式，而不是一律 utf8。
 */
function decodeText(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

/** 表格式文本的分隔符：制表符优先，否则逗号；都不是就按纯文本返回 null。 */
function delimiterOf(firstLine: string): string | null {
  if (firstLine.includes('\t')) return '\t';
  if (firstLine.split(',').length > 3) return ',';
  return null;
}

export interface ArtifactPreview {
  readonly row: ArtifactRow;
  readonly content: string;
  readonly truncated: boolean;
  readonly totalLines: number;
  /** 非空表示前端可以按表格渲染；null 表示纯文本。 */
  readonly delimiter: string | null;
}

/**
 * 读产物文本做预览。
 * 纪律：和下载一样先验归属、再验哈希，文件被外部改动就拒绝预览，不展示"看起来正常"的旧内容。
 */
export async function readArtifactPreview(
  userId: string,
  taskId: string,
  artifactId: string,
): Promise<ArtifactPreview> {
  const resolved = await resolveArtifactFile(userId, taskId, artifactId);
  const actual = await sha256OfFile(resolved.absolutePath);
  if (actual !== resolved.sha256) {
    throw new AppError(409, `产物文件哈希与登记不一致：${resolved.row.fileName}`, 'ARTIFACT_HASH_MISMATCH');
  }
  if (!PREVIEWABLE_MIME.test(resolved.row.mimeType)) {
    throw new AppError(415, `该产物不是文本，无法预览（${resolved.row.mimeType}）：${resolved.row.fileName}`, 'ARTIFACT_NOT_PREVIEWABLE');
  }

  const { readFile } = await import('node:fs/promises');
  const text = decodeText(await readFile(resolved.absolutePath));
  const truncated = text.length > PREVIEW_MAX_CHARS;
  const content = truncated ? text.slice(0, PREVIEW_MAX_CHARS) : text;
  return {
    row: resolved.row,
    content,
    truncated,
    totalLines: text.split('\n').length,
    delimiter: delimiterOf(content.split('\n', 1)[0] ?? ''),
  };
}
