// 环境变量读取与校验：关键项缺失时立即失败，避免运行期才暴露。

export interface AppEnv {
  readonly nodeEnv: 'development' | 'production' | 'test';
  readonly port: number;
  readonly databaseUrl: string;
  readonly jwtSecret: string;
  readonly corsOrigin: string;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}，请参考 server/.env.example`);
  return value;
}

export const env: AppEnv = {
  nodeEnv: (process.env.NODE_ENV as AppEnv['nodeEnv']) ?? 'development',
  port: Number(process.env.PORT ?? 3001),
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET'),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
};
