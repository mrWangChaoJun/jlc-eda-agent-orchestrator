import { defineConfig } from 'drizzle-kit';

// 仅用于生成/执行业务表迁移；LangGraph 官方表由 Agent Server 自行管理，不在此处声明。
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/jlc_agent',
  },
  strict: true,
  verbose: true,
});
