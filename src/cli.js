import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

// Commands that mutate the user's editor environment outside a single run.
export const FORBIDDEN_COMMANDS = new Set(['stop', 'activate', 'mode', '--mcp', 'abort']);

export function findDetector(explicitDir) {
  const dirs = [
    explicitDir,
    process.env.EASYEDA_SKILL_DIR,
    join(homedir(), '.claude', 'skills', 'easyeda-cli'),
    join(homedir(), '.workbuddy', 'skills', 'easyeda-cli'),
    join(homedir(), '.claude', 'skills', 'easyeda-cli-skill'),
  ].filter(Boolean);

  for (const dir of dirs) {
    const bash = join(dir, 'scripts', 'detect-easyeda-cli.sh');
    const ps1 = join(dir, 'scripts', 'detect-easyeda-cli.ps1');
    if (platform() === 'win32' && existsSync(ps1)) return { script: ps1, kind: 'powershell', dir };
    if (existsSync(bash)) return { script: bash, kind: 'bash', dir };
    if (existsSync(ps1)) return { script: ps1, kind: 'powershell', dir };
  }
  return null;
}

export function execFile(command, args, { cwd, timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    // Electron hosts inject ELECTRON_RUN_AS_NODE=1, which boots the EDA app as a plain Node runtime.
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1500).unref();
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ exitCode: -1, stdout, stderr: stderr || error.message, durationMs: Date.now() - started, timedOut: false });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode: exitCode ?? -1, stdout, stderr, durationMs: Date.now() - started, timedOut });
    });
  });
}

export function parseJsonLoose(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export async function detect({ skillDir, timeoutMs = 60000 } = {}) {
  const detector = findDetector(skillDir);
  if (!detector) {
    return { ok: false, reason: 'official detector not found', hint: 'Install easyeda-cli-skill or set EASYEDA_SKILL_DIR' };
  }
  const args = detector.kind === 'powershell'
    ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', detector.script, '--json']
    : [detector.script, '--json'];
  const proc = await execFile(detector.kind === 'powershell' ? 'powershell' : 'bash', args, { timeoutMs });
  const json = parseJsonLoose(proc.stdout);
  if (!json) {
    return { ok: false, reason: 'detector returned no JSON', stderr: proc.stderr, stdout: proc.stdout };
  }
  return {
    ...json,
    detectorScript: detector.script,
    detectorExitCode: proc.exitCode,
    durationMs: proc.durationMs,
  };
}

export async function discoverCommands(executable, { cwd, timeoutMs = 30000 } = {}) {
  const proc = await execFile(executable, ['--help'], { cwd, timeoutMs });
  if (proc.exitCode !== 0) return [];
  const commands = new Set();
  for (const line of proc.stdout.split(/\r?\n/)) {
    if (/^\s*-/.test(line) || /usage|option|example|version|copyright|help/i.test(line.slice(0, 8))) continue;
    const match = line.match(/^\s{2,}([a-z][a-z0-9_-]{1,24})(?:\s{2,}|\s+\[|$)/);
    if (match) commands.add(match[1]);
  }
  return [...commands].sort();
}

export async function runCli({ executable, args, allowedCommands, ownedSessions, cwd, timeoutMs = 60000 }) {
  if (!Array.isArray(args) || args.length === 0 || args.some((a) => typeof a !== 'string')) {
    throw new Error('cli args must be a non-empty string array');
  }
  const [command, subcommand] = args;
  if (FORBIDDEN_COMMANDS.has(command) || (command === 'session' && FORBIDDEN_COMMANDS.has(subcommand))) {
    throw new Error(`forbidden command: ${args.join(' ')}`);
  }
  const metaFlag = ['--help', '--search', '--version'].includes(command);
  if (allowedCommands && !metaFlag && !allowedCommands.includes(command)) {
    throw new Error(`command not discovered from --help: ${command}`);
  }
  if (command === 'session' && subcommand === 'close') {
    const id = args[args.indexOf('--session') + 1];
    if (!id || args[args.indexOf('--session')] !== '--session' || !ownedSessions?.has(id)) {
      throw new Error('only sessions created by this run may be closed');
    }
  }

  const proc = await execFile(executable, args, { cwd, timeoutMs });
  const json = parseJsonLoose(proc.stdout);
  const result = {
    args,
    exitCode: proc.exitCode,
    stdout: proc.stdout,
    stderr: proc.stderr,
    durationMs: proc.durationMs,
    timedOut: proc.timedOut,
    json,
    ok: proc.exitCode === 0 && !proc.timedOut && json?.ok !== false,
  };
  if (command === 'open' && json?.value?.sessionId) {
    const session = { id: json.value.sessionId, origin: json.value.origin || 'cli' };
    ownedSessions?.add(session.id);
    result.createdSession = session;
  }
  return result;
}

export async function closeOwnedSessions({ executable, ownedSessions, cwd, timeoutMs = 30000 }) {
  const closed = [];
  for (const id of ownedSessions) {
    const result = await runCli({
      executable,
      args: ['session', 'close', '--session', id, '--destroy'],
      ownedSessions,
      cwd,
      timeoutMs,
    });
    closed.push({ sessionId: id, ok: result.ok });
    if (result.ok) ownedSessions.delete(id);
  }
  return closed;
}
