import { existsSync } from 'node:fs';
import { isAbsolute, extname } from 'node:path';
import { AppError } from '../../middleware/error-handler.js';
import { unwrapValue } from './envelope.js';
import { runEda } from './runner.js';

// 空闲会话会一直占住一个隐藏 renderer，超过该时长由下一次 open 顺带回收。
const IDLE_TTL_MS = 20 * 60 * 1000;
// 客户端支持的工程文件后缀（取自 `open --help`）。
const PROJECT_EXTENSIONS = new Set(['.eprj3', '.eprj', '.eprj2', '.elib']);
const MODES = new Set(['online', 'half_offline', 'offline']);

export type EdaRunMode = 'online' | 'half_offline' | 'offline';

export interface OpenSessionInput {
  readonly userId: string;
  readonly projectPath?: string | undefined;
  readonly headless?: boolean | undefined;
  readonly mode?: EdaRunMode | undefined;
  readonly reuse?: boolean | undefined;
}

export interface EdaSessionView {
  readonly sessionId: string;
  readonly projectPath: string | null;
  readonly headless: boolean;
  readonly mode: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly reused: boolean;
}

/** 服务端自建的会话归属表：只登记由本服务打开的会话，用户自己开的不在其中。 */
interface SessionRecord {
  sessionId: string;
  userId: string;
  projectPath: string | null;
  headless: boolean;
  mode: string | null;
  createdAt: number;
  lastUsedAt: number;
}

interface OpenValue {
  readonly sessionId: string;
  readonly path?: string;
  readonly headless?: boolean;
  readonly mode?: string;
}

export interface SessionListEntry {
  readonly sessionId: string;
  readonly status: string;
  readonly headless: boolean;
  readonly origin: string;
  readonly path: string | null;
  readonly title: string | null;
  readonly mode: string;
}

const registry = new Map<string, SessionRecord>();

const normPath = (value: string): string => value.trim().replace(/\/+$/, '');

function validateProjectPath(projectPath: string): string {
  const value = projectPath.trim();
  if (!value || value.includes('\0')) {
    throw new AppError(400, 'projectPath 非法', 'INVALID_BODY');
  }
  if (!isAbsolute(value)) {
    throw new AppError(400, `projectPath 必须是绝对路径：${value}`, 'INVALID_BODY');
  }
  if (!existsSync(value)) {
    throw new AppError(400, `projectPath 不存在：${value}`, 'INVALID_BODY');
  }
  const extension = extname(value).toLowerCase();
  if (!PROJECT_EXTENSIONS.has(extension)) {
    throw new AppError(
      400,
      `projectPath 后缀不受支持（${extension || '无后缀'}），仅支持 ${[...PROJECT_EXTENSIONS].join(' / ')}`,
      'INVALID_BODY',
    );
  }
  return normPath(value);
}

function toView(record: SessionRecord, reused: boolean): EdaSessionView {
  return {
    sessionId: record.sessionId,
    projectPath: record.projectPath,
    headless: record.headless,
    mode: record.mode,
    createdAt: new Date(record.createdAt).toISOString(),
    lastUsedAt: new Date(record.lastUsedAt).toISOString(),
    reused,
  };
}

/** 读取 CLI 侧的会话列表（包含用户自己打开的窗口），供复用判断与前端展示。 */
export async function listClientSessions(): Promise<readonly SessionListEntry[]> {
  const result = await runEda(['session', 'list'], { timeoutMs: 20_000 });
  const value = unwrapValue<readonly SessionListEntry[]>(result, '读取 EDA 会话列表');
  return Array.isArray(value) ? value : [];
}

/** 回收该用户空闲超时的会话，避免隐藏窗口无限堆积。 */
async function pruneIdleSessions(userId: string): Promise<void> {
  const now = Date.now();
  const stale = [...registry.values()].filter(
    (record) => record.userId === userId && now - record.lastUsedAt > IDLE_TTL_MS,
  );
  for (const record of stale) {
    registry.delete(record.sessionId);
    try {
      await runEda(['session', 'close', '--session', record.sessionId, '--destroy', 'true'], { timeoutMs: 30_000 });
    } catch {
      // 回收失败不影响新会话；残留窗口可由 preflight 暴露给用户处理。
    }
  }
}

/**
 * 打开（或复用一个）工程会话。
 * 复用条件：同一用户、同一工程路径、同一 headless 设定，且 CLI 侧仍报告 alive。
 */
export async function openSession(input: OpenSessionInput): Promise<EdaSessionView> {
  const projectPath = input.projectPath === undefined ? null : validateProjectPath(input.projectPath);
  const headless = input.headless ?? true;
  const mode = input.mode;
  if (mode !== undefined && !MODES.has(mode)) {
    throw new AppError(400, `mode 仅支持 ${[...MODES].join(' / ')}`, 'INVALID_BODY');
  }

  await pruneIdleSessions(input.userId);

  const reuse = input.reuse ?? true;
  if (reuse) {
    const existing = [...registry.values()].find(
      (record) => record.userId === input.userId && record.projectPath === projectPath && record.headless === headless,
    );
    if (existing) {
      const alive = await isAliveOnCli(existing.sessionId);
      if (alive) {
        existing.lastUsedAt = Date.now();
        return toView(existing, true);
      }
      registry.delete(existing.sessionId);
    }
  }

  const argv = ['open', '--headless', headless ? 'true' : 'false'];
  if (projectPath) argv.push('--path', projectPath);
  if (mode) argv.push('--mode', mode);

  const result = await runEda(argv, { timeoutMs: 180_000 });
  const value = unwrapValue<OpenValue>(result, '打开 EDA 会话');
  if (typeof value.sessionId !== 'string' || value.sessionId.length === 0) {
    throw new AppError(502, 'EDA 未返回 sessionId', 'EDA_BAD_OUTPUT');
  }

  const record: SessionRecord = {
    sessionId: value.sessionId,
    userId: input.userId,
    projectPath,
    headless,
    mode: value.mode ?? null,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
  };
  registry.set(record.sessionId, record);
  return toView(record, false);
}

async function isAliveOnCli(sessionId: string): Promise<boolean> {
  try {
    const sessions = await listClientSessions();
    return sessions.some((entry) => entry.sessionId === sessionId && entry.status === 'alive');
  } catch {
    return false;
  }
}

/** 取本服务登记的会话；非本人登记一律 404，不暴露他人会话是否存在。 */
export function requireOwnedSession(userId: string, sessionId: string): SessionRecord {
  const record = registry.get(sessionId);
  if (!record || record.userId !== userId) {
    throw new AppError(404, `会话不存在或不属于当前用户：${sessionId}`, 'EDA_SESSION_NOT_FOUND');
  }
  record.lastUsedAt = Date.now();
  return record;
}

/** 关闭并销毁会话；只能关闭本服务为该用户打开的会话。 */
export async function closeSession(userId: string, sessionId: string): Promise<{ sessionId: string; status: string }> {
  requireOwnedSession(userId, sessionId);
  const result = await runEda(['session', 'close', '--session', sessionId, '--destroy', 'true'], { timeoutMs: 30_000 });
  const value = unwrapValue<{ sessionId: string; status: string }>(result, '关闭 EDA 会话');
  registry.delete(sessionId);
  return { sessionId: value.sessionId ?? sessionId, status: value.status ?? 'closed' };
}

/** 当前进程内登记的会话快照，供 preflight 展示。 */
export function sessionRegistrySnapshot(): readonly EdaSessionView[] {
  return [...registry.values()].map((record) => toView(record, true));
}
