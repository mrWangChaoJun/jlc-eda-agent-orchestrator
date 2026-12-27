// P3 真机改版冒烟：生成基线 → 锁定约束 → 改值 → 网表零差异 → 锁定项保持 → 反例被拒
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p3-revise.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；嘉立创 EDA 客户端已登录。

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../..');
const dist = join(serverRoot, 'dist');

const envText = await readFile(join(serverRoot, '.env'), 'utf8');
for (const line of envText.split('\n')) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match && !line.trim().startsWith('#')) process.env[match[1]] = match[2];
}

const { eq } = await import(join(serverRoot, 'node_modules/drizzle-orm/index.js'));
const { db, pool } = await import(join(dist, 'db/client.js'));
const { users } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask, getTask } = await import(join(dist, 'modules/tasks/service.js'));
const { runGeneration } = await import(join(dist, 'modules/generate/service.js'));
const { collectConstraints, verifyConstraints, listConstraints } = await import(join(dist, 'modules/revision/constraints.js'));
const { runRevise } = await import(join(dist, 'modules/revision/revise.js'));
const { openSession, closeSession } = await import(join(dist, 'modules/eda/session.js'));
const { invokeSource } = await import(join(dist, 'modules/eda/invoke.js'));

const MOVE_SOURCE = `
const args = (typeof __CLI__ !== 'undefined' && __CLI__ && __CLI__.args) || {};
let tabId = null;
for (let attempt = 0; attempt < 4; attempt += 1) {
  tabId = await eda.dmt_EditorControl.openDocument(args.documentUuid);
  if (tabId && (await eda.dmt_EditorControl.activateDocument(tabId)) &&
      (await eda.dmt_EditorControl.waitForDocumentReady(tabId, 30000))) break;
  tabId = null;
  await new Promise(function (resolve) { setTimeout(resolve, 500); });
}
if (!tabId) throw new Error('位置反例：打开图页失败');
const ids = await eda.sch_PrimitiveComponent.getAllPrimitiveId();
for (const id of ids || []) {
  const comp = await eda.sch_PrimitiveComponent.get(id);
  if (!comp || String(comp.getState_Designator() || '') !== args.designator) continue;
  const before = { x: comp.getState_X(), y: comp.getState_Y() };
  await eda.sch_PrimitiveComponent.modify(id, { x: args.x, y: args.y });
  const changed = await eda.sch_PrimitiveComponent.get(id);
  return { before: before, after: { x: changed.getState_X(), y: changed.getState_Y() } };
}
throw new Error('位置反例：找不到位号 ' + args.designator);
`;

