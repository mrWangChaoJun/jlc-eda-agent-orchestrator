import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function hashTree(root, base = root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files.push({ path: relative(base, full), sha256: sha256(readFileSync(full)), size: statSync(full).size });
      }
    }
  };
  if (statSync(root).isDirectory()) walk(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function createRun({ root, caseId, provider, model, version, commit, suiteHash, simulated = false }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `${caseId}-${provider}-${stamp}`;
  const dir = join(root, id);
  const artifactsDir = join(dir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true });

  const input = {
    id, caseId, provider, model, version, commit, suiteHash, simulated,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(join(dir, 'input.json'), JSON.stringify(input, null, 2) + '\n');

  const traceFile = join(dir, 'trace.jsonl');
  const steps = [];
  return {
    id, dir, artifactsDir, input, steps, traceFile,
    step(record) {
      const entry = { index: steps.length + 1, at: new Date().toISOString(), ...record };
      steps.push(entry);
      appendFileSync(traceFile, JSON.stringify(entry) + '\n');
    },
    writeArtifact(name, content) {
      const full = join(artifactsDir, name);
      mkdirSync(dirname(full), { recursive: true });
      const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
      writeFileSync(full, buffer);
      return { path: relative(artifactsDir, full), sha256: sha256(buffer), size: buffer.length };
    },
    readArtifact(name) {
      const full = resolve(artifactsDir, name);
      if (!full.startsWith(resolve(artifactsDir) + sep)) return '';
      return existsSync(full) ? readFileSync(full, 'utf8') : '';
    },
    listArtifacts() {
      return hashTree(artifactsDir);
    },
    finalize(result) {
      const output = { ...input, finishedAt: new Date().toISOString(), ...result };
      writeFileSync(join(dir, 'result.json'), JSON.stringify(output, null, 2) + '\n');
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        id, commit, suiteHash, simulated,
        files: hashTree(dir).filter((f) => f.path !== 'manifest.json'),
      }, null, 2) + '\n');
      const lines = [
        `# 运行报告 · ${caseId}`,
        '',
        `- 运行 ID：\`${id}\``,
        `- 厂商 / 模型 / 版本：${provider} / ${model} / ${version}`,
        `- 作品版本：\`${commit || 'unknown'}\` · 样例集：\`${suiteHash}\``,
        `- 判定：**${result.pass ? 'PASS' : 'FAIL'}**${simulated ? '（测试替身，不计入赛事矩阵）' : ''}`,
        `- 步数：${result.steps} · 耗时：${result.durationMs} ms`,
        '',
        '## 断言明细',
        '',
        '| 断言 | 结果 | 依据 |',
        '|---|---|---|',
        ...result.checks.map((c) => `| ${c.name} | ${c.pass ? 'PASS' : 'FAIL'} | ${c.detail} |`),
      ];
      writeFileSync(join(dir, 'report.md'), lines.join('\n') + '\n');
      return output;
    },
  };
}
