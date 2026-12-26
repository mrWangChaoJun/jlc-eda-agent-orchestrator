import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { closeOwnedSessions, runCli } from './cli.js';
import { parseAction } from './model.js';

const MAX_OUTPUT = 8000;
const MAX_WRITE = 2 * 1024 * 1024;

// 真实极限来自上下文预算，不来自 CPU：显式化后才可度量、可回归。
export const CONTEXT_BUDGET = {
  maxOutput: MAX_OUTPUT,
  maxMessages: 14,
  defaultMaxSteps: 24,
  observationRounds: 6,
};

function inside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

// 头尾保留式摘要：CLI 的 JSON 信封与错误尾注通常在末尾，纯截头会丢掉判定依据。
// 官方 sheet.esch2 / pcb.epcb2 实测纯截头丢 87.75% / 74.03%，这里不丢尾部。
export function clip(text) {
  const s = String(text ?? '');
  if (s.length <= MAX_OUTPUT) return s;
  const head = Math.floor(MAX_OUTPUT * 0.6);
  const tail = MAX_OUTPUT - head - 64;
  const omitted = s.length - head - tail;
  return s.slice(0, head) + `\n...[omitted ${omitted} chars; head/tail preserved]...\n` + s.slice(-tail);
}

export function buildSystemPrompt({ task, context }) {
  return [
    '你是嘉立创 EDA CLI 硬件设计 Agent，负责用本机 CLI 完成给定任务并留下可核验产物。',
    '硬性规则：',
    '1. 命令、参数与 API 一律以本机 --help / doc 输出为准，禁止凭记忆猜测；先 help 再 cli。',
    '2. 禁止 stop/activate/mode/--mcp/session abort；禁止关闭非本轮创建的会话。',
    '3. 只把产物写入 artifacts 目录指定路径；不得在路径中使用 .. 或绝对路径。',
    '4. 每轮只输出一个 JSON 对象，不要输出解释性散文：',
    '   {"tool":"detect|help|cli|read|write|finish","args":{...},"thought":"简短理由"}',
    '   - detect: args={}',
    '   - help: args={"args":["--help"]} 或 ["--search","netlist"] 或 ["open","--help"]',
    '   - cli: args={"args":["<command>","--flag",...]}',
    '   - read: args={"path":"artifacts/..."}',
    '   - write: args={"path":"artifacts/...","content":"..."}',
    '   - finish: args={"summary":"完成情况"}',
    `5. 任务输出路径（固定，请勿更改）：${JSON.stringify(task.outputs)}`,
    `6. 任务上下文：${JSON.stringify(context)}`,
  ].join('\n');
}

function makeTools({ cliEnv, evidence, allowedRoots }) {
  return {
    detect: () => ({
      ok: cliEnv.detector?.ok === true,
      output: clip(JSON.stringify({
        distribution: cliEnv.detector?.distribution,
        edition: cliEnv.detector?.edition,
        version: cliEnv.detector?.version,
        executable: cliEnv.detector?.executable,
        commands: cliEnv.allowedCommands,
        warnings: cliEnv.detector?.warnings,
      })),
    }),
    help: ({ args }) => runCli({ ...cliEnv, args, cwd: cliEnv.cwd }).then((r) => ({ ok: r.ok, output: clip(r.stdout || r.stderr) })),
    cli: ({ args }) => runCli({ ...cliEnv, args, cwd: cliEnv.cwd }).then((r) => ({
      ok: r.ok,
      output: clip(JSON.stringify({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, createdSession: r.createdSession })),
    })),
    read: ({ path }) => {
      const full = resolve(evidence.artifactsDir, '..', path);
      if (!allowedRoots.some((root) => inside(root, full)) || !existsSync(full)) {
        return { ok: false, output: 'read denied: path outside allowed roots or missing' };
      }
      return { ok: true, output: clip(readFileSync(full, 'utf8')) };
    },
    write: ({ path, content }) => {
      if (typeof path !== 'string' || path.includes('..') || isAbsolute(path) || !path.startsWith('artifacts/')) {
        return { ok: false, output: 'write denied: path must be relative under artifacts/' };
      }
      if (Buffer.byteLength(String(content ?? '')) > MAX_WRITE) return { ok: false, output: 'write denied: content too large' };
      const file = evidence.writeArtifact(path.slice('artifacts/'.length), content);
      return { ok: true, output: JSON.stringify(file) };
    },
    finish: ({ summary }) => ({ ok: true, done: true, output: String(summary || 'done') }),
  };
}

export async function runAgent({ task, model, cliEnv, evidence, context = {}, maxSteps = CONTEXT_BUDGET.defaultMaxSteps }) {
  const started = Date.now();
  const allowedRoots = [evidence.artifactsDir, context.projectRoot].filter(Boolean);
  const tools = makeTools({ cliEnv, evidence, allowedRoots });
  const messages = [
    { role: 'system', content: buildSystemPrompt({ task, context }) },
    { role: 'user', content: `任务 ${task.id}：${task.prompt}` },
  ];
  let done = false;
  let failure = null;
  let steps = 0;
  let cleanup = { closed: [], sessionsCleaned: false };

  try {
    for (let step = 1; step <= maxSteps; step++) {
      steps = step;
      const reply = await model.chat(messages);
      const action = parseAction(reply.content);
      if (!action || typeof action.tool !== 'string' || !tools[action.tool]) {
        failure = `invalid action at step ${step}: ${clip(reply.content).slice(0, 400)}`;
        evidence.step({ type: 'invalid_action', raw: clip(reply.content) });
        break;
      }
      let result;
      try {
        result = await tools[action.tool](action.args || {});
      } catch (error) {
        result = { ok: false, output: `tool error: ${error.message}` };
      }
      evidence.step({ type: 'tool', tool: action.tool, args: action.args || {}, ok: !!result.ok, output: result.output });
      messages.push({ role: 'assistant', content: reply.content });
      messages.push({ role: 'user', content: `OBSERVATION: ${clip(result.output)}` });
      if (messages.length > CONTEXT_BUDGET.maxMessages) messages.splice(2, messages.length - CONTEXT_BUDGET.maxMessages);
      if (result.done) { done = true; break; }
      if (!result.ok && action.tool !== 'cli') {
        failure = `${action.tool} failed: ${result.output}`;
        break;
      }
    }
    if (!done && !failure) failure = `max steps (${maxSteps}) reached`;
  } catch (error) {
    failure = `agent error: ${error.message}`;
    evidence.step({ type: 'error', message: failure });
  } finally {
    const closed = await closeOwnedSessions({ ...cliEnv, cwd: cliEnv.cwd });
    evidence.step({ type: 'cleanup', closed });
    cleanup = {
      closedSessions: closed,
      sessionsCleaned: closed.every((c) => c.ok) && cliEnv.ownedSessions.size === 0,
    };
  }
  return { done, failure, steps, durationMs: Date.now() - started, ...cleanup };
}
