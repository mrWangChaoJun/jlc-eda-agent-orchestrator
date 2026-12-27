import type { NextFunction, Request, Response } from 'express';
import { verifyToken } from '../modules/auth/token.js';

// Bearer Token 校验；失败统一 401，不区分“未带 token”与“token 失效”。
export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: '缺少访问令牌' } });
    return;
  }
  try {
    req.user = await verifyToken(token);
    next();
  } catch {
    res.status(401).json({ ok: false, error: { code: 'UNAUTHORIZED', message: '登录态无效或已过期' } });
  }
}
