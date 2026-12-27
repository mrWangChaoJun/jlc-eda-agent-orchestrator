import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { getTask, assertTaskId } from '../tasks/service.js';
import { runRepair } from './service.js';

export const repairRouter = Router();

repairRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, `${field} 必填`, 'INVALID_BODY');
  }
  return value.trim();
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, field);
}

repairRouter.post(
  '/:id/repair',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await runRepair({
      userId,
      taskId,
      projectPath: requiredString(body.projectPath, 'projectPath'),
      baselineArtifactId: requiredString(body.baselineArtifactId, 'baselineArtifactId'),
      documentUuid: optionalString(body.documentUuid, 'documentUuid'),
      sessionId: optionalString(body.sessionId, 'sessionId'),
    });
    res.status(201).json({ ok: true, data: result });
  }),
);
