# 设计说明：从一句话到可制造工程的 EDA 设计 Agent

- 状态：待评审
- 日期：2026-12-27
- 赛道：AI Agent 赛道（方向一，须接入大模型）
- 依据：赛事活动页、官方 FAQ、`easyeda/easyeda-cli-skill`、`easyeda/easyeda-eprj3-skill`
- 现有基线：提交 `7e3ce17`（EDA 桥接层，三件套导出已在真实工程验证）

## 1. 规则依据

### 1.1 事实（来自赛事页与官方 FAQ）

- 两个互斥赛道：AI Agent 赛道、工具生态赛道。判据是"核心功能是否依赖大模型"；AI Agent 赛道必须接入模型。
- 方向一的官方挑战目标：从一句产品构想出发，拆解功能指标、器件选型、成本与结构约束，端到端生成可编辑的原理图、PCB、BOM 与制造文件；用户变更需求后，在原工程上完成增量改版，保留已锁定约束，并闭环复验电气规则、可制造性与关键指标。
- 交付硬要求：赛事期间新建的 GitHub 公开仓库、真实连续提交、中文 README + 目标验收表、至少 3 个可运行测试案例、演示视频、统一话题 `#嘉立创EDA AI生态热身赛`。
- 模型兼容性计分：同一作品版本 + 同一组样例，实测通过的厂商数越多加分越多，同一厂商只计一次；不指定模型厂商。
- 评审四维度，对照立项目标逐项核验；项目规模不是门槛。

### 1.2 事实（来自两个官方 skill 的硬约束）

- 只能通过桌面客户端的 CLI 驱动；浏览器版无 CLI。
- 命令与 API 以本机 `--help` 与 `doc` 输出为准；`doc` 必须渐进查询（`--search` → `--class-name` → `--method-name`），禁止整表 dump。
- 导出、DRC、图元遍历等接口仅对"已打开、已激活、已就绪"的文档有效；写入后必须等屏障（`waitForPersistReady`、`waitForAllDocsConsistent`），禁止固定 sleep。
- 生成期必须 headless；自建会话必须 `session close --destroy`；不得操作 `origin:user` 的会话，不得 `stop/abort/mode`。
- `format validate` 可能顶层 `ok:true` 而 `value.ok:false`，必须读 `value.ok`。
- `.esch2` / `.epcb2` 才是客户端读写的真实载体；原理图 Y-up、1 单位 = 10mil，PCB 用 mil，不可混用。

### 1.3 推断

- "agent 方向1" 指 AI Agent 赛道（置信度 85%）。依据：FAQ 第 06 条把两个赛道作为互斥方向，参赛须知规定每项目只可选一个赛道。
- LLM 直接生成坐标的稳定性不足（置信度 70%），故本设计将几何交给模板与求解器（见 AD-1）。

## 2. 产品定义

一句话输入 → 可编辑工程 → 可制造交付物 → 可核对验收表；并支持在同一工程上的增量改版。

- 目标用户：需要快速出样的小团队硬件工程师、教学与验证场景。
- 成功判据（可机器验证）：产出的工程能通过 `format validate`、`sch-drc`、`drc`、`netcheck`；三件套（网表/BOM/Gerber）导出成功且结构合法；改版后锁定约束零破坏；全过程留下可回放证据。

## 3. 非目标（本期明确不做）

- 不做自动布局/自动布线的算法自研，优先复用客户端能力与折线模板。
- 不做多层板（≥4 层）作为首批承诺；结构受限的板框仅支持矩形与简单倒角。
- 不做云端多人协作、不做器件库维护后台。
- 不做自然语言对话式闲聊，只接受结构化任务指令。

## 4. 能力矩阵

| 层 | 能力 | 现状 | 归属模块 |
|---|---|---|---|
| L0 环境自省 | 客户端检测、版本闸门、`doctor`、`mode query`、会话生命周期 | 已建成 | `modules/eda` |
| L1 运行时事实 | `--help` 动态发现、`doc` 三级渐进查询 | 已建成 | `modules/eda/capabilities` |
| L2 工程读写 | 会话内 `invoke`、导出、产物落盘、白名单入参 | 已建成 | `modules/eda` |
| L3 设计决策 | 需求结构化、选型、拓扑与布局计划、增量改版 | 待建 | `modules/agent` |
| L4 校验闭环 | 格式校验、DRC/ERC、网表比对、失败归因、修复循环 | 待建 | `modules/verify` |
| L5 证据链 | 任务/步骤/模型调用/产物全量留痕，验收表自动生成 | 待建 | `modules/evidence` |
| L6 多模型适配 | Provider 抽象、统一 tool-calling、矩阵跑批 | 待建 | `modules/models` |
| L7 安全边界 | 只写工程根、禁危险命令、禁伪装通过 | 部分建成 | `modules/eda/cli` + 策略层 |

