# 开发目标与详细开发计划

> 参赛话题：`#嘉立创EDA AI生态热身赛`
> 赛事：嘉立创EDA AI驱动硬件开发工具生态热身赛（报名立项与提交 2026-12-03 ~ 2027-02-12）
> 赛道：AI Agent 赛道
> 版本：v1.0（2026-12-23）
> 角色说明：**按角色分阶段分析，非独立 Agent 实例**（当前运行环境不具备多 Agent 独立执行能力，由主理人按 10 个专业角色分阶段完成分析并汇编）。

---

## 0. 赛事硬约束 → 工程条款映射（严格执行）

| # | 赛事原文要求 | 本项目的强制条款 | 验收依据 |
|---|---|---|---|
| R1 | 赛事期间新建 GitHub 公开仓库，保留从项目启动起真实、连续 Commit/PR | 仓库 `mrWangChaoJun/jlc-eda-agent-orchestrator` 已于 2026-12-23 建立；每个里程碑独立提交，禁止一次性上传成品 | `git log` |
| R2 | 中文 README + 目标验收表 + 安装步骤、运行命令、各案例预期结果 | `README.md`、`docs/ACCEPTANCE.md`、`tests/CASES.md` 全部中文并逐项对齐 | 文档 |
| R3 | README.md 与演示视频简介完整保留 `#嘉立创EDA AI生态热身赛` | 所有对外文档与视频简介逐字保留该话题 | 文档 / 视频 |
| R4 | 至少 3 个可运行的测试案例 | 提供 T01–T04 共 4 个案例，`npm test` 可一键复现，固定输入 + 客观断言 | `tests/cases.test.js` |
| R5 | 须提供项目演示视频：使用场景、真实输入/操作/可核验结果、条件变化或异常处理、完成情况 | M4 录制并发布，简介含话题；脚本与核验点见 `docs/DEMO-SCRIPT.md` | 视频 |
| R6 | AI Agent 赛道须接入模型，至少验证一家厂商；注明模型名称与版本、测试样例、预期结果、运行命令 | `src/model.js` 接入 OpenAI 兼容协议，`config/models.example.json` 声明厂商基线，实测结果逐厂商写入 `docs/MODEL-MATRIX.md` | `matrix.json` / `REPORT.md` |
| R7 | 同一作品版本 + 同一组测试样例横向验证；只统计实测通过的厂商，同一厂商只计一次 | 矩阵生成器强制校验 `commit` 与 `suite_hash` 一致；`PASS` 需全部断言通过；`NOT_RUN` / `FAIL` 如实保留 | `matrix.js` 门禁 |
| R8 | 实质接入嘉立创 EDA CLI 或 `.eprj3` 工程文件，禁止预设假结果代替实际运行 | 生产路径调用官方 `easyeda-cli-skill` 检测脚本与本客户端 CLI；所有结果来自真实进程 stdout/stderr 与磁盘产物 SHA-256 | `evidence/<run-id>/` |
| R9 | 官方 6 项不予立项情形 | 不换壳、不虚构、不脱离 `.eprj3`/CLI、不复用赛前成品；不使用预设假结果冒充真实运行 | 立项书 + 证据 |
| R10 | 每位参赛者仅报一次、仅提交一个项目、单赛道 | 本项目仅报 AI Agent 赛道；多模型集成视为同一项目 | 报名信息 |

> **环境事实（如实声明）**：截至 2026-12-23，本机未安装嘉立创 EDA 专业版桌面客户端，环境变量中亦无模型 API Key。因此真实 EDA + 真实模型的兼容性矩阵当前为 `NOT_RUN`；为防止虚报，测试案例使用**显式测试替身**（模拟 CLI 可执行文件 + 本地 OpenAI 兼容 HTTP 服务）走与生产完全相同的代码路径，验证编排器、断言器与证据链的正确性。测试替身的结果**不计入**赛事多模型兼容性加分。
>
> **状态更新（2026-12-27）**：客户端已安装（`lceda-pro` 4.1.140.8cc86230），`npm run detect` 返回 `ok:true`，`npm run preflight` 6/6 通过，真实 CLI 只读接入（命令发现 + `doctor` 桥接探活）已验证；环境变量中仍无模型 API Key，故真实模型兼容性矩阵保持 `NOT_RUN`。上述"截至 2026-12-23"的记录为立项时点事实，保留不改以维持证据链。

