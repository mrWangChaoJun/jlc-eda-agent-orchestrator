import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { assertTaskId, getTask } from '../tasks/service.js';
import { runGeneration } from './service.js';
import { validateSpec } from './spec.js';

export const generateRouter = Router();

generateRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

// 需求 → 原理图生成。缺字段直接 400 并列出缺失项，不允许"猜测补齐"。
generateRouter.post(
  '/:id/generate',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const validation = validateSpec(body.spec);
    if (!validation.ok || !validation.spec) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'SPEC_INCOMPLETE',
          message: `需求信息不足，缺少 ${validation.issues.length} 项，请补齐后重试`,
          details: { issues: validation.issues },
        },
      });
      return;
    }

    const summary = await runGeneration(userId, taskId, validation.spec);
    res.status(201).json({ ok: true, data: summary });
  }),
);
