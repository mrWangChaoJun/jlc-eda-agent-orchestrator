// P6 Agent 主流程冒烟：一句话需求 → 抽取 → 校验 → 生成 → 自检 → 验收表。
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p6-agent.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；EDA 客户端已登录；
//       3001 后端在跑；server/.env 至少配一家真实密钥（qwen）。
//
// 纪律：
// - 正常路径不只看 HTTP 201，还要核对阶段顺序、任务状态、model_runs 真实 token、
//   eval_results 的 case-generate PASS、产物 sha256 与验收表内容；
// - 反例覆盖：空需求、未知供应商、需求缺字段、跨用户、无密钥；
//   其中"无密钥"用清空 key 的临时后端实例验证，不接受降级成假通过。

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../..');
const dist = join(serverRoot, 'dist');
const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3001';

const { freePort, waitForServer } = await import(join(here, 'lib/child-server.mjs'));

const envText = await readFile(join(serverRoot, '.env'), 'utf8');
for (const line of envText.split('\n')) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match && !line.trim().startsWith('#')) process.env[match[1]] = match[2];
}

const { eq } = await import(join(serverRoot, 'node_modules/drizzle-orm/index.js'));
const { db, pool } = await import(join(dist, 'db/client.js'));
const { users, taskSteps, modelRuns, artifacts, evalResults, testCases } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask, getTask } = await import(join(dist, 'modules/tasks/service.js'));
const { nextActionFor } = await import(join(dist, 'modules/agent/service.js'));

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const PROMPT = '5V Type-C 输入的锂电池充电板，充电电流 800mA，带充电指示与呼吸灯';
const EXPECTED_STAGES = ['intake', 'spec_extract', 'spec_check', 'generate_sch', 'report'];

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
const owner = await register({ email: `smoke-agent-${stamp}@example.com`, password: 'smoke-pass-123' });
const other = await register({ email: `smoke-agent-other-${stamp}@example.com`, password: 'smoke-pass-123' });
const userId = owner.user.userId;
const token = owner.token;