## 5. 系统架构

```
Vue3 控制台：需求输入 / 任务时间线 / 差异预览 / 验收表 / 产物下载
        │
Express API：鉴权、任务、工程、产物、评测
        │
LangGraph 编排：intake → spec → select_parts → plan_sch → build_sch → check_sch
                → plan_pcb → build_pcb → check_pcb → export → verify_matrix → report
        │                         │
EDA Bridge（已建成）        知识层（Postgres：器件、封装、规则、参考设计）
        │
模型层：ModelProvider 适配（OpenAI 兼容优先），统一 tool-calling，记录 token/时延/成本
        │
证据层：task_steps / tool_calls / model_runs / artifacts（均带哈希，可回放）
```

## 6. 核心流程

### 6.1 节点与职责

| 节点 | 输入 | 输出 | 失败处理 |
|---|---|---|---|
| `intake` | 自然语言构想 | 结构化需求草案 | 信息不足则列出缺失项并中断 |
| `spec` | 需求草案 | `spec.json`：功能指标、供电、接口、板框、成本上限 | 指标冲突则中断请求确认 |
| `select_parts` | `spec.json` | BOM 草案（含替代料） | 无合规器件则回退到上一档规格 |
| `plan_sch` / `build_sch` | BOM + 拓扑模板 | `.esch2` 图页数据 | 生成失败进 `repair_sch` |
| `check_sch` | 工程 | 违例清单 | 有违例进 `repair_sch`，超限转报告 |
| `plan_pcb` / `build_pcb` | 网表 + 约束 | `.epcb2` | 同上 |
| `check_pcb` | 工程 | DRC/可制造性违例 | 进 `repair_pcb` |
| `export` | 工程 | 三件套产物 + 哈希 | 单件失败即整体失败，不部分交付 |
| `verify_matrix` | 产物 + 锁定约束 | 一致性矩阵 | 不一致即回退到对应环节 |
| `report` | 全部证据 | 验收表 + 失败归因 | 必产出，失败也要出 |

### 6.2 中断点（human-in-the-loop）

仅三处：选型确认、板框与层数确认、改版前差异确认。理由：这三处出错代价最高且不可自动判定。

### 6.3 循环上限

每类修复最多 3 轮；超限输出"失败报告 + 归因 + 建议"，禁止把未通过写成通过。

## 7. 关键设计决策

- **AD-1 几何靠模板，决策靠 LLM**：LLM 只输出结构化意图（选型、拓扑、参数、连线关系、区域划分）；坐标、正交折线、引脚落线端、跨页端口由模板与几何求解器生成。理由见 1.3。
- **AD-2 校验只认机器结果**：判据来自 `format validate` 的 `value.ok`、`drc`/`sch-drc` 违例数、`netcheck` 差异、产物结构与哈希。禁止以"看起来对"作为完成依据。
- **AD-3 证据链一等公民**：所有节点必须写 `task_steps`，验收表由数据生成而非手写。
- **AD-4 增量优先**：改版走最小差分（读取当前工程 → 计算差异 → 定点写入），不做"重新生成覆盖"。
- **AD-5 约束显式化**：锁定项（板框、层数、关键网络、封装、位置）存 `design_constraints`，任何写入前先校验不破坏锁定项。
- **AD-6 白名单扩展而非开放脚本**：对外仍只暴露具名操作，新增能力必须先注册操作与参数白名单。

## 8. 数据模型（新增表）

| 表 | 关键字段 | 用途 |
|---|---|---|
| `tasks` | id, user_id, title, status, spec_json, created_at | 任务主表 |
| `task_steps` | id, task_id, node, status, input_digest, output_digest, started_at, ended_at | 时间线与回放 |
| `model_runs` | id, task_id, step_id, provider, model, prompt_tokens, completion_tokens, latency_ms, cost_estimate | 多模型兼容记录 |
| `tool_calls` | id, task_id, step_id, tool, args_json, ok, error_code, duration_ms | 工具调用留痕 |
| `artifacts` | id, task_id, kind, relative_path, size, sha256, mime_type | 产物登记（落盘已在 eda 模块实现） |
| `design_constraints` | id, task_id, kind, target_ref, payload_json, locked | 锁定约束 |
| `test_cases` | id, slug, prompt, expected_json, active | 可运行案例登记 |
| `eval_results` | id, case_id, task_id, provider, model, passed, details_json | 矩阵跑批结果 |

## 9. 校验策略

