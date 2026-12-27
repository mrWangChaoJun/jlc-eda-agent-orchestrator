import type { NextFunction, Request, RequestHandler, Response } from 'express';

// Express 4 不会自动捕获 async 异常，统一包一层转交给 errorHandler。
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
