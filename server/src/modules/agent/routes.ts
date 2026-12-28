import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { assertTaskId } from '../tasks/service.js';
import { AGENT_STAGES, runAgent } from './service.js';

export const agentRouter = Router();

agentRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

// 阶段定义给前端渲染流程用：顺序、中文名都在服务端定，避免前后端各写一份。
agentRouter.get('/agent/stages', (_req, res) => {
  res.json({ ok: true, data: { items: AGENT_STAGES } });
});

// 一句话需求 → 抽取 → 校验 → 生成 → 自检 → 验收表。整条链路的每个阶段都写 task_steps。
agentRouter.post(
  '/:id/agent',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');

    const body = (req.body ?? {}) as Record<string, unknown>;
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    const providerName = typeof body.provider === 'string' ? body.provider : undefined;

    const outcome = await runAgent({ userId, taskId, prompt, providerName });
    if (!outcome.ok) {
      res.status(outcome.failure.status).json({
        ok: false,
        error: {
          code: outcome.failure.code,
          message: outcome.failure.message,
          // 结构化结果统一放 details：stages 说明卡在哪，nextAction 说明该改什么。
          details: { ...outcome.failure.details, nextAction: outcome.failure.nextAction },
        },
      });
      return;
    }
    res.status(201).json({ ok: true, data: outcome.result });
  }),
);
