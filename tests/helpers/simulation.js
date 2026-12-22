import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { discoverCommands } from '../../src/cli.js';
import { createModel } from '../../src/model.js';

const FAKE_CLI = `#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
const args = process.argv.slice(2);
const out = (value) => { console.log(JSON.stringify({ ok: true, value, logs: [], durationMs: 1 })); process.exit(0); };
const fail = (code, message) => { console.log(JSON.stringify({ ok: false, error: { code, message } })); process.exit(1); };
const HELP = \`JLCEDA Pro 4.1.118 (simulated CLI test double)
Usage: lceda-pro <command> [options]

Commands:
  open          Open a .eprj3 project
  session       Manage sessions (list|close)
  invoke        Run editor API JavaScript
  export        Export netlist, bom or gerber
  create        Create a new .eprj3 project
  doctor        Probe local bridge
  mode          Query run mode
  doc           Query API and format docs
  format        Validate source streams
  functions     List session extensions
\`;
const NETLIST = [
  '# Netlist exported by JLCEDA Pro 4.1.118',
  'NET GND', 'NET VBUS', 'NET VBAT', 'NET VCC', 'NET OUT', 'NET LED_A',
  'COMPONENT U1 NE555', 'COMPONENT J1 USB_C_TYPEC', 'COMPONENT U2 TP4056',
  'COMPONENT BT1 LIPO_3V7', 'COMPONENT R1 1K', 'COMPONENT R2 10K',
  'COMPONENT C1 100N', 'COMPONENT C2 10U', 'COMPONENT D1 LED', '',
].join('\\n');
const AFTER = NETLIST.replace('NET VBAT', 'NET VSYS').replace(/COMPONENT U2 TP4056\\n/, '').replace(/COMPONENT BT1 LIPO_3V7\\n/, '');
const BOM = 'Designator,Value,Footprint\\nU1,NE555,DIP-8\\nJ1,USB_C,SMD\\nR1,1K,0603\\nR2,10K,0603\\nC1,100N,0603\\nC2,10U,0805\\nD1,LED,0603\\n';
const GERBER = '%FSLAX46Y46*%\\nG04 Gerber export JLCEDA Pro*\\nG01*\\nM02*\\n';
const [cmd, ...rest] = args;
if (!cmd || cmd === '--help') { process.stdout.write(HELP); process.exit(0); }
if (cmd === '--search') {
  const kw = rest[0] || '';
  process.stdout.write(HELP.split('\\n').filter((l) => l.includes(kw)).join('\\n') + '\\n');
  process.exit(0);
}
if (rest.includes('--help')) { process.stdout.write(HELP); process.exit(0); }
if (cmd === 'doctor') out({ connected: true, bridgeVersion: '4.1.118', versionMatch: true });
else if (cmd === 'open') {
  const p = rest[rest.indexOf('--path') + 1];
  if (!p || !existsSync(resolve(process.cwd(), p))) fail('OPEN_FAILED', 'project not found: ' + p);
  out({ sessionId: 'sim-session-1', origin: 'cli', path: p, headless: true });
} else if (cmd === 'session' && rest[0] === 'close') out({ sessionId: rest[rest.indexOf('--session') + 1], destroyed: true });
else if (cmd === 'session') out({ sessions: [] });
else if (cmd === 'create') {
  const p = rest[rest.indexOf('--path') + 1];
  const full = resolve(process.cwd(), p);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, JSON.stringify({ simulated: true, format: '.eprj3' }) + '\\n');
  out({ path: p, created: true });
} else if (cmd === 'export') {
  const type = rest[rest.indexOf('--type') + 1];
  const p = rest[rest.indexOf('--out') + 1];
  const content = type === 'bom' ? BOM : type === 'gerber' ? GERBER : type === 'after' ? AFTER : NETLIST;
  const full = resolve(process.cwd(), p);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  out({ path: p, type, bytes: Buffer.byteLength(content) });
} else if (cmd === 'invoke' || cmd === 'doc' || cmd === 'format' || cmd === 'mode' || cmd === 'functions') out({ ok: true });
else fail('UNKNOWN_COMMAND', 'unknown command: ' + cmd);
`;

function extractEnv(messages) {
  const text = messages.map((m) => m.content).join('\n').replace(/\\"/g, '"');
  const cmds = text.match(/"commands":\[([^\]]*)\]/)?.[1] || '';
  return {
    ok: true,
    simulated: true,
    distribution: text.match(/"distribution":"([^"]+)"/)?.[1] || '',
    version: text.match(/"version":"([^"]+)"/)?.[1] || '',
    executable: text.match(/"executable":"([^"]+)"/)?.[1] || '',
    commands: [...cmds.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
  };
}

