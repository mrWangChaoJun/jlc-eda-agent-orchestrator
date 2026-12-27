# JLC EDA 多模型硬件设计编排 Agent

> 参赛话题：`#嘉立创EDA AI生态热身赛`

**赛事**：嘉立创EDA AI驱动硬件开发工具生态热身赛（2026-12-03 ~ 2027-02-12）
**赛道**：AI Agent 赛道（独立 Agent / Workflow，多模型验证）
**当前阶段**：M1–M3 实现完成（2026-12-23）；2026-12-26 补充赛事合规与方向选型依据文档；M4 真实 EDA/模型实测与演示视频待前置环境就绪

以嘉立创 EDA CLI 与 `.eprj3` 工程文件为起点，用一个**零第三方依赖**的 Node.js 编排 Agent，驱动官方 `easyeda-cli-skill` 完成「环境发现 → 工程导出 → 自然语言生成电路 → 增量改版」闭环，自动留存可复现证据并生成严格合规的多模型兼容性矩阵。

---

## 一、要解决什么问题

硬件设计 Agent 正在快速涌现，但存在一个实际空白：**缺少统一、可复现的验证手段**来判断「某个模型在嘉立创 EDA CLI 上到底能可靠完成哪些硬件设计任务」。

- 开发者凭感觉选模型，换模型后失败原因难以定位；
- 「支持某模型」的说法往往没有命令日志、产物文件和验收断言支撑；
- 赛事要求以同一作品版本、同一组测试样例实测多家厂商，按实测通过厂商数计兼容性加分，需要严谨证据链。

本项目的目标是把「模型能力 × EDA CLI 任务」变成一份**可运行、可复现、可审计的矩阵**，且整个过程真实经过本机 CLI 与磁盘产物，不用预设假结果代替运行。

---

## 二、架构与代码结构

```mermaid
flowchart LR
  A[标准化任务集<br/>T01-T04] --> B[Agent Loop<br/>受限自主 + 工具白名单]
  B --> C[Model Adapter<br/>OpenAI 兼容协议]
  B --> D[CLI Bridge<br/>官方检测器 + --help 动态发现]
  D --> E[JLCEDA Pro 桌面客户端<br/>内置 CLI / .eprj3]
  E --> F[Evidence Collector<br/>trace + 产物 SHA-256]
  F --> G[Verifier → Matrix<br/>matrix.json / REPORT.md]
```

| 文件 | 职责（单文件 ≤ 160 行） |
|---|---|
| `src/cli.js` | 官方检测脚本定位、`<exe> --help` 命令发现、白名单执行、危险命令拦截、会话归属与清理 |
| `src/model.js` | OpenAI 兼容 Chat Completions 适配器、API Key 环境变量注入、JSON 行动解析 |
| `src/agent.js` | 单 Agent 循环、工具契约（detect/help/cli/read/write/finish）、上下文裁剪 |
| `src/tasks.js` | T01–T04 固定提示词、固定输出路径与 `SUITE_HASH` |
| `src/evidence.js` | run 目录、`trace.jsonl`、产物 SHA-256 `manifest.json`、单轮中文报告 |
| `src/verify.js` | 逐项客观断言（退出码、信封、文件/格式、器件与网络数、锁定约束、会话清理） |
| `src/matrix.js` | 同 `commit` + 同 `suite_hash` 校验、仅统计实测通过厂商、生成 `matrix.json` 与中文 `REPORT.md` |
| `src/main.js` | 命令行入口：`detect` / `run` / `matrix` / `suite-hash` |

**设计取舍**：不引入 LangChain / AutoGen / 向量库 / 长期记忆；单 Agent + 确定性工具层 + 磁盘证据即可闭合，零依赖让评委可在任意 Node 20+ 环境一键复现。

---

## 三、安装与运行

### 3.1 前置条件

