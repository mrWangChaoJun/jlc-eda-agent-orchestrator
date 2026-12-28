import { ApiError, apiFetch } from '@/api/client';

export interface TaskRow {
  id: string;
  title: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'aborted';
  spec: unknown;
  createdAt: string;
  updatedAt: string;
  /** 仅详情接口返回：步骤摘要，列表接口不带。 */
  steps?: TaskStepRow[];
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

export interface ArtifactPreview {
  artifact: ArtifactRow;
  content: string;
  truncated: boolean;
  totalLines: number;
  /** 非空表示可按表格渲染（BOM 是制表符分隔），null 表示纯文本。 */
  delimiter: string | null;
}

// 预览同样带 Bearer，服务端会先验哈希再返回文本；二进制产物会被 415 拒绝。
export async function previewArtifact(token: string, taskId: string, artifactId: string): Promise<ArtifactPreview> {
  return apiFetch<ArtifactPreview>(`/tasks/${taskId}/artifacts/${artifactId}/preview`, { token });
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

// ------- 设计链路：需求抽取（大模型）/ 生成 / 改版 -------

export interface CircuitSpec {
  name: string;
  inputVoltage: number;
  batteryNominalVoltage: number;
  chargeCurrentMa: number;
  chargeIndicator: boolean;
  breathIndicator: boolean;
  pcbLayers?: number;
}

export interface ProviderStatus {
  name: string;
  model: string;
  configured: boolean;
  reason: string;
}

export interface CheckSection {
  kind: string;
  ok: boolean;
  detail: Record<string, unknown>;
}

export interface GenerationSummary {
  project: { name: string; uuid: string; pageUuid: string; path: string | null };
  components: number;
  netCount: number;
  unmappedPins: { designator: string; pins: string[] }[];
  erc: CheckSection;
  drc: CheckSection | null;
  netcheck: CheckSection | null;
  artifacts: { kind: string; row: ArtifactRow }[];
  passed: boolean;
  durationMs: number;
}

export interface ReviseSummary {
  applied: { designator: string; before: string; after: string }[];
  added: { designator: string; pins: { pinNumber: string; net: string }[] }[];
  sessionId: string;
  netlistArtifact: ArtifactRow | null;
  diff: { diff: { summary: { changed: boolean; changeCount: number } } } | null;
  verify: { ok: boolean; conflicts: unknown[]; checkedCount: number } | null;
  passed: boolean;
}

export interface ReviseAddition {
  search: string;
  designator: string;
  value: string;
  x: number;
  y: number;
  netByPin: Record<string, string>;
  maxPins?: number;
}

export async function listProviders(token: string): Promise<ProviderStatus[]> {
  const data = await apiFetch<{ items: ProviderStatus[] }>('/eval/providers', { token });
  return data.items;
}

export async function extractSpec(token: string, taskId: string, prompt: string, provider?: string): Promise<CircuitSpec> {
  const data = await apiFetch<{ spec: CircuitSpec }>(`/tasks/${taskId}/spec`, {
    method: 'POST',
    token,
    body: provider ? { prompt, provider } : { prompt },
  });
  return data.spec;
}

export async function generateSchematic(token: string, taskId: string, spec: CircuitSpec): Promise<GenerationSummary> {
  return apiFetch<GenerationSummary>(`/tasks/${taskId}/generate`, { method: 'POST', token, body: { spec } });
}

export async function reviseDesign(
  token: string,
  taskId: string,
  payload: {
    projectPath: string;
    documentUuid?: string;
    changes: { designator: string; value: string }[];
    additions?: ReviseAddition[];
    boardOutline?: { widthDeltaMm: number };
    baselineArtifactId?: string;
  },
): Promise<ReviseSummary> {
  return apiFetch<ReviseSummary>(`/tasks/${taskId}/revise`, { method: 'POST', token, body: payload });
}

// ------- Agent 主流程：一句话需求 → 抽取 → 校验 → 生成 → 自检 → 验收表 -------

export interface AgentStage {
  node: string;
  label: string;
  status: 'succeeded' | 'failed';
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface AgentRunResult {
  taskId: string;
  prompt: string;
  provider: string;
  model: string;
  spec: CircuitSpec;
  stages: AgentStage[];
  summary: GenerationSummary;
  acceptance: { taskId: string; markdown: string; artifact: { relativePath: string; sha256: string } };
  passed: boolean;
  durationMs: number;
}

export async function runAgent(
  token: string,
  taskId: string,
  prompt: string,
  provider?: string,
): Promise<AgentRunResult> {
  return apiFetch<AgentRunResult>(`/tasks/${taskId}/agent`, {
    method: 'POST',
    token,
    body: provider ? { prompt, provider } : { prompt },
  });
}

/** Agent 失败时服务端给出的下一步动作（action 是机器码，hint 是中文指引）。 */
export interface AgentNextAction {
  action: string;
  hint: string;
  fields?: string[];
}

export interface AgentFailureDetail {
  code: string;
  message: string;
  nextAction: AgentNextAction;
}

/**
 * 从 ApiError.details 里取出结构化失败信息。
 * 不是 Agent 的结构化错误（例如网络错误）就返回 null，调用方退回只显示 message。
 */
export function agentFailureOf(error: unknown): AgentFailureDetail | null {
  if (!(error instanceof ApiError)) return null;
  const details = error.details as { nextAction?: AgentNextAction } | undefined;
  const nextAction = details?.nextAction;
  if (!nextAction || typeof nextAction.action !== 'string' || typeof nextAction.hint !== 'string') return null;
  return { code: error.code, message: error.message, nextAction };
}
