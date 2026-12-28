import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { createTask, getTask, listTasks, listTaskSteps } from './service.js';

export const tasksRouter = Router();

tasksRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

function readBody(req: Request): Record<string, unknown> {
  const body = req.body as unknown;
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, '请求体必须是 JSON 对象', 'INVALID_BODY');
  }
  return body as Record<string, unknown>;
}

function readPaging(req: Request): { limit: number; offset: number } {
  const limitRaw = req.query.limit;
  const offsetRaw = req.query.offset;
  const limit = limitRaw === undefined ? 20 : Number(limitRaw);
  const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError(400, 'limit 需为 1-100 的整数', 'INVALID_BODY');
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new AppError(400, 'offset 需为非负整数', 'INVALID_BODY');
  }
  return { limit, offset };
}

tasksRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const body = readBody(req);
    if (typeof body.title !== 'string') {
      throw new AppError(400, 'title 必填且为字符串', 'INVALID_BODY');
    }
    const task = await createTask({ userId, title: body.title, spec: body.spec });
    res.status(201).json({ ok: true, data: task });
  }),
);

tasksRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const { limit, offset } = readPaging(req);
    const rows = await listTasks({ userId, limit, offset });
    res.json({ ok: true, data: { items: rows, limit, offset } });
  }),
);

tasksRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = req.params.id ?? '';
    const task = await getTask(userId, taskId);
    // 详情带步骤摘要（计划 T1.5）：一次请求就能渲染时间线，与 /steps、证据包同源。
    const steps = await listTaskSteps(userId, taskId);
    res.json({ ok: true, data: { ...task, steps } });
  }),
);
