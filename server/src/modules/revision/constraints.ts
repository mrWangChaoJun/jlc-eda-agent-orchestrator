import { readFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { designConstraints } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';
import { resolveArtifactFile } from '../artifacts/service.js';
import { invokeSource } from '../eda/invoke.js';
import { toSnapshot } from './netlist-diff.js';
import type { ConstraintConflict, LockedConstraintRow, NetlistSnapshot } from './types.js';

export interface CollectInput {
  readonly userId: string;
  readonly taskId: string;
  readonly netlistArtifactId: string;
  readonly sessionId?: string | undefined;
  /** 限定原理图图页；不传则采集工程内全部图页。 */
  readonly documentUuid?: string | undefined;
  readonly pcbDocumentUuid?: string | undefined;
  /** 关键网络阈值：连接引脚数 >= 该值才纳入锁定范围，默认 3。 */
  readonly criticalNetMinPins?: number | undefined;
}

export interface CollectResult {
  readonly inserted: number;
  readonly locked: readonly { kind: string; targetRef: string }[];
  readonly skipped: readonly { kind: string; reason: string }[];
}

const POSITION_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const requestedPage = args.documentUuid;
const deadline = Date.now() + 60000;
while (true) {
  const state = String(await eda.dmt_Project.getReadyState());
  if (state === 'ready') break;
  if (state === 'failed') throw new Error('工程加载失败');
  if (Date.now() > deadline) throw new Error('工程未在 60s 内就绪：' + state);
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
let pages = null;
while (true) {
  pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  if (pages && pages.length > 0) break;
  if (Date.now() > deadline) throw new Error('工程内没有原理图图页');
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
if (requestedPage) {
  pages = pages.filter(function (page) { return page.uuid === requestedPage; });
  if (pages.length === 0) throw new Error('指定图页不在当前工程内：' + requestedPage);
}

const positions = [];
for (const page of pages) {
  let tabId = null;
  let lastError = 'openDocument 返回空 tabId';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
    if (tabId && (await eda.dmt_EditorControl.activateDocument(tabId))) {
      if (await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000)) break;
      lastError = '图页未在 30s 内就绪';
    } else {
      lastError = tabId ? '激活图页失败' : 'openDocument 返回空 tabId';
    }
    tabId = null;
    await new Promise(function (resolve) { setTimeout(resolve, 500); });
  }
  if (!tabId) throw new Error('读取位置约束时打开图页失败：' + lastError + '，uuid=' + page.uuid);

  const ids = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
  for (const id of ids || []) {
    const comp = await eda.sch_PrimitiveComponent.get(id);
    const designator = comp && comp.getState_Designator ? String(comp.getState_Designator() || '').trim() : '';
    if (!comp || !designator) continue;
    const x = comp.getState_X();
    const y = comp.getState_Y();
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('元件坐标不是有效数字：' + designator);
    }
    positions.push({ primitiveId: id, designator: designator, pageUuid: page.uuid, x: x, y: y });
  }
}
return { positions: positions };
`;

const LAYER_SOURCE = `
if (typeof eda === 'undefined' || !eda || !eda.pcb_Layer) throw new Error('eda.pcb_Layer 不可用');
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
const budget = 60000;
const deadline = Date.now() + budget;
let boards = null;
while (true) {
  boards = await eda.dmt_Pcb.getAllPcbsInfo();
  if (boards && boards.length > 0) break;
  if (Date.now() > deadline) throw new Error('当前工程没有 PCB，无法读取板框/铜层数');
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
let board = boards[0];
if (args.pcbDocumentUuid) {
  board = boards.find(function (item) { return item.uuid === args.pcbDocumentUuid; });
  if (!board) throw new Error('指定 PCB 不在当前工程内：' + args.pcbDocumentUuid);
}
const tabId = await eda.dmt_EditorControl.openDocument(board.uuid);
if (!tabId) throw new Error('打开 PCB 失败');
const activated = await eda.dmt_EditorControl.activateDocument(tabId);
if (!activated) throw new Error('激活 PCB 失败');
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, budget);
if (!ready) throw new Error('PCB 未在 ' + budget + 'ms 内就绪');

