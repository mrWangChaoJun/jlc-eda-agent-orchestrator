import { apiFetch } from '@/api/client';

export interface TaskRow {
  id: string;
  title: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'aborted';
  spec: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface TaskStepRow {
  id: string;
  taskId: string;
  node: string;
  status: 'running' | 'succeeded' | 'failed';
  inputDigest: string | null;
  outputDigest: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface ArtifactRow {
  id: string;
  taskId: string;
  kind: string;
  fileName: string;
  relativePath: string;
  size: number;
  sha256: string;
  mimeType: string;
  createdAt: string;
}

export interface EvidenceBundle {
  task: TaskRow;
  steps: TaskStepRow[];
  toolCalls: Record<string, unknown>[];
  modelRuns: Record<string, unknown>[];
  artifacts: ArtifactRow[];
  exportedAt: string;
}

const BASE = import.meta.env.VITE_API_BASE ?? '/api';

export async function listTasks(token: string): Promise<TaskRow[]> {
  const data = await apiFetch<{ items: TaskRow[] }>('/tasks?limit=50', { token });
  return data.items;
}

export async function createTask(token: string, title: string): Promise<TaskRow> {
  return apiFetch<TaskRow>('/tasks', { method: 'POST', token, body: { title } });
}

export async function getTask(token: string, taskId: string): Promise<TaskRow> {
  return apiFetch<TaskRow>(`/tasks/${taskId}`, { token });
}

export async function listSteps(token: string, taskId: string): Promise<TaskStepRow[]> {
  const data = await apiFetch<{ items: TaskStepRow[] }>(`/tasks/${taskId}/steps`, { token });
  return data.items;
}

export async function listArtifacts(token: string, taskId: string): Promise<ArtifactRow[]> {
  const data = await apiFetch<{ items: ArtifactRow[] }>(`/tasks/${taskId}/artifacts`, { token });
  return data.items;
}

export async function getEvidence(token: string, taskId: string): Promise<EvidenceBundle> {
  return apiFetch<EvidenceBundle>(`/tasks/${taskId}/evidence`, { token });
}

// 下载需要带 Bearer，直接 `<a download>` 带不了头，因此走 fetch + blob。
export async function downloadArtifact(token: string, taskId: string, artifact: ArtifactRow): Promise<void> {
  const response = await fetch(`${BASE}/tasks/${taskId}/artifacts/${artifact.id}/download`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(payload?.error?.message ?? `下载失败（HTTP ${response.status}）`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = artifact.fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadEvidence(taskId: string, bundle: EvidenceBundle): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `evidence-${taskId}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

export function formatDuration(step: TaskStepRow): string {
  const start = new Date(step.startedAt).getTime();
  const end = step.endedAt ? new Date(step.endedAt).getTime() : Date.now();
  return `${Math.max(0, end - start)} ms`;
}