function nextAction(messages, step) {
  const firstUser = messages.find((m) => m.role === 'user')?.content || '';
  const caseId = firstUser.match(/任务 (T0\d)/)?.[1] || 'T01';
  const projectRoot = messages[0].content.match(/"projectRoot":"([^"]+)"/)?.[1] || 'fixtures/sample.eprj3';
  const cli = (args) => ({ tool: 'cli', args: { args } });
  const help = () => ({ tool: 'help', args: { args: ['--help'] } });
  const finish = (summary) => ({ tool: 'finish', args: { summary } });
  const write = (path, content) => ({ tool: 'write', args: { path, content: JSON.stringify(content) } });

  const scripts = {
    T01: [
      () => ({ tool: 'detect', args: {} }),
      help,
      () => write('artifacts/environment.json', extractEnv(messages)),
      () => finish('CLI 环境探测完成'),
    ],
    T02: [
      () => ({ tool: 'detect', args: {} }),
      help,
      () => cli(['open', '--path', projectRoot]),
      () => cli(['export', '--type', 'netlist', '--out', 'artifacts/netlist.txt']),
      () => cli(['export', '--type', 'bom', '--out', 'artifacts/bom.csv']),
      () => cli(['export', '--type', 'gerber', '--out', 'artifacts/gerber.gbr']),
      () => finish('三类制造/设计文件导出完成'),
    ],
    T03: [
      () => ({ tool: 'detect', args: {} }),
      help,
      () => cli(['create', '--path', 'artifacts/breath555.eprj3']),
      () => cli(['open', '--path', 'artifacts/breath555.eprj3']),
      () => cli(['export', '--type', 'netlist', '--out', 'artifacts/netlist.txt']),
      () => cli(['export', '--type', 'bom', '--out', 'artifacts/bom.csv']),
      () => finish('555 呼吸灯工程生成完成'),
    ],
    T04: [
      () => ({ tool: 'detect', args: {} }),
      help,
      () => cli(['open', '--path', projectRoot]),
      () => cli(['export', '--type', 'before', '--out', 'artifacts/before/netlist.txt']),
      () => cli(['export', '--type', 'after', '--out', 'artifacts/after/netlist.txt']),
      () => cli(['export', '--type', 'bom', '--out', 'artifacts/after/bom.csv']),
      () => write('artifacts/diff.json', { changed: ['U2', 'BT1', 'NET VBAT'], locked: ['R1'] }),
      () => finish('增量改版与锁定约束复验完成'),
    ],
  };
  const script = scripts[caseId] || scripts.T01;
  return script[step - 1] ? script[step - 1]() : finish('done');
}

export async function createSimulation() {
  const tmp = mkdtempSync(join(tmpdir(), 'jlc-sim-'));
  const skillDir = join(tmp, 'skill');
  const scriptDir = join(skillDir, 'scripts');
  mkdirSync(scriptDir, { recursive: true });
  const executable = join(tmp, 'lceda-pro');
  writeFileSync(executable, FAKE_CLI);
  writeFileSync(join(scriptDir, 'detect-easyeda-cli.sh'),
    `#!/usr/bin/env bash\nprintf '{"ok":true,"simulated":true,"distribution":"lceda-pro","edition":"mainland","product":"JLCEDA Pro","command":"lceda-pro","installDir":"${tmp}","executable":"${executable}","version":"4.1.118","onPath":false,"selectedReason":"simulated test double","installations":[],"warnings":[]}\\n'\n`);
  execFileSync('chmod', ['+x', executable, join(scriptDir, 'detect-easyeda-cli.sh')]);

  const detector = JSON.parse(execFileSync('bash', [join(scriptDir, 'detect-easyeda-cli.sh'), '--json'], { encoding: 'utf8' }));
  const allowedCommands = await discoverCommands(executable);

  const counters = new Map();
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const { messages } = JSON.parse(body);
      const runId = messages[0].content.match(/"runId":"([^"]+)"/)?.[1] || 'default';
      const step = (counters.get(runId) || 0) + 1;
      counters.set(runId, step);
      const action = nextAction(messages, step);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'sim-agent-v1', choices: [{ message: { role: 'assistant', content: JSON.stringify(action) } }], usage: { total_tokens: 0 } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const model = createModel({
    provider: 'simulated', model: 'sim-agent-v1', version: '1.0',
    baseURL: `http://127.0.0.1:${port}`, allowAnonymous: true,
  });

  return {
    detector,
    cliEnv: { detector, executable, allowedCommands, ownedSessions: new Set() },
    model,
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
