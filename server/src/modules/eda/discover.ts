import { AppError } from '../../middleware/error-handler.js';
import { runEda } from './runner.js';
import type { EdaCommandNode, EdaCommandTree } from './types.js';

// 命令树基本不随运行变化，缓存 10 分钟；版本升级后调用方可用 refresh 强制重取。
const CACHE_TTL_MS = 10 * 60 * 1000;

const TOP_LEVEL_LINE = /^ {2}(\S+)(?: {2,})(.+)$/;
// 子命令固定 4 空格缩进，且命令名可能带 `session/` 这样的分组标记（旧解析漏判的正是这类行）。
const SUB_COMMAND_LINE = /^ {4,}(\S+)(?: {2,})(.+)$/;
const VERSION_LINE = /^JLCEDA Pro\s+(\S+)/;

interface MutableNode {
  name: string;
  summary: string;
  kind: 'command' | 'group';
  children: EdaCommandNode[];
}
/**
 * 解析 `LCEDA-Pro --help` 文本，输出顶层命令与嵌套子命令。
 * 只认 Commands 段落：遇到空行或非缩进行即结束，避免把 Global flags 的说明当命令。
 */
export function parseCommandHelp(helpText: string): EdaCommandTree {
  const lines = helpText.split(/\r?\n/);
  const versionMatch = VERSION_LINE.exec(lines[0] ?? '');

  const commands: MutableNode[] = [];
  let inCommands = false;
  let currentGroup: MutableNode | null = null;

  for (const line of lines) {
    if (!inCommands) {
      if (line.trim() === 'Commands:') inCommands = true;
      continue;
    }
    if (line.trim() === '') break;

    const sub = SUB_COMMAND_LINE.exec(line);
    if (sub) {
      const [, rawName, summary] = sub;
      if (!rawName || !summary) continue;
      const node: MutableNode = { name: rawName.replace(/\/$/, ''), summary: summary.trim(), kind: 'command', children: [] };
      if (currentGroup) {
        currentGroup.children.push(node);
      } else {
        // 结构异常（子命令出现在分组之前）：按顶层命令保留，不丢信息也不猜父级。
        commands.push(node);
      }
      continue;
    }

    const top = TOP_LEVEL_LINE.exec(line);
    if (top) {
      const [, rawName, summary] = top;
      if (!rawName || !summary) continue;
      const isGroup = rawName.endsWith('/');
      const node: MutableNode = {
        name: rawName.replace(/\/$/, ''),
        summary: summary.trim(),
        kind: isGroup ? 'group' : 'command',
        children: [],
      };
      commands.push(node);
      currentGroup = isGroup ? node : null;
    }
  }

  if (commands.length === 0) {
    throw new AppError(502, '无法从 EDA CLI 帮助文本中解析出命令列表', 'EDA_HELP_UNPARSABLE');
  }

  return {
    version: versionMatch?.[1] ?? 'unknown',
    commands: commands.map(toReadonly),
    capturedAt: new Date().toISOString(),
  };
}

function toReadonly(node: EdaCommandNode): EdaCommandNode {
  return {
    name: node.name,
    summary: node.summary,
    kind: node.kind,
    children: node.children.map(toReadonly),
  };
}

let cache: { tree: EdaCommandTree; at: number } | null = null;

/** 读取命令树（带缓存）。CLI 不可用时抛 503，由路由层统一转成错误信封。 */
export async function discoverCommands(refresh = false): Promise<EdaCommandTree> {
  if (!refresh && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.tree;
  }
  const result = await runEda(['--help'], { timeoutMs: 30_000 });
  const tree = parseCommandHelp(result.stdout);
  cache = { tree, at: Date.now() };
  return tree;
}
