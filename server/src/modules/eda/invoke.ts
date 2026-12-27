import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../../middleware/error-handler.js';
import { unwrapValue } from './envelope.js';
import { runEda } from './runner.js';

// 一次性脚本落盘目录：只放本次调用的函数体，调用结束立即删除。
const RUN_DIR = join(tmpdir(), 'jlc-eda-invoke');
// 命令行有 ~32KB 限制，所有源码统一走 --code-file；这里再设一道上限防止误传巨大文件。
const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_ARGS_BYTES = 16 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;

export interface InvokeSourceInput {
  readonly sessionId: string;
  readonly source: string;
  readonly args?: Record<string, unknown> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface EdaInvokeOutcome {
  readonly sessionId: string;
  readonly value: unknown;
  readonly logs: readonly unknown[];
  readonly durationMs: number;
}

function resolveTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new AppError(400, `timeoutMs 需为 1000-${MAX_TIMEOUT_MS} 之间的整数`, 'INVALID_BODY');
  }
  return timeoutMs;
}

function assertPlainObject(value: unknown): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'args 必须是 JSON 对象', 'INVALID_BODY');
  }
}

/**
 * 在指定会话中执行一段 async 函数体源码，并取回其返回值。
 * 源码一律写临时文件后通过 --code-file 传入，避免命令行长度限制与转义问题。
 */
export async function invokeSource(input: InvokeSourceInput): Promise<EdaInvokeOutcome> {
  const sessionId = input.sessionId?.trim();
  if (!sessionId) throw new AppError(400, 'sessionId 必填', 'INVALID_BODY');
  if (typeof input.source !== 'string' || input.source.trim().length === 0) {
    throw new AppError(500, '待执行的源码为空', 'EDA_EMPTY_SOURCE');
  }
  if (Buffer.byteLength(input.source, 'utf8') > MAX_SOURCE_BYTES) {
    throw new AppError(413, `源码超过 ${MAX_SOURCE_BYTES} 字节上限`, 'EDA_SOURCE_TOO_LARGE');
  }

  let argsJson: string | undefined;
  if (input.args !== undefined) {
    assertPlainObject(input.args);
    argsJson = JSON.stringify(input.args);
    if (Buffer.byteLength(argsJson, 'utf8') > MAX_ARGS_BYTES) {
      throw new AppError(413, `args 超过 ${MAX_ARGS_BYTES} 字节上限`, 'EDA_ARGS_TOO_LARGE');
    }
  }

  const timeoutMs = resolveTimeout(input.timeoutMs);
  const file = join(RUN_DIR, `${randomUUID()}.js`);

  await mkdir(RUN_DIR, { recursive: true });
  await writeFile(file, input.source, { encoding: 'utf8', mode: 0o600 });

  try {
    const argv = ['invoke', '--session', sessionId, '--code-file', file, '--timeout', String(timeoutMs)];
    if (argsJson !== undefined) argv.push('--args', argsJson);

    // 外层等待要比 CLI 自身预算更长，让 CLI 先返回 REQUEST_TIMEOUT 而不是被我们直接杀掉。
    const result = await runEda(argv, { timeoutMs: timeoutMs + 15_000 });
    // invoke 信封的 value 就是脚本返回值本身；logs 单独保留便于排查编辑器侧日志。
    const outcome = unwrapValue<unknown>(result, '执行 EDA 脚本');
    return {
      sessionId,
      value: outcome,
      logs: result.envelope?.logs ?? [],
      durationMs: result.durationMs,
    };
  } finally {
    await rm(file, { force: true });
  }
}
