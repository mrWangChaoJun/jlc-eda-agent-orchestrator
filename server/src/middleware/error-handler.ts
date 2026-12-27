import type { NextFunction, Request, Response } from 'express';

// 统一错误类型：业务错误带状态码与错误码，其余一律 500。
export class AppError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = 'APP_ERROR',
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    ok: false,
    error: { code: 'NOT_FOUND', message: `未找到路由 ${req.method} ${req.path}` },
  });
}

export function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (error instanceof AppError) {
    res.status(error.status).json({ ok: false, error: { code: error.code, message: error.message } });
    return;
  }
  console.error('[server] 未处理异常:', error);
  res.status(500).json({
    ok: false,
    error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' },
  });
}
