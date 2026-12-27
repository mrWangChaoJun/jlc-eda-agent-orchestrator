// P5 模型接入冒烟：需求抽取的解析/校验逻辑 + 未配置密钥时必须 409（不许降级造假）
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p5-spec.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；服务已在 3001 运行。
// 说明：本脚本不联网。真实模型调用需要配置任一 *_API_KEY，未配置时只验证"如实拒绝"路径。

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
const { users, modelRuns } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { parseSpecPayload } = await import(join(dist, 'modules/providers/extract.js'));
const { providerStatuses } = await import(join(dist, 'modules/providers/openai.js'));
const { validateSpec } = await import(join(dist, 'modules/generate/spec.js'));

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const good = {
  name: '锂电池 Type-C 充电 + 555 呼吸灯',
  inputVoltage: 5,
  batteryNominalVoltage: 3.7,
  chargeCurrentMa: 800,
  chargeIndicator: true,
  breathIndicator: true,
};

// 1) 解析：纯 JSON / 代码围栏 / 前后寒暄，都要能取到对象
check('纯 JSON 可解析', JSON.stringify(parseSpecPayload(JSON.stringify(good))) === JSON.stringify(good), null);
check(
  '代码围栏可解析',
  parseSpecPayload('```json\n' + JSON.stringify(good) + '\n```').name === good.name,
  null,
);
check(
  '寒暄包裹可解析',
  parseSpecPayload('好的，结果如下：\n' + JSON.stringify(good) + '\n以上。').chargeCurrentMa === 800,
  null,
);

// 2) 解析反例：空内容、没有 JSON、JSON 未闭合、JSON 非法，都必须报错而不是返回 undefined
const mustThrow = (label, text) => {
  let code = null;
  try {
    parseSpecPayload(text);
  } catch (error) {
    code = error && error.code ? error.code : 'UNKNOWN';
  }
  check(label, code === 'SPEC_UNPARSEABLE', code);
};
mustThrow('空内容报错', '   ');
mustThrow('无 JSON 报错', '我不太确定你的需求');
mustThrow('未闭合报错', '{"name":"x"');
mustThrow('非法 JSON 报错', '{"name":,}');

// 3) 校验：解析结果必须过 validateSpec；缺字段时明确列出，不替模型补齐
const parsedGood = parseSpecPayload(JSON.stringify(good));
check('完整需求校验通过', validateSpec(parsedGood).ok === true, validateSpec(parsedGood).issues);
const partial = validateSpec(parseSpecPayload('{"name":"x","inputVoltage":5}'));
check('缺字段校验不通过', partial.ok === false && partial.issues.length >= 4, partial.issues);

// 4) 供应商清单：默认列 5 家，未配密钥时 configured=false 且给出原因（不伪造可用）
const statuses = providerStatuses();
check('供应商数量 >= 3', statuses.length >= 3, statuses.map((s) => s.name));
const unconfigured = statuses.filter((s) => !s.configured);
check('未配置的都写明原因', unconfigured.every((s) => s.reason.length > 0), unconfigured);

// 5) HTTP：未配置密钥时 /spec 必须 409，且不得写入任何"假"抽取结果
const session = await register({ email: `smoke-p5-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const token = session.token;
const task = await createTask({ userId, title: 'P5 模型接入冒烟' });

try {
  if (unconfigured.length === statuses.length) {
    const res = await fetch(`http://127.0.0.1:3001/api/tasks/${task.id}/spec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: '做一个 5V 输入的锂电池充电板，带呼吸灯' }),
    });
    const body = await res.json().catch(() => null);
    check('无密钥时 /spec 返回 409', res.status === 409 && body?.error?.code === 'PROVIDER_NOT_CONFIGURED', body?.error);
  } else {
    // 已配置真实密钥：这里只认两种"诚实"结局 —— 要么抽出可选通的 spec，
    // 要么模型漏字段时如实 400 并列出缺失项（绝不替模型补齐）。两种都必须留下 model_runs。
    const res = await fetch(`http://127.0.0.1:3001/api/tasks/${task.id}/spec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ prompt: '项目名：锂电池 Type-C 充电 + 555 呼吸灯；5V Type-C 输入，给 3.7V 锂电池充电，充电电流 800mA，带充电指示和呼吸灯' }),
    });
    const body = await res.json().catch(() => null);
    const okPath = res.status === 201 && (body?.data?.spec ? validateSpec(body.data.spec).ok === true : false);
    const missingPath = res.status === 400 &&
      body?.error?.code === 'SPEC_INCOMPLETE' &&
      Array.isArray(body?.error?.details?.issues) && body.error.details.issues.length > 0;
    check('已配置密钥时 /spec 要么返回 201 合法 spec，要么如实 400 列出缺失项', okPath || missingPath, body?.error ?? body?.data);
    const runs = await db.select().from(modelRuns).where(eq(modelRuns.taskId, task.id));
    check('真实模型调用留下 model_runs（不因抽取不完整而消失）', runs.length === 1 && runs[0].provider !== 'stub', runs.length);
    check('model_runs 记录真实 token 用量', (runs[0]?.promptTokens ?? 0) > 0, runs[0]);
  }

  console.log(JSON.stringify({ ok: true, passed: results.length, providers: statuses }, null, 2));
  console.log('[smoke] P5 模型接入 OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