---

## 1. 开发目标（可核验）

### 1.1 一句话目标
构建一个**零第三方依赖、代码简洁可维护**的多模型硬件设计编排 Agent：以官方 `easyeda-cli-skill` 与本机 JLCEDA Pro CLI 为执行底座，用固定任务集（T01–T04）驱动大模型完成「环境发现 → `.eprj3` 读取导出 → 自然语言生成电路 → 增量改版」闭环，自动留存可复现证据并生成严格合规的多模型兼容性矩阵。

### 1.2 目标清单

| 编号 | 目标 | 可核验标准 |
|---|---|---|
| G1 | 真实 CLI 桥接 | 运行官方检测器 JSON；`<exe> --help` 动态发现命令；禁止硬编码命令表；会话只创建/关闭自己的 |
| G2 | 多厂商模型接入 | OpenAI 兼容 Chat Completions 适配器，Key 仅走环境变量；支持 `tool_calls` 与 JSON 行动两种协议；可复现记录 model/version/参数 |
| G3 | 4 个可运行测试案例 | T01/T02/T03/T04 固定输入、固定断言，`npm test` 全绿；README 写明命令与预期结果 |
| G4 | 客观证据链 | 每轮 run 目录留存输入、prompt、行动序列、命令输出、产物 SHA-256、耗时、失败原因与会话清理结果 |
| G5 | 严格合规矩阵 | 同 `commit` + 同 `suite_hash`，仅 `PASS` 计入厂商数，附模型名/版本/样例/预期/命令 |
| G6 | 代码简洁可维护（唯一红线） | 零 npm 依赖；核心源码 ≤ 900 行；单文件职责单一；`node --check` + `node --test` 全通过；无硬编码 CLI 命令、无内联密钥、无假结果 |

---

## 2. 按角色分阶段分析（非独立 Agent 实例）

### Phase 1 · agent-design-expert（路择明）｜需求与可行性
- **是否需要 Agent**：需要。任务包含「根据 CLI 动态反馈决定下一步操作」的开放决策，且需在多家模型间横向对比，固定脚本无法覆盖；但**不需要**多 Agent 编排、向量库、长期记忆或 Reflection——单 Agent + 确定性工具层 + 证据层即可闭合，避免过度设计。
- **自主等级**：L2（受限自主）。模型可决定调用哪个已发现命令与参数，但命令白名单、路径边界、会话归属、超时与最大步数均由确定性代码强制约束；涉及关闭用户窗口、停止服务、切换运行模式等高危动作一律禁止。
- **边界**：不自动下载/安装 EDA 客户端，不修改用户已有会话，不上传任何工程文件到第三方，不自行声明未实测的兼容性通过。

### Phase 2 · agent-design-expert（路择明）｜架构设计
- **架构模式**：单循环 Tool-Use Agent（Observe → Decide → Act → Verify）+ 确定性证据/判定层；控制流与模型推理解耦。
- **认知组件**：System Prompt（角色 + 命令动态发现原则 + 输出协议）→ 有限上下文窗口 → 结构化行动解析 → 工具执行 → 观察回灌 → 终止条件（`finish` / 断言失败 / 超时 / 步数上限）。
- **状态**：每次运行独立 `runId` 与目录；会话状态写在 `evidence/<run-id>/state.json`，异常退出时由 `finally` 清理自己创建的会话。
- **终止与恢复**：`MAX_STEPS=24`、单命令超时 60s、单任务预算可配；失败保留完整 trace，可从同一 `runId` 重放诊断，不覆盖历史证据。
- **取舍**：不引入 LangChain / AutoGen / 向量数据库；原因是赛事强调可复现与评委可复现，零依赖 + 明确边界比框架便利性更重要。

### Phase 3 · 并行专业设计

