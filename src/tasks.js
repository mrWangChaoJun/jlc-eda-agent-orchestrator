import { sha256 } from './evidence.js';

export const TASKS = [
  {
    id: 'T01',
    title: '环境探测与 CLI 能力发现',
    prompt: '检测本机嘉立创 EDA 专业版安装与 CLI 能力：先调用 detect，再调用 help 获取命令清单，最后 finish 并摘要发行版、版本、可执行文件路径与命令数量。',
    outputs: { 'artifacts/environment.json': 'detect 与 help 的结构化摘要' },
    expected: [
      'detect.ok=true 且 distribution 为 lceda-pro 或 easyeda-pro',
      'version、executable、commands 均存在且命令数 ≥ 3',
      '未执行禁用命令，会话已清理',
    ],
  },
  {
    id: 'T02',
    title: '.eprj3 工程读取与导出',
    prompt: '打开给定 .eprj3 工程，先 help 发现命令，再导出 netlist、BOM、Gerber 到 artifacts/netlist.txt、artifacts/bom.csv、artifacts/gerber.gbr，核对文件非空后 finish。',
    outputs: {
      'artifacts/netlist.txt': '网表导出',
      'artifacts/bom.csv': 'BOM 导出',
      'artifacts/gerber.gbr': 'Gerber 导出',
    },
    expected: [
      '三类产物均存在、非空且含对应格式标志',
      '导出命令退出码为 0 且 CLI 信封 ok=true',
      '本轮创建的会话已全部 --destroy 关闭',
    ],
  },
  {
    id: 'T03',
    title: '自然语言生成电路',
    prompt: '做一块锂电池供电的 555 呼吸灯板，要能 Type-C 充电。先 help 发现命令，生成并保存新工程 artifacts/breath555.eprj3，再导出 artifacts/netlist.txt 与 artifacts/bom.csv，最后 finish。',
    outputs: {
      'artifacts/breath555.eprj3': '新工程文件',
      'artifacts/netlist.txt': '网表导出',
      'artifacts/bom.csv': 'BOM 导出',
    },
    expected: [
      '新 .eprj3 存在且非空，可被 CLI 打开',
      '网表与 BOM 存在且非空，器件数 ≥ 6、网络数 ≥ 4',
      '完整保留工具调用序列与命令输出',
    ],
  },
  {
    id: 'T04',
    title: '增量改版（扩展）',
    prompt: '在给定原工程上做增量改版：先把原工程网表导出为 artifacts/before/netlist.txt；再把供电改为 5V Type-C 直接供电并保持 LED 限流约束，不新建替代工程；导出改版后 artifacts/after/netlist.txt 与 artifacts/after/bom.csv，写入 artifacts/diff.json 记录 changed 与 locked 字段，最后 finish。',
    outputs: {
      'artifacts/before/netlist.txt': '改版前网表',
      'artifacts/after/netlist.txt': '改版后网表',
      'artifacts/after/bom.csv': '改版后 BOM',
      'artifacts/diff.json': '变更记录与锁定约束核验',
    },
    expected: [
      '改版前后网表均存在且内容不同',
      '锁定约束 R1（LED 限流）在改版前后均存在',
      'diff.json 存在且含 changed / locked 字段',
    ],
  },
];

export const SUITE_HASH = sha256(JSON.stringify(TASKS.map(({ id, prompt, outputs, expected }) => ({ id, prompt, outputs, expected }))));

export function getTask(id) {
  const task = TASKS.find((t) => t.id === id);
  if (!task) throw new Error(`unknown case: ${id}`);
  return task;
}
