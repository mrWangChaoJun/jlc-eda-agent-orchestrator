import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError } from '../../middleware/error-handler.js';

// 产物根目录：默认落在 server/var/artifacts（已被 .gitignore 忽略），可用 ARTIFACT_ROOT 覆盖。
const ARTIFACT_ROOT = process.env.ARTIFACT_ROOT?.trim() || resolve(process.cwd(), 'var', 'artifacts');
// 单文件上限：编辑器侧模板已限制 8MB 原始大小，这里再兜一层，防止 base64 解码后失控。
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;

/** 编辑器脚本回传的产物形状；只有这种形状才会被落盘。 */
export interface ArtifactPayload {
  readonly fileName: string;
  readonly mimeType?: string;
  readonly encoding: 'base64' | 'text';
  readonly content: string;
}

export interface SavedArtifact {
  readonly id: string;
  readonly operation: string;
  readonly fileName: string;
  readonly relativePath: string;
  readonly size: number;
  readonly sha256: string;
  readonly mimeType: string;
  readonly createdAt: string;
}

export function isArtifactPayload(value: unknown): value is ArtifactPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.fileName === 'string' &&
    candidate.fileName.trim().length > 0 &&
    typeof candidate.content === 'string' &&
    (candidate.encoding === 'base64' || candidate.encoding === 'text')
  );
}

/** 去掉路径分隔符与控制字符，避免产物名越出根目录。 */
function safeFileName(fileName: string): string {
  const cleaned = fileName
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (cleaned.length === 0) return 'artifact.bin';
  return cleaned.length > 120 ? cleaned.slice(-120) : cleaned;
}

function dateFolder(now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 把编辑器回传的产物写到本地磁盘，返回可用于下载的元信息。
 * 阶段 2 先只落盘，不写数据库；路径与哈希足够后续做对账与去重。
 */
export async function saveArtifact(input: {
  operation: string;
  payload: ArtifactPayload;
}): Promise<SavedArtifact> {
  const buffer =
    input.payload.encoding === 'base64'
      ? Buffer.from(input.payload.content, 'base64')
      : Buffer.from(input.payload.content, 'utf8');

  if (buffer.byteLength === 0) {
    throw new AppError(502, '产物内容为空，未写入磁盘', 'EDA_EMPTY_ARTIFACT');
  }
  if (buffer.byteLength > MAX_ARTIFACT_BYTES) {
    throw new AppError(413, `产物超过 ${MAX_ARTIFACT_BYTES} 字节上限，未写入磁盘`, 'EDA_ARTIFACT_TOO_LARGE');
  }

  const now = new Date();
  const folder = dateFolder(now);
  const fileName = safeFileName(input.payload.fileName);
  const storedName = `${randomUUID().slice(0, 8)}-${fileName}`;
  const directory = join(ARTIFACT_ROOT, folder);

  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, storedName), buffer);

  return {
    id: randomUUID(),
    operation: input.operation,
    fileName,
    relativePath: `${folder}/${storedName}`,
    size: buffer.byteLength,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    mimeType: input.payload.mimeType ?? 'application/octet-stream',
    createdAt: now.toISOString(),
  };
}

/** 供自检展示：当前产物根目录的绝对路径。 */
export function artifactRoot(): string {
  return ARTIFACT_ROOT;
}
