// P3 板框约束真机冒烟：示例工程副本 → 锁定板框/层数 → 加宽 5mm → 精确复核 → 反例 → 恢复。
// 用法：npm --prefix server run build && node server/scripts/smoke/p3-board.mjs

import { copyFile, readFile, unlink } from 'node:fs/promises';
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
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { openSession, closeSession } = await import(join(dist, 'modules/eda/session.js'));
const { runTaskOperation } = await import(join(dist, 'modules/eda/instrumentation.js'));
const { collectConstraints, verifyConstraints, listConstraints } = await import(join(dist, 'modules/revision/constraints.js'));
const { runRevise } = await import(join(dist, 'modules/revision/revise.js'));
const { runDrcCheck } = await import(join(dist, 'modules/checks/editor.js'));

const originalProject = process.env.EDA_SMOKE_PROJECT ??
  '/Users/mike/Documents/LCEDA-Pro/example-projects/示例工程_快速入门.eprj2';
const projectPath = `/tmp/jlc-board-smoke-${Date.now()}.eprj2`;
await copyFile(originalProject, projectPath);

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};
const session = await register({ email: `smoke-board-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const task = await createTask({ userId, title: 'P3 板框约束冒烟' });
let edaSessionId = null;

try {
  const opened = await openSession({ userId, projectPath, headless: true, reuse: false });
  edaSessionId = opened.sessionId;
  const exported = await runTaskOperation({ taskId: task.id }, { sessionId: edaSessionId, operation: 'export_netlist' });
  const baselineArtifact = exported.artifactRow;
  check('示例工程网表导出成功', Boolean(baselineArtifact), exported.artifact?.fileName);

  const locked = await collectConstraints({
    userId, taskId: task.id, netlistArtifactId: baselineArtifact.id, sessionId: edaSessionId,
  });
  const outline = (await listConstraints(task.id)).find((item) => item.kind === 'boardOutline');
  check('板框约束已真实锁定', Boolean(outline), locked.skipped);
  check('铜层数约束已真实锁定', locked.locked.some((item) => item.kind === 'layers'), locked.locked);
  check('矩形板框源格式正确', Array.isArray(outline?.payload.source) && outline.payload.source[0] === 'R', outline);
  const drcBefore = await runDrcCheck(edaSessionId);

  const widened = await runRevise({
    userId, taskId: task.id, projectPath, changes: [], boardOutline: { widthDeltaMm: 5 },
    baselineArtifactId: baselineArtifact.id, sessionId: edaSessionId,
  });
  const board = widened.boardOutline;
  check('返回板框改动证据', Boolean(board), widened);
  check('板框宽度精确增加 5mm', Math.abs((board?.afterWidthMm ?? 0) - (board?.beforeWidthMm ?? 0) - 5) < 0.00001, board);
  check('板框改版不改原理图网表', widened.diff?.diff.summary.changeCount === 0, widened.diff?.diff.summary);
  check('获批板框新几何通过全部锁定项复核', widened.verify?.ok === true, widened.verify?.conflicts);
  check('全部约束实际复核', widened.verify?.checkedCount === locked.inserted, {
    checkedCount: widened.verify?.checkedCount, lockedCount: locked.inserted, skipped: widened.verify?.skipped,
  });
  const drcAfterWiden = await runDrcCheck(edaSessionId);
  check('板框加宽不新增 DRC 错误/警告',
    drcAfterWiden.detail.errorCount === drcBefore.detail.errorCount &&
    drcAfterWiden.detail.warningCount === drcBefore.detail.warningCount,
    { before: drcBefore.detail, after: drcAfterWiden.detail });

  const withoutOverride = await verifyConstraints({
    userId, taskId: task.id, netlistArtifactId: widened.netlistArtifact.id,
    sessionId: edaSessionId, pcbDocumentUuid: board.pcbUuid,
  });
  check('未带获批覆盖值时板框改动报冲突',
    withoutOverride.ok === false && withoutOverride.conflicts.some((item) => item.kind === 'boardOutline'),
    withoutOverride.conflicts);

  const restored = await runRevise({
    userId, taskId: task.id, projectPath, changes: [], boardOutline: { widthDeltaMm: -5 },
    baselineArtifactId: baselineArtifact.id, sessionId: edaSessionId,
  });
  check('板框宽度精确恢复', Math.abs((restored.boardOutline?.afterWidthMm ?? 0) - (board?.beforeWidthMm ?? 0)) < 0.00001, restored.boardOutline);
  const restoredVerify = await verifyConstraints({
    userId, taskId: task.id, netlistArtifactId: restored.netlistArtifact.id,
    sessionId: edaSessionId, pcbDocumentUuid: board.pcbUuid,
  });
  check('恢复后原锁定几何直接通过', restoredVerify.ok === true, restoredVerify.conflicts);

  console.log(JSON.stringify({
    ok: true, passed: results.length, lockedCount: locked.inserted,
    beforeWidthMm: board.beforeWidthMm, widenedWidthMm: board.afterWidthMm,
    restoredWidthMm: restored.boardOutline?.afterWidthMm,
    drcBefore: drcBefore.detail, drcAfter: drcAfterWiden.detail,
  }, null, 2));
  console.log('[smoke] P3 板框 OK');
} finally {
  if (edaSessionId) await closeSession(userId, edaSessionId).catch(() => undefined);
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
  await unlink(projectPath).catch(() => undefined);
}
