// 冒烟脚本共用的临时端口工具。
//
// 事实依据：本机 3002 端口实测被另一个服务占用（返回 `code:40101 / No authorization token`
// 的非本项目 JSON），硬编码端口会让子实例 bind 失败、健康检查却打到别人身上，
// 最终表现成"供应商未配置"这种假故障。因此一律动态取空闲端口，并校验健康检查确实是本项目。

import { createServer } from 'node:net';

/** 取一个当前空闲的本地端口（listen(0) 后立即释放，交给子进程绑定）。 */
export async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((done) => server.close(done));
  if (!port) throw new Error('未能取得空闲端口');
  return port;
}

/**
 * 等子实例就绪。
 * 只认本项目健康检查（`data.service === 'jlc-eda-agent-server'`），
 * 否则端口被别人占用时会误判"已就绪"，把别人的 401 当成自己的配置问题。
 */
export async function waitForServer(port, getLog = () => '', timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) {
        const payload = await response.json().catch(() => null);
        if (payload?.data?.service === 'jlc-eda-agent-server') return payload;
      }
    } catch {
      // 还没起来
    }
    if (Date.now() > deadline) {
      throw new Error(`临时后端未在 ${timeoutMs / 1000}s 内就绪（端口 ${port}）：${String(getLog()).slice(-400)}`);
    }
    await new Promise((done) => setTimeout(done, 300));
  }
}
