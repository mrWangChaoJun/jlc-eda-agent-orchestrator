// P5 真实供应商矩阵冒烟：用真实厂商密钥跑一遍 /api/eval/matrix，证明「厂商标签」只有真实调用成功才成立。
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p5-provider-real.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；嘉立创EDA 客户端已登录；server/.env 里至少配一家真实密钥。
//
// 纪律：
// - 没有配置任何真实密钥时，本脚本**不会**降级成"通过"，而是直接失败并说明缺什么；
// - 另起一个"配置了 key 但端点不可达"的假供应商作为反例，它必须 failed，不得 skipped、不得 PASS，
//   也不得写入任何 PASS 的 eval_results —— 这是防止"贴厂商标签的假通过"的关键断言。

import { spawn } from 'node:child_process';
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
const { users, modelRuns, artifacts, evalResults, testCases } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { providerStatuses } = await import(join(dist, 'modules/providers/openai.js'));

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const SPEC = {
  name: '锂电池 Type-C 充电 + 555 呼吸灯',
  inputVoltage: 5,
  batteryNominalVoltage: 3.7,
  chargeCurrentMa: 800,
  chargeIndicator: true,
  breathIndicator: true,
};

const PORT = '3003';
const BASE = `http://127.0.0.1:${PORT}`;

// 1) 先判断本机到底有没有真实密钥；没有就诚实地失败，而不是跳过成"通过"。
const statuses = providerStatuses();
const configured = statuses.filter((item) => item.configured);
check(
  '至少一家真实供应商已配置（否则本脚本无法产出真实记录）',
  configured.length >= 1,
  statuses.map((item) => ({ name: item.name, configured: item.configured, reason: item.reason })),
);