**prompt-expert（言简达）｜System Prompt 与 Context 策略**
- 指令优先级：安全红线 > 官方 CLI 动态发现原则 > 任务目标 > 输出格式。
- 明确告知模型：`--help` 与 `doc` 是唯一命令真源；禁止凭记忆猜命令；禁止裸跑 `doc api` / `doc format`（会造成数十 KB 上下文污染），必须 `--search → --class-name → --method-name` 渐进查询。
- 上下文窗口：仅保留最近 N 轮关键观察，命令输出超过 8 KB 截断并落盘，返回路径供按需读取；每轮换模型时上下文完全隔离，避免跨厂商污染。

**tool-mcp-expert（贺通衢）｜工具契约与权限**
- 5 个确定性工具：`detect` / `help` / `cli` / `read` / `write` + `finish`。
- `cli` 参数以 `argv` 数组传入，经 `spawn(..., { shell: false })` 执行；主命令必须存在于 `--help` 动态发现集合；拒绝 `stop`、`session abort`、`activate`、`mode switch`、`--mcp` 等危险命令。
- `read` / `write` 限制在允许根目录（工程根 + 该 run 的 `artifacts/`）内，拒绝路径穿越与符号链接逃逸；写入单文件 ≤ 2 MB。
- API Key 仅通过 `api_key_env` 指向的环境变量读取，任何日志/证据中做脱敏。

**memory-rag-expert（沈忆真）｜记忆与 RAG**
- 不建向量库、不做长期记忆。短期工作记忆 = 对话消息数组；长期可追溯记忆 = 磁盘 `evidence/`（JSONL trace + 产物哈希 + manifest），天然可审计且零依赖。
- `doc api` / `doc format` 的渐进式查询本身就是面向 EDA API 的「按需检索」，避免一次性灌入全量文档。

**workflow-expert（程循章）｜工作流与异常恢复**
- 任务流：`detect → help → [open / invoke / export / save] → verify → close own sessions`。
- 状态机：`PENDING → RUNNING → VERIFYING → PASS|FAIL`，异常转 `FAIL` 并记录 `error.code` / 阶段 / 原始输出。
- 恢复：证据目录按 `runId` 追加不覆盖；`--resume <runId>` 可基于已有 trace 重新判定；`finally` 保证会话清理。

### Phase 4 · multi-agent-expert（伍协同）与 agent-developer（寇建功）
- **多 Agent**：本项目**不采用**多 Agent 分工；所谓「多模型」是同一 Agent 在不同模型后端的横向验证，属于单 Agent 多后端，避免无谓的协作协议复杂度。
- **工程实现**：Node.js 22 ESM + 内置模块；目录结构见 §4；全部源码约 8 个文件、单文件 ≤ 200 行，零 npm 依赖。

### Phase 5 · evaluation-expert（贾核实）与 security-expert（卫御微）
- **评估**：4 个案例的断言全部客观（退出码、`ok` 信封、文件存在与非空、格式/字段、器件与网络数量下限、会话清理、哈希一致性）；模型兼容性仅在全部断言通过时计 `PASS`。
- **安全**：威胁模型见 §7；重点为命令注入、路径穿越、密钥泄漏、会话误关、上下文污染与假结果，逐项给出代码级缓解。

### Phase 6 · review-board（秦镜明）｜独立评审门禁
- 交付前逐项核验：赛事 R1–R10、代码行数与依赖数、无硬编码 CLI 命令、无内联密钥、`node --check` + `node --test` 证据、矩阵同版本校验、README 命令可复现。任一 CRITICAL 不通过不得标记完成。

### Phase 7 · devops-expert（常永续）｜运维与成本
- 无服务化部署：参赛者本地 `npm test` / `node src/main.js` 即可复现；提供最小 GitHub Actions CI 在每次 push 运行 `node --test`，为「真实连续 Commit」提供第三方时间线证据。
- 成本控制：单任务步数/超时/输出截断上限；支持 `dry-run` 与单案例运行；失败快速中止，不重烧 Token。

---

## 3. 框架与技术选型

