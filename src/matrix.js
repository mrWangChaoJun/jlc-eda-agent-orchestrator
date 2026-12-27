import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SUITE_HASH, TASKS } from './tasks.js';

const REQUIRED = ['T01', 'T02', 'T03'];

export function buildMatrix({ evidenceRoot, commit, suiteHash = SUITE_HASH, outputDir = evidenceRoot }) {
  const runs = [];
  if (existsSync(evidenceRoot)) {
    for (const dir of readdirSync(evidenceRoot, { withFileTypes: true })) {
      const file = join(evidenceRoot, dir.name, 'result.json');
      if (!dir.isDirectory() || !existsSync(file)) continue;
      try { runs.push(JSON.parse(readFileSync(file, 'utf8'))); } catch {}
    }
  }
  const real = runs.filter((r) => r.simulated !== true);
  const baseline = commit || real[0]?.commit || '';
  const eligible = real.filter((r) => r.commit === baseline && r.suiteHash === suiteHash);
  const excluded = real.filter((r) => !eligible.includes(r));

  const byProvider = new Map();
  for (const r of eligible) {
    if (!byProvider.has(r.provider)) byProvider.set(r.provider, new Map());
    byProvider.get(r.provider).set(r.caseId, r);
  }

  const providers = [...byProvider.entries()].map(([name, cases]) => {
    const results = TASKS.map((task) => {
      const run = cases.get(task.id);
      return {
        caseId: task.id,
        status: run ? (run.pass ? 'PASS' : 'FAIL') : 'NOT_RUN',
        evidence: run ? run.id : null,
        failedChecks: run ? run.checks.filter((c) => !c.pass).map((c) => c.name) : [],
      };
    });
    const pass = REQUIRED.every((id) => results.find((r) => r.caseId === id)?.status === 'PASS');
    const sample = [...cases.values()][0];
    return {
      provider: name,
      model: sample.model,
      version: sample.version,
      results,
      pass,
      runCommand: `node src/main.js run --case all --provider ${name} --config config/models.json`,
    };
  }).sort((a, b) => a.provider.localeCompare(b.provider));

  const matrix = {
    topic: '#嘉立创EDA AI生态热身赛',
    commit: baseline,
    suiteHash,
    requiredCases: REQUIRED,
    optionalCases: TASKS.filter((t) => !REQUIRED.includes(t.id)).map((t) => t.id),
    passedProviders: providers.filter((p) => p.pass).map((p) => p.provider),
    providers,
    excludedMismatch: excluded.map((r) => ({ id: r.id, commit: r.commit, suiteHash: r.suiteHash })),
    simulatedRunsExcluded: runs.filter((r) => r.simulated === true).length,
  };
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'matrix.json'), JSON.stringify(matrix, null, 2) + '\n');

  const lines = [
    '# 多模型兼容性对比报告',
    '',
    '> 参赛话题：`#嘉立创EDA AI生态热身赛`',
    '',
    `作品版本（commit）：\`${baseline || 'unknown'}\` · 测试样例集（suite_hash）：\`${suiteHash}\``,
    `实测通过厂商数：**${matrix.passedProviders.length}**（仅统计全部必选案例 PASS 的厂商，同一厂商只计一次）`,
    '',
    '| 厂商 | 模型名称 | 模型版本 | T01 | T02 | T03 | T04 | 通过判定 | 运行命令 | 证据目录 |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...providers.map((p) => {
      const cell = (id) => p.results.find((r) => r.caseId === id)?.status || 'NOT_RUN';
      const evidence = p.results.find((r) => r.evidence)?.evidence || '';
      return `| ${p.provider} | ${p.model} | ${p.version} | ${cell('T01')} | ${cell('T02')} | ${cell('T03')} | ${cell('T04')} | ${p.pass ? 'PASS' : 'FAIL'} | \`${p.runCommand}\` | \`evidence/${evidence}\` |`;
    }),
    '',
    '## 判定口径',
    '',
    '- 同一作品版本 + 同一组测试样例；仅 `PASS` 计入兼容性加分，`FAIL` / `NOT_RUN` 如实保留。',
    '- 测试替身（simulated）结果不进入本矩阵；未安装 EDA 客户端或未配置 API Key 时不得声明任何厂商通过。',
    ...(excluded.length ? ['', `已排除 ${excluded.length} 条版本/样例集不一致的运行记录。`] : []),
  ];
  writeFileSync(join(outputDir, 'REPORT.md'), lines.join('\n') + '\n');
  return matrix;
}
