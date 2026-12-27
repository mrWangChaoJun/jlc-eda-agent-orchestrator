import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFile } from '../src/cli.js';

describe('NC-02 · Electron 宿主变量不得让 EDA CLI 退化为 Node 运行时', () => {
  it('execFile 剥离 ELECTRON_RUN_AS_NODE 与 NODE_OPTIONS', async () => {
    const prevElectron = process.env.ELECTRON_RUN_AS_NODE;
    const prevNodeOptions = process.env.NODE_OPTIONS;
    process.env.ELECTRON_RUN_AS_NODE = '1';
    process.env.NODE_OPTIONS = '--require=/nonexistent/shim.cjs';
    try {
      const proc = await execFile(process.execPath, [
        '-e',
        'process.stdout.write(JSON.stringify({ electron: process.env.ELECTRON_RUN_AS_NODE ?? null, options: process.env.NODE_OPTIONS ?? null }))',
      ]);
      assert.equal(proc.exitCode, 0, proc.stderr);
      assert.deepEqual(JSON.parse(proc.stdout), { electron: null, options: null });
    } finally {
      if (prevElectron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = prevElectron;
      if (prevNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevNodeOptions;
    }
  });
});