const count = await eda.pcb_Layer.getTheNumberOfCopperLayers();
if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
  throw new Error('getTheNumberOfCopperLayers 未返回有效层数：' + String(count));
}
const polylines = await eda.pcb_PrimitivePolyline.getAll();
const boardOutlines = (polylines || []).filter(function (line) { return line.getState_Layer() === 11; }).map(function (line) {
  return {
    pcbUuid: board.uuid,
    primitiveId: line.getState_PrimitiveId(),
    source: line.getState_Polygon().getSource(),
    lineWidth: line.getState_LineWidth(),
  };
});
return { pcbUuid: board.uuid, copperLayers: count, boardOutlines: boardOutlines };
`;

async function readNetlist(userId: string, taskId: string, artifactId: string): Promise<{ snapshot: NetlistSnapshot; fileName: string }> {
  const resolved = await resolveArtifactFile(userId, taskId, artifactId);
  const text = await readFile(resolved.absolutePath, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(400, `网表产物不是合法 JSON：${resolved.row.fileName}`, 'NETLIST_INVALID');
  }
  return { snapshot: toSnapshot(parsed), fileName: resolved.row.fileName };
}

/**
 * 采集可锁定的设计约束。
 * 网表可离线提供封装与关键网络；坐标、板框和铜层数需要传入一个已打开该工程的编辑器会话。
 * 板框通过 layer=11 的 PCB 折线读取；没有 PCB 时如实记 skipped。
 */
export async function collectConstraints(input: CollectInput): Promise<CollectResult> {
  const { snapshot, fileName } = await readNetlist(input.userId, input.taskId, input.netlistArtifactId);
  const minPins = input.criticalNetMinPins ?? 3;
  const skipped: { kind: string; reason: string }[] = [];
  const rows: { kind: string; targetRef: string; payload: Record<string, unknown> }[] = [];

  for (const [designator, component] of snapshot.components) {
    rows.push({ kind: 'footprint', targetRef: designator, payload: { footprint: component.footprint } });
  }

  for (const [net, members] of snapshot.netMembers) {
    if (members.length < minPins) continue;
    rows.push({ kind: 'criticalNet', targetRef: net, payload: { members, pinCount: members.length } });
  }

  if (input.sessionId) {
    try {
      const outcome = await invokeSource({
        sessionId: input.sessionId,
        source: POSITION_SOURCE,
        args: input.documentUuid ? { documentUuid: input.documentUuid } : {},
        timeoutMs: 120_000,
      });
      const positions = (outcome.value as { positions?: unknown })?.positions;
      if (!Array.isArray(positions)) throw new Error('位置采集脚本未返回 positions 数组');
      for (const item of positions) {
        const position = item as { primitiveId?: unknown; designator?: unknown; pageUuid?: unknown; x?: unknown; y?: unknown };
        if (typeof position.primitiveId !== 'string' || typeof position.designator !== 'string' || typeof position.pageUuid !== 'string' ||
            typeof position.x !== 'number' || typeof position.y !== 'number') {
          throw new Error('位置采集结果字段不完整');
        }
        rows.push({
          kind: 'position',
          targetRef: position.designator,
          payload: { primitiveId: position.primitiveId, pageUuid: position.pageUuid, x: position.x, y: position.y },
        });
      }
      if (positions.length === 0) skipped.push({ kind: 'position', reason: '目标图页内没有带位号的元件' });
    } catch (error) {
      skipped.push({ kind: 'position', reason: error instanceof Error ? error.message : String(error) });
    }

    try {
      const outcome = await invokeSource({
        sessionId: input.sessionId,
        source: LAYER_SOURCE,
        args: input.pcbDocumentUuid ? { pcbDocumentUuid: input.pcbDocumentUuid } : {},
        timeoutMs: 60_000,
      });
      const value = outcome.value as {
        copperLayers?: unknown;
        boardOutlines?: { pcbUuid: string; primitiveId: string; source: unknown[]; lineWidth: number }[];
      };
      if (typeof value?.copperLayers === 'number') {
        rows.push({ kind: 'layers', targetRef: 'pcb', payload: { copperLayers: value.copperLayers } });
      } else {
        skipped.push({ kind: 'layers', reason: 'getTheNumberOfCopperLayers 未返回数字' });
      }
      for (const outline of value?.boardOutlines ?? []) {
        rows.push({
          kind: 'boardOutline',
          targetRef: `${outline.pcbUuid}:${outline.primitiveId}`,
          payload: {
            pcbUuid: outline.pcbUuid,
            primitiveId: outline.primitiveId,
            source: outline.source,
            lineWidth: outline.lineWidth,
          },
        });
      }
      if ((value?.boardOutlines ?? []).length === 0) {
        skipped.push({ kind: 'boardOutline', reason: 'PCB 内没有 layer=11 的板框折线' });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      skipped.push({ kind: 'layers', reason });
      skipped.push({ kind: 'boardOutline', reason });
    }
  } else {
    skipped.push({ kind: 'position', reason: '未提供 sessionId，元件坐标未采集' });
    skipped.push({ kind: 'layers', reason: '未提供 sessionId，铜层数未采集' });
    skipped.push({ kind: 'boardOutline', reason: '未提供 sessionId，板框未采集' });
  }

  // 覆盖式写入：同一任务重复采集时以最新一次为准，避免历史约束互相冲突。
  await db.delete(designConstraints).where(eq(designConstraints.taskId, input.taskId));
  await db.insert(designConstraints).values(
    rows.map((row) => ({
      taskId: input.taskId,
      kind: row.kind,
      targetRef: row.targetRef,
      payload: row.payload,
      locked: true,
    })),
  );

  return {
    inserted: rows.length,
    locked: rows.map((row) => ({ kind: row.kind, targetRef: row.targetRef })),
    skipped,
  };
}

export async function listConstraints(taskId: string): Promise<readonly LockedConstraintRow[]> {
  const rows = await db.select().from(designConstraints).where(eq(designConstraints.taskId, taskId));
  return rows.map((row) => ({
    kind: row.kind,
    targetRef: row.targetRef,
    payload: (row.payload ?? {}) as Record<string, unknown>,
    locked: row.locked,
  }));
}

export interface VerifyInput {
  readonly userId: string;
  readonly taskId: string;
  readonly netlistArtifactId: string;
  readonly sessionId?: string | undefined;
  readonly documentUuid?: string | undefined;
  readonly pcbDocumentUuid?: string | undefined;
  /** 本次改版明确允许新增的元件；其新增引脚可加入已锁定网络，原有成员仍不得丢失。 */
  readonly allowedComponents?: readonly string[] | undefined;
  /** 本次获批的板框新几何；只覆盖指定板框，其它锁定项仍按原值复核。 */
  readonly boardOutlineOverrides?: readonly { targetRef: string; source: unknown; lineWidth: number }[] | undefined;
}

export interface VerifyResult {
  readonly ok: boolean;
  readonly conflicts: readonly ConstraintConflict[];
  readonly checkedCount: number;
  readonly skipped: readonly { kind: string; reason: string }[];
}

/**
 * 改版后校验：逐项比对锁定约束与新网表。
 * 冲突不做"自动修复"，只报出来 —— 触碰锁定项必须由人决定是否解除锁定。
 */
export async function verifyConstraints(input: VerifyInput): Promise<VerifyResult> {
  const { snapshot } = await readNetlist(input.userId, input.taskId, input.netlistArtifactId);
  const lockedRows = (await listConstraints(input.taskId)).filter((row) => row.locked);
  const conflicts: ConstraintConflict[] = [];
  const skipped: { kind: string; reason: string }[] = [];
  let checkedCount = 0;
  type ComponentPosition = { primitiveId: string; designator: string; pageUuid: string; x: number; y: number };
  let cachedPositions: readonly ComponentPosition[] | undefined;

  async function loadPositions(): Promise<readonly ComponentPosition[]> {
    if (cachedPositions) return cachedPositions;
    if (!input.sessionId) throw new Error('未提供 sessionId');
    const outcome = await invokeSource({
      sessionId: input.sessionId,
      source: POSITION_SOURCE,
      args: input.documentUuid ? { documentUuid: input.documentUuid } : {},
      timeoutMs: 120_000,
    });
    const positions = (outcome.value as { positions?: unknown })?.positions;
    if (!Array.isArray(positions)) throw new Error('位置校验脚本未返回 positions 数组');
    cachedPositions = positions as readonly ComponentPosition[];
    return cachedPositions;
  }

  type PcbInfo = {
    copperLayers: number;
    boardOutlines: { pcbUuid: string; primitiveId: string; source: unknown[]; lineWidth: number }[];
  };
  let cachedPcbInfo: PcbInfo | undefined;

  async function loadPcbInfo(): Promise<PcbInfo> {
    if (cachedPcbInfo) return cachedPcbInfo;
    if (!input.sessionId) throw new Error('未提供 sessionId');
    const outcome = await invokeSource({
      sessionId: input.sessionId,
      source: LAYER_SOURCE,
      args: input.pcbDocumentUuid ? { pcbDocumentUuid: input.pcbDocumentUuid } : {},
      timeoutMs: 60_000,
    });
    cachedPcbInfo = outcome.value as PcbInfo;
    return cachedPcbInfo;
  }

  for (const row of lockedRows) {
    if (row.kind === 'footprint') {
      const actual = snapshot.components.get(row.targetRef);
      if (!actual) {
        conflicts.push({ kind: row.kind, targetRef: row.targetRef, expected: row.payload.footprint, actual: null, reason: '元件被删除' });
        continue;
      }
      checkedCount += 1;
      if (actual.footprint !== row.payload.footprint) {
        conflicts.push({
          kind: row.kind,
          targetRef: row.targetRef,
          expected: row.payload.footprint,
          actual: actual.footprint,
          reason: '封装被改动',
        });
      }
      continue;
    }

    if (row.kind === 'criticalNet') {
      const expected = Array.isArray(row.payload.members) ? (row.payload.members as string[]) : [];
      const actual = snapshot.netMembers.get(row.targetRef) ?? [];
      checkedCount += 1;
      const expectedSet = new Set(expected);
      const actualSet = new Set(actual);
      const missing = expected.filter((member) => !actualSet.has(member));
      const extra = actual.filter((member) => !expectedSet.has(member));
      const allowed = new Set(input.allowedComponents ?? []);
      const unexpectedExtra = extra.filter((member) => !allowed.has(member.split('.')[0] ?? ''));
      if (missing.length > 0 || unexpectedExtra.length > 0) {
        conflicts.push({
          kind: row.kind,
          targetRef: row.targetRef,
          expected,
          actual,
          reason: `关键网络成员变化：缺失 ${missing.length} 项、未经批准新增 ${unexpectedExtra.length} 项`,
        });
      }
      continue;
    }

    if (row.kind === 'position') {
      if (!input.sessionId) {
        skipped.push({ kind: row.kind, reason: `${row.targetRef}：未提供 sessionId，元件坐标未校验` });
        continue;
      }
      let positions: readonly ComponentPosition[];
      try {
        positions = await loadPositions();
      } catch (error) {
        if (!skipped.some((item) => item.kind === 'position')) {
          skipped.push({ kind: 'position', reason: error instanceof Error ? error.message : String(error) });
        }
        continue;
      }
      checkedCount += 1;
      const actual = positions.find((item) =>
        typeof row.payload.primitiveId === 'string'
          ? item.primitiveId === row.payload.primitiveId
          : item.designator === row.targetRef && item.pageUuid === row.payload.pageUuid,
      );
      const expected = { x: row.payload.x, y: row.payload.y };
      if (!actual) {
        conflicts.push({ kind: row.kind, targetRef: row.targetRef, expected, actual: null, reason: '元件或所在图页已不存在' });
      } else if (actual.x !== expected.x || actual.y !== expected.y) {
        conflicts.push({
          kind: row.kind,
          targetRef: row.targetRef,
          expected,
          actual: { x: actual.x, y: actual.y },
          reason: '元件坐标被改动',
        });
      }
      continue;
    }

    if (row.kind === 'layers' || row.kind === 'boardOutline') {
      if (!input.sessionId) {
        skipped.push({ kind: row.kind, reason: `${row.targetRef}：未提供 sessionId，PCB 约束未校验` });
        continue;
      }
      let pcb: PcbInfo;
      try {
        pcb = await loadPcbInfo();
      } catch (error) {
        if (!skipped.some((item) => item.kind === row.kind)) {
          skipped.push({ kind: row.kind, reason: error instanceof Error ? error.message : String(error) });
        }
        continue;
      }
      checkedCount += 1;
      if (row.kind === 'layers') {
        if (pcb.copperLayers !== row.payload.copperLayers) {
          conflicts.push({
            kind: row.kind,
            targetRef: row.targetRef,
            expected: row.payload.copperLayers,
            actual: pcb.copperLayers,
            reason: '铜层数被改动',
          });
        }
        continue;
      }

      const actual = pcb.boardOutlines.find(
        (item) => item.pcbUuid === row.payload.pcbUuid && item.primitiveId === row.payload.primitiveId,
      );
      const override = input.boardOutlineOverrides?.find((item) => item.targetRef === row.targetRef);
      const expected = {
        source: override?.source ?? row.payload.source,
        lineWidth: override?.lineWidth ?? row.payload.lineWidth,
      };
      if (!actual) {
        conflicts.push({ kind: row.kind, targetRef: row.targetRef, expected, actual: null, reason: '板框折线已不存在' });
      } else if (JSON.stringify(actual.source) !== JSON.stringify(expected.source) || actual.lineWidth !== expected.lineWidth) {
        conflicts.push({
          kind: row.kind,
          targetRef: row.targetRef,
          expected,
          actual: { source: actual.source, lineWidth: actual.lineWidth },
          reason: '板框几何或线宽被改动',
        });
      }
      continue;
    }

    skipped.push({ kind: row.kind, reason: '未知约束类型，跳过' });
  }

  return { ok: conflicts.length === 0, conflicts, checkedCount, skipped };
}

export async function countConstraints(taskId: string): Promise<number> {
  const rows = await db
    .select({ id: designConstraints.id })
    .from(designConstraints)
    .where(and(eq(designConstraints.taskId, taskId), eq(designConstraints.locked, true)));
  return rows.length;
}
