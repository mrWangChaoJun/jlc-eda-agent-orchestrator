// P1 负例冒烟：把实施计划 §4 里写死的反例逐条跑成断言（不依赖 EDA 客户端，秒级完成）。
//
// 覆盖：
//   T1.1 外键：写入指向不存在任务的 task_steps 必须失败
//   T1.2 状态机：非法迁移 409；并发两次 same 迁移只有一次成功
//   T1.3 证据写入器：节点抛错仍留 status=failed + errorCode
//   T1.4 工具留痕：未知操作 rm_rf 必须留 ok=false / EDA_OPERATION_UNKNOWN
//   T1.5 归属：跨用户 404；不存在任务 404；非法 id 400
//   T1.7 下载：relativePath 越界必须 400；artifactId 非法格式必须 400
//
// 用法（仓库根目录）：node server/scripts/smoke/p1-negative.mjs
// 前置：npm --prefix server run build；本地 Postgres 可用；后端已在 3001 运行。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../..');
const dist = join(serverRoot, 'dist');
const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3001';

const envText = await readFile(join(serverRoot, '.env'), 'utf8');
for (const line of envText.split('\n')) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match && !line.trim().startsWith('#')) process.env[match[1]] = match[2];
}

const { eq } = await import(join(serverRoot, 'node_modules/drizzle-orm/index.js'));
const { db, pool } = await import(join(dist, 'db/client.js'));
const { users, taskSteps, toolCalls, artifacts } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask, transitionTask } = await import(join(dist, 'modules/tasks/service.js'));
const { recordStep } = await import(join(dist, 'modules/evidence/recorder.js'));
const { runTaskOperation } = await import(join(dist, 'modules/eda/instrumentation.js'));

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const http = async (method, path, token, body) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await res.json().catch(() => null);
  return { status: res.status, body: payload };
};

const stamp = Date.now();
const owner = await register({ email: `smoke-p1neg-${stamp}@example.com`, password: 'smoke-pass-123' });
const other = await register({ email: `smoke-p1neg-other-${stamp}@example.com`, password: 'smoke-pass-123' });
const userId = owner.user.userId;
const token = owner.token;
const otherToken = other.token;
const task = await createTask({ userId, title: 'P1 负例冒烟' });

