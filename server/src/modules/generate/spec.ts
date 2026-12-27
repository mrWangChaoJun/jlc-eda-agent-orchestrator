import type { CircuitSpec, SpecIssue, SpecValidation } from './types.js';

const REQUIRED_FIELDS: readonly { field: keyof CircuitSpec; label: string }[] = [
  { field: 'name', label: '项目名称' },
  { field: 'inputVoltage', label: '输入电压' },
  { field: 'batteryNominalVoltage', label: '电池标称电压' },
  { field: 'chargeCurrentMa', label: '充电电流' },
  { field: 'chargeIndicator', label: '充电指示' },
  { field: 'breathIndicator', label: '呼吸灯指示' },
];

/**
 * 校验需求。缺字段一律不猜：直接返回缺失清单，由调用方中断流程（P4 反例要求）。
 * 只接受"锂电池 Type-C 充电 + 555 呼吸灯"这一承诺范围，超范围明确拒绝而不是硬做。
 */
export function validateSpec(raw: unknown): SpecValidation {
  const issues: SpecIssue[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, issues: [{ field: '(root)', reason: '需求必须是 JSON 对象' }], spec: null };
  }
  const input = raw as Record<string, unknown>;

  for (const { field, label } of REQUIRED_FIELDS) {
    if (input[field] === undefined || input[field] === null) {
      issues.push({ field, reason: `缺少${label}` });
    }
  }

  const numberField = (field: keyof CircuitSpec, min: number, max: number, label: string): number | null => {
    const value = input[field];
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      issues.push({ field, reason: `${label}需为 ${min}-${max} 之间的数字` });
      return null;
    }
    return value;
  };

  const inputVoltage = numberField('inputVoltage', 4.5, 5.5, '输入电压');
  const batteryNominalVoltage = numberField('batteryNominalVoltage', 3, 4.2, '电池标称电压');
  const chargeCurrentMa = numberField('chargeCurrentMa', 50, 1000, '充电电流');

  if (inputVoltage !== null && inputVoltage < 4.5) {
    issues.push({ field: 'inputVoltage', reason: '承诺范围内只支持 5V Type-C 输入（4.5-5.5V）' });
  }

  for (const field of ['chargeIndicator', 'breathIndicator'] as const) {
    const value = input[field];
    if (value !== undefined && value !== null && typeof value !== 'boolean') {
      issues.push({ field, reason: `${field} 必须是布尔值` });
    }
  }

  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    if (input.name !== undefined && input.name !== null) issues.push({ field: 'name', reason: '项目名称必须是非空字符串' });
  }

  if (issues.length > 0) return { ok: false, issues, spec: null };

  const spec: CircuitSpec = {
    name: String(input.name).trim(),
    inputVoltage: inputVoltage as number,
    batteryNominalVoltage: batteryNominalVoltage as number,
    chargeCurrentMa: chargeCurrentMa as number,
    chargeIndicator: input.chargeIndicator === true,
    breathIndicator: input.breathIndicator === true,
    ...(typeof input.pcbLayers === 'number' ? { pcbLayers: input.pcbLayers } : {}),
  };
  return { ok: true, issues: [], spec };
}
