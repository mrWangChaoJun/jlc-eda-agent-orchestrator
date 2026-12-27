import { Router } from 'express';
import { asyncHandler } from '../../lib/async-handler.js';
import { AppError } from '../../middleware/error-handler.js';
import { requireAuth } from '../../middleware/auth.js';
import { login, register } from './service.js';

export const authRouter = Router();

function readCredentials(body: unknown): { email: string; password: string } {
  const { email, password } = (body ?? {}) as Record<string, unknown>;
  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new AppError(400, 'email 与 password 必填', 'INVALID_BODY');
  }
  return { email, password };
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const session = await register(readCredentials(req.body));
    res.status(201).json({ ok: true, data: session });
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const session = await login(readCredentials(req.body));
    res.json({ ok: true, data: session });
  }),
);

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ ok: true, data: req.user });
});
