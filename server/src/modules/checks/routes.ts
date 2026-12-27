import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { assertTaskId, getTask } from '../tasks/service.js';
import { requireOwnedSession } from '../eda/session.js';
import { runCheckReport } from './service.js';
import type { CheckKind } from './types.js';

export const checksRouter = Router();

checksRouter.use(requireAuth);

const KINDS: readonly CheckKind[] = ['format', 'erc', 'drc', 'netcheck'];

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

function parseKinds(raw: unknown): CheckKind[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new AppError(400, 'kinds 必须是数组', 'INVALID_BODY');
  const kinds: CheckKind[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !KINDS.includes(item as CheckKind)) {
      throw new AppError(400, `未知检查类型：${String(item)}；可选 ${KINDS.join(', ')}`, 'INVALID_BODY');
    }
    kinds.push(item as CheckKind);
  }
  return kinds;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, `${field} 必须是非空字符串`, 'INVALID_BODY');
  }
  return value.trim();
}

checksRouter.post(
  '/:id/checks',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = optionalString(body.sessionId, 'sessionId');
    if (sessionId) requireOwnedSession(userId, sessionId);

    const input = {
      taskId,
      kinds: parseKinds(body.kinds),
      sourceFile: optionalString(body.sourceFile, 'sourceFile'),
      sessionId,
      documentUuid: optionalString(body.documentUuid, 'documentUuid'),
      pcbDocumentUuid: optionalString(body.pcbDocumentUuid, 'pcbDocumentUuid'),
      netlistArtifactId: optionalString(body.netlistArtifactId, 'netlistArtifactId'),
    };

    const { report, artifact } = await runCheckReport(userId, input);
    res.status(201).json({ ok: true, data: { report, artifact } });
  }),
);
