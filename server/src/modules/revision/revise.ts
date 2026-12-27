import { writeFile } from 'node:fs/promises';
import { AppError } from '../../middleware/error-handler.js';
import { invokeSource } from '../eda/invoke.js';
import { runTaskOperation } from '../eda/instrumentation.js';
import { closeSession, openSession, requireOwnedSession } from '../eda/session.js';
import { diffArtifacts } from './service.js';
import { verifyConstraints } from './constraints.js';
import type { ArtifactRow, TaskStepRow } from '../tasks/types.js';
import type { ConstraintConflict } from './types.js';

export interface ReviseChange {
  readonly designator: string;
  readonly value: string;
}

export interface ReviseAddition {
  readonly search: string;
  readonly designator: string;
  readonly value: string;
  readonly x: number;
  readonly y: number;
  readonly netByPin: Record<string, string>;
  readonly footprintHint?: string | undefined;
  readonly maxPins?: number | undefined;
}

export interface ReviseInput {
  readonly userId: string;
  readonly taskId: string;
  readonly projectPath: string;
  readonly documentUuid?: string | undefined;
  readonly changes: readonly ReviseChange[];
  readonly additions?: readonly ReviseAddition[] | undefined;
  readonly baselineArtifactId?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface ReviseResult {
  readonly applied: readonly { readonly designator: string; readonly before: string; readonly after: string }[];
  readonly added: readonly {
    readonly designator: string;
    readonly deviceName: string;
    readonly footprintName: string;
    readonly x: number;
    readonly y: number;
    readonly pins: readonly { readonly pinNumber: string; readonly pinName: string; readonly net: string }[];
  }[];
  readonly sessionId: string;
  readonly netlistArtifact: ArtifactRow | null;
  readonly diff: Awaited<ReturnType<typeof diffArtifacts>> | null;
  readonly verify: {
    readonly ok: boolean;
    readonly conflicts: readonly ConstraintConflict[];
    readonly checkedCount: number;
    readonly skipped: readonly { readonly kind: string; readonly reason: string }[];
  } | null;
}

const REVISE_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const changes = Array.isArray(args.changes) ? args.changes : [];
const additions = Array.isArray(args.additions) ? args.additions : [];
if (changes.length === 0 && additions.length === 0) throw new Error('changes 与 additions 均为空');

const budget = 60000;
const deadline = Date.now() + budget;
while (true) {
  const state = String(await eda.dmt_Project.getReadyState());
  if (state === 'ready') break;
  if (state === 'failed') throw new Error('工程加载失败');
  if (Date.now() > deadline) throw new Error('工程未在 60s 内就绪：' + state);
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}

// 需要先打开目标图页，画布 API 才能读到图元。
// 实测：工程刚 open 就立刻 openDocument，偶发返回空 tabId（工程还在水合，或同一文档已在别的窗口打开），
// 因此这里做有限重试，并把失败原因写清楚，不静默继续。
let pageUuid = args.documentUuid;
if (!pageUuid) {
  const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  if (!pages || pages.length === 0) throw new Error('工程内没有原理图图页');
  pageUuid = pages[0].uuid;
}

async function openPage(uuid) {
  let lastState = 'unknown';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
    const exists = (pages || []).some(function (page) { return page.uuid === uuid; });
    if (!exists) {
      lastState = '图页不在当前工程的图页列表里';
    } else {
      const tabId = await eda.dmt_EditorControl.openDocument(uuid);
      if (tabId && (await eda.dmt_EditorControl.activateDocument(tabId))) {
        if (await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000)) return tabId;
        lastState = '图页未在 30s 内就绪';
      } else {
        lastState = tabId ? '激活图页失败' : 'openDocument 返回空 tabId';
      }
    }
    await new Promise(function (resolve) { setTimeout(resolve, 1500); });
  }
  throw new Error('打开图页失败（已重试 4 次）：' + lastState + '，uuid=' + uuid);
}

