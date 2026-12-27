import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { artifactRoot, isArtifactPayload, saveArtifact } from './artifacts.js';
import { detectExportCapabilities, describeApiClass, searchApi } from './capabilities.js';
import { probeCliPath } from './cli.js';
import { discoverCommands } from './discover.js';
import { runTaskOperation } from './instrumentation.js';
import { listOperations, runOperation } from './operations.js';
import { closeSession, listClientSessions, openSession, requireOwnedSession, sessionRegistrySnapshot } from './session.js';
import { getTask } from '../tasks/service.js';
import type { EdaRunMode } from './session.js';

export const edaRouter = Router();

edaRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

function readString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, `${key} 必须是非空字符串`, 'INVALID_BODY');
  }
  return value.trim();
}

function readBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new AppError(400, `${key} 必须是布尔值`, 'INVALID_BODY');
  }
  return value;
}

function readBody(req: Request): Record<string, unknown> {
  const body = req.body as unknown;
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, '请求体必须是 JSON 对象', 'INVALID_BODY');
  }
  return body as Record<string, unknown>;
}

function readMode(body: Record<string, unknown>): EdaRunMode | undefined {
  const mode = readString(body, 'mode');
  if (mode === undefined) return undefined;
  if (mode !== 'online' && mode !== 'half_offline' && mode !== 'offline') {
    throw new AppError(400, 'mode 仅支持 online / half_offline / offline', 'INVALID_BODY');
  }
  return mode;
}

// 桥接层自检：客户端是否可用、命令树是否解析正确、当前有哪些会话、暴露了哪些操作。
edaRouter.get(
  '/preflight',
  asyncHandler(async (req, res) => {
    currentUserId(req);
    const cliPath = probeCliPath();

    let commandTree: Awaited<ReturnType<typeof discoverCommands>> | null = null;
    let commandTreeError: string | null = null;
    if (cliPath) {
      try {
        commandTree = await discoverCommands();
      } catch (error) {
        commandTreeError = error instanceof Error ? error.message : String(error);
      }
    }

    let clientSessions: unknown = null;
    let clientSessionsError: string | null = null;
    if (cliPath) {
      try {
        clientSessions = await listClientSessions();
      } catch (error) {
        clientSessionsError = error instanceof Error ? error.message : String(error);
      }
    }

    res.json({
      ok: true,
      data: {
        cli: {
          path: cliPath,
          available: Boolean(cliPath),
          version: commandTree?.version ?? null,
          commandTreeError,
          commands: commandTree?.commands ?? [],
        },
        operations: listOperations().map((operation) => ({
          name: operation.name,
          summary: operation.summary,
          allowedArgs: operation.allowedArgs,
          timeoutMs: operation.timeoutMs,
        })),
        sessions: {
          registry: sessionRegistrySnapshot(),
          client: clientSessions,
          clientError: clientSessionsError,
        },
        artifacts: { root: artifactRoot() },
        checkedAt: new Date().toISOString(),
      },
    });
  }),
);

// 导出能力矩阵：以编辑器 API 文档为准，避免前端写死“这个版本应该支持什么”。
edaRouter.get(
  '/capabilities',
  asyncHandler(async (req, res) => {
    currentUserId(req);
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const exports = await detectExportCapabilities(refresh);
    res.json({
      ok: true,
      data: { exports, checkedAt: new Date().toISOString() },
    });
  }),
);

// 编辑器 API 查询：?search= 关键词检索，或 ?class= 查看某类的方法清单。
edaRouter.get(
  '/api',
  asyncHandler(async (req, res) => {
    currentUserId(req);
    const keyword = typeof req.query.search === 'string' ? req.query.search : undefined;
    const className = typeof req.query.class === 'string' ? req.query.class : undefined;
    if (keyword && className) {
      throw new AppError(400, 'search 与 class 不能同时使用', 'INVALID_BODY');
    }
    if (!keyword && !className) {
      throw new AppError(400, '请提供 search 或 class 参数', 'INVALID_BODY');
    }
    if (className !== undefined) {
      const name = className.trim();
      if (name.length === 0 || name.length > 64) {
        throw new AppError(400, 'class 需为 1-64 个字符的类名', 'INVALID_BODY');
      }
      res.json({ ok: true, data: await describeApiClass(name) });
      return;
    }
    res.json({ ok: true, data: await searchApi(keyword ?? '') });
  }),
);

// 打开（或复用）会话；返回 sessionId，后续 invoke 都必须带上它。
edaRouter.post(
  '/open',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const body = readBody(req);
    const session = await openSession({
      userId,
      projectPath: readString(body, 'projectPath'),
      headless: readBoolean(body, 'headless'),
      mode: readMode(body),
      reuse: readBoolean(body, 'reuse'),
    });
    res.status(session.reused ? 200 : 201).json({ ok: true, data: session });
  }),
);

// 执行白名单操作：operation 决定脚本内容，args 只允许该操作声明的字段。
edaRouter.post(
  '/invoke',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const body = readBody(req);
    const sessionId = readString(body, 'sessionId');
    if (!sessionId) throw new AppError(400, 'sessionId 必填', 'INVALID_BODY');
    const operation = readString(body, 'operation');
    if (!operation) throw new AppError(400, 'operation 必填', 'INVALID_BODY');

    // 归属校验：不允许借他人会话执行脚本。
    requireOwnedSession(userId, sessionId);

    const timeoutRaw = body.timeoutMs;
    if (timeoutRaw !== undefined && typeof timeoutRaw !== 'number') {
      throw new AppError(400, 'timeoutMs 必须是数字', 'INVALID_BODY');
    }

    // 带 taskId 时走证据链路：写 tool_calls、登记 artifacts；不带则保持无状态行为。
    const taskId = readString(body, 'taskId');
    if (taskId) {
      await getTask(userId, taskId);
      const recorded = await runTaskOperation(
        { taskId },
        {
          sessionId,
          operation,
          args: body.args,
          ...(typeof timeoutRaw === 'number' ? { timeoutMs: timeoutRaw } : {}),
        },
      );
      res.json({
        ok: true,
        data: {
          sessionId,
          operation,
          artifact: recorded.artifact,
          artifactRow: recorded.artifactRow,
          result: recorded.artifact ? null : recorded.value,
        },
      });
      return;
    }

    const value = await runOperation({
      sessionId,
      operation,
      args: body.args,
      ...(typeof timeoutRaw === 'number' ? { timeoutMs: timeoutRaw } : {}),
    });

    // 导出类操作回传的是文件字节：落盘后只返回元信息，避免大 payload 走 JSON 响应。
    if (isArtifactPayload(value)) {
      const artifact = await saveArtifact({ operation, payload: value });
      res.json({ ok: true, data: { sessionId, operation, artifact } });
      return;
    }
    res.json({ ok: true, data: { sessionId, operation, result: value } });
  }),
);

// 关闭并销毁会话，释放隐藏窗口占用的 renderer。
edaRouter.post(
  '/close',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const body = readBody(req);
    const sessionId = readString(body, 'sessionId');
    if (!sessionId) throw new AppError(400, 'sessionId 必填', 'INVALID_BODY');
    const result = await closeSession(userId, sessionId);
    res.json({ ok: true, data: result });
  }),
);