const spec = {
  name: '锂电池 Type-C 充电 + 555 呼吸灯',
  inputVoltage: 5,
  batteryNominalVoltage: 3.7,
  chargeCurrentMa: 1000,
  chargeIndicator: true,
  breathIndicator: true,
  pcbLayers: 2,
};

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const session = await register({ email: `smoke-p3-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const task = await createTask({ userId, title: 'P3 改版冒烟' });
let edaSessionId = null;

try {
  // 1) 基线：生成一份真实工程，拿到落盘路径与网表产物
  const baseline = await runGeneration(userId, task.id, spec);
  check('基线生成通过', baseline.passed === true, baseline.passed);
  check('回传工程落盘路径', typeof baseline.project.path === 'string', baseline.project);
  check('拿到基线网表产物', baseline.artifacts.some((a) => a.kind === 'export_netlist'), baseline.artifacts.map((a) => a.kind));

  const netlistArtifact = baseline.artifacts.find((a) => a.kind === 'export_netlist').row;
  const projectPath = baseline.project.path;
  const documentUuid = baseline.project.pageUuid;

  // 2) 锁定约束（封装 + 关键网络 + 元件位置）。坐标和层数只在有会话时采集。
  const opened = await openSession({ userId, projectPath, headless: true, reuse: false });
  edaSessionId = opened.sessionId;
  const locked = await collectConstraints({
    userId,
    taskId: task.id,
    netlistArtifactId: netlistArtifact.id,
    sessionId: edaSessionId,
    documentUuid,
  });
  const positionCount = locked.locked.filter((item) => item.kind === 'position').length;
  check('约束锁定 > 20 项', locked.inserted > 20, locked.inserted);
  check('位置约束覆盖全部元件', positionCount === baseline.components, { positionCount, components: baseline.components, skipped: locked.skipped });

  // 3) 改版：R1 由 1.2k 改 1.5k（只改值，不动拓扑）
  const revised = await runRevise({
    userId,
    taskId: task.id,
    projectPath,
    documentUuid,
    changes: [{ designator: 'R1', value: '1.5k' }],
    baselineArtifactId: netlistArtifact.id,
    sessionId: edaSessionId,
  });
  check('恰好应用 1 处改动', revised.applied.length === 1 && revised.applied[0].designator === 'R1', revised.applied);
  check('改动前后值正确', revised.applied[0].before === '1.2k' && revised.applied[0].after === '1.5k', revised.applied[0]);
  check('改版后网表零差异', revised.diff?.diff.summary.changeCount === 0, revised.diff?.diff.summary);
  check('锁定项全部保持', revised.verify?.ok === true, revised.verify?.conflicts);
  check('所有锁定项都实际复核，未靠 skipped 通过', revised.verify?.checkedCount === locked.inserted, {
    checkedCount: revised.verify?.checkedCount,
    lockedCount: locked.inserted,
    skipped: revised.verify?.skipped,
  });

  // 4) 反例：位号不存在必须报错，不能静默跳过
  let rejected = null;
  try {
    await runRevise({
      userId,
      taskId: task.id,
      projectPath,
      documentUuid,
      changes: [{ designator: 'R99', value: '1k' }],
      sessionId: edaSessionId,
    });
  } catch (error) {
    rejected = error instanceof Error ? error.message : String(error);
  }
  check('不存在的位号被拒', typeof rejected === 'string' && rejected.includes('R99'), rejected);

  // 5) 位置约束反例：网表不变、只移动 R1，也必须被锁定项检出；恢复坐标后再次通过。
  const position = (await listConstraints(task.id)).find((item) => item.kind === 'position' && item.targetRef === 'R1');
  check('取得 R1 的锁定坐标', typeof position?.payload.x === 'number' && typeof position?.payload.y === 'number', position);
  const moved = await invokeSource({
    sessionId: edaSessionId,
    source: MOVE_SOURCE,
    args: { documentUuid, designator: 'R1', x: position.payload.x + 10, y: position.payload.y },
    timeoutMs: 120_000,
  });
  check('R1 坐标确实被移动', moved.value?.after?.x === position.payload.x + 10, moved.value);
  const movedVerify = await verifyConstraints({
    userId,
    taskId: task.id,
    netlistArtifactId: revised.netlistArtifact.id,
    sessionId: edaSessionId,
    documentUuid,
  });
  const positionConflict = movedVerify.conflicts.find((item) => item.kind === 'position' && item.targetRef === 'R1');
  check('移动 R1 被位置约束拒绝', movedVerify.ok === false && Boolean(positionConflict), movedVerify.conflicts);
  check('冲突包含期望与实际坐标', positionConflict?.actual?.x === position.payload.x + 10, positionConflict);

  await invokeSource({
    sessionId: edaSessionId,
    source: MOVE_SOURCE,
    args: { documentUuid, designator: 'R1', x: position.payload.x, y: position.payload.y },
    timeoutMs: 120_000,
  });
  const verifyAgain = await verifyConstraints({
    userId,
    taskId: task.id,
    netlistArtifactId: revised.netlistArtifact.id,
    sessionId: edaSessionId,
    documentUuid,
  });
  check('恢复坐标后锁定项复检通过', verifyAgain.ok === true, verifyAgain.conflicts);

  const finalTask = await getTask(userId, task.id);
  check('任务仍可读且属于本人', finalTask.id === task.id, finalTask.id);

  console.log(
    JSON.stringify(
      {
        ok: true,
        passed: results.length,
        projectPath,
        applied: revised.applied,
        diff: revised.diff?.diff.summary ?? null,
        lockedCount: locked.inserted,
      },
      null,
      2,
    ),
  );
  console.log('[smoke] P3 OK');
} finally {
  if (edaSessionId) await closeSession(userId, edaSessionId).catch(() => undefined);
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
