import { Router } from 'express';
import type { Request } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { AppError } from '../../middleware/error-handler.js';
import { listTaskArtifactRows, readArtifactPreview, resolveArtifactFile, sha256OfFile } from './service.js';

export const artifactsRouter = Router();

artifactsRouter.use(requireAuth);

function currentUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) throw new AppError(401, '缺少登录态', 'UNAUTHORIZED');
  return userId;
}

artifactsRouter.get(
  '/:id/artifacts',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const rows = await listTaskArtifactRows(userId, req.params.id ?? '');
    res.json({ ok: true, data: { items: rows } });
  }),
);

artifactsRouter.get(
  '/:id/artifacts/:artifactId/preview',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const preview = await readArtifactPreview(userId, req.params.id ?? '', req.params.artifactId ?? '');
    res.json({
      ok: true,
      data: {
        artifact: preview.row,
        content: preview.content,
        truncated: preview.truncated,
        totalLines: preview.totalLines,
        delimiter: preview.delimiter,
      },
    });
  }),
);

artifactsRouter.get(
  '/:id/artifacts/:artifactId/download',
  asyncHandler(async (req, res) => {
    const userId = currentUserId(req);
    const resolved = await resolveArtifactFile(userId, req.params.id ?? '', req.params.artifactId ?? '');

    // 下载前复查哈希：文件被外部改动时不提供"看似正常"的下载。
    const actual = await sha256OfFile(resolved.absolutePath);
    if (actual !== resolved.sha256) {
      throw new AppError(409, `产物文件哈希与登记不一致：${resolved.row.fileName}`, 'ARTIFACT_HASH_MISMATCH');
    }
    res.download(resolved.absolutePath, resolved.row.fileName);
  }),
);
