import { FORBIDDEN_COMMANDS } from './cli.js';
import { conservationCheck, provenanceBinding, REQUIRED_ARTIFACTS, CONSERVATION_VERSION } from './conservation.js';

export function parseNetlist(text) {
  const nets = new Set();
  const components = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const net = line.match(/^\s*(?:NET|Net)\s+([A-Za-z0-9_.-]+)/);
    if (net) nets.add(net[1]);
    const comp = line.match(/^\s*(?:COMPONENT|Component)\s+([A-Z]{1,2}\d{1,4})/);
    if (comp) components.add(comp[1]);
  }
  if (components.size === 0) {
    for (const m of String(text).matchAll(/\b([A-Z]{1,2}\d{1,4})\b/g)) components.add(m[1]);
  }
  return { nets: [...nets].sort(), components: [...components].sort() };
}

function artifact(evidence, name) {
  const file = evidence.listArtifacts().find((f) => f.path === name);
  if (!file) return '';
  return evidence.readArtifact(name);
}

export function verify({ task, evidence, agentResult, trace }) {
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass: !!pass, detail: String(detail) });
  const tools = trace.filter((s) => s.type === 'tool');
  const used = new Set(tools.map((s) => s.tool));

  const forbidden = tools.filter((s) => {
    const args = s.args?.args;
    return Array.isArray(args) && args.some((a) => FORBIDDEN_COMMANDS.has(a));
  });
  add('no_forbidden_command', forbidden.length === 0, forbidden.length ? forbidden.map((s) => s.args.args.join(' ')).join('; ') : '无禁用命令');
  add('sessions_cleaned', agentResult.sessionsCleaned, `关闭 ${agentResult.closedSessions.length} 个本轮会话`);

  if (task.id === 'T01') {
    let env = null;
    try { env = JSON.parse(artifact(evidence, 'environment.json')); } catch {}
    add('env_artifact_valid', !!env && env.ok === true, env ? `${env.distribution} ${env.version}` : '缺少或非法 environment.json');
    add('edition_supported', ['lceda-pro', 'easyeda-pro'].includes(env?.distribution), env?.distribution || 'unknown');
    add('version_and_executable', !!env?.version && !!env?.executable, `${env?.version || '-'} @ ${env?.executable || '-'}`);
    add('commands_discovered', Array.isArray(env?.commands) && env.commands.length >= 3, `${env?.commands?.length || 0} 条命令`);
    add('detect_and_help_used', used.has('detect') && used.has('help'), [...used].join(','));
  }

  if (task.id === 'T02') {
    const netlist = artifact(evidence, 'netlist.txt');
    const bom = artifact(evidence, 'bom.csv');
    const gerber = artifact(evidence, 'gerber.gbr');
    add('netlist_nonempty', netlist.length > 0 && /NET|net/i.test(netlist), `${netlist.length} chars`);
    add('bom_nonempty', bom.length > 0 && /,|Designator|Part/i.test(bom), `${bom.length} chars`);
    add('gerber_nonempty', gerber.length > 0 && /%FS|G04|G01/i.test(gerber), `${gerber.length} chars`);
    const cliOk = tools.some((s) => s.tool === 'cli' && s.ok && /"exitCode":0/.test(s.output || ''));
    add('cli_envelope_ok', cliOk, cliOk ? '退出码 0 且 ok=true' : '未发现成功的 cli 调用');
  }

  if (task.id === 'T03') {
    const project = artifact(evidence, 'breath555.eprj3');
    const netlist = artifact(evidence, 'netlist.txt');
    const bom = artifact(evidence, 'bom.csv');
    const parsed = parseNetlist(netlist);
    add('project_created', project.length > 0, `${project.length} chars`);
    add('netlist_and_bom', netlist.length > 0 && bom.length > 0, `${netlist.length}/${bom.length} chars`);
    add('component_floor', parsed.components.length >= 6, `${parsed.components.length} 个器件: ${parsed.components.join(',')}`);
    add('net_floor', parsed.nets.length >= 4, `${parsed.nets.length} 个网络: ${parsed.nets.join(',')}`);
    add('tool_sequence_logged', used.has('detect') && used.has('help') && used.has('cli'), [...used].join(','));
  }

  if (task.id === 'T04') {
    const before = artifact(evidence, 'before/netlist.txt');
    const after = artifact(evidence, 'after/netlist.txt');
    const bom = artifact(evidence, 'after/bom.csv');
    let diff = null;
    try { diff = JSON.parse(artifact(evidence, 'diff.json')); } catch {}
    const b = parseNetlist(before);
    const a = parseNetlist(after);
    add('before_and_after_netlist', before.length > 0 && after.length > 0, `${before.length}/${after.length} chars`);
    add('revision_changed', before !== after && bom.length > 0, before === after ? '前后网表无变化' : '网表已变化且 BOM 非空');
    add('locked_constraint_kept', b.components.includes('R1') && a.components.includes('R1'), `R1: ${b.components.includes('R1')} → ${a.components.includes('R1')}`);
    add('diff_fields_valid', Array.isArray(diff?.changed) && Array.isArray(diff?.locked) && diff.locked.includes('R1'), diff ? `changed=${diff.changed.length}, locked=${diff.locked.join(',')}` : '缺少或非法 diff.json');
  }

  // 门禁层（C5–C7）：不替换原有断言，只在其后追加守恒证明与来源绑定。
  // 目的是让"写假文本 + 占位 CLI"这类可伪造 PASS 不再成立（NC-01/NC-02）。
  const required = REQUIRED_ARTIFACTS[task.id] || [];
  const binding = provenanceBinding({ trace, required });
  checks.push({
    name: 'gate_provenance_bound',
    pass: binding.pass,
    detail: binding.pass ? `${binding.bound.length} 项产物均绑定到 ok 工具步` : `未绑定: ${binding.unbound.join(', ')}`,
  });
  checks.push({
    name: 'gate_provenance_exit_zero',
    pass: binding.bound.every((b) => b.sources.every((s) => s.kind !== 'cli' || s.exitCode === 0)),
    detail: `${binding.bound.flatMap((b) => b.sources).filter((s) => s.kind === 'cli').length} 条 CLI 来源退出码为 0`,
  });

  if (task.id === 'T04') {
    const beforeText = artifact(evidence, 'before/netlist.txt');
    const afterText = artifact(evidence, 'after/netlist.txt');
    let gateDiff = null;
    try { gateDiff = JSON.parse(artifact(evidence, 'diff.json')); } catch {}
    const conservation = conservationCheck({ beforeText, afterText, diff: gateDiff });
    for (const c of conservation.checks) checks.push(c);
  }

  return {
    pass: checks.every((c) => c.pass),
    checks,
    gate: {
      version: CONSERVATION_VERSION,
      boundArtifacts: binding.bound.length,
      unboundArtifacts: binding.unbound,
      conservationApplied: task.id === 'T04',
    },
  };
}
