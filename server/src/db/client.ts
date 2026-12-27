import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import * as schema from './schema.js';

// 单一连接池；进程退出时由 index.ts 负责关闭。
export const pool = new Pool({ connectionString: env.databaseUrl, max: 10 });

export const db = drizzle(pool, { schema });
