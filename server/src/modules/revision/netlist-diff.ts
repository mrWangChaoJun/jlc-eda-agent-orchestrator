import { AppError } from '../../middleware/error-handler.js';
import type { NetlistDiff, NetlistSnapshot } from './types.js';

interface RawComponent {
  readonly props?: Record<string, unknown>;
  readonly pinInfoMap?: Record<string, { readonly number?: unknown; readonly net?: unknown }>;
}

function designatorOf(component: RawComponent, fallback: string): string {
  const value = component.props?.['Designator'];
  return typeof value === 'string' && value.trim() ? value : fallback;
}

/**
 * 把导出的网表（v2.0.0）转成可比较的快照。
 * 只保留"连接关系 + 封装"这些契约性信息，忽略时间戳、供应商等无关字段，
 * 这样改版前后可以直接按集合差异判断有没有动到不该动的地方。
 */
export function toSnapshot(raw: unknown): NetlistSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, '网表内容不是 JSON 对象', 'NETLIST_INVALID');
  }
  const componentsRaw = (raw as { components?: unknown }).components;
  if (!componentsRaw || typeof componentsRaw !== 'object' || Array.isArray(componentsRaw)) {
    throw new AppError(400, '网表缺少 components 对象', 'NETLIST_INVALID');
  }

  const components = new Map<string, { footprint: string; pins: Map<string, string> }>();
  const netMembers = new Map<string, string[]>();

  for (const [uid, componentRaw] of Object.entries(componentsRaw as Record<string, RawComponent>)) {
    const designator = designatorOf(componentRaw, uid);
    const footprint = typeof componentRaw.props?.['Footprint'] === 'string' ? String(componentRaw.props['Footprint']) : '';
    const pins = new Map<string, string>();
    for (const [pinKey, pin] of Object.entries(componentRaw.pinInfoMap ?? {})) {
      const pinLabel = typeof pin.number === 'string' && pin.number ? pin.number : pinKey;
      const net = typeof pin.net === 'string' ? pin.net.trim() : '';
      pins.set(pinLabel, net);
      if (net) {
        const members = netMembers.get(net) ?? [];
        members.push(`${designator}.${pinLabel}`);
        netMembers.set(net, members);
      }
    }
    components.set(designator, { footprint, pins });
  }

  for (const [net, members] of netMembers) {
    netMembers.set(net, members.sort());
  }
  return { components, netMembers };
}

function diffSet(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  return {
    added: after.filter((item) => !beforeSet.has(item)),
    removed: before.filter((item) => !afterSet.has(item)),
  };
}

/** 结构化网表比对：只输出差异，不输出全量，避免报告体积随工程规模膨胀。 */
export function diffSnapshots(before: NetlistSnapshot, after: NetlistSnapshot): NetlistDiff {
  const componentsAdded = [...after.components.keys()].filter((key) => !before.components.has(key)).sort();
  const componentsRemoved = [...before.components.keys()].filter((key) => !after.components.has(key)).sort();

  const footprintChanged: { designator: string; before: string; after: string }[] = [];
  const pinNetChanged: { designator: string; pin: string; before: string; after: string }[] = [];
  for (const [designator, beforeComponent] of before.components) {
    const afterComponent = after.components.get(designator);
    if (!afterComponent) continue;
    if (beforeComponent.footprint !== afterComponent.footprint) {
      footprintChanged.push({ designator, before: beforeComponent.footprint, after: afterComponent.footprint });
    }
    const pinKeys = new Set([...beforeComponent.pins.keys(), ...afterComponent.pins.keys()]);
    for (const pin of pinKeys) {
      const beforeNet = beforeComponent.pins.get(pin) ?? '';
      const afterNet = afterComponent.pins.get(pin) ?? '';
      if (beforeNet !== afterNet) pinNetChanged.push({ designator, pin, before: beforeNet, after: afterNet });
    }
  }

  const netsAdded = [...after.netMembers.keys()].filter((net) => !before.netMembers.has(net)).sort();
  const netsRemoved = [...before.netMembers.keys()].filter((net) => !after.netMembers.has(net)).sort();

  const netMembersChanged: { net: string; added: string[]; removed: string[] }[] = [];
  for (const [net, beforeMembers] of before.netMembers) {
    const afterMembers = after.netMembers.get(net);
    if (!afterMembers) continue;
    const delta = diffSet(beforeMembers, afterMembers);
    if (delta.added.length > 0 || delta.removed.length > 0) {
      netMembersChanged.push({ net, added: delta.added, removed: delta.removed });
    }
  }

  const changeCount =
    componentsAdded.length +
    componentsRemoved.length +
    footprintChanged.length +
    netsAdded.length +
    netsRemoved.length +
    netMembersChanged.length +
    pinNetChanged.length;

  return {
    componentsAdded,
    componentsRemoved,
    footprintChanged,
    netsAdded,
    netsRemoved,
    netMembersChanged,
    pinNetChanged,
    summary: { changed: changeCount > 0, changeCount },
  };
}
