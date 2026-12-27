import { AppError } from '../../middleware/error-handler.js';
import type { Violation } from './types.js';

export interface NetlistAnalysis {
  readonly componentCount: number;
  readonly pinCount: number;
  readonly netCount: number;
  readonly floatingPins: readonly { readonly designator: string; readonly pin: string }[];
  readonly singlePinNets: readonly { readonly net: string; readonly pinCount: number }[];
  readonly violations: readonly Violation[];
}

interface RawPin {
  readonly number?: unknown;
  readonly name?: unknown;
  readonly net?: unknown;
}

interface RawComponent {
  readonly props?: Record<string, unknown>;
  readonly pinInfoMap?: Record<string, RawPin>;
}

function designatorOf(component: RawComponent, fallback: string): string {
  const value = component.props?.['Designator'];
  return typeof value === 'string' && value.trim().length > 0 ? value : fallback;
}

/**
 * 网表检查：只依据导出的网表 JSON 计算强关联事实。
 * 结构（v2.0.0）：components[uid].pinInfoMap[pin].net —— 网络名直接挂在引脚上，没有独立的 nets 数组。
 * 判定口径：引脚 net 为空 → FLOATING_PIN（error）；网络只含 1 个引脚 → SINGLE_PIN_NET（warning，测试点等合法场景）。
 */
export function analyzeNetlist(raw: unknown): NetlistAnalysis {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, '网表内容不是 JSON 对象', 'NETLIST_INVALID');
  }
  const componentsRaw = (raw as { components?: unknown }).components;
  if (!componentsRaw || typeof componentsRaw !== 'object' || Array.isArray(componentsRaw)) {
    throw new AppError(400, '网表缺少 components 对象', 'NETLIST_INVALID');
  }

  const netPins = new Map<string, number>();
  const floatingPins: { designator: string; pin: string }[] = [];
  let pinCount = 0;
  let componentCount = 0;

  for (const [uid, componentRaw] of Object.entries(componentsRaw as Record<string, RawComponent>)) {
    componentCount += 1;
    const designator = designatorOf(componentRaw, uid);
    const pins = componentRaw.pinInfoMap ?? {};
    for (const [pinKey, pin] of Object.entries(pins)) {
      pinCount += 1;
      const net = typeof pin.net === 'string' ? pin.net.trim() : '';
      const pinLabel = typeof pin.number === 'string' && pin.number ? pin.number : pinKey;
      if (!net) {
        floatingPins.push({ designator, pin: pinLabel });
        continue;
      }
      netPins.set(net, (netPins.get(net) ?? 0) + 1);
    }
  }

  const singlePinNets = [...netPins.entries()]
    .filter(([, count]) => count === 1)
    .map(([net, count]) => ({ net, pinCount: count }));

  const violations: Violation[] = [
    ...floatingPins.map((item) => ({
      severity: 'error' as const,
      code: 'FLOATING_PIN',
      message: `元件 ${item.designator} 的引脚 ${item.pin} 未连接任何网络`,
      ref: `${item.designator}.${item.pin}`,
    })),
    ...singlePinNets.map((item) => ({
      severity: 'warning' as const,
      code: 'SINGLE_PIN_NET',
      message: `网络 ${item.net} 只连接了 1 个引脚`,
      ref: item.net,
    })),
  ];

  return {
    componentCount,
    pinCount,
    netCount: netPins.size,
    floatingPins,
    singlePinNets,
    violations,
  };
}
