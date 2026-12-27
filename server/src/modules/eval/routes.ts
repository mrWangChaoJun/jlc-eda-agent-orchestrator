import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { assertTaskId, getTask } from '../tasks/service.js';
import { providerStatuses } from '../providers/openai.js';
import { buildAcceptanceReport, runMatrix } from './service.js';

/** 挂在 /api/eval 下：矩阵跑批与供应商状态。 */
export const evalRouter = Router();
/** 挂在 /api/tasks 下：单任务验收表。 */
export const acceptanceRouter = Router();

evalRouter.use(requireAuth);
acceptanceRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

evalRouter.get(
  '/providers',
  asyncHandler(async (_req, res) => {
    res.json({ ok: true, data: { items: providerStatuses() } });
  }),
);

evalRouter.post(
  '/matrix',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await runMatrix(userId, body.spec);
    res.status(201).json({ ok: true, data: result });
  }),
);

acceptanceRouter.get(
  '/:id/acceptance',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);
    const report = await buildAcceptanceReport(userId, taskId);
    res.json({ ok: true, data: report });
  }),
);