| 环节 | 工具 | 通过判据 |
|---|---|---|
| 文件结构 | `format validate --file` | `value.ok === true` 且 `value.problems` 为空 |
| 原理图规则 | `sch-drc`（经白名单操作） | 违例数为 0，或仅剩白名单内的已知豁免 |
| PCB 可制造 | `drc` | 同上 |
| 电气一致性 | `netcheck` | 差异为空 |
| 交付物 | 三件套导出 + 结构抽检 | xlsx/zip 以 `PK` 开头；csv ≥ 2 行；网表含 `components` |
| 改版约束 | `design_constraints` 比对 | 锁定项零变化 |
| 关键指标 | `spec.json` 指标回填 | 每项有值且有来源 |

## 10. 多模型适配

- 统一 `ModelProvider` 接口：`chat(messages, tools) → { content, toolCalls, usage }`。
- 首发 1 家（OpenAI 兼容协议），跑通后再扩到 3–5 家；每家必须留下：模型名+版本、运行命令、同一组样例、预期与实际、产物哈希。
- 记录每个节点的 token/时延/失败原因，用于成本与稳定性对比。

## 11. 可运行测试案例（提交要求 ≥3）

| 编号 | 场景 | 输入 | 预期 |
|---|---|---|---|
| case-generate | 一句话生成 | "锂电池 Type-C 充电 + 555 呼吸灯" | 工程通过格式校验与 DRC；三件套导出成功；验收表齐全 |
| case-revise | 增量改版 | 在 case-generate 产物上"改限流电阻、增加去耦电容、板框加宽 5mm" | 锁定项零破坏；网表差异仅限预期范围；复验通过 |
| case-repair | 故障注入与修复 | 人为制造漏接引脚/短路/封装错配 | 全部检出并修复；不得出现"通过但实际错误" |

## 12. 验收表模板

| 列 | 内容 |
|---|---|
| 立项目标 | 来自 `spec.json` 的指标项 |
| 实现方式 | 对应节点与产物引用 |
| 证据 | commit、`task_steps` 片段、产物 sha256 |
| 复现命令 | 可直接拷贝执行 |
| 状态 | 已实现 / 部分实现 / 未实现（附原因） |

## 13. 阶段计划

| 阶段 | 内容 | 完成判据 |
|---|---|---|
| P1 观测层 | 任务/步骤/模型调用/工具调用落库 + 时间线 UI | 任意一次导出都能在 UI 回放并导出证据包 |
| P2 校验内核 | `verify` 模块：格式校验、DRC、netcheck、三件套一致性 | 对任意给定工程产出体检报告；case-repair 的"检出"部分可跑 |
| P3 增量改版 | `constraints` + `diff` + 定点写入 | case-revise 通过 |
| P4 端到端生成 | `spec` → 选型 → 模板原理图 → PCB → 导出 | case-generate 通过 |
| P5 矩阵与交付 | 多模型矩阵、验收表自动化、演示视频、README | 赛事交付物齐全 |

顺序理由：P2 同时是评审证据与其他阶段的验收工具，先做可避免"没有完成判据"。

## 14. 风险登记

| 编号 | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | 现有仓库存在赛事前提交痕迹，赛事要求"赛事期间新建仓库" | 可能影响合规 | 已决策：沿用现有仓库；README 声明"旧实现已归档 legacy 分支、本项目为赛事期间重新立项"并保留连续提交；立项基线打 tag |
| R2 | LLM 生成几何不稳定 | 端到端不可靠 | AD-1：几何模板化；案例收敛到小样板电路 |
| R3 | 上下文爆炸（api/format 输出巨大） | 任务中断、成本失控 | 强制三级渐进查询；子代理隔离；大输出落文件分段读 |
| R4 | 校验通过但电气仍错 | 交付不可信 | 三件套与网表交叉比对；案例 3 专门覆盖 |
| R5 | 客户端版本差异导致能力漂移 | 复现失败 | 版本闸门 + 能力探测（已实现 `capabilities`）；README 标注验证版本 |
| R6 | 单机资源（隐藏 renderer 泄漏） | 稳定性 | 会话登记 + 空闲回收 + 交付前 `session list` 自检 |

## 15. 已确定的决策

1. 仓库形态：**沿用现有仓库**（`mrWangChaoJun/jlc-eda-agent-orchestrator`），不新建、不迁移；合规风险通过 README 立项说明 + 旧实现归档声明 + 连续提交记录来消解。
2. `case-generate` 只承诺"锂电池 Type-C 充电 + 555 呼吸灯"这一族，其余电路仅作扩展说明。
3. PCB 布局允许人工拖拽后由 Agent 续做；因此约束采集需支持"从现有工程反向读取锁定项"，`diff` 需容忍非 Agent 产生的改动。
