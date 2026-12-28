import express, { type Express } from 'express';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { agentRouter } from './modules/agent/routes.js';
import { artifactsRouter } from './modules/artifacts/routes.js';
import { authRouter } from './modules/auth/routes.js';
import { checksRouter } from './modules/checks/routes.js';
import { edaRouter } from './modules/eda/routes.js';
import { evidenceRouter } from './modules/evidence/routes.js';
import { acceptanceRouter, evalRouter } from './modules/eval/routes.js';
import { generateRouter } from './modules/generate/routes.js';
import { healthRouter } from './modules/health/routes.js';
import { repairRouter } from './modules/repair/routes.js';
import { revisionRouter } from './modules/revision/routes.js';
import { tasksRouter } from './modules/tasks/routes.js';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // 显式 CORS 白名单：只允许配置的前端源，不使用通配。
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', env.corsOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use('/api', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/eda', edaRouter);
  app.use('/api/tasks', tasksRouter);
  app.use('/api/tasks', evidenceRouter);
  app.use('/api/tasks', artifactsRouter);
  app.use('/api/tasks', checksRouter);
  app.use('/api/tasks', repairRouter);
  app.use('/api/tasks', revisionRouter);
  app.use('/api/tasks', generateRouter);
  app.use('/api/tasks', agentRouter);
  app.use('/api/tasks', acceptanceRouter);
  app.use('/api/eval', evalRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
