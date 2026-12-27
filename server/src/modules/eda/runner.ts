import { spawn } from 'node:child_process';
import { assertCommandAllowed, resolveCliPath } from './cli.js';
import type { EdaEnvelope } from './types.js';

// stdout 里可能带 8MB 产物转成的 base64（约 10.7MB），上限留到 32MB 防止截断后 JSON 解析失败。
const MAX_CAPTURE_BYTES = 32 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface EdaRunOptions {
  readonly timeoutMs?: number;
  readonly stdin?: string;
}

export interface EdaRunResult {
  readonly argv: readonly string[];
  readonly envelope: EdaEnvelope<unknown> | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

/**
 * 传给 CLI 子进程的环境变量。
 * Electron 客户端同时充当 CLI 宿主：带上 ELECTRON_RUN_AS_NODE 或 NODE_OPTIONS 会让 GUI 退化成纯 Node 进程，
 * 表现为命令卡死或直接退出，因此必须在 spawn 前剥离。
 */
function buildCliEnv(): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...process.env };
  delete next.ELECTRON_RUN_AS_NODE;
  delete next.NODE_OPTIONS;
  return next;
}

/**
 * 从 stdout 里提取最后一个可解析且带布尔 ok 字段的 JSON 对象。
 * CLI 正常时 stdout 只有一行 JSON；保留“从后往前找”的策略以容忍额外日志行。
 */
export function parseEnvelope(stdout: string): EdaEnvelope<unknown> | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && typeof (parsed as { ok?: unknown }).ok === 'boolean') {
        return parsed as EdaEnvelope<unknown>;
      }
    } catch {
      // 不是 JSON 行，继续向前找。
    }
  }
  return null;
}

/**
 * 执行一条 EDA CLI 命令并返回原始结果。
 * 注意：不在此处把 ok:false 转成异常，交给上层按语义处理；超时用 SIGKILL 结束，不留僵尸进程。
 */
export async function runEda(argv: readonly string[], options: EdaRunOptions = {}): Promise<EdaRunResult> {
  assertCommandAllowed(argv);
  const bin = resolveCliPath();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const startedAt = Date.now();

  return new Promise<EdaRunResult>((resolve, reject) => {
    const child = spawn(bin, [...argv], {
      env: buildCliEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        argv,
        envelope: parseEnvelope(stdout),
        stdout,
        stderr,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
      });
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_CAPTURE_BYTES) stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_CAPTURE_BYTES) stderr += chunk;
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => finish(code));

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}
