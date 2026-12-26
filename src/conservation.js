// C5–C7 空位：守恒证明与产物来源绑定。
// 纯函数、零依赖、可独立测试；不改动原有 verify 断言层，只在其之后追加门禁层。

export const CONSERVATION_VERSION = 'conservation/1';

// 解析含器件值的网表。与 verify.parseNetlist 的集合统计互补，不复用以免形成耦合。
export function parseDesign(text) {
  const nets = new Set();
  const components = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const net = line.match(/^\s*(?:NET|Net)\s+([A-Za-z0-9_.$-]+)/);
    if (net) nets.add(net[1]);
    const comp = line.match(/^\s*(?:COMPONENT|Component)\s+([A-Z]{1,2}\d{1,4})(?:\s+(\S+))?/);
    if (comp) components.set(comp[1], comp[2] || '');
  }
  return {
    nets: [...nets].sort(),
    components: Object.fromEntries([...components].sort(([a], [b]) => a.localeCompare(b))),
  };
}

function check(name, pass, detail) {
  return { name, pass: !!pass, detail: String(detail) };
}

// 对齐官方 checks.md 的 E003（built netlist ≠ design intent）与"锁定约束"语义。
// 原 verify 只查位号存在；这里查值、查未声明变更、查是否另起炉灶。
export function conservationCheck({ beforeText, afterText, diff }) {
  const checks = [];
  const before = parseDesign(beforeText);
  const after = parseDesign(afterText);
  const bKeys = Object.keys(before.components);
  const aKeys = Object.keys(after.components);
  const changed = Array.isArray(diff?.changed) ? diff.changed.map(String) : [];
  const locked = Array.isArray(diff?.locked) ? diff.locked.map(String) : [];
  const changedRefs = new Set(changed.map((c) => c.replace(/^NET\s+/, '')));
  const changedNets = new Set(changed.filter((c) => /^NET\s+/.test(c)).map((c) => c.replace(/^NET\s+/, '')));

  checks.push(check('gate_diff_shape', Array.isArray(diff?.changed) && Array.isArray(diff?.locked),
    diff ? `changed=${changed.length}, locked=${locked.length}` : '缺少或非法 diff.json'));

  checks.push(check('gate_netlist_semantics',
    bKeys.length > 0 && aKeys.length > 0 && before.nets.length > 0 && after.nets.length > 0,
    `器件 ${bKeys.length}→${aKeys.length}，网络 ${before.nets.length}→${after.nets.length}`));

  const missingLocked = locked.filter((ref) => !bKeys.includes(ref) || !aKeys.includes(ref));
  checks.push(check('gate_locked_present', missingLocked.length === 0,
    missingLocked.length ? `锁定器件缺失: ${missingLocked.join(',')}` : `锁定 ${locked.join(',') || '无'}`));

  // 关键升级：锁定的是约束值，不只是位号。
  const valueDrift = locked.filter((ref) => before.components[ref] !== after.components[ref]);
  checks.push(check('gate_locked_value_preserved', valueDrift.length === 0,
    valueDrift.length
      ? valueDrift.map((r) => `${r}: ${before.components[r]} → ${after.components[r]}`).join('; ')
      : locked.map((r) => `${r}=${after.components[r]}`).join(', ') || '无锁定项'));

  // 声明为 changed 的条目必须真的变了。
  const unfulfilled = changed.filter((c) => {
    const ref = c.replace(/^NET\s+/, '');
    if (/^NET\s+/.test(c)) return before.nets.includes(ref) && after.nets.includes(ref);
    return bKeys.includes(ref) && aKeys.includes(ref) && before.components[ref] === after.components[ref];
  });
  checks.push(check('gate_changed_fulfilled', unfulfilled.length === 0,
    unfulfilled.length ? `声明变更但未变: ${unfulfilled.join(',')}` : `${changed.length} 项变更均已发生`));

  // 未声明的器件不得消失或被改值；未声明的网络不得消失。
  const undeclaredParts = bKeys.filter((ref) => {
    if (changedRefs.has(ref) || locked.includes(ref)) return false;
    return !aKeys.includes(ref) || before.components[ref] !== after.components[ref];
  });
  const undeclaredNets = before.nets.filter((net) => !after.nets.includes(net) && !changedNets.has(net));
  checks.push(check('gate_undeclared_stable', undeclaredParts.length === 0 && undeclaredNets.length === 0,
    `未声明器件变动 ${undeclaredParts.length}，未声明网络移除 ${undeclaredNets.length}`));

  // 增量改版 vs 另起替代工程：原工程器件必须大部分保留。
  const kept = bKeys.filter((ref) => aKeys.includes(ref)).length;
  const ratio = bKeys.length ? kept / bKeys.length : 0;
  checks.push(check('gate_no_replacement_project', ratio >= 0.6,
    `保留 ${kept}/${bKeys.length} = ${(ratio * 100).toFixed(1)}%（门槛 60%）`));

  checks.push(check('gate_revision_effective', String(beforeText) !== String(afterText),
    String(beforeText) === String(afterText) ? '前后网表无变化' : '前后网表确有变化'));

  return { version: CONSERVATION_VERSION, pass: checks.every((c) => c.pass), checks };
}

// 产物 ↔ 工具步来源绑定。挡住"写假文本 + 占位 CLI"这类可伪造 PASS。
export function provenanceBinding({ trace, required = [] }) {
  const tools = (trace || []).filter((s) => s.type === 'tool');
  const bound = [];
  const unbound = [];
  const normalize = (p) => String(p ?? '').replace(/^\.\//, '').replace(/^artifacts\//, '');
  const parseOutput = (s) => { try { return JSON.parse(s.output); } catch { return null; } };

  for (const name of required) {
    const target = normalize(name);
    const sources = [];
    for (const s of tools) {
      if (!s.ok) continue;
      if (s.tool === 'write') {
        if (normalize(s.args?.path) !== target) continue;
        const meta = parseOutput(s);
        sources.push({ kind: 'write', step: s.index, sha256: meta?.sha256 || null, exitCode: null });
      } else if (s.tool === 'cli') {
        const args = s.args?.args;
        if (!Array.isArray(args) || !['export', 'create'].includes(args[0])) continue;
        const flag = args[0] === 'export' ? '--out' : '--path';
        const idx = args.indexOf(flag);
        if (idx < 0 || normalize(args[idx + 1]) !== target) continue;
        const env = parseOutput(s);
        if (env?.exitCode !== 0) continue;
        sources.push({ kind: 'cli', step: s.index, sha256: null, exitCode: env.exitCode });
      }
    }
    if (sources.length) bound.push({ artifact: name, sources });
    else unbound.push(name);
  }
  return { version: 'provenance/1', pass: unbound.length === 0, bound, unbound };
}

export const REQUIRED_ARTIFACTS = {
  T01: ['environment.json'],
  T02: ['netlist.txt', 'bom.csv', 'gerber.gbr'],
  T03: ['breath555.eprj3', 'netlist.txt', 'bom.csv'],
  T04: ['before/netlist.txt', 'after/netlist.txt', 'after/bom.csv', 'diff.json'],
};
