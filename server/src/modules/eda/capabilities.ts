import { AppError } from '../../middleware/error-handler.js';
import { discoverCommands } from './discover.js';
import { unwrapValue } from './envelope.js';
import { runEda } from './runner.js';

// 编辑器 API 文档在会话内不会变化，缓存 5 分钟减少 CLI 往返。
const CACHE_TTL_MS = 5 * 60 * 1000;

export interface EdaApiMethodInfo {
  readonly name: string;
  readonly comment?: string;
  readonly visibility?: string;
}

export interface EdaApiClassInfo {
  readonly title?: string;
  readonly remarks?: string;
  readonly visibility?: string;
  readonly callPath?: string;
  readonly methods?: readonly EdaApiMethodInfo[];
}

export interface EdaApiSearchMatch {
  readonly name: string;
  readonly comment?: string;
  readonly visibility?: string;
  readonly matchedMethods?: readonly string[];
}

export interface EdaApiSearchResult {
  readonly query: string;
  readonly total: number;
  readonly matches: readonly EdaApiSearchMatch[];
}

export interface EdaExportCapability {
  readonly key: 'netlist' | 'bom' | 'gerber';
  readonly label: string;
  readonly className: string;
  readonly methodName: string;
  readonly supported: boolean;
  readonly visibility: string | null;
  readonly callPath: string | null;
  readonly note: string;
}

const TARGETS: ReadonlyArray<{
  key: EdaExportCapability['key'];
  label: string;
  className: string;
  methodName: string;
}> = [
  { key: 'netlist', label: '原理图网表', className: 'SCH_ManufactureData', methodName: 'getNetlistFile' },
  { key: 'bom', label: '原理图 BOM', className: 'SCH_ManufactureData', methodName: 'getBomFile' },
  { key: 'gerber', label: 'PCB 制版文件', className: 'PCB_ManufactureData', methodName: 'getGerberFile' },
];

const classCache = new Map<string, { value: EdaApiClassInfo; at: number }>();

/** 查询一个 eda 命名空间类的全部方法（带缓存）。 */
export async function describeApiClass(className: string, refresh = false): Promise<EdaApiClassInfo> {
  const cached = classCache.get(className);
  if (!refresh && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const result = await runEda(['doc', 'api', '--class-name', className], { timeoutMs: 30_000 });
  const value = unwrapValue<EdaApiClassInfo>(result, `查询编辑器 API 类 ${className}`);
  classCache.set(className, { value, at: Date.now() });
  return value;
}

/** 按关键词检索编辑器 API（类名或方法名）。 */
export async function searchApi(keyword: string): Promise<EdaApiSearchResult> {
  const query = keyword.trim();
  if (query.length === 0 || query.length > 64) {
    throw new AppError(400, 'search 需为 1-64 个字符的关键词', 'INVALID_BODY');
  }
  const result = await runEda(['doc', 'api', '--search', query], { timeoutMs: 30_000 });
  return unwrapValue<EdaApiSearchResult>(result, `检索编辑器 API「${query}」`);
}

/** 探测导出能力：以编辑器自己的 API 文档为准，不硬编码“应该存在”。 */
export async function detectExportCapabilities(refresh = false): Promise<readonly EdaExportCapability[]> {
  const classNames = [...new Set(TARGETS.map((target) => target.className))];
  const classes = new Map<string, EdaApiClassInfo | null>();

  await Promise.all(
    classNames.map(async (className) => {
      try {
        classes.set(className, await describeApiClass(className, refresh));
      } catch {
        // 单个类查询失败不影响其余能力的报告，缺能力会以 supported:false 呈现。
        classes.set(className, null);
      }
    }),
  );

  const cliVersion = await discoverCommands()
    .then((tree) => tree.version)
    .catch(() => null);

  return TARGETS.map((target) => {
    const info = classes.get(target.className) ?? null;
    const method = info?.methods?.find((item) => item.name === target.methodName);
    return {
      key: target.key,
      label: target.label,
      className: target.className,
      methodName: target.methodName,
      supported: Boolean(method),
      visibility: method?.visibility ?? null,
      callPath: info?.callPath ?? null,
      note: method
        ? (method.comment ?? '可调用')
        : `客户端 v${cliVersion ?? 'unknown'} 未提供 ${target.className}.${target.methodName}`,
    };
  });
}
