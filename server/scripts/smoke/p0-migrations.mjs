// P0/P1 迁移基线冒烟：在**临时 schema** 上逐份执行迁移 SQL，核对表、唯一索引、枚举与外键真的生效。
//
// 用法（仓库根目录）：
//   node server/scripts/smoke/p0-migrations.mjs
//
// 前置：本地 Postgres 可用（用 server/.env 里的 DATABASE_URL）。
//
// 为什么用临时 schema 而不是临时库：实测该账号没有 CREATEDB 权限（42501），
// 而 drizzle 的 `__drizzle_migrations` 台账是库级全局的，直接换 schema 跑 migrate 会被误判"已应用"。
// 因此这里做两件事：① `drizzle-kit migrate` 对真库执行并返回 0（幂等）；② 把每份迁移 SQL 原样在
// 临时 schema 里跑一遍，用元数据与真实插入证明文件完整可用。跑完 DROP SCHEMA，不碰业务数据。

import { readFile, readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const serverRoot = resolve(here, '../..');

const envText = await readFile(join(serverRoot, '.env'), 'utf8');
for (const line of envText.split('\n')) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match && !line.trim().startsWith('#')) process.env[match[1]] = match[2];
}

const pgModule = await import(join(serverRoot, 'node_modules/pg/lib/index.js'));
// pg 是 CJS：默认导出上才有 Client，具名导入在部分版本为 undefined。
const Client = pgModule.default?.Client ?? pgModule.Client;

const results = [];
const check = (label, condition, detail) => {
  results.push({ label, pass: Boolean(condition), detail });
  if (!condition) throw new Error(`FAIL: ${label} :: ${JSON.stringify(detail)}`);
};

const baseUrl = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/jlc_agent';
const schema = `migtest_${Date.now()}`;

try {
  // ① 迁移器本身对真库可执行（幂等：已应用时会返回 0）
  const migrate = spawn(join(serverRoot, 'node_modules/.bin/drizzle-kit'), ['migrate'], {
    cwd: serverRoot,
    env: { ...process.env, DATABASE_URL: baseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  migrate.stdout.on('data', (chunk) => { log += String(chunk); });
  migrate.stderr.on('data', (chunk) => { log += String(chunk); });
  const exitCode = await new Promise((done) => migrate.on('exit', (code) => done(code ?? 1)));
  check('drizzle-kit migrate 对真库退出码 0', exitCode === 0, { exitCode, log: log.slice(-200) });

  // ② 迁移 SQL 在空 schema 上逐份执行
  const files = (await readdir(join(serverRoot, 'drizzle'))).filter((name) => name.endsWith('.sql')).sort();
  check('迁移目录至少两份 SQL', files.length >= 2, files);

  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    for (const file of files) {
      const raw = await readFile(join(serverRoot, 'drizzle', file), 'utf8');
      // drizzle 生成的 SQL 把对象限定在 "public" 下；为了在临时 schema 里验证文件内容，
      // 只做一次机械重定向（把 "public". 换成临时 schema），不改任何 DDL 结构。
      const redirected = raw.replaceAll('--> statement-breakpoint', '').replaceAll('"public".', `"${schema}".`);
      check(`迁移 ${file} 不含未重定向的 public 限定`, !redirected.includes('"public".'), file);
      await client.query(redirected);
    }
    check('两份迁移 SQL 在空 schema 上执行成功', true, files);

    const { rows: tableRows } = await client.query(
      `select table_name from information_schema.tables where table_schema = $1 order by table_name`,
      [schema],
    );
    const tables = tableRows.map((row) => row.table_name);
    const expected = [
      'artifacts',
      'design_constraints',
      'eval_results',
      'model_runs',
      'task_steps',
      'tasks',
      'test_cases',
      'tool_calls',
      'users',
    ];
    check('8 张业务表 + users 全部建出', expected.every((name) => tables.includes(name)), tables);

    const { rows: indexes } = await client.query(
      `select indexname, indexdef from pg_indexes where schemaname = $1 and tablename = 'artifacts'`,
      [schema],
    );
    check(
      'artifacts 有 (task_id, sha256) 唯一索引',
      indexes.some((row) => /unique/i.test(row.indexdef) && /task_id/.test(row.indexdef) && /sha256/.test(row.indexdef)),
      indexes.map((row) => row.indexname),
    );

    const { rows: enums } = await client.query(
      `select e.enumlabel from pg_type t
         join pg_enum e on e.enumtypid = t.oid
        where t.typname = 'task_status' and t.typnamespace = $1::regnamespace
        order by e.enumsortorder`,
      [`"${schema}"`],
    );
    const labels = enums.map((row) => row.enumlabel);
    check(
      'tasks.status 枚举含 5 个状态',
      ['pending', 'running', 'succeeded', 'failed', 'aborted'].every((value) => labels.includes(value)),
      labels,
    );

    const { rows: userRows } = await client.query(
      `insert into users (email, password_hash) values ($1, $2) returning id`,
      [`migtest-${Date.now()}@example.com`, 'x'],
    );
    const { rows: taskRows } = await client.query(
      `insert into tasks (user_id, title, status) values ($1, $2, 'pending') returning id`,
      [userRows[0].id, '迁移基线冒烟'],
    );
    check('空 schema 可直接插入 user + task', Boolean(userRows[0].id && taskRows[0].id), { taskId: taskRows[0].id });

    let fkCode = null;
    try {
      await client.query(`insert into task_steps (task_id, node, status) values ($1, $2, 'succeeded')`, [
        '00000000-0000-4000-8000-000000000000',
        'intake',
      ]);
    } catch (error) {
      fkCode = error?.code ?? null;
    }
    check('指向不存在任务的步骤被外键拒绝（23503）', fkCode === '23503', fkCode);

    console.log(JSON.stringify({ ok: true, passed: results.length, schema, files, results }, null, 2));
    console.log('[smoke] P0 迁移基线 OK');
  } finally {
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, passed: results.length, results }, null, 2));
  throw error;
}
