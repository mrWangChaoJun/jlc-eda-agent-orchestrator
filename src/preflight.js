// 真实 API 测试前的就绪自检：只做只读探测，不调用模型、不创建编辑器会话。
import { detect, discoverCommands, runCli } from './cli.js';

export function assessPreflight({ detector, commands = [], doctor = null }) {
  const value = doctor?.json?.value ?? null;
  const checks = [
    { name: 'detector_ok', pass: detector?.ok === true, detail: detector?.ok ? '官方检测器返回 ok:true' : '检测器未找到可用安装' },
    { name: 'edition_supported', pass: ['lceda-pro', 'easyeda-pro'].includes(detector?.distribution), detail: String(detector?.distribution || 'unknown') },
    { name: 'version_known', pass: !!detector?.version, detail: String(detector?.version || 'unknown') },
    { name: 'commands_discovered', pass: commands.length >= 3, detail: `从 --help 动态发现 ${commands.length} 条命令` },
    { name: 'cli_bridge_connected', pass: doctor?.ok === true && value?.connected === true, detail: value ? `endpoint=${value.endpoint || '-'} connected=${value.connected}` : 'doctor 未执行或失败' },
    { name: 'bridge_version_match', pass: value?.versionMatch === true, detail: String(value?.bridgeVersion || 'unknown') },
  ];
  return { version: 'preflight/1', ok: checks.every((c) => c.pass), checks };
}

export async function runPreflight({ skillDir } = {}) {
  const detector = await detect({ skillDir });
  const commands = detector.ok ? await discoverCommands(detector.executable) : [];
  const doctor = detector.ok
    ? await runCli({ executable: detector.executable, args: ['doctor'], allowedCommands: commands })
    : null;
  const assessment = assessPreflight({ detector, commands, doctor });
  return {
    ...assessment,
    detectedAt: new Date().toISOString(),
    client: {
      distribution: detector.distribution || '', edition: detector.edition || '',
      version: detector.version || '', executable: detector.executable || '',
      onPath: !!detector.onPath, warnings: detector.warnings || [],
    },
    commands,
    bridge: doctor?.json?.value ?? null,
    apiKeyConfigured: false,
    note: '本命令不读取也不调用任何模型 API Key；仅完成本机 EDA CLI 只读自检。',
  };
}
