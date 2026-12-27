import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { buildEvidenceBundle } from './service.js';
import { listTaskSteps } from '../tasks/service.js';

export const evidenceRouter = Router();

evidenceRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

evidenceRouter.get(
  '/:id/steps',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const steps = await listTaskSteps(userId, req.params.id ?? '');
    res.json({ ok: true, data: { items: steps } });
  }),
);

evidenceRouter.get(
  '/:id/evidence',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const bundle = await buildEvidenceBundle(userId, req.params.id ?? '');
    res.json({ ok: true, data: bundle });
  }),
);
