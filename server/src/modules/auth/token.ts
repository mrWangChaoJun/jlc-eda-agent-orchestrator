import { SignJWT, jwtVerify } from 'jose';
import { env } from '../../config/env.js';

const ISSUER = 'jlc-eda-agent';
const TTL = '12h';
const secret = new TextEncoder().encode(env.jwtSecret);

export interface TokenPayload {
  readonly userId: string;
  readonly email: string;
  readonly role: 'admin' | 'member';
}

export async function signToken(payload: TokenPayload): Promise<string> {
  return new SignJWT({ userId: payload.userId, email: payload.email, role: payload.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(TTL)
    .sign(secret);
}

export async function verifyToken(token: string): Promise<TokenPayload> {
  const { payload } = await jwtVerify(token, secret, { issuer: ISSUER });
  return {
    userId: String(payload.userId),
    email: String(payload.email),
    role: payload.role === 'admin' ? 'admin' : 'member',
  };
}
