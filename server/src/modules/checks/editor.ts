import { AppError } from '../../middleware/error-handler.js';
import { invokeSource } from '../eda/invoke.js';
import type { CheckSection, Violation } from './types.js';

/**
 * 编辑器侧 DRC 脚本（在命令空间执行）。
 * 事实依据（v4.1.140，doc api）：
 * - `eda.sch_Drc.check(strict, userInterface, includeVerboseError)`，verbose=true 时返回错误数组；
 * - `eda.pcb_Drc.check(strict, userInterface, includeVerboseError)`，verbose=true 时返回的是**分类树**，长度等于类别数；
 * - 两者都只对“已打开、已激活、就绪”的文档生效，因此这里必须先做工程就绪与文档激活。
 * 业务失败一律在脚本内 throw，避免 CLI 的 ok:true 掩盖空数组。
 */
const DRC_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const kind = args.kind === 'pcb' ? 'pcb' : 'sch';
const budget = Number(args.timeoutMs) || 60000;

if (typeof eda === 'undefined' || !eda) throw new Error('eda 命名空间不可用');

async function ensureProjectReady() {
  const project = eda.dmt_Project;
  if (!project || typeof project.getReadyState !== 'function') return;
  const deadline = Date.now() + budget;
  while (true) {
    const state = String(await project.getReadyState());
    if (state === 'ready') return;
    if (state === 'failed') throw new Error('工程加载失败（getReadyState=failed）');
    if (Date.now() > deadline) throw new Error('工程未在 ' + budget + 'ms 内就绪，当前状态：' + state);
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
  }
}

async function pickDocument() {
  if (args.documentUuid) return args.documentUuid;
  const deadline = Date.now() + budget;
  while (true) {
    const list = kind === 'pcb'
      ? await eda.dmt_Pcb.getAllPcbsInfo()
      : await eda.dmt_Schematic.getAllSchematicPagesInfo();
    if (list && list.length > 0) return list[0].uuid;
    if (Date.now() > deadline) throw new Error(kind === 'pcb' ? '当前工程没有 PCB' : '当前工程没有原理图图页');
    await new Promise(function (resolve) { setTimeout(resolve, 250); });
  }
}

await ensureProjectReady();
const target = await pickDocument();
const control = eda.dmt_EditorControl;
const tabId = await control.openDocument(target);
if (!tabId) throw new Error('打开文档失败：' + target);
const activated = await control.activateDocument(tabId);
if (!activated) throw new Error('激活文档失败：' + tabId);
const ready = await control.waitForDocumentReady(tabId, budget);
if (!ready) throw new Error('文档未在 ' + budget + 'ms 内就绪：' + tabId);

const items = kind === 'pcb'
  ? await eda.pcb_Drc.check(true, false, true)
  : await eda.sch_Drc.check(true, false, true);
if (!Array.isArray(items)) throw new Error('DRC 未返回详细数组（includeVerboseError 未生效），无法统计违例');

return {
  kind: kind,
  documentUuid: target,
  itemCount: items.length,
  items: items.slice(0, 200),
};
`;

interface RawDrcValue {
  readonly kind?: unknown;
  readonly documentUuid?: unknown;
  readonly itemCount?: unknown;
  readonly items?: readonly unknown[];
}

function normalizeItem(item: unknown, index: number): Violation {
  if (typeof item === 'string') {
    return { severity: 'error', code: 'DRC_VIOLATION', message: item, ref: `#${index}` };
  }
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    const type = typeof record.type === 'string' ? record.type : '';
    const severity: Violation['severity'] =
      type === 'warn' || type === 'warning' ? 'warning' : type === 'info' ? 'info' : 'error';
    const message =
      (typeof record.message === 'string' && record.message) ||
      (typeof record.desc === 'string' && record.desc) ||
      (typeof record.description === 'string' && record.description) ||
      JSON.stringify(record).slice(0, 300);
    const code = typeof record.code === 'string' ? record.code : typeof record.ruleName === 'string' ? record.ruleName : 'DRC_VIOLATION';
    return { severity, code, message, ref: `#${index}` };
  }
  return { severity: 'error', code: 'DRC_VIOLATION', message: String(item), ref: `#${index}` };
}

async function runDrc(kind: 'sch' | 'pcb', sessionId: string, documentUuid: string | undefined): Promise<CheckSection> {
  const outcome = await invokeSource({
    sessionId,
    source: DRC_SOURCE,
    args: { kind, ...(documentUuid === undefined ? {} : { documentUuid }) },
    timeoutMs: 180_000,
  });

  const value = outcome.value as RawDrcValue;
  if (!value || typeof value !== 'object' || !Array.isArray(value.items)) {
    throw new AppError(502, 'DRC 返回结构不是预期数组', 'DRC_BAD_RESPONSE');
  }
  const violations = value.items.map(normalizeItem);
  const errorCount = violations.filter((v) => v.severity === 'error').length;
  const warningCount = violations.filter((v) => v.severity === 'warning').length;

  return {
    // 报告里的 kind 用 erc/drc；编辑器侧脚本仍按 sch/pcb 选择接口。
    kind: kind === 'sch' ? 'erc' : 'drc',
    // PCB 的返回是分类树，长度等于类别数，不能当作违例总数；这里只按 error 数判定通过与否。
    ok: errorCount === 0,
    checkedAt: new Date().toISOString(),
    violations,
    detail: {
      documentUuid: value.documentUuid ?? null,
      returnedItems: Number(value.itemCount ?? violations.length),
      errorCount,
      warningCount,
      groupedForPcb: kind === 'pcb',
    },
  };
}

export async function runErcCheck(sessionId: string, documentUuid?: string): Promise<CheckSection> {
  return runDrc('sch', sessionId, documentUuid);
}

export async function runDrcCheck(sessionId: string, documentUuid?: string): Promise<CheckSection> {
  return runDrc('pcb', sessionId, documentUuid);
}
