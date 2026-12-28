// P4/P5 端到端冒烟：需求 → 原理图生成 → ERC → 网表/BOM → 网表检查 → 验收表
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p4-generate.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；嘉立创 EDA 客户端已登录（器件库检索依赖登录态）。

import { readFile } from 'node:fs/promises';import { dirname, join, resolve } from 'node:path';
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
const { users, artifacts } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { runGeneration } = await import(join(dist, 'modules/generate/service.js'));
const { buildAcceptanceReport } = await import(join(dist, 'modules/eval/service.js'));
const { resolveArtifactFile } = await import(join(dist, 'modules/artifacts/service.js'));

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

  // 三件套（计划 P4「一句话到三件套」）：Gerber 必须真实导出，且是合法 ZIP
  const kinds = summary.artifacts.map((a) => a.kind);
  check('三件套齐全（网表 / BOM / Gerber）', ['export_netlist', 'export_bom', 'export_gerber'].every((kind) => kinds.includes(kind)), kinds);
  const gerberRow = summary.artifacts.find((a) => a.kind === 'export_gerber')?.row;
  const gerberFile = gerberRow ? await resolveArtifactFile(userId, task.id, gerberRow.id) : null;
  const gerberBytes = gerberFile ? await readFile(gerberFile.absolutePath) : null;
  check(
    'Gerber 是合法 ZIP 且非空',
    Boolean(gerberBytes) && gerberBytes.length > 4 && gerberBytes[0] === 0x50 && gerberBytes[1] === 0x4b,
    { size: gerberBytes?.length ?? null, magic: gerberBytes ? gerberBytes.subarray(0, 2).toString('ascii') : null },
  );
  check('Gerber 登记了 64 位 sha256', /^[0-9a-f]{64}$/.test(gerberRow?.sha256 ?? ''), gerberRow?.sha256?.slice(0, 8));

  const acceptance = await buildAcceptanceReport(userId, task.id);
  check('验收表含 PASS', acceptance.markdown.includes('PASS'), null);
  check('验收表含产物哈希', /`[0-9a-f]{8}`/.test(acceptance.markdown), null);
  check('验收表如实标注 Gerber 已导出、布局人工', acceptance.markdown.includes('Gerber 已导出（布局人工）'), null);
  check('验收表未谎称 PCB 已生成', !/\| 已生成 \|/.test(acceptance.markdown), null);

  // 反例（§6 要求每个任务至少一个）：越界/缺字段必须在调用 EDA 前被拒，且不产生任何产物
  const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3001';
  const badTask = await createTask({ userId, title: 'P4 反例-参数越界' });
  const badRes = await fetch(`${BASE}/api/tasks/${badTask.id}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ spec: { ...spec, chargeCurrentMa: 0 } }),
  });
  const badBody = await badRes.json().catch(() => null);
  check('充电电流 0 返回 400 SPEC_INCOMPLETE', badRes.status === 400 && badBody?.error?.code === 'SPEC_INCOMPLETE', badBody?.error);
  const badIssues = badBody?.error?.details?.issues ?? [];
  check('拒绝理由逐项列出（issue 含 field）', badIssues.length > 0 && badIssues.every((item) => typeof item.field === 'string'), badIssues);
  const badArts = await db.select().from(artifacts).where(eq(artifacts.taskId, badTask.id));
  check('反例没有产生任何产物', badArts.length === 0, badArts.map((row) => row.kind));

  // 反例二（计划 P4「缺输出电压必须中断并列出缺失项」）：整个字段缺失，而不是只传越界值
  const missingTask = await createTask({ userId, title: 'P4 反例-缺字段' });
  const { inputVoltage: _omitted, ...withoutInput } = spec;
  const missingRes = await fetch(`${BASE}/api/tasks/${missingTask.id}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ spec: withoutInput }),
  });
  const missingBody = await missingRes.json().catch(() => null);
  const missingIssues = missingBody?.error?.details?.issues ?? [];
  check('缺 inputVoltage 返回 400 SPEC_INCOMPLETE', missingRes.status === 400 && missingBody?.error?.code === 'SPEC_INCOMPLETE', missingBody?.error);
  check('缺失项明确指出 inputVoltage', missingIssues.some((item) => item.field === 'inputVoltage'), missingIssues);
  const missingArts = await db.select().from(artifacts).where(eq(artifacts.taskId, missingTask.id));
  check('缺字段反例同样零产物', missingArts.length === 0, missingArts.map((row) => row.kind));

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