try {
  // 1) T1.1 外键：指向不存在任务的步骤必须被数据库拒绝
  let fkError = null;
  try {
    await db.insert(taskSteps).values({ taskId: randomUUID(), node: 'orphan_step', status: 'running' });
  } catch (error) {
    fkError = { code: error?.code ?? null, message: String(error?.message ?? error) };
  }
  check('指向不存在任务的步骤被外键拒绝', fkError !== null && (fkError.code === '23503' || fkError.message.includes('foreign key')), fkError);
  const orphans = await db.select().from(taskSteps).where(eq(taskSteps.node, 'orphan_step'));
  check('外键失败后没有残留脏数据', orphans.length === 0, orphans.length);

  // 2) T1.2 非法迁移：pending → succeeded 必须 409
  let illegal = null;
  try {
    await transitionTask(userId, task.id, 'succeeded');
  } catch (error) {
    illegal = { status: error?.status ?? null, code: error?.code ?? null };
  }
  check('pending → succeeded 被拒绝', illegal?.status === 409 && illegal?.code === 'INVALID_TRANSITION', illegal);

  // 3) T1.2 终态不可回退：succeeded → running 必须 409
  await transitionTask(userId, task.id, 'running');
  await transitionTask(userId, task.id, 'succeeded');
  let rollback = null;
  try {
    await transitionTask(userId, task.id, 'running');
  } catch (error) {
    rollback = { status: error?.status ?? null, code: error?.code ?? null };
  }
  check('succeeded → running 被拒绝', rollback?.status === 409 && rollback?.code === 'INVALID_TRANSITION', rollback);

  // 4) T1.2 并发：两个 running → succeeded 只有一个能成功
  const raceTask = await createTask({ userId, title: 'P1 并发迁移' });
  await transitionTask(userId, raceTask.id, 'running');
  const raced = await Promise.allSettled([
    transitionTask(userId, raceTask.id, 'succeeded'),
    transitionTask(userId, raceTask.id, 'succeeded'),
  ]);
  const fulfilled = raced.filter((item) => item.status === 'fulfilled').length;
  const rejected = raced.filter((item) => item.status === 'rejected');
  check('并发同一迁移只有一次成功', fulfilled === 1 && rejected.length === 1, raced.map((item) => item.status));
  check('并发失败方返回 409 INVALID_TRANSITION',
    rejected[0]?.reason?.status === 409 && rejected[0]?.reason?.code === 'INVALID_TRANSITION',
    rejected[0]?.reason?.code ?? null);

  // 5) T1.3 + T1.4 节点抛错仍留痕；未知操作必须留 ok=false / EDA_OPERATION_UNKNOWN
  let opError = null;
  try {
    await runTaskOperation({ taskId: raceTask.id }, { sessionId: 'not-a-real-session', operation: 'rm_rf' });
  } catch (error) {
    opError = { status: error?.status ?? null, code: error?.code ?? null };
  }
  check('未知操作被拒绝', opError?.status === 400 && opError?.code === 'EDA_OPERATION_UNKNOWN', opError);
  const unknownCalls = (await db.select().from(toolCalls).where(eq(toolCalls.taskId, raceTask.id)))
    .filter((row) => row.tool === 'rm_rf');
  check('未知操作留下 ok=false 的工具记录',
    unknownCalls.length === 1 && unknownCalls[0].ok === false && unknownCalls[0].errorCode === 'EDA_OPERATION_UNKNOWN',
    unknownCalls.map((row) => ({ ok: row.ok, errorCode: row.errorCode })));

  let stepError = null;
  try {
    await recordStep({ taskId: raceTask.id, node: 'negative_tool_call' }, (step) =>
      runTaskOperation({ taskId: raceTask.id, stepId: step.stepId }, { sessionId: 'not-a-real-session', operation: 'rm_rf' }));
  } catch (error) {
    stepError = { code: error?.code ?? null };
  }
  check('节点抛错向上传递', stepError?.code === 'EDA_OPERATION_UNKNOWN', stepError);
  const failedSteps = (await db.select().from(taskSteps).where(eq(taskSteps.taskId, raceTask.id)))
    .filter((row) => row.node === 'negative_tool_call');
  check('失败步骤写入 status=failed 与 errorCode',
    failedSteps.length === 1 && failedSteps[0].status === 'failed' && failedSteps[0].errorCode === 'EDA_OPERATION_UNKNOWN',
    failedSteps.map((row) => ({ status: row.status, errorCode: row.errorCode })));
  const stepCalls = (await db.select().from(toolCalls).where(eq(toolCalls.taskId, raceTask.id)))
    .filter((row) => row.stepId === failedSteps[0]?.id);
  check('失败步骤内的工具调用仍然留痕', stepCalls.length === 1 && stepCalls[0].ok === false, stepCalls.length);

  // 6) T1.7 路径穿越：登记越界 relativePath 后下载必须 400
  const [traversal] = await db.insert(artifacts).values({
    taskId: raceTask.id,
    kind: 'negative',
    fileName: 'passwd',
    relativePath: '../../etc/passwd',
    size: 1,
    sha256: '0'.repeat(64),
    mimeType: 'text/plain',
  }).returning({ id: artifacts.id });
  const traversalRes = await http('GET', `/api/tasks/${raceTask.id}/artifacts/${traversal?.id}/download`, token);
  check('越界产物路径被拒绝', traversalRes.status === 400 && traversalRes.body?.error?.code === 'ARTIFACT_PATH_INVALID', traversalRes.body?.error);

  const badIdRes = await http('GET', `/api/tasks/${raceTask.id}/artifacts/not-a-uuid/download`, token);
  check('非法产物 id 返回 400', badIdRes.status === 400 && badIdRes.body?.error?.code === 'INVALID_ARTIFACT_ID', badIdRes.body?.error);

  // 7) T1.5 归属与存在性：跨用户 404、不存在任务 404、非法 id 400
  const crossUser = await http('GET', `/api/tasks/${raceTask.id}`, otherToken);
  check('跨用户读取任务返回 404', crossUser.status === 404, crossUser.body?.error);

  const missing = await http('GET', `/api/tasks/${randomUUID()}/steps`, token);
  check('不存在任务的步骤返回 404', missing.status === 404 && missing.body?.error?.code === 'TASK_NOT_FOUND', missing.body?.error);

  const badTaskId = await http('GET', '/api/tasks/abc/steps', token);
  check('非法任务 id 返回 400', badTaskId.status === 400 && badTaskId.body?.error?.code === 'INVALID_TASK_ID', badTaskId.body?.error);

  const noAuth = await http('GET', `/api/tasks/${raceTask.id}/evidence`);
  check('缺少凭证返回 401', noAuth.status === 401, noAuth.body?.error);

  // 分页参数（计划 T1.5「列表分页」）与写接口越权：两者都必须在读/写前被拦下
  const badLimit = await http('GET', '/api/tasks?limit=0', token);
  check('分页 limit 越界返回 400', badLimit.status === 400 && badLimit.body?.error?.code === 'INVALID_BODY', badLimit.body?.error);
  const crossWrite = await http('POST', `/api/tasks/${raceTask.id}/spec`, otherToken, { prompt: '越权写入测试' });
  check('跨用户调用写接口返回 404', crossWrite.status === 404 && crossWrite.body?.error?.code === 'TASK_NOT_FOUND', crossWrite.body?.error);

  console.log(JSON.stringify({ ok: true, passed: results.length, results }, null, 2));
  console.log('[smoke] P1 负例 OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, other.user.userId));
  await pool.end();
}
