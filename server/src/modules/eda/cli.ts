import { existsSync } from 'node:fs';
import { AppError } from '../../middleware/error-handler.js';

// 默认安装路径（macOS 客户端）；换机器或换平台时用 EDA_CLI_PATH 覆盖。
const DEFAULT_MACOS_CLI = '/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro';

let cachedCliPath: string | null = null;

/**
 * 解析 EDA CLI 可执行文件路径。
 * 只在首次调用时校验文件存在，避免每次 spawn 前都做一次 stat。
 */
export function resolveCliPath(): string {
  if (cachedCliPath) return cachedCliPath;
  const configured = process.env.EDA_CLI_PATH?.trim();
  const candidate = configured && configured.length > 0 ? configured : DEFAULT_MACOS_CLI;
  if (!existsSync(candidate)) {
    throw new AppError(
      503,
      `未找到嘉立创 EDA 客户端：${candidate}。请安装客户端或通过 EDA_CLI_PATH 指定路径`,
      'EDA_CLI_MISSING',
    );
  }
  cachedCliPath = candidate;
  return candidate;
}

/** 只读探测：供 preflight 使用，缺失时返回 null 而不抛错。 */
export function probeCliPath(): string | null {
  try {
    return resolveCliPath();
  } catch {
    return null;
  }
}

// 这些命令会改变宿主 GUI 状态（激活窗口、停服务、切模式）或强行中断会话，桥接层一律拒绝。
const FORBIDDEN_TOP_LEVEL = new Set(['activate', 'stop', 'mode', 'abort']);
// `--mcp` 会另起一个对外端口，属于非预期能力，同样拒绝。
const FORBIDDEN_FLAGS = new Set(['--mcp']);

/**
 * 在 spawn 前做一次白名单校验，防止上层拼错参数把用户正在编辑的编辑器停掉。
 * 任何拒绝都抛 400，且不产生副作用。
 */
export function assertCommandAllowed(argv: readonly string[]): void {
  const top = argv[0];
  if (!top) throw new AppError(500, 'EDA CLI 调用缺少子命令', 'EDA_EMPTY_COMMAND');
  if (FORBIDDEN_TOP_LEVEL.has(top)) {
    throw new AppError(400, `禁止通过服务端调用 EDA 命令 ${top}`, 'EDA_COMMAND_FORBIDDEN');
  }
  for (const arg of argv) {
    if (FORBIDDEN_FLAGS.has(arg)) {
      throw new AppError(400, `禁止通过服务端使用 EDA 参数 ${arg}`, 'EDA_COMMAND_FORBIDDEN');
    }
    if (arg === 'abort') {
      throw new AppError(400, '禁止通过服务端中断 EDA 会话（session abort）', 'EDA_COMMAND_FORBIDDEN');
    }
  }
}
