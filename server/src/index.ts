import 'dotenv/config';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/client.js';

const app = createApp();
const server = app.listen(env.port, () => {
  console.log(`[server] ${env.nodeEnv} 环境，监听 http://localhost:${env.port}`);
});

// 优雅退出：停止接收新请求并关闭连接池，避免残留连接。
async function shutdown(signal: string): Promise<void> {
  console.log(`[server] 收到 ${signal}，准备退出`);
  server.close();
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
