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
const { collectConstraints, verifyConstraints } = await import(join(dist, 'modules/revision/constraints.js'));
const { runRevise } = await import(join(dist, 'modules/revision/revise.js'));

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

try {
  // 1) 基线：生成一份真实工程，拿到落盘路径与网表产物
  const baseline = await runGeneration(userId, task.id, spec);
  check('基线生成通过', baseline.passed === true, baseline.passed);
  check('回传工程落盘路径', typeof baseline.project.path === 'string', baseline.project);
  check('拿到基线网表产物', baseline.artifacts.some((a) => a.kind === 'export_netlist'), baseline.artifacts.map((a) => a.kind));

  const netlistArtifact = baseline.artifacts.find((a) => a.kind === 'export_netlist').row;
  const projectPath = baseline.project.path;
  const documentUuid = baseline.project.pageUuid;

  // 2) 锁定约束（封装 + 关键网络）
  const locked = await collectConstraints({ userId, taskId: task.id, netlistArtifactId: netlistArtifact.id });
  check('约束锁定 > 20 项', locked.inserted > 20, locked.inserted);

  // 3) 改版：R1 由 1.2k 改 1.5k（只改值，不动拓扑）
  const revised = await runRevise({
    userId,
    taskId: task.id,
    projectPath,
    documentUuid,
    changes: [{ designator: 'R1', value: '1.5k' }],
    baselineArtifactId: netlistArtifact.id,
  });
  check('恰好应用 1 处改动', revised.applied.length === 1 && revised.applied[0].designator === 'R1', revised.applied);
  check('改动前后值正确', revised.applied[0].before === '1.2k' && revised.applied[0].after === '1.5k', revised.applied[0]);
  check('改版后网表零差异', revised.diff?.diff.summary.changeCount === 0, revised.diff?.diff.summary);
  check('锁定项全部保持', revised.verify?.ok === true, revised.verify?.conflicts);

  // 4) 反例：位号不存在必须报错，不能静默跳过
  let rejected = null;
  try {
    await runRevise({
      userId,
      taskId: task.id,
      projectPath,
      documentUuid,
      changes: [{ designator: 'R99', value: '1k' }],
    });
  } catch (error) {
    rejected = error instanceof Error ? error.message : String(error);
  }
  check('不存在的位号被拒', typeof rejected === 'string' && rejected.includes('R99'), rejected);

  // 5) 改版后再次校验锁定约束，确认状态一致
  const verifyAgain = await verifyConstraints({ userId, taskId: task.id, netlistArtifactId: revised.netlistArtifact.id });
  check('复检锁定项仍通过', verifyAgain.ok === true, verifyAgain.conflicts);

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
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