| 维度 | 选择 | 理由 |
|---|---|---|
| 运行时 | Node.js ≥ 20（本机 22.23.4） | 赛事环境与评委侧易得；内置 `fetch` / `node:test` / `node:crypto` |
| 第三方依赖 | **0 个** | 满足「代码简洁、可维护」红线；消除安装失败与供应链风险 |
| 模型协议 | OpenAI 兼容 Chat Completions（可选 `tool_calls`） | 一套适配器覆盖 OpenAI / DeepSeek / 通义千问 / Kimi / GLM / 豆包 / MiniMax / SiliconFlow / Ollama 等，最大化兼容性加分 |
| CLI 集成 | 官方 `easyeda-cli-skill` 检测脚本 + 本机 `<exe>` | 遵守官方「只信本机 `--help`」原则，不复制官方源码 |
| 测试 | `node:test` + `node:assert` + 显式测试替身 | 无 EDA/Key 也能一键复现编排器正确性；真实运行走同一入口 |
| 文档/报告 | 纯 Markdown + JSON | 评委与 AI 评审可直接核验 |

---

## 4. 设计方案与目录结构

```
.
├── src/
│   ├── main.js        # CLI 入口：detect / run / matrix / doctor
│   ├── cli.js         # 官方检测 + 动态命令发现 + 白名单执行 + 会话清理
│   ├── model.js       # OpenAI 兼容适配器（密钥/env/版本/超时）
│   ├── agent.js       # 单 Agent 循环 + 工具契约 + 上下文裁剪
│   ├── tasks.js       # T01–T04 固定任务定义 + suite_hash
│   ├── verify.js      # 客观断言器
│   ├── evidence.js    # run 目录 / trace.jsonl / SHA-256 manifest / 单轮报告
│   └── matrix.js      # 同版本同 suite 校验 + matrix.json + REPORT.md
├── tests/
│   ├── cases.test.js  # T01–T04 端到端 + 安全/确定性单元测试
│   └── helpers/       # 测试替身：fake-cli、fake-model（仅测试用）
├── config/
│   └── models.example.json
├── fixtures/
│   └── sample.eprj3/  # 测试替身工程目录（真实运行请指定用户 .eprj3）
├── docs/              # 立项书、验收表、模型矩阵、案例规格、开发计划、演示脚本
└── evidence/          # gitignored，真实运行证据
```

### 4.1 核心数据流

```
T01–T04 任务定义 ─┐
                  ├─→ Agent Loop ─→ Tool Gate ─→ 官方 Detector / 本机 CLI ─→ JLCEDA Pro
Model Adapter ────┘        │                                                    │
                           └─→ Evidence Collector ←── stdout/stderr/产物/会话 ──┘
                                      │
                                      ├─→ Verifier ──→ result.json（逐项断言）
                                      └─→ Matrix ───→ matrix.json + REPORT.md
```

### 4.2 工具契约（精简为 5 + finish）

| 工具 | 入参 | 护栏 |
|---|---|---|
| `detect` | `{}` | 调用官方 `detect-easyeda-cli.sh` / `.ps1`，返回 JSON；`ok:false` 时终止并如实记录 |
| `help` | `{ args: string[] }` | 仅允许 `--help` / `--search` / `doc --help` / `doc api --help` / `doc format --help` |
| `cli` | `{ args: string[] }` | 主命令须在动态发现集合内；禁用危险命令；超时 60s；自动登记会话 |
| `read` | `{ path }` | 限制在允许根目录内 |
| `write` | `{ path, content }` | 限制在 run 的 `artifacts/` 或允许工程根内，≤ 2 MB |
| `finish` | `{ summary }` | 结束循环并进入断言 |

---

## 5. 实现方案（按里程碑）

