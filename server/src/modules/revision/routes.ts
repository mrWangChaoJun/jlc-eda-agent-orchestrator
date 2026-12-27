import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { requireOwnedSession } from '../eda/session.js';
import { assertTaskId, getTask } from '../tasks/service.js';
import { collectConstraints, listConstraints, verifyConstraints } from './constraints.js';
import { runRevise } from './revise.js';
import { diffArtifacts } from './service.js';

export const revisionRouter = Router();

revisionRouter.use(requireAuth);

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

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError(400, `${field} 必须是有限数字`, 'INVALID_BODY');
  }
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, field);
}

// 采集并锁定约束
revisionRouter.post(
  '/:id/constraints',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = optionalString(body.sessionId, 'sessionId');
    if (sessionId) requireOwnedSession(userId, sessionId);
    const minPins = body.criticalNetMinPins;
    if (minPins !== undefined && (typeof minPins !== 'number' || !Number.isInteger(minPins) || minPins < 2)) {
      throw new AppError(400, 'criticalNetMinPins 需为 >= 2 的整数', 'INVALID_BODY');
    }

    const result = await collectConstraints({
      userId,
      taskId,
      netlistArtifactId: requiredString(body.netlistArtifactId, 'netlistArtifactId'),
      sessionId,
      documentUuid: optionalString(body.documentUuid, 'documentUuid'),
      pcbDocumentUuid: optionalString(body.pcbDocumentUuid, 'pcbDocumentUuid'),
      ...(typeof minPins === 'number' ? { criticalNetMinPins: minPins } : {}),
    });
    res.status(201).json({ ok: true, data: result });
  }),
);

revisionRouter.get(
  '/:id/constraints',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);
    const rows = await listConstraints(taskId);
    res.json({ ok: true, data: { items: rows, total: rows.length } });
  }),
);

// 改版前后网表比对
revisionRouter.post(
  '/:id/revision/diff',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const diff = await diffArtifacts(userId, taskId, {
      beforeArtifactId: requiredString(body.beforeArtifactId, 'beforeArtifactId'),
      afterArtifactId: requiredString(body.afterArtifactId, 'afterArtifactId'),
    });
    res.json({ ok: true, data: diff });
  }),
);

// 最小差分改版：定点改值或添加带网络映射的元件，改完导出网表并做差分 + 锁定项校验
revisionRouter.post(
  '/:id/revise',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const projectPath = requiredString(body.projectPath, 'projectPath');
    const rawChanges = body.changes ?? [];
    const rawAdditions = body.additions ?? [];
    if (!Array.isArray(rawChanges) || !Array.isArray(rawAdditions)) {
      throw new AppError(400, 'changes 与 additions 必须是数组', 'INVALID_BODY');
    }
    const rawBoardOutline = body.boardOutline;
    let boardOutline: { widthDeltaMm: number } | undefined;
    if (rawBoardOutline !== undefined) {
      if (!rawBoardOutline || typeof rawBoardOutline !== 'object' || Array.isArray(rawBoardOutline)) {
        throw new AppError(400, 'boardOutline 必须是对象', 'INVALID_BODY');
      }
      boardOutline = {
        widthDeltaMm: requiredNumber((rawBoardOutline as Record<string, unknown>).widthDeltaMm, 'boardOutline.widthDeltaMm'),
      };
      if (boardOutline.widthDeltaMm === 0) throw new AppError(400, 'boardOutline.widthDeltaMm 不能为 0', 'INVALID_BODY');
    }
    if (rawChanges.length === 0 && rawAdditions.length === 0 && !boardOutline) {
      throw new AppError(400, 'changes、additions 与 boardOutline 不能同时为空', 'INVALID_BODY');
    }
    const changes = rawChanges.map((item) => {
      const change = (item ?? {}) as Record<string, unknown>;
      return {
        designator: requiredString(change.designator, 'changes[].designator'),
        value: requiredString(change.value, 'changes[].value'),
      };
    });
    const additions = rawAdditions.map((item) => {
      const addition = (item ?? {}) as Record<string, unknown>;
      if (!addition.netByPin || typeof addition.netByPin !== 'object' || Array.isArray(addition.netByPin)) {
        throw new AppError(400, 'additions[].netByPin 必须是对象', 'INVALID_BODY');
      }
      const netByPin = Object.fromEntries(
        Object.entries(addition.netByPin as Record<string, unknown>).map(([pin, net]) => [pin, requiredString(net, `additions[].netByPin.${pin}`)]),
      );
      if (Object.keys(netByPin).length === 0) throw new AppError(400, 'additions[].netByPin 不能为空', 'INVALID_BODY');
      const maxPins = addition.maxPins;
      if (maxPins !== undefined && (typeof maxPins !== 'number' || !Number.isInteger(maxPins) || maxPins < 1)) {
        throw new AppError(400, 'additions[].maxPins 必须是正整数', 'INVALID_BODY');
      }
      return {
        search: requiredString(addition.search, 'additions[].search'),
        designator: requiredString(addition.designator, 'additions[].designator'),
        value: requiredString(addition.value, 'additions[].value'),
        x: requiredNumber(addition.x, 'additions[].x'),
        y: requiredNumber(addition.y, 'additions[].y'),
        netByPin,
        footprintHint: optionalString(addition.footprintHint, 'additions[].footprintHint'),
        ...(typeof maxPins === 'number' ? { maxPins } : {}),
      };
    });

    const result = await runRevise({
      userId,
      taskId,
      projectPath,
      documentUuid: optionalString(body.documentUuid, 'documentUuid'),
      changes,
      additions,
      ...(boardOutline ? { boardOutline } : {}),
      pcbDocumentUuid: optionalString(body.pcbDocumentUuid, 'pcbDocumentUuid'),
      baselineArtifactId: optionalString(body.baselineArtifactId, 'baselineArtifactId'),
      sessionId: optionalString(body.sessionId, 'sessionId'),
    });
    res.status(201).json({ ok: true, data: result });
  }),
);

// 校验锁定项是否被破坏；有冲突返回 409，并列出冲突项
revisionRouter.post(
  '/:id/revision/verify',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const taskId = assertTaskId(req.params.id ?? '');
    await getTask(userId, taskId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sessionId = optionalString(body.sessionId, 'sessionId');
    if (sessionId) requireOwnedSession(userId, sessionId);

    const result = await verifyConstraints({
      userId,
      taskId,
      netlistArtifactId: requiredString(body.netlistArtifactId, 'netlistArtifactId'),
      sessionId,
      documentUuid: optionalString(body.documentUuid, 'documentUuid'),
      pcbDocumentUuid: optionalString(body.pcbDocumentUuid, 'pcbDocumentUuid'),
    });

    if (!result.ok) {
      res.status(409).json({
        ok: false,
        error: {
          code: 'LOCKED_CONSTRAINT_VIOLATED',
          message: `改版触碰了 ${result.conflicts.length} 项锁定约束`,
          details: { conflicts: result.conflicts, checkedCount: result.checkedCount, skipped: result.skipped },
        },
      });
      return;
    }
    res.json({ ok: true, data: result });
  }),
);
