import { AppError } from '../../middleware/error-handler.js';
import { EXPORT_BOM_SOURCE, EXPORT_GERBER_SOURCE, EXPORT_NETLIST_SOURCE, PROBE_SOURCE } from './templates.js';
import type { InvokeSourceInput } from './invoke.js';
import { invokeSource } from './invoke.js';

// 服务端只暴露具名操作，不接受任意源码：HTTP 入参无法直接触达编辑器命令空间。
export interface EdaOperation {
  readonly name: string;
  readonly summary: string;
  readonly source: string;
  readonly allowedArgs: readonly string[];
  readonly timeoutMs: number;
}

export const EDA_OPERATIONS: Readonly<Record<string, EdaOperation>> = {
  probe: {
    name: 'probe',
    summary: '探测编辑器 eda 命名空间是否可用，作为桥接链路健康检查',
    source: PROBE_SOURCE,
    allowedArgs: [],
    timeoutMs: 30_000,
  },
  export_netlist: {
    name: 'export_netlist',
    summary: '导出原理图网表（自动打开并激活目标图页，产物 base64 回传后落盘）',
    source: EXPORT_NETLIST_SOURCE,
    allowedArgs: ['fileName', 'netlistType', 'documentUuid'],
    timeoutMs: 120_000,
  },
  export_bom: {
    name: 'export_bom',
    summary: '导出原理图 BOM（默认 xlsx 且不做属性过滤，产物 base64 回传后落盘）',
    source: EXPORT_BOM_SOURCE,
    allowedArgs: ['fileName', 'fileType', 'filterInBomOnly', 'documentUuid'],
    timeoutMs: 120_000,
  },
  export_gerber: {
    name: 'export_gerber',
    summary: '导出 PCB 制版文件压缩包（自动打开并激活 PCB，产物 base64 回传后落盘）',
    source: EXPORT_GERBER_SOURCE,
    allowedArgs: ['fileName', 'documentUuid'],
    timeoutMs: 180_000,
  },
};

export function listOperations(): readonly EdaOperation[] {
  return Object.values(EDA_OPERATIONS);
}

export function getOperation(name: string): EdaOperation {
  const operation = EDA_OPERATIONS[name];
  if (!operation) {
    throw new AppError(400, `未支持的操作 ${name}，可选：${Object.keys(EDA_OPERATIONS).join(' / ')}`, 'EDA_OPERATION_UNKNOWN');
  }
  return operation;
}

/** 严格过滤入参：拼错的字段名直接报错，而不是被静默忽略后导出错误结果。 */
export function pickArgs(operation: EdaOperation, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'args 必须是 JSON 对象', 'INVALID_BODY');
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  const unknownKeys = entries.map(([key]) => key).filter((key) => !operation.allowedArgs.includes(key));
  if (unknownKeys.length > 0) {
    throw new AppError(
      400,
      `操作 ${operation.name} 不接受参数 ${unknownKeys.join(', ')}；可用参数：${operation.allowedArgs.join(', ') || '无'}`,
      'EDA_ARGS_UNKNOWN',
    );
  }
  return Object.fromEntries(entries);
}

export interface RunOperationInput {
  readonly sessionId: string;
  readonly operation: string;
  readonly args?: unknown;
  readonly timeoutMs?: number | undefined;
}

/** 执行一个白名单操作，返回脚本原始返回值。 */
export async function runOperation(input: RunOperationInput): Promise<unknown> {
  const operation = getOperation(input.operation);
  const args = pickArgs(operation, input.args);
  const payload: InvokeSourceInput = {
    sessionId: input.sessionId,
    source: operation.source,
    timeoutMs: input.timeoutMs ?? operation.timeoutMs,
    ...(Object.keys(args).length > 0 ? { args } : {}),
  };
  const outcome = await invokeSource(payload);
  return outcome.value;
}