await openPage(pageUuid);

const ids = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
const applied = [];
for (const change of changes) {
  let hit = null;
  for (const id of ids || []) {
    const comp = await eda.sch_PrimitiveComponent.get(id);
    const designator = comp && comp.getState_Designator ? String(comp.getState_Designator() || '') : '';
    if (designator === change.designator) { hit = { id: id, before: comp.getState_Name ? String(comp.getState_Name() || '') : '' }; break; }
  }
  if (!hit) throw new Error('图页内找不到位号：' + change.designator);
  await eda.sch_PrimitiveComponent.modify(hit.id, { name: String(change.value) });
  applied.push({ designator: change.designator, before: hit.before, after: String(change.value) });
}

async function searchDevice(keyword) {
  const searchDeadline = Date.now() + 30000;
  while (true) {
    try {
      return await eda.lib_Device.search(keyword);
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      if (message.indexOf('初始化') < 0) throw error;
      if (Date.now() > searchDeadline) throw new Error('器件库未在 30s 内初始化完成：' + message);
      await new Promise(function (resolve) { setTimeout(resolve, 500); });
    }
  }
}

function resolveNet(part, pin) {
  const map = part.netByPin || {};
  const nameKey = String(pin.pinName || '').trim().toLowerCase();
  const numberKey = '#' + String(pin.pinNumber || '').trim().toLowerCase();
  for (const key of Object.keys(map)) {
    if (key.toLowerCase() === nameKey) return map[key];
  }
  return map[numberKey] === undefined ? null : map[numberKey];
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

const added = [];
for (const addition of additions) {
  for (const id of ids || []) {
    const existing = await eda.sch_PrimitiveComponent.get(id);
    if (existing && String(existing.getState_Designator() || '') === addition.designator) {
      throw new Error('新增元件位号已存在：' + addition.designator);
    }
  }

  const devices = await searchDevice(addition.search);
  const ordered = [];
  const exact = (devices || []).filter(function (device) {
    return String(device.name || '').trim().toLowerCase() === String(addition.search).trim().toLowerCase();
  });
  for (const device of exact) ordered.push(device);
  if (addition.footprintHint) {
    for (const device of devices || []) {
      if (ordered.indexOf(device) < 0 && String(device.footprintName || '').toLowerCase().indexOf(String(addition.footprintHint).toLowerCase()) >= 0) {
        ordered.push(device);
      }
    }
  }
  for (const device of devices || []) {
    if (ordered.indexOf(device) < 0) ordered.push(device);
  }
  if (ordered.length === 0) throw new Error('库中找不到新增器件：' + addition.search);

  let comp = null;
  let device = null;
  let pins = [];
  const maxPins = typeof addition.maxPins === 'number' ? addition.maxPins : 999;
  for (const candidate of ordered) {
    const placed = await eda.sch_PrimitiveComponent.create(candidate, addition.x, addition.y, undefined, 0, false, true, true);
    if (!placed) continue;
    const candidatePins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(placed.getState_PrimitiveId());
    if ((candidatePins || []).length > maxPins) {
      await eda.sch_PrimitiveComponent.delete(placed.getState_PrimitiveId());
      continue;
    }
    comp = placed;
    device = candidate;
    pins = candidatePins || [];
    break;
  }
  if (!comp || !device) throw new Error('没有符合引脚数上限的新增器件：' + addition.search);
  const primitiveId = comp.getState_PrimitiveId();
  await eda.sch_PrimitiveComponent.modify(primitiveId, { designator: addition.designator, name: addition.value });

  const pinRecords = [];
  for (const pin of pins) {
    const net = resolveNet(addition, pin);
    if (!net) {
      await eda.sch_PrimitiveComponent.delete(primitiveId);
      throw new Error('新增元件引脚未指定网络：' + addition.designator + '.' + (pin.pinName || pin.pinNumber));
    }
    pinRecords.push({ pin: pin, pinNumber: String(pin.pinNumber || ''), pinName: String(pin.pinName || ''), net: net });
  }
  for (const record of pinRecords) {
    const wire = await eda.sch_PrimitiveWire.create(stubLine(record.pin), record.net);
    if (!wire) throw new Error('新增元件网络桩创建失败：' + addition.designator + '.' + record.pinNumber);
  }
  ids.push(primitiveId);
  added.push({
    designator: addition.designator,
    deviceName: String(device.name || ''),
    footprintName: String(device.footprintName || ''),
    x: addition.x,
    y: addition.y,
    pins: pinRecords.map(function (record) {
      return { pinNumber: record.pinNumber, pinName: record.pinName, net: record.net };
    }),
  });
}

const consistent = await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
if (!consistent || consistent.ok !== true) {
  throw new Error('改版后原理图未在 60s 内收敛：' + JSON.stringify(consistent || null));
}
return { pageUuid: pageUuid, applied: applied, added: added };
`;

/**
 * 最小差分改版：只改指定元件的参数（value），改完立刻导出网表、做差分与锁定项校验。
 * 事实边界：值变更不影响连通性，因此网表差分应为 0 —— 这正是"限定范围内改动"的证据；
 * 若设计者误改封装或网络，差分与校验会同时报出来。
 */
export async function runRevise(input: ReviseInput): Promise<ReviseResult> {
  const additions = input.additions ?? [];
  if (input.changes.length === 0 && additions.length === 0) {
    throw new AppError(400, 'changes 与 additions 不能同时为空', 'INVALID_BODY');
  }

  const session = input.sessionId
    ? { sessionId: input.sessionId }
    : await openSession({ userId: input.userId, projectPath: input.projectPath, headless: true, reuse: false });

  if (input.sessionId) requireOwnedSession(input.userId, input.sessionId);

  let created = !input.sessionId;
  try {
    const outcome = await invokeSource({
      sessionId: session.sessionId,
      source: REVISE_SOURCE,
      args: {
        changes: input.changes,
        additions,
        ...(input.documentUuid === undefined ? {} : { documentUuid: input.documentUuid }),
      },
      timeoutMs: 180_000,
    });
    const value = outcome.value as {
      applied?: readonly { designator: string; before: string; after: string }[];
      added?: ReviseResult['added'];
      pageUuid?: string;
    };
    if (!value || !Array.isArray(value.applied) || !Array.isArray(value.added)) {
      throw new AppError(502, '改版脚本未返回 applied/added 列表', 'REVISE_BAD_RESPONSE');
    }

    const pageUuid = value.pageUuid ?? input.documentUuid;
    const netlist = await runTaskOperation(
      { taskId: input.taskId },
      { sessionId: session.sessionId, operation: 'export_netlist', args: pageUuid ? { documentUuid: pageUuid } : {} },
    );

    const diff = input.baselineArtifactId && netlist.artifactRow
      ? await diffArtifacts(input.userId, input.taskId, {
          beforeArtifactId: input.baselineArtifactId,
          afterArtifactId: netlist.artifactRow.id,
        })
      : null;

    const verify = netlist.artifactRow
      ? await verifyConstraints({
          userId: input.userId,
          taskId: input.taskId,
          netlistArtifactId: netlist.artifactRow.id,
          sessionId: session.sessionId,
          allowedComponents: additions.map((addition) => addition.designator),
          ...(pageUuid ? { documentUuid: pageUuid } : {}),
        })
      : null;

    return {
      applied: value.applied,
      added: value.added,
      sessionId: session.sessionId,
      netlistArtifact: netlist.artifactRow,
      diff,
      verify: verify
        ? { ok: verify.ok, conflicts: verify.conflicts, checkedCount: verify.checkedCount, skipped: verify.skipped }
        : null,
    };
  } finally {
    if (created) await closeSession(input.userId, session.sessionId).catch(() => undefined);
  }
}
