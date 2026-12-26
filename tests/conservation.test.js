import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clip, CONTEXT_BUDGET } from '../src/agent.js';
import { conservationCheck, provenanceBinding, parseDesign, REQUIRED_ARTIFACTS } from '../src/conservation.js';
import { verify } from '../src/verify.js';

function fakeEvidence(files) {
  return {
    artifactsDir: '/virtual/artifacts',
    listArtifacts: () => Object.keys(files).map((p) => ({ path: p, sha256: 'virtual', size: files[p].length })),
    readArtifact: (name) => files[name] || '',
  };
}

const agentResult = { done: true, sessionsCleaned: true, closedSessions: [], steps: 3 };

describe('NC-01 · 假产物 + 占位 CLI 不得再骗过门禁', () => {
  const files = {
    'netlist.txt': 'NET GND\nNET VCC\n',
    'bom.csv': 'Designator,Value\nR1,1K\n',
    'gerber.gbr': '%FSLAX46Y46*%\nG04 fake*\n',
  };
  const trace = [
    { index: 1, type: 'tool', tool: 'detect', args: {}, ok: true, output: '{"ok":true}' },
    { index: 2, type: 'tool', tool: 'help', args: { args: ['--help'] }, ok: true, output: 'Commands:' },
    // 占位 CLI：退出码 0，可满足旧 cli_envelope_ok，但没有产出任何 --out 文件
    { index: 3, type: 'tool', tool: 'cli', args: { args: ['doctor'] }, ok: true,
      output: JSON.stringify({ exitCode: 0, stdout: '{"ok":true}', stderr: '' }) },
  ];

  it('旧弱断言全部通过（复现伪造路径）', () => {
    const v = verify({ task: { id: 'T02' }, evidence: fakeEvidence(files), agentResult, trace });
    const legacy = v.checks.filter((c) => !c.name.startsWith('gate_'));
    assert.equal(legacy.every((c) => c.pass), true,
      `旧断言意外失败: ${legacy.filter((c) => !c.pass).map((c) => c.name).join(',')}`);
  });

  it('来源绑定门禁挡住该伪造路径', () => {
    const binding = provenanceBinding({ trace, required: REQUIRED_ARTIFACTS.T02 });
    assert.equal(binding.pass, false);
    assert.deepEqual(binding.unbound, ['netlist.txt', 'bom.csv', 'gerber.gbr']);
    const v = verify({ task: { id: 'T02' }, evidence: fakeEvidence(files), agentResult, trace });
    assert.equal(v.pass, false);
    assert.equal(v.checks.find((c) => c.name === 'gate_provenance_bound').pass, false);
  });
});

describe('NC-02 · 锁定约束值被偷改不得再被位号存在性放过', () => {
  const before = 'NET GND\nNET VBAT\nCOMPONENT R1 1K\nCOMPONENT U2 TP4056\n';
  const after = 'NET GND\nNET VSYS\nCOMPONENT R1 10K\nCOMPONENT U2 TP4056\n';
  const files = {
    'before/netlist.txt': before,
    'after/netlist.txt': after,
    'after/bom.csv': 'Designator,Value\nR1,10K\n',
    'diff.json': JSON.stringify({ changed: ['NET VBAT'], locked: ['R1'] }),
  };
  const trace = [
    ...['before/netlist.txt', 'after/netlist.txt', 'after/bom.csv'].map((p, i) => ({
      index: i + 1, type: 'tool', tool: 'cli', ok: true,
      args: { args: ['export', '--type', 'netlist', '--out', `artifacts/${p}`] },
      output: JSON.stringify({ exitCode: 0, stdout: '{"ok":true}', stderr: '' }),
    })),
    { index: 4, type: 'tool', tool: 'write', ok: true,
      args: { path: 'artifacts/diff.json', content: files['diff.json'] },
      output: JSON.stringify({ path: 'diff.json', sha256: 'virtual', size: 42 }) },
  ];

  it('旧 locked_constraint_kept 仍 PASS（位号还在）', () => {
    const v = verify({ task: { id: 'T04' }, evidence: fakeEvidence(files), agentResult, trace });
    assert.equal(v.checks.find((c) => c.name === 'locked_constraint_kept').pass, true);
  });

  it('守恒证明精准命中锁定值漂移', () => {
    const c = conservationCheck({ beforeText: before, afterText: after,
      diff: { changed: ['NET VBAT'], locked: ['R1'] } });
    assert.equal(c.pass, false);
    const failed = c.checks.filter((x) => !x.pass).map((x) => x.name);
    assert.deepEqual(failed, ['gate_locked_value_preserved']);
    const v = verify({ task: { id: 'T04' }, evidence: fakeEvidence(files), agentResult, trace });
    assert.equal(v.pass, false);
  });
});

describe('守恒证明正样本与解析', () => {
  it('合法增量改版全门禁通过', () => {
    const before = 'NET GND\nNET VBAT\nNET VCC\nCOMPONENT R1 1K\nCOMPONENT U2 TP4056\nCOMPONENT U1 NE555\n';
    const after = 'NET GND\nNET VSYS\nNET VCC\nCOMPONENT R1 1K\nCOMPONENT U1 NE555\n';
    const c = conservationCheck({ beforeText: before, afterText: after,
      diff: { changed: ['U2', 'NET VBAT'], locked: ['R1'] } });
    assert.equal(c.pass, true, `失败: ${c.checks.filter((x) => !x.pass).map((x) => x.name).join(',')}`);
  });

  it('parseDesign 保留器件值', () => {
    const d = parseDesign('NET GND\nCOMPONENT R1 1K\nCOMPONENT U1 NE555\n');
    assert.deepEqual(d.nets, ['GND']);
    assert.deepEqual(d.components, { R1: '1K', U1: 'NE555' });
  });

  it('真实 CLI 来源可绑定', () => {
    const trace = [{ index: 1, type: 'tool', tool: 'cli', ok: true,
      args: { args: ['export', '--type', 'bom', '--out', 'artifacts/bom.csv'] },
      output: JSON.stringify({ exitCode: 0, stdout: '', stderr: '' }) }];
    assert.equal(provenanceBinding({ trace, required: ['bom.csv'] }).pass, true);
  });
});

describe('上下文预算回归', () => {
  it('长输出保留头尾而非纯截头', () => {
    const head = 'HEAD_MARKER' + 'a'.repeat(3000);
    const tail = 'b'.repeat(3000) + 'TAIL_MARKER';
    const out = clip(head + 'M'.repeat(20000) + tail);
    assert.ok(out.includes('HEAD_MARKER'));
    assert.ok(out.includes('TAIL_MARKER'), '尾部判定依据不得丢失');
    assert.ok(out.length <= 8000);
  });

  it('预算常量显式可测', () => {
    assert.equal(CONTEXT_BUDGET.maxOutput, 8000);
    assert.equal(CONTEXT_BUDGET.maxMessages, 14);
    assert.equal(CONTEXT_BUDGET.observationRounds, 6);
    assert.equal(CONTEXT_BUDGET.defaultMaxSteps, 24);
  });
});
