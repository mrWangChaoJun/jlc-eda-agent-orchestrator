// P4/P5 端到端冒烟：需求 → 原理图生成 → ERC → 网表/BOM → 网表检查 → 验收表
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p4-generate.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；嘉立创 EDA 客户端已登录（器件库检索依赖登录态）。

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
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { runGeneration } = await import(join(dist, 'modules/generate/service.js'));
const { buildAcceptanceReport } = await import(join(dist, 'modules/eval/service.js'));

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

const session = await register({ email: `smoke-p4-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const task = await createTask({ userId, title: 'P4 生成冒烟' });

try {
  const summary = await runGeneration(userId, task.id, spec);
  check('器件数 = 16', summary.components === 16, summary.components);
  check('网络数 = 14', summary.netCount === 14, summary.netCount);
  check('没有未映射引脚', summary.unmappedPins.length === 0, summary.unmappedPins);
  check('ERC 通过', summary.erc.ok === true, summary.erc.detail);
  check('网表检查通过', summary.netcheck?.ok === true, summary.netcheck?.detail);
  check('产出网表与 BOM', summary.artifacts.length >= 2, summary.artifacts.map((a) => a.kind));
  check('整体判定通过', summary.passed === true, summary.passed);

  const acceptance = await buildAcceptanceReport(userId, task.id);
  check('验收表含 PASS', acceptance.markdown.includes('PASS'), null);
  check('验收表含产物哈希', /`[0-9a-f]{8}`/.test(acceptance.markdown), null);

  console.log(
    JSON.stringify(
      {
        ok: true,
        passed: results.length,
        project: summary.project,
        components: summary.components,
        netCount: summary.netCount,
        ercErrorCount: summary.erc.detail.errorCount,
        netcheckErrorCount: summary.netcheck?.detail?.errorCount ?? null,
        durationMs: summary.durationMs,
        acceptanceArtifact: acceptance.artifact.relativePath,
      },
      null,
      2,
    ),
  );
  console.log('[smoke] P4 OK');
} finally {
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
