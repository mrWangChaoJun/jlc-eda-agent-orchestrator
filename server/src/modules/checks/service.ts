import { readFile } from 'node:fs/promises';
import { AppError } from '../../middleware/error-handler.js';
import { registerArtifact, resolveArtifactFile } from '../artifacts/service.js';
import { saveArtifact } from '../eda/artifacts.js';
import type { SavedArtifact } from '../eda/artifacts.js';
import { errorCodeOf, recordToolCall } from '../evidence/tool-log.js';
import { runDrcCheck, runErcCheck } from './editor.js';
import { runFormatCheck } from './format.js';
import { analyzeNetlist } from './netlist.js';
import type { CheckKind, CheckReport, CheckSection, RunChecksInput } from './types.js';

export interface RunChecksResult {
  readonly report: CheckReport;
  readonly artifact: SavedArtifact;
}

const ALL_KINDS: readonly CheckKind[] = ['format', 'erc', 'drc', 'netcheck'];

/** 每个检查各自必需的前置输入；缺了就算 skipped，而不是报错，便于分阶段接入。 */
function hasInput(kind: CheckKind, input: RunChecksInput): boolean {
  switch (kind) {
    case 'format':
      return Boolean(input.sourceFile);
    case 'erc':
    case 'drc':
      return Boolean(input.sessionId);
    case 'netcheck':
      return Boolean(input.netlistArtifactId);
  }
}

async function runNetcheck(userId: string, input: RunChecksInput): Promise<CheckSection> {
  const artifactId = input.netlistArtifactId ?? '';
  const resolved = await resolveArtifactFile(userId, input.taskId, artifactId);
  const text = await readFile(resolved.absolutePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, `网表产物不是合法 JSON：${resolved.row.fileName}`, 'NETLIST_INVALID');
  }
  const analysis = analyzeNetlist(parsed);
  const errorCount = analysis.violations.filter((v) => v.severity === 'error').length;
  const warningCount = analysis.violations.filter((v) => v.severity === 'warning').length;
  return {
    kind: 'netcheck',
    ok: errorCount === 0,
    checkedAt: new Date().toISOString(),
    violations: analysis.violations,
    detail: {
      artifactId,
      fileName: resolved.row.fileName,
      componentCount: analysis.componentCount,
      pinCount: analysis.pinCount,
      netCount: analysis.netCount,
      floatingPinCount: analysis.floatingPins.length,
      singlePinNetCount: analysis.singlePinNets.length,
      errorCount,
      warningCount,
    },
  };
}

/**
 * 运行校验并产出 CheckReport：
 * 1. 每个检查单独留痕到 tool_calls（失败也写，含错误码）；
 * 2. 报告本身作为产物落盘并登记，这样"报告里的数字"和库里的记录可以互相核对。
 */
export async function runCheckReport(userId: string, input: RunChecksInput): Promise<RunChecksResult> {
  const requested = input.kinds.length > 0 ? input.kinds : ALL_KINDS;
  const sections: CheckSection[] = [];
  const checked: CheckKind[] = [];
  const skipped: CheckKind[] = [];

  for (const kind of requested) {
    if (!hasInput(kind, input)) {
      skipped.push(kind);
      continue;
    }
    const startedAt = Date.now();
    try {
      let section: CheckSection;
      if (kind === 'format') section = await runFormatCheck(input.sourceFile ?? '');
      else if (kind === 'erc') section = await runErcCheck(input.sessionId ?? '', input.documentUuid);
      else if (kind === 'drc') section = await runDrcCheck(input.sessionId ?? '', input.pcbDocumentUuid);
      else section = await runNetcheck(userId, input);

      sections.push(section);
      checked.push(kind);
      await recordToolCall({
        taskId: input.taskId,
        tool: `check_${kind}`,
        args: { kind, ...(input.sourceFile ? { sourceFile: input.sourceFile } : {}), ...(input.netlistArtifactId ? { netlistArtifactId: input.netlistArtifactId } : {}) },
        ok: true,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      await recordToolCall({
        taskId: input.taskId,
        tool: `check_${kind}`,
        args: { kind },
        ok: false,
        errorCode: errorCodeOf(error),
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  const errorCount = sections.reduce((sum, s) => sum + s.violations.filter((v) => v.severity === 'error').length, 0);
  const warningCount = sections.reduce((sum, s) => sum + s.violations.filter((v) => v.severity === 'warning').length, 0);

  const report: CheckReport = {
    taskId: input.taskId,
    generatedAt: new Date().toISOString(),
    sections,
    summary: {
      ok: sections.every((s) => s.ok),
      checked,
      skipped,
      errorCount,
      warningCount,
    },
  };

  const artifact = await saveArtifact({
    operation: 'check_report',
    payload: {
      fileName: `check-report-${input.taskId}.json`,
      mimeType: 'application/json',
      encoding: 'text',
      content: JSON.stringify(report, null, 2),
    },
  });
  await registerArtifact({ taskId: input.taskId, kind: 'check_report', saved: artifact });

  return { report, artifact };
}