// 2) 另起一个后端实例：其余厂商的 key 一律清空；再把 deepseek 指到一个不可达端点当反例。
const child = spawn(process.execPath, ['dist/index.js'], {
  cwd: serverRoot,
  env: {
    ...process.env,
    PORT,
    NODE_ENV: 'test',
    OPENAI_API_KEY: '',
    MOONSHOT_API_KEY: '',
    ZHIPU_API_KEY: '',
    DEEPSEEK_API_KEY: 'configured-but-unreachable',
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:9/v1',
    DEEPSEEK_MODEL: 'dead-model',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let childLog = '';
child.stdout.on('data', (chunk) => { childLog += String(chunk); });
child.stderr.on('data', (chunk) => { childLog += String(chunk); });

const session = await register({ email: `smoke-real-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const token = session.token;
const task = await createTask({ userId, title: 'P5 真实供应商矩阵冒烟' });

try {
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) break;
    } catch {
      // 还没起来
    }
    if (Date.now() > deadline) throw new Error(`临时后端未在 30s 内就绪：${childLog.slice(-400)}`);
    await new Promise((done) => setTimeout(done, 300));
  }

  const providersRes = await (await fetch(`${BASE}/api/eval/providers`, {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  const items = providersRes.data?.items ?? [];
  const qwen = items.find((item) => item.name === 'qwen');
  const dead = items.find((item) => item.name === 'deepseek');
  check('真实供应商在接口里显示已配置', qwen?.configured === true, qwen);
  check('不可达端点也算"已配置"（否则测不到调用失败路径）', dead?.configured === true, dead);
  check('清空 key 的供应商仍如实标记未配置', items.filter((i) => !i.configured).length === 3, items);

  const res = await fetch(`${BASE}/api/eval/matrix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ spec: SPEC }),
  });
  const body = await res.json().catch(() => null);
  check('矩阵返回 201', res.status === 201, body?.error ?? body?.data?.entries);

  const entries = body?.data?.entries ?? [];
  const real = entries.find((item) => item.provider === 'qwen');
  const broken = entries.find((item) => item.provider === 'deepseek');

  // 3) 正常路径：真实厂商必须 passed，且抽取一致（specExtracted）后才允许贴标签。
  check('真实厂商矩阵判定为 passed', real?.status === 'passed', real);
  check('真实厂商确实调用过大模型（specExtracted）', real?.specExtracted === true, real);
  check('真实厂商记录模型时延', typeof real?.modelLatencyMs === 'number' && real.modelLatencyMs > 0, real);
  check('真实厂商矩阵生成任务已落库', typeof real?.taskId === 'string' && real.taskId.length > 0, real);

  const runs = await db.select().from(modelRuns).where(eq(modelRuns.taskId, real.taskId));
  check('真实调用写入 model_runs', runs.length === 1, runs.length);
  check('model_runs 供应商与模型可核对', runs[0]?.provider === 'qwen' && runs[0]?.model === qwen?.model, runs[0]);
  check(
    'model_runs 有真实 token 用量',
    typeof runs[0]?.promptTokens === 'number' && runs[0].promptTokens > 0 &&
      typeof runs[0]?.completionTokens === 'number' && runs[0].completionTokens > 0,
    runs[0],
  );
  check('model_runs 记录真实时延', typeof runs[0]?.latencyMs === 'number' && runs[0].latencyMs > 0, runs[0]?.latencyMs);

  const evalRows = await db.select().from(evalResults).where(eq(evalResults.taskId, real.taskId));
  const cases = await db.select().from(testCases);
  const passRow = evalRows.find((row) => row.passed === true && row.provider === 'qwen');
  check('真实厂商写入 PASS 的 eval_results', Boolean(passRow), evalRows.map((row) => ({ provider: row.provider, passed: row.passed })));
  check(
    'eval_results 对应用例是 case-generate',
    passRow ? cases.find((c) => c.id === passRow.caseId)?.slug === 'case-generate' : false,
    passRow?.caseId,
  );
  check(
    'eval_results 记录同一个模型的元件/网络数',
    typeof passRow?.details?.components === 'number' && passRow.details.components > 0,
    passRow?.details,
  );

  const arts = await db.select().from(artifacts).where(eq(artifacts.taskId, real.taskId));
  const netlist = arts.find((row) => row.kind === 'export_netlist');
  const bom = arts.find((row) => row.kind === 'export_bom');
  check('真实厂商任务产出网表与 BOM', Boolean(netlist) && Boolean(bom), arts.map((row) => row.kind));
  check('产物带 sha256 可核对', /^[0-9a-f]{64}$/.test(netlist?.sha256 ?? '') && /^[0-9a-f]{64}$/.test(bom?.sha256 ?? ''), {
    netlist: netlist?.sha256?.slice(0, 8),
    bom: bom?.sha256?.slice(0, 8),
  });

  const acceptanceRes = await fetch(`${BASE}/api/tasks/${real.taskId}/acceptance`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const acceptance = await acceptanceRes.json().catch(() => null);
  const expectRow = `| case-generate | qwen | ${qwen?.model} | PASS |`;
  check(
    '验收表出现该厂商的真实 PASS 行',
    acceptanceRes.status === 200 && String(acceptance?.data?.markdown ?? '').includes(expectRow),
    expectRow,
  );

  // 4) 反例：配置了 key 但端点不可达 → 必须 failed，不得 skipped，也不得贴 PASS。
  check('不可达端点判定为 failed（不是 skipped）', broken?.status === 'failed', broken);
  check('失败原因带出真实错误证据', /HTTP|fetch|ECONN|connect/i.test(String(broken?.reason ?? '')), broken?.reason);
  const brokenEval = await db.select().from(evalResults).where(eq(evalResults.taskId, broken.taskId));
  check('失败厂商没有任何 PASS 记录', brokenEval.every((row) => row.passed === false), brokenEval.length);
  const brokenRuns = await db.select().from(modelRuns).where(eq(modelRuns.taskId, broken.taskId));
  check('失败厂商不会留下伪造的 token 用量', brokenRuns.every((row) => row.provider !== 'deepseek' || row.promptTokens === null || row.promptTokens === 0), brokenRuns.length);
  const brokenArts = await db.select().from(artifacts).where(eq(artifacts.taskId, broken.taskId));
  check('失败厂商没有生成产物', brokenArts.length === 0, brokenArts.length);

  // 5) 其余未配置厂商必须如实 skipped 并写明原因。
  const skipped = entries.filter((item) => item.provider !== 'qwen' && item.provider !== 'deepseek');
  check('未配置厂商全部 skipped', skipped.length === 3 && skipped.every((item) => item.status === 'skipped'), skipped);
  check('skipped 都写明原因', skipped.every((item) => typeof item.reason === 'string' && item.reason.length > 0), skipped);

  console.log(JSON.stringify({
    ok: true,
    passed: results.length,
    providers: configured.map((item) => ({ name: item.name, model: item.model })),
    matrix: entries,
    modelRun: runs[0] ?? null,
    results,
  }, null, 2));
  console.log('[smoke] P5 真实供应商矩阵 OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
  child.kill('SIGTERM');
}
