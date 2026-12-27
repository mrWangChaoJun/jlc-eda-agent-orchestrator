import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent } from './agent.js';
import { detect, discoverCommands } from './cli.js';
import { createRun } from './evidence.js';
import { buildMatrix } from './matrix.js';
import { createModel } from './model.js';
import { runPreflight } from './preflight.js';
import { getTask, SUITE_HASH, TASKS } from './tasks.js';
import { verify } from './verify.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    flags[key] = next && !next.startsWith('--') ? (i++, next) : true;
  }
  return flags;
}

function currentCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function prepareCli({ skillDir, simulate, sim }) {
  const detector = simulate ? await sim.detector : await detect({ skillDir });
  const executable = detector.ok ? detector.executable : null;
  const allowedCommands = executable ? await discoverCommands(executable, { cwd: ROOT }) : [];
  return { detector, executable, allowedCommands, ownedSessions: new Set() };
}

async function runCase({ caseId, provider, profile, cliEnv, model, evidenceRoot, projectRoot, simulated }) {
  const task = getTask(caseId);
  const run = createRun({
    root: evidenceRoot, caseId, provider,
    model: profile.model, version: profile.version,
    commit: currentCommit(), suiteHash: SUITE_HASH, simulated,
  });
  const context = { runId: run.id, projectRoot, projectPath: resolve(projectRoot) };
  const scopedCli = { ...cliEnv, cwd: run.dir };
  const agentResult = await runAgent({ task, model, cliEnv: scopedCli, evidence: run, context });
  const verification = verify({ task, evidence: run, agentResult, trace: run.steps });
  const result = { ...agentResult, ...verification, pass: verification.pass && agentResult.done };
  const output = run.finalize(result);
  console.log(`[${caseId}] ${provider} → ${output.pass ? 'PASS' : 'FAIL'} (${result.steps} steps, ${result.durationMs} ms)`);
  for (const c of result.checks.filter((c) => !c.pass)) console.log(`  ✗ ${c.name}: ${c.detail}`);
  return output;
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  const flags = parseFlags(argv);

  if (command === 'suite-hash') {
    console.log(SUITE_HASH);
    return;
  }
  if (command === 'detect') {
    const result = await detect({ skillDir: flags['skill-dir'] });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'preflight') {
    const result = await runPreflight({ skillDir: flags['skill-dir'] });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  if (command === 'matrix') {
    const evidenceRoot = resolve(ROOT, flags['evidence-root'] || 'evidence');
    const matrix = buildMatrix({ evidenceRoot, commit: flags.commit, outputDir: evidenceRoot });
    console.log(`通过厂商 ${matrix.passedProviders.length} 家：${matrix.passedProviders.join(', ') || '无'}`);
    return;
  }
  if (command !== 'run') throw new Error(`unknown command: ${command}`);

  const simulate = flags.simulate === true;
  let sim = null;
  if (simulate) ({ sim } = await import('../tests/helpers/simulation.js').then(async (m) => ({ sim: await m.createSimulation() })));

  try {
    const evidenceRoot = resolve(ROOT, flags['evidence-root'] || 'evidence');
    const projectRoot = resolve(ROOT, flags.project || 'fixtures/sample.eprj3');
    const configPath = resolve(ROOT, flags.config || 'config/models.example.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    const provider = flags.provider || 'simulated';
    const profile = config.providers.find((p) => p.provider === provider);
    if (!profile) throw new Error(`provider not found in ${configPath}: ${provider}`);

    const cliEnv = await prepareCli({ skillDir: flags['skill-dir'], simulate, sim });
    const model = simulate
      ? sim.model
      : createModel({ ...profile, apiKeyEnv: flags['api-key-env'] || profile.apiKeyEnv });
    const cases = flags.case === 'all' ? TASKS.map((t) => t.id) : [flags.case || 'T01'];
    for (const caseId of cases) {
      await runCase({ caseId, provider, profile, cliEnv, model, evidenceRoot, projectRoot, simulated: simulate });
    }
  } finally {
    if (sim) await sim.stop();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
