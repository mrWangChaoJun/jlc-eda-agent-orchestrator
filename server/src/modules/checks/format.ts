import { existsSync } from 'node:fs';
import { AppError } from '../../middleware/error-handler.js';
import { runEda } from '../eda/runner.js';
import type { CheckSection, Violation } from './types.js';

interface RawFormatProblem {
  readonly severity?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly hint?: unknown;
  readonly fileLine?: unknown;
}

interface RawFormatValue {
  readonly ok?: unknown;
  readonly input?: Record<string, unknown>;
  readonly summary?: { readonly error?: unknown; readonly warning?: unknown; readonly info?: unknown; readonly byCode?: unknown };
  readonly problems?: readonly RawFormatProblem[];
}

function toViolation(problem: RawFormatProblem): Violation {
  const severity = problem.severity === 'error' || problem.severity === 'warning' ? problem.severity : 'info';
  const message = typeof problem.message === 'string' ? problem.message : String(problem.message ?? '');
  const hint = typeof problem.hint === 'string' ? `（修复提示：${problem.hint}）` : '';
  return {
    severity,
    code: typeof problem.code === 'string' ? problem.code : 'FORMAT_PROBLEM',
    message: `${message}${hint}`,
    ...(typeof problem.fileLine === 'number' ? { ref: `line ${problem.fileLine}` } : {}),
  };
}

/**
 * 源码格式校验：调用 CLI 的 `format validate`，不经过编辑器，因此不需要会话。
 * 注意（实测）：该命令只认 eprj3 的 DOCHEAD 记录流；2.x 的 .eprj2 JSON 行格式会直接判 UNSUPPORTED_FORMAT。
 */
export async function runFormatCheck(sourceFile: string): Promise<CheckSection> {
  const file = sourceFile.trim();
  if (!file) throw new AppError(400, 'sourceFile 必填', 'INVALID_BODY');
  if (!existsSync(file)) throw new AppError(400, `源码文件不存在：${file}`, 'SOURCE_FILE_NOT_FOUND');

  const result = await runEda(['format', 'validate', '--file', file, '--max-problems', '50'], { timeoutMs: 180_000 });
  if (!result.envelope) {
    throw new AppError(502, `格式校验未返回可解析的 JSON（exit=${result.exitCode}，timedOut=${result.timedOut}）`, 'EDA_ENVELOPE_MISSING');
  }
  if (!result.envelope.ok) {
    throw new AppError(502, `格式校验执行失败：${result.envelope.error?.message ?? '未知错误'}`, 'EDA_VALIDATE_FAILED');
  }

  const value = result.envelope.value as RawFormatValue;
  const problems = Array.isArray(value.problems) ? value.problems : [];
  const violations = problems.map(toViolation);
  const errorCount = Number(value.summary?.error ?? 0);
  const warningCount = Number(value.summary?.warning ?? 0);

  return {
    kind: 'format',
    ok: value.ok === true,
    checkedAt: new Date().toISOString(),
    violations,
    detail: {
      file,
      errorCount,
      warningCount,
      infoCount: Number(value.summary?.info ?? 0),
      byCode: value.summary?.byCode ?? {},
      bytes: value.input?.bytes ?? null,
      records: value.input?.records ?? null,
    },
  };
}