1. Node.js ≥ 20（本机 22.23.4 已验证）；
2. 安装[最新版嘉立创 EDA 专业版桌面客户端](https://lceda.cn/page/download)（CLI 需 v4.1.70+，推荐 v4.1.118+；浏览器版不支持 CLI）；
3. 安装官方 [easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill) 到 `~/.claude/skills/easyeda-cli`（或设置 `EASYEDA_SKILL_DIR`），验证：
   ```bash
   bash ~/.claude/skills/easyeda-cli/scripts/detect-easyeda-cli.sh --text
   ```
4. 真实模型验证：复制 `config/models.example.json` 为 `config/models.json`，填写实测模型版本，并通过环境变量提供 API Key（例如 `export DEEPSEEK_API_KEY=...`），**Key 不入库**。

### 3.2 一键复现测试（无需 EDA 客户端与 API Key）

```bash
npm run check     # 全部源码语法检查
npm test          # 22 项测试：T01–T04 端到端 + 安全护栏 + 门禁 + 矩阵口径
npm run simulate  # 用测试替身跑 T01–T04，输出 evidence/<run-id>/
```

> `npm test` 与 `npm run simulate` 使用显式**测试替身**（模拟 CLI 可执行文件 + 本地 OpenAI 兼容 HTTP 服务）走与生产**完全相同**的 Agent / 工具 / 证据 / 断言代码路径，用于验证编排器正确性与可复现性。其结果在 `input.json` / `result.json` 中标记 `simulated: true`，**被矩阵生成器自动排除，绝不计入赛事多模型兼容性加分**。

### 3.3 真实 EDA + 真实模型运行

```bash
npm run detect                                  # 确认本机 CLI 发行版/版本/路径
npm run preflight                               # 真实 API 前的只读就绪自检（不调用模型）
node src/main.js suite-hash                      # 输出当前样例集哈希
node src/main.js run --case T01 --provider deepseek --config config/models.json
node src/main.js run --case all --provider deepseek --config config/models.json --project /path/to/your.eprj3
node src/main.js matrix                          # 生成 matrix.json 与 REPORT.md
```

常用参数：`--case T01|T02|T03|T04|all`、`--provider <name>`、`--config <path>`、`--project <.eprj3 路径>`、`--evidence-root <path>`、`--skill-dir <path>`。

`preflight` 在配置 API Key **之前**运行：调用官方检测器、`--help` 动态发现命令与 `doctor` 探活桥接，输出 6 项断言的结构化 JSON；任一项失败即退出码 1。它只读、不创建编辑器会话、不读取密钥，专门用来把「环境没就绪」与「模型不行」区分开。

---

## 四、测试案例与预期结果（≥ 3 个可运行案例）

| 编号 | 案例 | 固定输入 | 运行命令 | 可核验预期结果 |
|---|---|---|---|---|
| T01 | 环境探测与 CLI 能力发现 | 本机安装环境 | `node src/main.js run --case T01 --provider deepseek --config config/models.json` | `environment.json` 中 `ok=true`，发行版为 `lceda-pro`/`easyeda-pro`，版本/路径存在，动态发现命令 ≥ 3 条，无禁用命令 |
| T02 | `.eprj3` 读取与导出 | `--project` 指定的 `.eprj3` | `node src/main.js run --case T02 --provider deepseek --config config/models.json` | `netlist.txt` / `bom.csv` / `gerber.gbr` 均存在非空且含格式标志；退出码 0、信封 `ok=true`；本轮会话全部 `--destroy` 关闭 |
| T03 | 自然语言生成电路 | 固定提示词「做一块锂电池供电的 555 呼吸灯板，要能 Type-C 充电」 | `node src/main.js run --case T03 --provider deepseek --config config/models.json` | 新工程 `breath555.eprj3` 存在非空；网表器件 ≥ 6、网络 ≥ 4；工具调用序列与命令输出完整留存 |
| T04 | 增量改版（扩展） | 原工程 + 「改为 5V Type-C 直接供电并保持 LED 限流约束」 | `node src/main.js run --case T04 --provider deepseek --config config/models.json` | 改版前后网表均存在且内容不同；锁定约束 `R1` 前后均存在；`diff.json` 含 `changed`/`locked` 字段 |

详细规格与断言见 [tests/CASES.md](tests/CASES.md)，逐项验收依据见 [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)。

---

## 五、多模型兼容性验证口径（严格执行赛事规则）

1. 使用**同一作品版本（`git commit`）**和**同一组测试样例（`suite_hash`）**验证不同厂商；矩阵生成器强制校验，版本/样例不一致的运行会被排除并列出。
2. 只有 T01、T02、T03 全部断言 `PASS` 才计该厂商通过；T04 为扩展项；`FAIL` / `NOT_RUN` 如实保留，同一厂商只计一次。
3. 每家实测通过厂商须在 [docs/MODEL-MATRIX.md](docs/MODEL-MATRIX.md) 注明模型名称及版本、测试样例、预期结果、运行命令与证据目录（`evidence/<run-id>/`）。
4. 测试替身结果永远不计入矩阵；未安装客户端或未配置 API Key 时不预先声明任何厂商通过。

---

## 六、现有限制（如实声明）

- 嘉立创 EDA 专业版桌面客户端已安装（`lceda-pro` 4.1.140.8cc86230，`npm run detect` 实测 `ok:true`，`npm run preflight` 6/6 通过，真实 CLI 只读接入已验证）；但**尚未配置模型 API Key**，真实模型兼容性矩阵当前仍为 `NOT_RUN`（0 家通过）。
- 真实 `.eprj3` 导出命令与选项随客户端版本变化，Agent 每次会话均从本机 `--help` / `doc` 动态发现，不硬编码命令；若模型无法发现或执行，会如实记为 `FAIL` 并留存原始输出。
- 演示视频（M4）待真实环境就绪后按 [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md) 录制，简介须完整保留 `#嘉立创EDA AI生态热身赛`。

---

## 七、开发路线与真实记录

| 里程碑 | 内容 | 状态 |
|---|---|---|
| M0 立项 | 确定赛道与选题、建立公开仓库、立项书/验收表/案例规格 | ✅ 完成（`322da26`） |
| M1 计划与底座 | 开发计划 + CLI 桥接 + 模型适配器 + 证据采集 | ✅ 完成（见 Commit 历史） |
| M2 闭环与案例 | Agent 循环 + 断言器 + T01–T04 可运行测试 | ✅ 完成（`npm test` 22/22 PASS） |
| M3 矩阵与报告 | 同版本矩阵 + 中文报告 + CI + 文档同步 | ✅ 完成 |
| M4 实测与演示 | 安装客户端与密钥、跑真实多厂商矩阵、录制演示视频 | ⏳ 客户端与 preflight 已就绪，待配置 API Key 后实测（截止 2027-02-12） |

完整规划见 [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md)。

### 赛事合规与方向选型依据（2026-12-26 补充）

- [docs/COMPLIANCE-6-PITFALLS.md](docs/COMPLIANCE-6-PITFALLS.md)：灵感库「6 个不予立项情形」逐条分析，交叉核准活动主页参赛须知、作品提交要求、FAQ 与官方宣发文的判定口径，附立项前自检表。
- [docs/DIRECTION-SELECTION.md](docs/DIRECTION-SELECTION.md)：AI Agent 赛道 13 个参考方向的选型推演，核准官方《For AI: EasyEDA Pro Command-Line Client》与 `easyeda-cli-skill` 的能力边界。**该文档为通用推演，本仓库立项目标仍以 [docs/PROPOSAL.md](docs/PROPOSAL.md) 为准，未作变更。**
- 两份文档共同指向当前最大风险：坑 4「未实质接入嘉立创 EDA 工程」。客户端已安装且 `detect` 已 `ok:true`，但真实模型运行与真实产物仍为 `NOT_RUN`；如实标注 `simulated: true` 可防「预设假结果」，但**不能替代真实接入闭环**，M4 为必须项。

---

## 八、许可与致谢

- 本项目代码采用 [Apache-2.0](LICENSE) 许可；
- 运行时集成 [easyeda/easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill)（Apache-2.0），版权归原作者所有，本项目不复制其源码，仅按其官方说明安装并调用；
- 参赛作品的知识产权归创作者所有，并授权主办方按赛事须知用于宣传与成果展示。
