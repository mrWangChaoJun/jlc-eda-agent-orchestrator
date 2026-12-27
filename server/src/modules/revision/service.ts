import { readFile } from 'node:fs/promises';
import { AppError } from '../../middleware/error-handler.js';
import { resolveArtifactFile } from '../artifacts/service.js';
import { diffSnapshots, toSnapshot } from './netlist-diff.js';
import type { NetlistDiff } from './types.js';

export interface DiffArtifactsInput {
  readonly beforeArtifactId: string;
  readonly afterArtifactId: string;
}

export interface DiffArtifactsResult {
  readonly before: { readonly artifactId: string; readonly fileName: string };
  readonly after: { readonly artifactId: string; readonly fileName: string };
  readonly diff: NetlistDiff;
}

async function loadSnapshot(userId: string, taskId: string, artifactId: string) {
  const resolved = await resolveArtifactFile(userId, taskId, artifactId);
  const text = await readFile(resolved.absolutePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, `产物不是合法 JSON：${resolved.row.fileName}`, 'NETLIST_INVALID');
  }
  return { snapshot: toSnapshot(parsed), fileName: resolved.row.fileName };
}

/** 用同一任务下的两份网表产物做结构化比对，前置条件是两个 id 都属于该任务。 */
export async function diffArtifacts(
  userId: string,
  taskId: string,
  input: DiffArtifactsInput,
): Promise<DiffArtifactsResult> {
  const [before, after] = await Promise.all([
    loadSnapshot(userId, taskId, input.beforeArtifactId),
    loadSnapshot(userId, taskId, input.afterArtifactId),
  ]);
  return {
    before: { artifactId: input.beforeArtifactId, fileName: before.fileName },
    after: { artifactId: input.afterArtifactId, fileName: after.fileName },
    diff: diffSnapshots(before.snapshot, after.snapshot),
  };
}
