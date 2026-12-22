import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { runAgent } from '../src/agent.js';
import { runCli } from '../src/cli.js';
import { createRun } from '../src/evidence.js';
import { buildMatrix } from '../src/matrix.js';
import { SUITE_HASH, TASKS, getTask } from '../src/tasks.js';
import { parseNetlist, verify } from '../src/verify.js';
import { createSimulation } from './helpers/simulation.js';

const ROOT = resolve(import.meta.dirname, '..');
let sim;
let tmp;

before(async () => {
  sim = await createSimulation();
  tmp = mkdtempSync(join(tmpdir(), 'jlc-tests-'));
});
after(async () => {
  await sim.stop();
  rmSync(tmp, { recursive: true, force: true });
});

async function runCase(caseId) {
  const task = getTask(caseId);
  const evidence = createRun({
    root: tmp, caseId, provider: 'simulated', model: 'sim-agent-v1', version: '1.0',
    commit: 'test-commit', suiteHash: SUITE_HASH, simulated: true,
  });
  const cliEnv = { ...sim.cliEnv, ownedSessions: new Set(), cwd: evidence.dir };
  const agentResult = await runAgent({
    task, model: sim.model, cliEnv, evidence,
    context: { runId: evidence.id, projectRoot: join(ROOT, 'fixtures', 'sample.eprj3') },
  });
  const verification = verify({ task, evidence, agentResult, trace: evidence.steps });
  const result = evidence.finalize({ ...agentResult, ...verification, pass: verification.pass && agentResult.done });
  return { result, evidence };
}

describe('赛事可运行测试案例（T01–T04，测试替身走生产代码路径）', () => {
  for (const task of TASKS) {
    it(`${task.id} · ${task.title}`, async () => {
      const { result, evidence } = await runCase(task.id);
      assert.equal(result.pass, true, `${task.id} 断言失败：${result.checks.filter((c) => !c.pass).map((c) => c.name).join(', ')}`);
      assert.equal(result.done, true);
      assert.equal(result.sessionsCleaned, true);
      assert.ok(evidence.steps.length >= 3);
      assert.ok(readFileSync(join(evidence.dir, 'manifest.json'), 'utf8').includes('sha256'));
    });
  }
});

describe('安全与确定性护栏', () => {
  it('拒绝禁用命令与非本轮会话关闭', async () => {
    for (const args of [['stop'], ['activate'], ['mode', 'switch'], ['session', 'abort', '--session', 'x'], ['session', 'close', '--session', 'foreign', '--destroy']]) {
      await assert.rejects(() => runCli({ ...sim.cliEnv, args }), /forbidden|only sessions/);
    }
  });

  it('拒绝未经 --help 发现的命令', async () => {
    await assert.rejects(() => runCli({ ...sim.cliEnv, args: ['rm', '-rf', '/'] }), /not discovered/);
  });

  it('拒绝路径穿越写入', async () => {
    const evidence = createRun({ root: tmp, caseId: 'SEC', provider: 'test', commit: 'c', suiteHash: SUITE_HASH });
    const cliEnv = { ...sim.cliEnv, ownedSessions: new Set(), cwd: evidence.dir };
    const model = {
      info: {},
      async chat() {
        return { content: JSON.stringify({ tool: 'write', args: { path: 'artifacts/../escape.txt', content: 'bad' } }) };
      },
    };
    const result = await runAgent({ task: getTask('T01'), model, cliEnv, evidence, context: { runId: evidence.id }, maxSteps: 3 });
    assert.equal(result.done, false);
    assert.match(result.failure, /write denied/);
  });
});

describe('矩阵与断言器', () => {
  it('仅统计同版本同样例的实测通过厂商，排除测试替身', () => {
    const matrix = buildMatrix({ evidenceRoot: tmp, commit: 'test-commit', outputDir: tmp });
    assert.deepEqual(matrix.passedProviders, []);
    assert.equal(matrix.simulatedRunsExcluded, TASKS.length);
    assert.ok(readFileSync(join(tmp, 'REPORT.md'), 'utf8').includes('#嘉立创EDA AI生态热身赛'));
  });

  it('网表解析统计器件与网络', () => {
    const parsed = parseNetlist('NET GND\nNET VCC\nCOMPONENT U1 NE555\nCOMPONENT R1 1K\n');
    assert.deepEqual(parsed.nets, ['GND', 'VCC']);
    assert.deepEqual(parsed.components, ['R1', 'U1']);
  });
});
