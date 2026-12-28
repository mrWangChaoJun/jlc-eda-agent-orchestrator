// P2 格式校验反例冒烟：真实 `format validate` 在"写坏的 .esch2"上必须如实失败。
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p2-format.mjs
//
// 前置：npm --prefix server run build；本地 Postgres 可用；3301 后端在跑（HTTP 段用）；
//       EDA 客户端已安装（`format validate` 是 CLI 子命令，不需要登录会话）。
//       至少存在一个 eprj3 原理图（`p4-generate.mjs` 会生成），或用 EDA_SMOKE_ESCH2 指定。
//
// 纪律：
// - 正常路径与反例都用同一份真实文件，不手搓"假文件"；
// - 反例只删中间一行（实测会触发 REF_DANGLING 3 error），不是把文件截断成无法解析；
// - 失败也必须是"报告里 ok=false"，而不是抛 500 或让脚本自己断言成通过。

import { readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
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
const { users, toolCalls, artifacts } = await import(join(dist, 'db/schema.js'));
const { register } = await import(join(dist, 'modules/auth/service.js'));
const { createTask } = await import(join(dist, 'modules/tasks/service.js'));
const { runCheckReport } = await import(join(dist, 'modules/checks/service.js'));

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

/** 在工程目录里找最新的 .esch2；找不到就如实失败，不伪造文件。 */
async function findSchematic(root) {
  let best = null;
  const walk = async (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.name.endsWith('.esch2')) {
        const info = await stat(full);
        if (!best || info.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: info.mtimeMs };
      }
    }
  };
  await walk(root, 0);
  return best?.path ?? null;
}

const source = process.env.EDA_SMOKE_ESCH2 ?? (await findSchematic(join(homedir(), 'Documents/LCEDA-Pro/projects')));
check('找到可用于校验的 .esch2', typeof source === 'string' && source.length > 0, source);
const sourceText = await readFile(source, 'utf8');
const sourceLines = sourceText.split('\n');
check('源文件是多行 DOCHEAD 记录流', sourceLines.length > 100, sourceLines.length);

const session = await register({ email: `smoke-format-${Date.now()}@example.com`, password: 'smoke-pass-123' });
const userId = session.user.userId;
const token = session.token;
const task = await createTask({ userId, title: 'P2 格式校验反例' });

const goodCopy = join(tmpdir(), `p2-format-good-${Date.now()}.esch2`);
const badCopy = join(tmpdir(), `p2-format-bad-${Date.now()}.esch2`);

try {
  // 1) 正常路径：真实文件应 ok=true，并登记 check_report 产物与工具留痕
  await writeFile(goodCopy, sourceText);
  const goodRun = await runCheckReport(userId, { taskId: task.id, kinds: ['format'], sourceFile: goodCopy });
  const goodSection = goodRun.report.sections[0];
  check('有效文件 format.ok=true', goodSection?.ok === true, goodSection?.detail);
  check('有效文件没有 error 级违例', goodRun.report.summary.errorCount === 0, goodRun.report.summary);
  check('报告落盘并登记为 check_report', goodRun.artifact.operation === 'check_report' && /^[0-9a-f]{64}$/.test(goodRun.artifact.sha256), goodRun.artifact.sha256.slice(0, 8));

  const goodCalls = await db.select().from(toolCalls).where(eq(toolCalls.taskId, task.id));
  check('成功校验留下 check_format 工具记录', goodCalls.some((row) => row.tool === 'check_format' && row.ok === true), goodCalls.map((row) => row.tool));

  // 2) 反例：删掉中间一行 → 必须如实 ok=false 且 problems 非空（不是抛 500）
  await writeFile(badCopy, [...sourceLines.slice(0, 199), ...sourceLines.slice(200)].join('\n'));
  const badRun = await runCheckReport(userId, { taskId: task.id, kinds: ['format'], sourceFile: badCopy });
  const badSection = badRun.report.sections[0];
  check('写坏的文件 format.ok=false', badSection?.ok === false, badSection?.ok);
  check('写坏的文件 detail.errorCount > 0', Number(badSection?.detail?.errorCount ?? 0) > 0, badSection?.detail);
  check('写坏的文件有 error 级违例明细', (badSection?.violations ?? []).some((item) => item.severity === 'error'), (badSection?.violations ?? []).slice(0, 3));
  check('坏文件报告 summary.ok=false', badRun.report.summary.ok === false, badRun.report.summary);

  const allArtifacts = await db.select().from(artifacts).where(eq(artifacts.taskId, task.id));
  const reportRows = allArtifacts.filter((row) => row.kind === 'check_report');
  check('两次校验各登记一份 check_report（内容不同）', reportRows.length === 2 && reportRows[0].sha256 !== reportRows[1].sha256, reportRows.map((row) => row.sha256.slice(0, 8)));

  // 3) 反例：文件不存在必须 400，而不是静默当通过
  let missingCode = null;
  try {
    await runCheckReport(userId, { taskId: task.id, kinds: ['format'], sourceFile: join(tmpdir(), 'definitely-not-here.esch2') });
  } catch (error) {
    missingCode = error?.code ?? null;
  }
  check('不存在的源文件返回 SOURCE_FILE_NOT_FOUND', missingCode === 'SOURCE_FILE_NOT_FOUND', missingCode);

  // 4) 反例：不传 sourceFile 时 format 记 skipped，而不是"通过"
  const skippedRun = await runCheckReport(userId, { taskId: task.id, kinds: ['format'] });
  check('缺 sourceFile 时 format 被跳过', skippedRun.report.summary.skipped.includes('format') && skippedRun.report.sections.length === 0, skippedRun.report.summary);

  // 5) HTTP 端到端：接口层同样要如实把坏文件判成 failed 报告
  const viaHttp = await fetch(`${BASE}/api/tasks/${task.id}/checks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ kinds: ['format'], sourceFile: badCopy }),
  });
  const httpBody = await viaHttp.json().catch(() => null);
  const httpSection = httpBody?.data?.report?.sections?.[0];
  check('HTTP 校验返回 201 且 format.ok=false', viaHttp.status === 201 && httpSection?.ok === false, httpBody?.error ?? httpSection?.ok);

  console.log(JSON.stringify({ ok: true, passed: results.length, source, results }, null, 2));
  console.log('[smoke] P2 格式校验反例 OK');
} finally {
  await rm(goodCopy, { force: true });
  await rm(badCopy, { force: true });
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
