import { AppError } from '../../middleware/error-handler.js';
import type { EdaRunResult } from './runner.js';

// CLI 侧错误码 → 服务端语义，未列出的统一按 502 处理（上游桥接失败）。
const CLIENT_ERROR_STATUS: Record<string, number> = {
  SESSION_NOT_FOUND: 404,
  SESSION_RELOADING: 409,
  INVALID_ARGS: 400,
  REQUEST_TIMEOUT: 504,
  EXECUTION_ERROR: 502,
};

function tail(text: string, max = 400): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

/**
 * 把 CLI 执行结果收敛成业务值。
 * 约定：exit code 不可靠（ok:false 也可能只是业务校验失败），一律以 stdout 信封为准。
 */
export function unwrapValue<T>(result: EdaRunResult, context: string): T {
  if (result.timedOut) {
    throw new AppError(504, `${context} 超时（超过 ${result.durationMs}ms 未返回）`, 'EDA_TIMEOUT');
  }
  const { envelope } = result;
  if (!envelope) {
    const detail = tail(result.stderr) || tail(result.stdout) || `退出码 ${result.exitCode ?? 'unknown'}`;
    throw new AppError(502, `${context} 未返回可解析的 JSON 信封：${detail}`, 'EDA_BAD_OUTPUT');
  }
  if (!envelope.ok) {
    const code = envelope.error?.code ?? 'EDA_EXECUTION_ERROR';
    const message = envelope.error?.message ?? `${context} 执行失败`;
    throw new AppError(CLIENT_ERROR_STATUS[code] ?? 502, message, code);
  }
  if (envelope.value === undefined) {
    throw new AppError(502, `${context} 返回成功但缺少 value 字段`, 'EDA_EMPTY_VALUE');
  }
  return envelope.value as T;
}
