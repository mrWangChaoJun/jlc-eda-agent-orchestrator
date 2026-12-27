import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { recordStep } from '../evidence/recorder.js';
import { getProvider, listProviders } from '../providers/openai.js';
import { extractSpec } from '../providers/extract.js';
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

// 自然语言需求 → CircuitSpec。真正调用大模型，并把这次调用写进 model_runs 留痕。
// 缺字段时不猜：返回 400 + issues + 模型原文预览，由调用方补齐需求。
generateRouter.post(
  '/:id/spec',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    if (prompt.length === 0 || prompt.length > 2000) {
      throw new AppError(400, 'prompt 需为 1-2000 个字符', 'INVALID_BODY');
    }

    // 不指定供应商时取第一个已配置的；一个都没有就直接 409，不做无模型降级。
    const providerName = typeof body.provider === 'string' ? body.provider.trim() : '';
    const provider = providerName
      ? getProvider(providerName)
      : listProviders().find((item) => item.isConfigured());
    if (!provider) {
      throw new AppError(409, '没有可用的模型供应商：请配置 OPENAI_API_KEY 等环境变量', 'PROVIDER_NOT_CONFIGURED');
    }
    if (!provider.isConfigured()) {
      throw new AppError(409, `${provider.name} 未配置密钥，无法调用`, 'PROVIDER_NOT_CONFIGURED');
    }

    const extracted = await recordStep({ taskId, node: 'spec_extract', input: { prompt, provider: provider.name } }, (handle) =>
      extractSpec({ provider, prompt, handle }),
    );

    if (!extracted.spec) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'SPEC_INCOMPLETE',
          message: `模型抽取的需求不完整（${extracted.issues.length} 项），请补充需求描述后重试`,
          details: { issues: extracted.issues, provider: extracted.provider, model: extracted.model, rawPreview: extracted.rawPreview },
        },
      });
      return;
    }

    res.status(201).json({ ok: true, data: { spec: extracted.spec, provider: extracted.provider, model: extracted.model, latencyMs: extracted.latencyMs } });
  }),
);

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
