export interface CircuitSpec {
  readonly name: string;
  /** 输入：Type-C 5V 供电 */
  readonly inputVoltage: number;
  /** 电池：锂离子，标称电压与充电电流 */
  readonly batteryNominalVoltage: number;
  readonly chargeCurrentMa: number;
  /** 指示：是否要充电指示与呼吸灯 */
  readonly chargeIndicator: boolean;
  readonly breathIndicator: boolean;
  /** 目标 PCB 层数（仅记录，P4 不做布局） */
  readonly pcbLayers?: number;
}

export interface SpecIssue {
  readonly field: string;
  readonly reason: string;
}

export interface SpecValidation {
  readonly ok: boolean;
  readonly issues: readonly SpecIssue[];
  readonly spec: CircuitSpec | null;
}

export interface PlannedPart {
  readonly key: string;
  /** 库检索关键词；取第一个名称匹配（忽略大小写）的结果，匹配不到用第一个结果 */
  readonly search: string;
  readonly designator: string;
  /** 值/型号，写入 Name 属性便于阅读 */
  readonly value: string;
  /** 期望封装关键词，用于在检索结果里优先选择匹配项（可省略） */
  readonly footprintHint?: string;
  /** 引脚网络映射：键为 pinName（忽略大小写），'#数字' 表示按引脚号兜底 */
  readonly netByPin: Record<string, string>;
  /** 该角色允许的最大引脚数；候选器件超过就跳过（用于过滤排阻/多脚接插件） */
  readonly maxPins?: number;
}

export interface GenerationPlan {
  readonly spec: CircuitSpec;
  readonly parts: readonly PlannedPart[];
  /** 计划内的所有网络名（用于事后核对） */
  readonly nets: readonly string[];
}

export interface GeneratedPin {
  readonly primitiveId: string;
  readonly pinNumber: string;
  readonly pinName: string;
  readonly net: string | null;
  readonly x: number;
  readonly y: number;
}

export interface GeneratedPart {
  readonly key: string;
  readonly designator: string;
  readonly deviceName: string;
  readonly footprintName: string;
  readonly primitiveId: string;
  readonly x: number;
  readonly y: number;
  readonly pins: readonly GeneratedPin[];
  readonly unmappedPins: readonly string[];
}

export interface GenerationResult {
  readonly projectName: string;
  readonly projectUuid: string;
  readonly pageUuid: string;
  /** 编辑器给出的工程落盘候选路径；服务端会校验存在性后才对外返回 */
  readonly projectPathCandidate?: string | undefined;
  readonly parts: readonly GeneratedPart[];
  readonly netCount: number;
  readonly unmappedPinCount: number;
}
