import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessPreflight } from '../src/preflight.js';
import { buildMatrix } from '../src/matrix.js';

const healthy = {
  detector: { ok: true, distribution: 'lceda-pro', version: '4.1.140.8cc86230' },
  commands: ['doctor', 'open', 'invoke'],
  doctor: { ok: true, json: { value: { connected: true, versionMatch: true, bridgeVersion: '4.1.140.8cc86230' } } },
};

describe('NC-03 · 真实 API 前的就绪自检门禁', () => {
  it('健康环境全部断言通过，可放行', () => {
    const r = assessPreflight(healthy);
    assert.equal(r.ok, true);
    assert.equal(r.checks.length, 6);
    assert.ok(r.checks.every((c) => c.pass));
  });

  it('检测器失败、版本未知、命令不足、桥接断开均拒绝放行', () => {
    const cases = [
      { ...healthy, detector: { ok: false } },
      { ...healthy, detector: { ok: true, distribution: 'lceda-pro', version: '' } },
      { ...healthy, commands: ['doctor'] },
      { ...healthy, doctor: { ok: true, json: { value: { connected: false, versionMatch: true } } } },
      { ...healthy, doctor: null },
    ];
    for (const c of cases) assert.equal(assessPreflight(c).ok, false);
  });
});

describe('NC-04 · 矩阵输出目录不存在时自动创建', () => {
  it('嵌套且不存在的 outputDir 也能写出 matrix.json 与 REPORT.md', () => {
    const base = mkdtempSync(join(tmpdir(), 'jlc-matrix-'));
    try {
      const outputDir = join(base, 'nested', 'evidence');
      const matrix = buildMatrix({ evidenceRoot: join(base, 'empty'), outputDir });
      assert.deepEqual(matrix.passedProviders, []);
      assert.equal(matrix.simulatedRunsExcluded, 0);
      assert.ok(existsSync(join(outputDir, 'matrix.json')));
      assert.ok(existsSync(join(outputDir, 'REPORT.md')));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
