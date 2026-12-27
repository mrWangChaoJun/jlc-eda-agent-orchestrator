import { readFile } from 'node:fs/promises';
import { AppError } from '../../middleware/error-handler.js';
import { registerArtifact, resolveArtifactFile } from '../artifacts/service.js';
import { runCheckReport } from '../checks/service.js';
import type { CheckReport } from '../checks/types.js';
import { saveArtifact } from '../eda/artifacts.js';
import { runTaskOperation } from '../eda/instrumentation.js';
import { invokeSource } from '../eda/invoke.js';
import { closeSession, openSession, requireOwnedSession } from '../eda/session.js';
import type { ArtifactRow } from '../tasks/types.js';
import { diffArtifacts } from '../revision/service.js';
import { toSnapshot } from '../revision/netlist-diff.js';
import type { NetlistDiff } from '../revision/types.js';
import { recordCaseResult } from '../eval/record.js';

interface BaselinePin {
  readonly pinNumber: string;
  readonly pinName: string;
  readonly net: string;
}

interface BaselineComponent {
  readonly name: string;
  readonly lcscId: string;
  readonly footprintName: string;
  readonly pins: readonly BaselinePin[];
}

export interface RepairInput {
  readonly userId: string;
  readonly taskId: string;
  readonly projectPath: string;
  readonly baselineArtifactId: string;
  readonly documentUuid?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface RepairResult {
  readonly passed: boolean;
  readonly beforeArtifact: ArtifactRow;
  readonly afterArtifact: ArtifactRow;
  readonly beforeDiff: NetlistDiff;
  readonly afterDiff: NetlistDiff;
  readonly repairedPins: readonly { readonly designator: string; readonly pin: string; readonly from: string; readonly to: string }[];
  readonly repairedFootprints: readonly { readonly designator: string; readonly from: string; readonly to: string }[];
  readonly checks: CheckReport;
}

const REPAIR_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const pinRepairs = Array.isArray(args.pinRepairs) ? args.pinRepairs : [];
const footprintRepairs = Array.isArray(args.footprintRepairs) ? args.footprintRepairs : [];
const deadline = Date.now() + 60000;
while (true) {
  const state = String(await eda.dmt_Project.getReadyState());
  if (state === 'ready') break;
  if (state === 'failed') throw new Error('工程加载失败');
  if (Date.now() > deadline) throw new Error('工程未在 60s 内就绪：' + state);
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
let pageUuid = args.documentUuid;
if (!pageUuid) {
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  if (!pages || pages.length === 0) throw new Error('工程内没有原理图图页');
  pageUuid = pages[pages.length - 1].uuid;
}
let tabId = null;
let openError = 'openDocument 返回空 tabId';
for (let attempt = 0; attempt < 4; attempt += 1) {
  tabId = await eda.dmt_EditorControl.openDocument(pageUuid);
  if (tabId && (await eda.dmt_EditorControl.activateDocument(tabId))) {
    if (await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000)) break;
    openError = '图页未在 30s 内就绪';
  } else {
    openError = tabId ? '激活图页失败' : 'openDocument 返回空 tabId';
  }
  tabId = null;
  await new Promise(function (resolve) { setTimeout(resolve, 500); });
}
if (!tabId) throw new Error('修复时打开图页失败：' + openError);

async function findComponent(designator) {
  const ids = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
  for (const id of ids || []) {
    const comp = await eda.sch_PrimitiveComponent.get(id);
    if (comp && String(comp.getState_Designator() || '') === designator) return comp;
  }
  throw new Error('修复目标位号不存在：' + designator);
}

function lineSegments(line) {
  if (!Array.isArray(line)) return [];
  return Array.isArray(line[0]) ? line : [line];
}

function wireTouchesPin(wire, pin) {
  for (const segment of lineSegments(wire.getState_Line())) {
    for (let i = 0; i + 1 < segment.length; i += 2) {
      if (Math.abs(Number(segment[i]) - Number(pin.x)) < 0.0001 &&
          Math.abs(Number(segment[i + 1]) - Number(pin.y)) < 0.0001) return true;
    }
  }
  return false;
}

async function deleteWiresAtPins(pins) {
  const wires = await eda.sch_PrimitiveWire.getAll();
  const ids = [];
  for (const wire of wires || []) {
    if ((pins || []).some(function (pin) { return wireTouchesPin(wire, pin); })) {
      ids.push(wire.getState_PrimitiveId());
    }
  }
  if (ids.length > 0 && !(await eda.sch_PrimitiveWire.delete(ids))) {
    throw new Error('删除错误导线失败：' + ids.join(','));
  }
  return ids.length;
}

function stubLine(pin) {
  const rot = Number(pin.rotation || 0);
  const length = 60;
  let dx = length;
  let dy = 0;
  if (rot === 180) { dx = -length; }
  else if (rot === 90) { dx = 0; dy = length; }
  else if (rot === 270) { dx = 0; dy = -length; }
  return [pin.x, pin.y, pin.x + dx, pin.y + dy];
}

async function createStub(pin, net) {
  const wire = await eda.sch_PrimitiveWire.create(stubLine(pin), net);
  if (!wire) throw new Error('修复网络桩创建失败：' + net);
}

const repairedFootprints = [];
const replacedDesignators = [];
for (const repair of footprintRepairs) {
  const oldComp = await findComponent(repair.designator);
  const oldId = oldComp.getState_PrimitiveId();
  const oldPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(oldId);
  const found = await eda.lib_Device.getByLcscIds(repair.lcscId);
  const device = Array.isArray(found) ? found[0] : found;
  if (!device) throw new Error('按 LCSC 料号找不到原器件：' + repair.lcscId);
  const original = {
    x: oldComp.getState_X(), y: oldComp.getState_Y(),
    rotation: oldComp.getState_Rotation(), mirror: oldComp.getState_Mirror(),
  };
  await deleteWiresAtPins(oldPins);
  if (!(await eda.sch_PrimitiveComponent.delete(oldId))) throw new Error('删除封装错配元件失败：' + repair.designator);
  const comp = await eda.sch_PrimitiveComponent.create(device, original.x, original.y, undefined, original.rotation, original.mirror, true, true);
  if (!comp) throw new Error('原器件重新放置失败：' + repair.designator);
  const newId = comp.getState_PrimitiveId();
  await eda.sch_PrimitiveComponent.modify(newId, { designator: repair.designator, name: repair.name });
  const newPins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(newId);
  const actualNumbers = (newPins || []).map(function (pin) { return String(pin.pinNumber || ''); }).sort();
  const expectedNumbers = repair.pins.map(function (pin) { return pin.pinNumber; }).sort();
  if (JSON.stringify(actualNumbers) !== JSON.stringify(expectedNumbers)) {
    throw new Error('原器件引脚集合与基线不一致：' + repair.designator);
  }
  for (const expectedPin of repair.pins) {
    if (!expectedPin.net) continue;
    const pin = (newPins || []).find(function (item) { return String(item.pinNumber || '') === expectedPin.pinNumber; });
    await createStub(pin, expectedPin.net);
  }
  replacedDesignators.push(repair.designator);
  repairedFootprints.push({ designator: repair.designator, from: repair.after, to: repair.before });
}

const repairedPins = [];
for (const repair of pinRepairs) {
  if (replacedDesignators.indexOf(repair.designator) >= 0) continue;
  const comp = await findComponent(repair.designator);
  const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(comp.getState_PrimitiveId());
  const pin = (pins || []).find(function (item) { return String(item.pinNumber || '') === repair.pin; });
  if (!pin) throw new Error('修复目标引脚不存在：' + repair.designator + '.' + repair.pin);
  await deleteWiresAtPins([pin]);
  if (repair.before) await createStub(pin, repair.before);
  repairedPins.push({ designator: repair.designator, pin: repair.pin, from: repair.after, to: repair.before });
}

const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
if (!consistent || consistent.ok !== true) throw new Error('修复后原理图未收敛：' + JSON.stringify(consistent || null));
return { pageUuid: pageUuid, repairedPins: repairedPins, repairedFootprints: repairedFootprints };
`;

interface RawBaselineComponent {
  readonly props?: Record<string, unknown>;
  readonly pinInfoMap?: Record<string, { readonly number?: unknown; readonly name?: unknown; readonly net?: unknown }>;
}

async function readBaseline(userId: string, taskId: string, artifactId: string) {
  const resolved = await resolveArtifactFile(userId, taskId, artifactId);
  const raw = JSON.parse(await readFile(resolved.absolutePath, 'utf8')) as { components?: Record<string, RawBaselineComponent> };
  const components = new Map<string, BaselineComponent>();
  for (const [uid, component] of Object.entries(raw.components ?? {})) {
    const designator = typeof component.props?.Designator === 'string' ? component.props.Designator : uid;
    const pins = Object.entries(component.pinInfoMap ?? {}).map(([key, pin]) => ({
      pinNumber: typeof pin.number === 'string' && pin.number ? pin.number : key,
      pinName: typeof pin.name === 'string' ? pin.name : '',
      net: typeof pin.net === 'string' ? pin.net : '',
    }));
    components.set(designator, {
      name: typeof component.props?.Name === 'string' ? component.props.Name : '',
      lcscId: typeof component.props?.['Supplier Part'] === 'string' ? component.props['Supplier Part'] : '',
      footprintName: typeof component.props?.FootprintName === 'string' ? component.props.FootprintName : '',
      pins,
    });
  }
  const snapshot = toSnapshot(raw);
  return { components, snapshot };
}

async function exportNetlist(taskId: string, sessionId: string, documentUuid: string | undefined): Promise<ArtifactRow> {
  const outcome = await runTaskOperation(
    { taskId },
    { sessionId, operation: 'export_netlist', args: documentUuid ? { documentUuid } : {} },
  );
  if (!outcome.artifactRow) throw new AppError(502, '网表导出未登记产物', 'NETLIST_EXPORT_FAILED');
  return outcome.artifactRow;
}

/**
 * 以基线网表为契约修复真实原理图：仅修复已有元件的引脚网络及可由 LCSC 料号还原的封装。
 * 元件整体增删不在可判定范围内，直接拒绝；修复后必须结构化零差异并通过 ERC/netcheck。
 */
export async function runRepair(input: RepairInput): Promise<RepairResult> {
  const baselineData = await readBaseline(input.userId, input.taskId, input.baselineArtifactId);
  const baseline = baselineData.components;
  const session = input.sessionId
    ? { sessionId: input.sessionId }
    : await openSession({ userId: input.userId, projectPath: input.projectPath, headless: true, reuse: false });
  if (input.sessionId) requireOwnedSession(input.userId, input.sessionId);
  const created = !input.sessionId;

  try {
    const beforeArtifact = await exportNetlist(input.taskId, session.sessionId, input.documentUuid);
    const before = await diffArtifacts(input.userId, input.taskId, {
      beforeArtifactId: input.baselineArtifactId,
      afterArtifactId: beforeArtifact.id,
    });
    const diff = before.diff;
    if (diff.componentsAdded.length > 0 || diff.componentsRemoved.length > 0) {
      throw new AppError(409, '元件整体增删无法安全自动修复，请人工确认', 'REPAIR_UNSUPPORTED');
    }

    const footprintRepairs = diff.footprintChanged.map((item) => {
      const component = baseline.get(item.designator);
      if (!component?.lcscId) {
        throw new AppError(409, `${item.designator} 的基线缺少 LCSC 料号，无法可靠还原封装`, 'REPAIR_UNSUPPORTED');
      }
      return { ...item, lcscId: component.lcscId, name: component.name, footprintName: component.footprintName, pins: component.pins };
    });
    const actionablePinChanges = diff.pinNetChanged.filter((item) => item.before !== item.after);
    if (diff.summary.changed && footprintRepairs.length === 0 && actionablePinChanges.length === 0) {
      throw new AppError(409, '当前差异不是可定点修复的引脚或封装变化', 'REPAIR_UNSUPPORTED');
    }

    let repairedPins: RepairResult['repairedPins'] = [];
    let repairedFootprints: RepairResult['repairedFootprints'] = [];
    let pageUuid = input.documentUuid;
    if (diff.summary.changed) {
      const outcome = await invokeSource({
        sessionId: session.sessionId,
        source: REPAIR_SOURCE,
        args: { pinRepairs: actionablePinChanges, footprintRepairs, ...(pageUuid ? { documentUuid: pageUuid } : {}) },
        timeoutMs: 240_000,
      });
      const value = outcome.value as {
        pageUuid?: string;
        repairedPins?: RepairResult['repairedPins'];
        repairedFootprints?: RepairResult['repairedFootprints'];
      };
      repairedPins = value.repairedPins ?? [];
      repairedFootprints = value.repairedFootprints ?? [];
      pageUuid = value.pageUuid ?? pageUuid;
    }

    const afterArtifact = await exportNetlist(input.taskId, session.sessionId, pageUuid);
    const after = await diffArtifacts(input.userId, input.taskId, {
      beforeArtifactId: input.baselineArtifactId,
      afterArtifactId: afterArtifact.id,
    });
    const checks = await runCheckReport(input.userId, {
      taskId: input.taskId,
      kinds: ['erc', 'netcheck'],
      sessionId: session.sessionId,
      documentUuid: pageUuid,
      netlistArtifactId: afterArtifact.id,
    });
    const passed = after.diff.summary.changeCount === 0 && checks.report.summary.ok;
    const erc = checks.report.sections.find((section) => section.kind === 'erc');
    const netcheck = checks.report.sections.find((section) => section.kind === 'netcheck');
    await recordCaseResult({
      slug: 'case-repair',
      prompt: '在 case-generate 产物上注入断线、错接或封装错配，并按基线定点修复',
      expected: { afterChangeCount: 0, ercPass: true, netcheckPass: true },
      taskId: input.taskId,
      passed,
      details: {
        components: baseline.size,
        netCount: baselineData.snapshot.netMembers.size,
        beforeChangeCount: diff.summary.changeCount,
        afterChangeCount: after.diff.summary.changeCount,
        repairedPinCount: repairedPins.length,
        repairedFootprintCount: repairedFootprints.length,
        ercOk: erc?.ok ?? false,
        ercErrorCount: erc?.detail.errorCount ?? null,
        netcheckOk: netcheck?.ok ?? false,
        netcheckErrorCount: netcheck?.detail.errorCount ?? null,
        generatesPcb: false,
      },
    });
    const saved = await saveArtifact({
      operation: 'repair_report',
      payload: {
        fileName: `repair-${input.taskId}.json`, mimeType: 'application/json', encoding: 'text',
        content: JSON.stringify({ passed, beforeDiff: diff, afterDiff: after.diff, repairedPins, repairedFootprints }, null, 2),
      },
    });
    await registerArtifact({ taskId: input.taskId, kind: 'repair_report', saved });
    return {
      passed, beforeArtifact, afterArtifact, beforeDiff: diff, afterDiff: after.diff,
      repairedPins, repairedFootprints, checks: checks.report,
    };
  } finally {
    if (created) await closeSession(input.userId, session.sessionId).catch(() => undefined);
  }
}