try {
  // 1) 阶段定义由服务端给出，前后端不各写一份
  const stageDef = await http('GET', '/api/tasks/agent/stages', token);
  const stageNodes = (stageDef.body?.data?.items ?? []).map((item) => item.node);
  check('阶段定义接口返回 5 个固定阶段', stageDef.status === 200 && JSON.stringify(stageNodes) === JSON.stringify(EXPECTED_STAGES), stageNodes);

  // 1b) 失败归因是纯函数：每个错误码都要给出非空、可执行的 nextAction（不靠前端编文案）
  const actionCases = [
    ['INVALID_BODY', 'FILL_PROMPT'],
    ['PROVIDER_NOT_CONFIGURED', 'CONFIGURE_PROVIDER'],
    ['PROVIDER_UNKNOWN', 'PICK_PROVIDER'],
    ['PROVIDER_ERROR', 'RETRY_PROVIDER'],
    ['SPEC_INCOMPLETE', 'FILL_SPEC_FIELDS'],
    ['SPEC_UNPARSEABLE', 'REWRITE_PROMPT'],
    ['EDA_CLIENT_NOT_LOGGED_IN', 'LOGIN_EDA'],
    ['GENERATE_BAD_RESPONSE', 'RETRY_GENERATE'],
    ['TASK_NOT_FOUND', 'OPEN_TASK'],
    ['SOMETHING_ELSE', 'INSPECT_STAGE'],
  ];
  const badAction = actionCases.find(([code, expected]) => {
    const action = nextActionFor(code);
    return action.action !== expected || typeof action.hint !== 'string' || action.hint.trim().length === 0;
  });
  check('每类错误码都映射到非空 nextAction', badAction === undefined, badAction);
  const specAction = nextActionFor('SPEC_INCOMPLETE', [{ field: 'chargeCurrentMa', reason: '缺少充电电流' }]);
  check(
    '缺字段的 nextAction 带出缺失字段名',
    JSON.stringify(specAction.fields) === JSON.stringify(['chargeCurrentMa']),
    specAction,
  );

  // 2) 正常路径：真实模型 + 真机生成
  const task = await createTask({ userId, title: `Agent 冒烟-${stamp}` });
  const run = await http('POST', `/api/tasks/${task.id}/agent`, token, { prompt: PROMPT });
  const data = run.body?.data;
  check('Agent 返回 201', run.status === 201, run.body?.error ?? data);
  check('阶段顺序与定义一致', JSON.stringify((data?.stages ?? []).map((item) => item.node)) === JSON.stringify(EXPECTED_STAGES), data?.stages);
  check('五个阶段全部成功', (data?.stages ?? []).every((item) => item.status === 'succeeded'), data?.stages);
  check('真实模型被调用并记录供应商', data?.provider === 'qwen' && data?.model === 'qwen-plus', `${data?.provider}/${data?.model}`);
  check('Agent 判定为通过', data?.passed === true, data?.passed);
  check('器件与网络数量符合生成脚本结果', data?.summary?.components === 16 && data?.summary?.netCount === 14, {
    components: data?.summary?.components,
    netCount: data?.summary?.netCount,
  });
  check('ERC 与网表检查均为通过', data?.summary?.erc?.ok === true && data?.summary?.netcheck?.ok === true, {
    erc: data?.summary?.erc?.ok,
    netcheck: data?.summary?.netcheck?.ok,
  });
  check('返回工程落盘路径', typeof data?.summary?.project?.path === 'string' && data.summary.project.path.endsWith('.eprj3'), data?.summary?.project?.path);

  const taskRow = await getTask(userId, task.id);
  check('任务状态机推进到 succeeded', taskRow.status === 'succeeded', taskRow.status);

  const stepRows = await db.select().from(taskSteps).where(eq(taskSteps.taskId, task.id));
  const agentNodes = stepRows.map((row) => row.node);
  check('证据链里留有全部五个阶段', EXPECTED_STAGES.every((node) => agentNodes.includes(node)), agentNodes);
  check('阶段记录都有输出摘要', stepRows.filter((row) => EXPECTED_STAGES.includes(row.node)).every((row) => typeof row.outputDigest === 'string' && row.outputDigest.length === 64), stepRows.map((row) => ({ node: row.node, out: row.outputDigest?.slice(0, 8) })));

  const runs = await db.select().from(modelRuns).where(eq(modelRuns.taskId, task.id));
  check('真实模型调用写入 model_runs', runs.length === 1 && runs[0].provider === 'qwen', runs.map((row) => row.provider));
  check('model_runs 有真实 token 与耗时', (runs[0]?.promptTokens ?? 0) > 0 && (runs[0]?.latencyMs ?? 0) > 0, runs[0]);

  const evalRows = await db.select().from(evalResults).where(eq(evalResults.taskId, task.id));
  const cases = await db.select().from(testCases);
  const passRow = evalRows.find((row) => row.passed === true);
  check('写入 case-generate PASS 的评测记录', Boolean(passRow) && cases.find((c) => c.id === passRow.caseId)?.slug === 'case-generate', evalRows.map((row) => ({ provider: row.provider, passed: row.passed })));

  const arts = await db.select().from(artifacts).where(eq(artifacts.taskId, task.id));
  const kinds = arts.map((row) => row.kind);
  check('产物包含网表 / BOM / Gerber / 验收表', ['export_netlist', 'export_bom', 'export_gerber', 'acceptance_report'].every((kind) => kinds.includes(kind)), kinds);
  check('产物 sha256 均为 64 位', arts.every((row) => /^[0-9a-f]{64}$/.test(row.sha256)), arts.map((row) => row.sha256.slice(0, 8)));
  check('验收表含该模型的 PASS 行', String(data?.acceptance?.markdown ?? '').includes('| case-generate | qwen | qwen-plus | PASS |'), String(data?.acceptance?.markdown ?? '').slice(0, 200));
  check('验收表如实标注 Gerber 已导出、布局人工', String(data?.acceptance?.markdown ?? '').includes('Gerber 已导出（布局人工）'), null);

  // 3) 反例：空需求 → 400，且 intake 阶段如实失败
  const blankTask = await createTask({ userId, title: `Agent 空需求-${stamp}` });
  const blank = await http('POST', `/api/tasks/${blankTask.id}/agent`, token, { prompt: '   ' });
  check('空需求返回 400 INVALID_BODY', blank.status === 400 && blank.body?.error?.code === 'INVALID_BODY', blank.body?.error);
  check('空需求在 intake 阶段失败', (blank.body?.error?.details?.stages ?? []).some((stage) => stage.node === 'intake' && stage.status === 'failed'), blank.body?.error?.details?.stages);
  check('空需求给出 nextAction=FILL_PROMPT', blank.body?.error?.details?.nextAction?.action === 'FILL_PROMPT', blank.body?.error?.details?.nextAction);
  const blankTaskRow = await getTask(userId, blankTask.id);
  check('空需求任务被置为 failed', blankTaskRow.status === 'failed', blankTaskRow.status);

  // 4) 反例：未知供应商 → 400，且不产生模型调用
  const badProviderTask = await createTask({ userId, title: `Agent 未知供应商-${stamp}` });
  const badProvider = await http('POST', `/api/tasks/${badProviderTask.id}/agent`, token, { prompt: PROMPT, provider: 'not-a-provider' });
  check('未知供应商返回 400 PROVIDER_UNKNOWN', badProvider.status === 400 && badProvider.body?.error?.code === 'PROVIDER_UNKNOWN', badProvider.body?.error);
  check('未知供应商给出 nextAction=PICK_PROVIDER', badProvider.body?.error?.details?.nextAction?.action === 'PICK_PROVIDER', badProvider.body?.error?.details?.nextAction);
  const badProviderRuns = await db.select().from(modelRuns).where(eq(modelRuns.taskId, badProviderTask.id));
  check('未知供应商不产生 model_runs', badProviderRuns.length === 0, badProviderRuns.length);

  // 5) 反例：需求缺字段 → 400，且不生成任何产物（绝不猜参数）
  const missingTask = await createTask({ userId, title: `Agent 缺字段-${stamp}` });
  const missing = await http('POST', `/api/tasks/${missingTask.id}/agent`, token, { prompt: '做个充电板，带灯' });
  const missingCode = missing.body?.error?.code;
  check('需求缺字段返回 400', missing.status === 400 && ['SPEC_INCOMPLETE', 'SPEC_UNPARSEABLE'].includes(missingCode), missing.body?.error);
  const missingStages = missing.body?.error?.details?.stages ?? [];
  check('缺字段停在抽取或校验阶段', missingStages.some((stage) => ['spec_extract', 'spec_check'].includes(stage.node) && stage.status === 'failed'), missingStages);
  const missingAction = missing.body?.error?.details?.nextAction;
  check(
    '缺字段给出可执行 nextAction',
    ['FILL_SPEC_FIELDS', 'REWRITE_PROMPT'].includes(missingAction?.action) && String(missingAction?.hint ?? '').length > 0,
    missingAction,
  );
  check(
    'SPEC_INCOMPLETE 时 nextAction 列出缺失字段',
    missingCode !== 'SPEC_INCOMPLETE' || (Array.isArray(missingAction?.fields) && missingAction.fields.length > 0),
    { code: missingCode, nextAction: missingAction },
  );
  check('缺字段不会进入原理图生成', !missingStages.some((stage) => stage.node === 'generate_sch'), missingStages);
  const missingArts = await db.select().from(artifacts).where(eq(artifacts.taskId, missingTask.id));
  check('缺字段没有产生任何产物', missingArts.length === 0, missingArts.map((row) => row.kind));

  // 6) 反例：跨用户 404；不存在的任务 404
  const cross = await http('POST', `/api/tasks/${task.id}/agent`, other.token, { prompt: PROMPT });
  check('跨用户运行 Agent 返回 404', cross.status === 404, cross.body?.error);
  check('跨用户失败给出 nextAction=OPEN_TASK', cross.body?.error?.details?.nextAction?.action === 'OPEN_TASK', cross.body?.error?.details?.nextAction);
  const ghost = await http('POST', `/api/tasks/${randomUUID()}/agent`, token, { prompt: PROMPT });
  check('不存在的任务返回 404', ghost.status === 404 && ghost.body?.error?.code === 'TASK_NOT_FOUND', ghost.body?.error);

  // 7) 反例：没有密钥 → 409，且不写任何 model_runs / 产物（清空 key 的临时实例，动态端口）
  const noKeyPort = await freePort();
  const noKeyChild = spawn(process.execPath, ['dist/index.js'], {
    cwd: serverRoot,
    env: { ...process.env, PORT: String(noKeyPort), NODE_ENV: 'test', QWEN_API_KEY: '', OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '', MOONSHOT_API_KEY: '', ZHIPU_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let noKeyLog = '';
  noKeyChild.stdout.on('data', (chunk) => { noKeyLog += String(chunk); });
  noKeyChild.stderr.on('data', (chunk) => { noKeyLog += String(chunk); });
  try {
    await waitForServer(noKeyPort, () => noKeyLog);
    const noKeyTask = await createTask({ userId, title: `Agent 无密钥-${stamp}` });
    const noKeyRes = await fetch(`http://127.0.0.1:${noKeyPort}/api/tasks/${noKeyTask.id}/agent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: PROMPT }),
    });
    const noKeyViaChild = { status: noKeyRes.status, body: await noKeyRes.json().catch(() => null) };
    check('无密钥时 Agent 返回 409 PROVIDER_NOT_CONFIGURED', noKeyViaChild.status === 409 && noKeyViaChild.body?.error?.code === 'PROVIDER_NOT_CONFIGURED', noKeyViaChild.body?.error);
    check('无密钥在 intake 阶段失败', (noKeyViaChild.body?.error?.details?.stages ?? []).some((stage) => stage.node === 'intake' && stage.status === 'failed'), noKeyViaChild.body?.error?.details?.stages);
    check(
      '无密钥给出 nextAction=CONFIGURE_PROVIDER',
      noKeyViaChild.body?.error?.details?.nextAction?.action === 'CONFIGURE_PROVIDER',
      noKeyViaChild.body?.error?.details?.nextAction,
    );
    const noKeyRuns = await db.select().from(modelRuns).where(eq(modelRuns.taskId, noKeyTask.id));
    check('无密钥不产生 model_runs', noKeyRuns.length === 0, noKeyRuns.length);
    const noKeyArts = await db.select().from(artifacts).where(eq(artifacts.taskId, noKeyTask.id));
    check('无密钥不产生产物', noKeyArts.length === 0, noKeyArts.length);
  } finally {
    noKeyChild.kill('SIGTERM');
  }

  console.log(JSON.stringify({ ok: true, passed: results.length, stages: data?.stages, results }, null, 2));
  console.log('[smoke] P6 Agent 主流程 OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, other.user.userId));
  await pool.end();
}
