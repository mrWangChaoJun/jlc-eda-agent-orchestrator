import { Router } from 'express';
import { pool } from '../../db/client.js';
import { asyncHandler } from '../../lib/async-handler.js';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  res.json({
    ok: true,
    data: {
      service: 'jlc-eda-agent-server',
      uptimeSeconds: Math.round(process.uptime()),
      nodeVersion: process.version,
      checkedAt: new Date().toISOString(),
    },
  });
});

// 只读探活：确认业务库连通，供部署与前端自检使用。
healthRouter.get(
  '/health/db',
  asyncHandler(async (_req, res) => {
    try {
      await pool.query('select 1');
      res.json({ ok: true, data: { database: 'up' } });
    } catch (error) {
      res.status(503).json({
        ok: false,
        error: { code: 'DATABASE_DOWN', message: error instanceof Error ? error.message : '数据库不可用' },
      });
    }
  }),
);
