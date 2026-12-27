import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { users } from '../../db/schema.js';
import { AppError } from '../../middleware/error-handler.js';
import { hashPassword, verifyPassword } from './password.js';
import { signToken, type TokenPayload } from './token.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

export interface AuthSession {
  readonly token: string;
  readonly user: TokenPayload;
}

function toSession(user: { id: string; email: string; role: 'admin' | 'member' }): Promise<AuthSession> {
  const payload: TokenPayload = { userId: user.id, email: user.email, role: user.role };
  return signToken(payload).then((token) => ({ token, user: payload }));
}

export async function register(input: { email: string; password: string }): Promise<AuthSession> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new AppError(400, '邮箱格式不合法', 'INVALID_EMAIL');
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(400, `密码至少 ${MIN_PASSWORD_LENGTH} 位`, 'WEAK_PASSWORD');
  }
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing.length > 0) throw new AppError(409, '该邮箱已注册', 'EMAIL_TAKEN');

  const [created] = await db
    .insert(users)
    .values({ email, passwordHash: await hashPassword(input.password) })
    .returning({ id: users.id, email: users.email, role: users.role });
  if (!created) throw new AppError(500, '创建用户失败', 'CREATE_FAILED');
  return toSession(created);
}

export async function login(input: { email: string; password: string }): Promise<AuthSession> {
  const email = input.email.trim().toLowerCase();
  const [found] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  // 无论用户是否存在都走一次哈希校验，避免通过响应时间枚举账号。
  const stored = found?.passwordHash ?? 'scrypt$00$00';
  const matched = await verifyPassword(input.password, stored);
  if (!found || !matched) throw new AppError(401, '邮箱或密码不正确', 'INVALID_CREDENTIALS');
  return toSession(found);
}
