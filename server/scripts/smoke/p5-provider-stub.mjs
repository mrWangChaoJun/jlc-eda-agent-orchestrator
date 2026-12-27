// P5 供应商链路冒烟（本地桩）：验证「真实 HTTP 调用 OpenAI 兼容端点 → 解析 → 校验 → 写 model_runs」整条链路。
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p5-provider-stub.mjs
//
// 重要说明（避免误读）：
// - 本脚本启动的是**本地桩**（127.0.0.1 上的假 /chat/completions），用于验证代码路径，
//   不代表任何真实厂商的调用结果；真实厂商记录必须配置 *_API_KEY 后由 /api/eval/matrix 产出。
// - 会在 3002 端口临时拉起一个后端实例（连同一个库），跑完自动清理用户与子进程。
//
// 前置：npm --prefix server run build；本地 Postgres 可用。

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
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
const { users, modelRuns, artifacts } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { validateSpec } = await import(join(dist, 'modules/generate/spec.js'));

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

// 1) 本地桩：返回一个合法的 chat.completion 响应（内容故意包 ```json 围栏，同时验证解析）
let requestCount = 0;
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    requestCount += 1;
    const payload = {
      model: 'stub-model-1',
      choices: [{ message: { content: '```json\n' + JSON.stringify(SPEC) + '\n```' } }],
      usage: { prompt_tokens: 123, completion_tokens: 45 },
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
});
await new Promise((done) => stub.listen(0, '127.0.0.1', done));
const stubPort = stub.address().port;

// 2) 在 3002 拉起第二个后端实例，把 openai 供应商指向本地桩
const child = spawn(process.execPath, ['dist/index.js'], {
  cwd: serverRoot,
  env: {
    ...process.env,
    PORT: '3002',
    OPENAI_BASE_URL: `http://127.0.0.1:${stubPort}/v1`,
    OPENAI_API_KEY: 'stub-key-not-a-real-secret',
    OPENAI_MODEL: 'stub-model-1',
    // 本脚本只验证桩链路：其他厂商的 key 一律清空，避免本机真实密钥把"其余 skipped"断言变成偶发失败。
    DEEPSEEK_API_KEY: '',
    MOONSHOT_API_KEY: '',
    ZHIPU_API_KEY: '',
    QWEN_API_KEY: '',
    NODE_ENV: 'test',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let childLog = '';
child.stdout.on('data', (chunk) => { childLog += String(chunk); });
child.stderr.on('data', (chunk) => { childLog += String(chunk); });

const session = await register({ email: `smoke-stub-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const token = session.token;
const task = await createTask({ userId, title: 'P5 供应商链路（本地桩）' });

try {
  const deadline = Date.now() + 30000;
  while (true) {
    try {
      const res = await fetch('http://127.0.0.1:3002/api/health');
      if (res.ok) break;
    } catch {
      // 还没起来
    }
    if (Date.now() > deadline) throw new Error(`临时后端未在 30s 内就绪：${childLog.slice(-400)}`);
    await new Promise((done) => setTimeout(done, 300));
  }

  const providers = await (await fetch('http://127.0.0.1:3002/api/eval/providers', {
    headers: { Authorization: `Bearer ${token}` },
  })).json();
  const openai = (providers.data?.items ?? []).find((item) => item.name === 'openai');
  check('桩配置下 openai 供应商显示已配置', openai?.configured === true, openai);
  check('未配置的供应商仍如实标记', (providers.data?.items ?? []).some((item) => !item.configured), providers.data?.items);

  const res = await fetch(`http://127.0.0.1:3002/api/tasks/${task.id}/spec`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ prompt: '5V Type-C 输入，给 3.7V 锂电池充电，800mA，带充电指示和呼吸灯' }),
  });
  const body = await res.json().catch(() => null);
  check('/spec 返回 201', res.status === 201, body?.error ?? body?.data);
  check('抽取结果通过 validateSpec', body?.data?.spec ? validateSpec(body.data.spec).ok === true : false, body?.data?.spec);
  check('返回值来自桩模型', body?.data?.model === 'stub-model-1', body?.data?.model);
  check('桩确实被调用一次', requestCount === 1, requestCount);

  const rows = await db.select().from(modelRuns).where(eq(modelRuns.taskId, task.id));
  check('写入了 model_runs 留痕', rows.length === 1, rows.length);
  check('留痕含 token 用量', rows[0]?.promptTokens === 123 && rows[0]?.completionTokens === 45, rows[0]);
  check('留痕供应商与模型正确', rows[0]?.provider === 'openai' && rows[0]?.model === 'stub-model-1', rows[0]);

  // 矩阵反例：桩返回 800mA，而矩阵需求是 900mA，必须在生成前失败，不能贴标签跑通。
  const mismatchRes = await fetch('http://127.0.0.1:3002/api/eval/matrix', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ spec: { ...SPEC, chargeCurrentMa: 900 } }),
  });
  const mismatchBody = await mismatchRes.json().catch(() => null);
  const mismatch = mismatchBody?.data?.entries?.find((item) => item.provider === 'openai');
  check('矩阵需求不一致时真实失败', mismatchRes.status === 201 && mismatch?.status === 'failed', mismatchBody?.data);
  check('需求不一致不会进入 EDA 生成', typeof mismatch?.reason === 'string' && mismatch.reason.includes('不一致'), mismatch);
  const mismatchArtifacts = await db.select().from(artifacts).where(eq(artifacts.taskId, mismatch.taskId));
  check('失败矩阵没有生成产物', mismatchArtifacts.length === 0, mismatchArtifacts);

  // 正常路径：模型真实被调用且抽取一致后，才执行同一 spec 的真机生成。
  const matrixRes = await fetch('http://127.0.0.1:3002/api/eval/matrix', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ spec: SPEC }),
  });
  const matrixBody = await matrixRes.json().catch(() => null);
  const matrixEntry = matrixBody?.data?.entries?.find((item) => item.provider === 'openai');
  check('矩阵正常路径返回 201', matrixRes.status === 201, matrixBody?.data);
  check('真实模型调用后矩阵才通过', matrixEntry?.status === 'passed' && matrixEntry?.specExtracted === true, matrixEntry);
  check('矩阵记录模型耗时', typeof matrixEntry?.modelLatencyMs === 'number', matrixEntry);
  check('桩共收到三次真实 HTTP 调用', requestCount === 3, requestCount);
  check('其余未配置供应商仍 skipped', matrixBody?.data?.entries?.filter((item) => item.provider !== 'openai').every((item) => item.status === 'skipped'), matrixBody?.data?.entries);
  const matrixRuns = await db.select().from(modelRuns).where(eq(modelRuns.taskId, matrixEntry.taskId));
  check('矩阵任务独立留痕 model_runs', matrixRuns.length === 1 && matrixRuns[0].provider === 'openai', matrixRuns);
  const acceptanceRes = await fetch(`http://127.0.0.1:3002/api/tasks/${matrixEntry.taskId}/acceptance`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const acceptance = await acceptanceRes.json().catch(() => null);
  check('矩阵任务验收表包含真实供应商记录', acceptanceRes.status === 200 && acceptance?.data?.markdown.includes('| case-generate | openai | stub-model-1 | PASS |'), acceptance?.data?.markdown);

  console.log(JSON.stringify({ ok: true, passed: results.length, results }, null, 2));
  console.log('[smoke] P5 供应商链路（本地桩）OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
  child.kill('SIGTERM');
  await new Promise((done) => stub.close(done));
}