| 里程碑 | 计划时间 | 实现内容 | 完成的真实 Commit |
|---|---|---|---|
| M0 立项 | 2026-12-23 | 赛道、选题、立项书、验收表、案例规格、公开仓库 | `322da26` ✅ |
| M1 计划与底座 | 2026-12-23 | 开发计划 + `cli.js` + `model.js` + `evidence.js` | `dc0aaf9` ✅ |
| M2 闭环与案例 | 2026-12-24 | `agent.js` + `tasks.js` + `verify.js` + `main.js` + T01–T04 可运行测试 | `d28122d` ✅ |
| M3 矩阵与报告 | 2026-12-26 | `matrix.js` + 多厂商配置模板 + CI + 文档同步 | `b28a2fd` ✅ |
| M3+ 门禁加固 | 2026-12-27 | C5–C7 守恒证明与产物来源绑定 | `b944464` ✅ |
| M3+ 环境兼容 | 2026-12-27 | 剥离 Electron 宿主变量，真实 CLI 版本探测恢复 | `91f1b41` ✅ |
| M4 实测与演示 | 2027-01 ~ 02-12 | 安装客户端与密钥后跑真实模型矩阵；录制演示视频；最终复核与提交 | ⏳ 客户端已装、`preflight` 6/6 通过；待 API Key |

> 说明：M1–M3 提前完成，为 M4 的真实 EDA/模型实测与视频留出充足窗口，避免临近截止一次性上传。

---

## 6. 测试与验收方案

- **可运行命令**：`npm test`（等价 `node --test tests/*.test.js`）、`node src/main.js detect`、`node src/main.js run --case T01 --provider <name>`、`node src/main.js matrix`。
- **T01**：动态检测发行版/版本/路径/命令清单，输出结构化 JSON；禁止硬编码命令表。
- **T02**：打开 `.eprj3`，导出 netlist/BOM/Gerber，退出码/信封/文件非空/格式字段/会话清理断言。
- **T03**：固定提示词生成电路并保存新 `.eprj3`，器件与网络数达下限，工具调用序列完整留存。
- **T04**：增量改版，导出前后对比，锁定约束保持，输出 diff 与复验结果。
- **判定**：全部断言通过 = `PASS`；任一失败 = `FAIL` 并附阶段与原始输出；未运行 = `NOT_RUN`。

---

## 7. 安全与权限设计

| 威胁 | 代码级缓解 |
|---|---|
| 模型输出恶意命令 / 命令注入 | `spawn` args 数组 + `shell:false`；主命令须在 `--help` 动态集合；危险命令黑名单；无 `eval` |
| 路径穿越 / 越权写文件 | `path.resolve` + 前缀边界校验；拒绝符号链接逃逸；写入目录限定 |
| API Key 泄漏 | 仅读 `api_key_env` 指定环境变量；日志与证据脱敏；`.env*` 已 gitignore |
| 误关用户 EDA 窗口 | 只关闭本 run 登记且 `origin:cli` 的会话；`stop` / `session abort` / `activate` 一律禁止 |
| 上下文爆炸 | 命令输出 8 KB 截断落盘 + 对话窗口裁剪 + 禁止裸跑 `doc api` |
| 虚报兼容性 / 假结果 | 证据必须含真实进程输出与 SHA-256；测试替身结果强制标记 `simulated:true` 且不得进入赛事矩阵 |

---

## 8. 风险与应对

| 风险 | 应对 |
|---|---|
| 本机未装 JLCEDA Pro / 无 API Key | 先完成可复现编排器与测试替身验证；M4 按 README 安装客户端并配置 Key 后跑真实矩阵；如实标注 `NOT_RUN` |
| 不同客户端版本命令差异 | 每次会话先运行官方检测器与本版 `--help`，动态发现命令，不写死参数 |
| 模型输出格式不稳定 | 同时支持 `tool_calls` 与严格 JSON 行动；解析失败记 `FAIL` 并保留原始文本，不重试伪造 |
| 多厂商成本与限流 | 步数/超时/输出上限；先单案例冒烟再全量；失败如实记录 |
| 时间窗口 | M1–M3 提前交付，M4 预留 6 周做实测与视频 |

---

## 9. 质量门禁（复核清单）

1. 赛事 R1–R10 全部满足，话题逐字保留；
2. 零第三方依赖，核心源码简洁、单文件职责单一，`node --check` 全通过；
3. `npm test` ≥ 3 个可运行案例全部通过，且输出真实断言依据；
4. 矩阵严格同 `commit` + 同 `suite_hash`，`PASS` 仅来自实测，测试替身不混入；
5. 无硬编码 CLI 命令、无内联密钥、无危险命令执行路径；
6. README 安装步骤、运行命令、预期结果与案例规格一致。
