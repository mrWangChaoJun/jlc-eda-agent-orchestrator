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
  /** 关键网络阈值：连接引脚数 >= 该值才纳入锁定范围，默认 3。 */
  readonly criticalNetMinPins?: number | undefined;
}

export interface CollectResult {
  readonly inserted: number;
  readonly locked: readonly { kind: string; targetRef: string }[];
  readonly skipped: readonly { kind: string; reason: string }[];
}

const LAYER_SOURCE = `
if (typeof eda === 'undefined' || !eda || !eda.pcb_Layer) throw new Error('eda.pcb_Layer 不可用');

// 实测：getTheNumberOfCopperLayers 依赖 PCB 画布订阅，未打开 PCB 时会报
// “指定的主题消息在对应的画布内没有相关订阅”，因此必须先把 PCB 打开并激活。
const budget = 60000;
const deadline = Date.now() + budget;
let boards = null;
while (true) {
  boards = await eda.dmt_Pcb.getAllPcbsInfo();
  if (boards && boards.length > 0) break;
  if (Date.now() > deadline) throw new Error('当前工程没有 PCB，无法读取铜层数');
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
const tabId = await eda.dmt_EditorControl.openDocument(boards[0].uuid);
if (!tabId) throw new Error('打开 PCB 失败');
const activated = await eda.dmt_EditorControl.activateDocument(tabId);
if (!activated) throw new Error('激活 PCB 失败');
const ready = await eda.dmt_EditorControl.waitForDocumentReady(tabId, budget);
if (!ready) throw new Error('PCB 未在 ' + budget + 'ms 内就绪');

const count = await eda.pcb_Layer.getTheNumberOfCopperLayers();
if (typeof count !== 'number' || !Number.isInteger(count) || count <= 0) {
  throw new Error('getTheNumberOfCopperLayers 未返回有效层数：' + String(count));
}
return { copperLayers: count };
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
 * 事实边界：板框与元件坐标没有公开读接口（仅 zoomToBoardOutline），因此本阶段只锁定
 * 封装、关键网络、铜层数三类；板框锁定留给后续有读接口时补。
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
      const outcome = await invokeSource({ sessionId: input.sessionId, source: LAYER_SOURCE, args: {}, timeoutMs: 60_000 });
      const value = outcome.value as { copperLayers?: unknown };
      if (typeof value?.copperLayers === 'number') {
        rows.push({ kind: 'layers', targetRef: 'pcb', payload: { copperLayers: value.copperLayers } });
      } else {
        skipped.push({ kind: 'layers', reason: 'getTheNumberOfCopperLayers 未返回数字' });
      }
    } catch (error) {
      skipped.push({ kind: 'layers', reason: error instanceof Error ? error.message : String(error) });
    }
  } else {
    skipped.push({ kind: 'layers', reason: '未提供 sessionId，铜层数未采集' });
  }

  skipped.push({ kind: 'boardOutline', reason: '客户端没有板框读接口（仅有 zoomToBoardOutline），本阶段不锁定板框' });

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
      if (missing.length > 0 || extra.length > 0) {
        conflicts.push({
          kind: row.kind,
          targetRef: row.targetRef,
          expected,
          actual,
          reason: `关键网络成员变化：缺失 ${missing.length} 项、新增 ${extra.length} 项`,
        });
      }
      continue;
    }

    if (row.kind === 'layers') {
      if (!input.sessionId) {
        skipped.push({ kind: 'layers', reason: '未提供 sessionId，铜层数未校验' });
        continue;
      }
      try {
        const outcome = await invokeSource({ sessionId: input.sessionId, source: LAYER_SOURCE, args: {}, timeoutMs: 60_000 });
        const actual = (outcome.value as { copperLayers?: unknown })?.copperLayers;
        checkedCount += 1;
        if (actual !== row.payload.copperLayers) {
          conflicts.push({
            kind: row.kind,
            targetRef: row.targetRef,
            expected: row.payload.copperLayers,
            actual: actual ?? null,
            reason: '铜层数被改动',
          });
        }
      } catch (error) {
        skipped.push({ kind: 'layers', reason: error instanceof Error ? error.message : String(error) });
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
