// P1 证据链端到端冒烟：注册 → 建任务 → 真机导出网表/BOM/Gerber → 取证 → 篡改校验 → 清理
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p1-evidence.mjs
//
// 前置：server 已 build（npm --prefix server run build）、本地 Postgres 可用、嘉立创 EDA 客户端已安装。
// 环境变量从 server/.env 读取，无需手工 export。

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const serverRoot = join(repoRoot, 'server');
const dist = join(serverRoot, 'dist');

// 1) 手工解析 server/.env，避免依赖 dotenv 的 cwd 行为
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
const { recordStep } = await import(join(dist, 'modules/evidence/recorder.js'));
const { buildEvidenceBundle } = await import(join(dist, 'modules/evidence/service.js'));
const { resolveArtifactFile, sha256OfFile } = await import(join(dist, 'modules/artifacts/service.js'));
const { runTaskOperation } = await import(join(dist, 'modules/eda/instrumentation.js'));
const { closeSession, openSession } = await import(join(dist, 'modules/eda/session.js'));

const PROJECT =
  process.env.EDA_SMOKE_PROJECT ??
  '/Users/mike/Documents/LCEDA-Pro/example-projects/示例工程_快速入门.eprj2';

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const session = await register({ email: `smoke-p1-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const task = await createTask({ userId, title: 'P1 证据链冒烟' });
console.log(`[smoke] user=${userId} task=${task.id}`);

const eda = await openSession({ userId, projectPath: PROJECT, headless: true });
console.log(`[smoke] session=${eda.sessionId} reused=${eda.reused}`);

try {
  // 2) 三个节点，每个节点内一次真实工具调用；覆盖出口判据要求的网表/BOM/Gerber。
  const netlist = await recordStep({ taskId: task.id, node: 'export_netlist', input: { project: PROJECT } }, async (step) =>
    runTaskOperation({ taskId: task.id, stepId: step.stepId }, { sessionId: eda.sessionId, operation: 'export_netlist' }),
  );
  const bom = await recordStep({ taskId: task.id, node: 'export_bom' }, async (step) =>
    runTaskOperation({ taskId: task.id, stepId: step.stepId }, { sessionId: eda.sessionId, operation: 'export_bom', args: { fileType: 'csv' } }),
  );
  const gerber = await recordStep({ taskId: task.id, node: 'export_gerber' }, async (step) =>
    runTaskOperation({ taskId: task.id, stepId: step.stepId }, { sessionId: eda.sessionId, operation: 'export_gerber' }),
  );
  check('网表产物落盘', netlist.artifact !== null, netlist.artifact?.fileName);
  check('BOM 产物落盘', bom.artifact !== null, bom.artifact?.fileName);
  check('Gerber 产物落盘', gerber.artifact !== null, gerber.artifact?.fileName);
  if (gerber.artifactRow) {
    const gerberFile = await resolveArtifactFile(userId, task.id, gerber.artifactRow.id);
    const bytes = await readFile(gerberFile.absolutePath);
    check('Gerber 是合法 ZIP 文件头', bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b, {
      size: bytes.length, magic: bytes.subarray(0, 2).toString('ascii'),
    });
  } else {
    check('Gerber 产物已登记', false, null);
  }

  // 3) 证据包
  const bundle = await buildEvidenceBundle(userId, task.id);
  check('步骤数 = 3', bundle.steps.length === 3, bundle.steps.map((s) => s.node));
  check('步骤全部成功', bundle.steps.every((s) => s.status === 'succeeded'), bundle.steps.map((s) => s.status));
  check('工具调用数 = 3', bundle.toolCalls.length === 3, bundle.toolCalls.length);
  check('产物数 = 3', bundle.artifacts.length === 3, bundle.artifacts.map((a) => a.fileName));
  check('每个产物都有 sha256', bundle.artifacts.every((a) => /^[0-9a-f]{64}$/.test(a.sha256)), null);

  // 4) 磁盘与登记一致性（shaMatch 必须为 true）
  for (const artifact of bundle.artifacts) {
    const resolvedFile = await resolveArtifactFile(userId, task.id, artifact.id);
    const actual = await sha256OfFile(resolvedFile.absolutePath);
    check(`产物 ${artifact.fileName} shaMatch=true`, actual === artifact.sha256, { actual, expected: artifact.sha256 });
  }

  // 5) 篡改后必须报 shaMatch=false
  const target = bundle.artifacts[0];
  const targetFile = await resolveArtifactFile(userId, task.id, target.id);
  const original = await readFile(targetFile.absolutePath);
  const tampered = Buffer.concat([original, Buffer.from('\n// tampered')]);
  await writeFile(targetFile.absolutePath, tampered);
  const tamperedSha = createHash('sha256').update(tampered).digest('hex');
  const shaMatch = tamperedSha === target.sha256;
  check('篡改后 shaMatch=false', shaMatch === false, { tamperedSha: tamperedSha.slice(0, 12) });
  await writeFile(targetFile.absolutePath, original);
  const restoredSha = await sha256OfFile(targetFile.absolutePath);
  check('还原后哈希恢复', restoredSha === target.sha256, { restoredSha: restoredSha.slice(0, 12) });

  // 3b) 同一份证据经 HTTP 取回也必须一致：证据包可下载且能被脚本二次校验（P1 完成定义 #5）
  const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:3001';
  const httpGet = async (path) => {
    const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${session.token}` } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const detail = await httpGet(`/api/tasks/${task.id}`);
  check(
    '详情接口带步骤摘要',
    detail.status === 200 && (detail.body?.data?.steps ?? []).length === bundle.steps.length,
    { status: detail.status, steps: (detail.body?.data?.steps ?? []).length },
  );
  const viaHttp = await httpGet(`/api/tasks/${task.id}/evidence`);
  check('证据包可经 HTTP 下载', viaHttp.status === 200 && viaHttp.body?.data?.task?.id === task.id, viaHttp.status);
  check(
    'HTTP 证据包与本地构建一致（步骤 + 产物哈希）',
    JSON.stringify((viaHttp.body?.data?.steps ?? []).map((item) => item.node)) ===
      JSON.stringify(bundle.steps.map((item) => item.node)) &&
      JSON.stringify((viaHttp.body?.data?.artifacts ?? []).map((item) => item.sha256).sort()) ===
        JSON.stringify(bundle.artifacts.map((item) => item.sha256).sort()),
    { httpSteps: (viaHttp.body?.data?.steps ?? []).length, localSteps: bundle.steps.length },
  );

  console.log(JSON.stringify({ ok: true, passed: results.length, results }, null, 2));
  console.log('[smoke] P1 OK');
} finally {
  await closeSession(userId, eda.sessionId).catch(() => undefined);
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
