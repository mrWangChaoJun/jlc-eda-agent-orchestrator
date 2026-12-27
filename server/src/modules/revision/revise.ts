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

export interface ReviseInput {
  readonly userId: string;
  readonly taskId: string;
  readonly projectPath: string;
  readonly documentUuid?: string | undefined;
  readonly changes: readonly ReviseChange[];
  readonly baselineArtifactId?: string | undefined;
  readonly sessionId?: string | undefined;
}

export interface ReviseResult {
  readonly applied: readonly { readonly designator: string; readonly before: string; readonly after: string }[];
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
if (changes.length === 0) throw new Error('changes 为空');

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
return { pageUuid: pageUuid, applied: applied };
`;

/**
 * 最小差分改版：只改指定元件的参数（value），改完立刻导出网表、做差分与锁定项校验。
 * 事实边界：值变更不影响连通性，因此网表差分应为 0 —— 这正是"限定范围内改动"的证据；
 * 若设计者误改封装或网络，差分与校验会同时报出来。
 */
export async function runRevise(input: ReviseInput): Promise<ReviseResult> {
  if (input.changes.length === 0) throw new AppError(400, 'changes 不能为空', 'INVALID_BODY');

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
        ...(input.documentUuid === undefined ? {} : { documentUuid: input.documentUuid }),
      },
      timeoutMs: 180_000,
    });
    const value = outcome.value as { applied?: readonly { designator: string; before: string; after: string }[]; pageUuid?: string };
    if (!value || !Array.isArray(value.applied)) throw new AppError(502, '改版脚本未返回 applied 列表', 'REVISE_BAD_RESPONSE');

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
          ...(pageUuid ? { documentUuid: pageUuid } : {}),
        })
      : null;

    return {
      applied: value.applied,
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
