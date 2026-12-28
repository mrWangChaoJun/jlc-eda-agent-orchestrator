# 实施计划：从一句话到可制造工程的 EDA 设计 Agent

- 状态：P5 出口按用户指示收敛为「至少 1 家厂商真实记录」，该判据已由 qwen 满足；P0–P5 全部条目落地并有可复跑证据；其余 4 家仅缺 API Key，不阻塞交付
- 日期：2026-12-27
- 对应设计：[2026-12-27-eda-design-agent-design.md](../specs/2026-12-27-eda-design-agent-design.md)
- 已确认前置决策：①**沿用现有仓库**（不新建、不迁移）；②`case-generate` 只承诺"锂电池 Type-C + 555 呼吸灯"；③PCB 布局允许人工拖拽后由 Agent 续做

## 1. 目的与范围

把设计文档落成可执行增量：每阶段结束时，仓库里存在一个**能跑、能验证、能出证据**的最小闭环。本计划详细展开 P0–P1，P2–P5 只给入口/出口判据，待前置阶段结论稳定后再细化（避免为未验证的假设写死任务）。

## 2. 阶段总览

| 阶段 | 目标 | 出口判据 |
|---|---|---|
| P0 仓库与合规 | 沿用现有仓库，补齐立项声明/协议/基线标记 | README 含话题标签与 legacy 归档说明，仓库有 LICENSE，有 `baseline-2026-12-27` tag |
| P1 观测层 | 任何一次 EDA 操作都留痕并可回放 | 时间线 UI 能展示一次真实导出的完整步骤链，证据包可下载 |
| P2 校验内核 | 对任意工程产出体检报告 | `case-repair` 的"检出"部分可自动跑 |
| P3 增量改版 | 定点修改且锁定项零破坏 | `case-revise` 通过 |
| P4 端到端生成 | 一句话到三件套 | `case-generate` 通过 |
| P5 矩阵与交付 | 1 家真实厂商记录（先对接 1 家）+ 验收表 + 视频 | 赛事交付物齐全 |

## 3. 阶段 0：仓库合规（就地）

已决策：沿用现有仓库 `mrWangChaoJun/jlc-eda-agent-orchestrator`，不新建、不迁移代码。

### T0.1 合规声明（README）

- 现状：README 已有参赛话题标签与"旧实现归档 `origin/legacy`"说明
- 待补：赛事期间重新立项的说明、客户端验证版本（v4.1.140.8cc86230）、目标验收表占位、当前真实进度（阶段 0/1/2 已完成部分需据实更新）
- 判据：README 同时含话题标签、legacy 归档说明、验证版本
- 反例检查：README 声称"已实现"的能力必须能用命令复现；声称"待做"的不得已存在

### T0.2 开源协议

- 现状：仓库无 `LICENSE`
- 动作：新增 MIT（赛事不限协议；MIT 文本短且可逐字核对，避免抄错长协议）
- 判据：GitHub 仓库页显示 License 标识
- 反例检查：LICENSE 版权行不得留占位符

### T0.3 立项基线标记

- 动作：在 P1 首个提交前打 tag `baseline-2026-12-27`
- 判据：`git tag -l` 可见；后续每个阶段一个提交，形成连续记录
- 反例检查：不允许在截止前一次性补推历史

## 4. P1 观测层（详细）

目标：把"任务—步骤—工具调用—模型调用—产物"串成一条可回放、可导出的证据链。这是后续所有阶段的验收基础设施。

### T1.1 扩展数据模型

- 文件：`server/src/db/schema.ts`（保持单文件，超过 200 行再拆 `schema/` 目录）
- 新增表：`tasks`、`task_steps`、`model_runs`、`tool_calls`、`artifacts`、`design_constraints`、`test_cases`、`eval_results`
- 关键约束：
  - `tasks.status` 用枚举：`pending | running | succeeded | failed | aborted`
  - `task_steps.node` 用 varchar（阶段 2 再定枚举，避免过早固化节点名）
  - `artifacts.sha256` 建唯一索引 `(task_id, sha256)`，用于去重
  - `tool_calls.ok` 与 `error_code` 必须同时记录成功与失败
- 判据：`npm run db:generate` 产出迁移文件，且 `npm run db:migrate` 在本地 Postgres 可执行
- 反例检查：插入一条 `task_steps` 指向不存在的 `task_id` 必须失败（外键生效）

### T1.2 任务服务与状态机

- 文件：`server/src/modules/tasks/service.ts`、`routes.ts`、`types.ts`
- 能力：创建任务、推进状态、查询任务、列步骤、列产物
- 状态迁移只允许：`pending → running → succeeded | failed`，`running → aborted`
- 判据：非法迁移（如 `succeeded → running`）抛 `AppError(409, 'INVALID_TRANSITION')`
- 反例检查：并发两次 `running → succeeded`，第二次必须 409

### T1.3 证据写入器

- 文件：`server/src/modules/evidence/recorder.ts`
- 接口：`recordStep<T>(ctx, node, fn)` 包装任意异步节点，自动写入 `task_steps`（含 input/output digest、耗时、错误）
- 纪律：节点函数内部不得自己写 `task_steps`，避免重复与顺序错乱
- 判据：抛错的节点仍写一条 `status=failed` 的步骤并记录错误码
- 反例检查：节点抛错后，`tool_calls` 也必须留痕（不能因为异常丢掉证据）

### T1.4 工具调用留痕

- 文件：`server/src/modules/eda/instrumentation.ts`（包装层，不改动 `operations.ts` 的业务逻辑）
- 做法：在 `runOperation` 外层包一层，记录 `tool`、`args`、`ok`、`error_code`、`duration_ms`
- 判据：一次 `export_gerber` 产生 1 条 `tool_calls` + 1 条 `artifacts` 记录，且 `artifacts.sha256` 与磁盘文件一致
- 反例检查：未知操作（`rm_rf`）必须留下 `ok=false`、`error_code=EDA_OPERATION_UNKNOWN` 的记录

### T1.5 证据查询与导出 API

- 文件：`server/src/modules/evidence/routes.ts`，挂载 `app.use('/api/tasks', ...)`
- 接口：
  - `POST /api/tasks` 创建
  - `GET /api/tasks` 列表（分页）
  - `GET /api/tasks/:id` 详情（含步骤摘要）
  - `GET /api/tasks/:id/steps` 时间线
  - `GET /api/tasks/:id/artifacts` 产物列表
  - `GET /api/tasks/:id/evidence` 证据包（JSON）
- 全部走既有 `requireAuth`；跨用户访问一律 404（不回显存在性）
- 判据：用 A 用户 token 访问 B 用户任务返回 404
- 反例检查：`GET /api/tasks/:id/steps` 对不存在的 id 返回 404 而非空数组

### T1.6 前端：任务列表与时间线

- 文件：`web/src/views/TasksView.vue`、`web/src/views/TaskDetailView.vue`、`web/src/api/tasks.ts`、`web/src/router/index.ts`
- 时间线要素：节点名、状态、耗时、错误码、产物链接（下载走 `/api/tasks/:id/artifacts/:artifactId`）
- 判据：一次真实导出的任务详情页能看到 ≥3 条步骤、1 个产物、sha256 前 8 位
- 反例检查：任务失败时页面必须显示错误码与归因，不得显示"成功"

### T1.7 产物下载

- 文件：`server/src/modules/artifacts/routes.ts`（复用 `eda/artifacts.ts` 的落盘结果）
- 安全：只允许下载登记在 `artifacts` 表且属于当前用户任务的文件；禁止拼接外部路径
- 判据：下载得到的字节与 `sha256` 一致
- 反例检查：构造 `relativePath` 为 `../../etc/passwd` 的请求必须 400

### T1.8 P1 端到端冒烟

- 脚本：`scripts/smoke/p1-evidence.mjs`（仓库内，可复现）
- 步骤：登录 → 创建任务 → 打开示例工程 → `export_gerber` → 关会话 → 查询步骤/产物 → 校验 sha256
- 判据：脚本退出码 0，且输出中 `steps>=3`、`artifacts=1`、`shaMatch=true`
- 反例检查：篡改磁盘产物后重跑，必须报 `shaMatch=false`

### T1.9 P1 负例回归

- 脚本：`scripts/smoke/p1-negative.mjs`（19 项断言，退出码 0 才算通过）
- 覆盖：`artifacts.task_id` 外键 23503；`pending→succeeded` 与 `succeeded→running` 均 409；并发 `finish` 只有一次成功；未知操作留 `ok=false` + `EDA_OPERATION_UNKNOWN`；EDA 失败步骤必须 `status=failed`；`relativePath=../../etc/passwd` 返回 400 `ARTIFACT_PATH_INVALID`；非法 artifactId 400；跨用户任务 404；不存在任务 404；非法 taskId 400；缺凭证 401；分页 `limit=0` 400；跨用户调用写接口（`/spec`）404 `TASK_NOT_FOUND`
- 判据：每项断言逐条输出 `pass: true`，脚本最终打印 `[smoke] P1 负例 OK`
- 反例测试：把任一 409 改成 200 或把路径校验去掉，脚本必须立即失败（退出码非 0）

### P1 完成定义

1. `npm run typecheck`、`npm run build` 通过（server 与 web）
2. `node scripts/smoke/p1-evidence.mjs` 通过
3. `node scripts/smoke/p1-negative.mjs` 通过（17 项负例）
4. 任务详情页可回放一次真实导出
5. 证据包 JSON 可下载，且能被脚本二次校验

## 5. P2–P5 提纲（待前置结论稳定后细化）

### P2 校验内核

- 入口：P1 完成，且能在任务里跑通一次 `operation`
- 新增白名单操作：`validate_file`、`sch_drc`、`pcb_drc`、`netcheck`
- 产物：`CheckReport`（`{ format: {...}, erc: {...}, drc: {...}, netcheck: {...}, summary }`）
- 出口判据：对示例工程产出报告，`format.ok === true`，且三类违例计数可核对
- 反例测试：故意写坏一份 `.esch2`（缺字段），`format.validate.value.ok` 必须为 `false` 且 `problems` 非空

### P3 增量改版

- 入口：P2 的 `diff` 与校验可复用
- 内容：`design_constraints` 采集（板框、层数、关键网络、封装、位置）、最小差分写入、改版前后网表比对
- 出口判据：`case-revise` 通过；锁定项零变化；网表差异集合等于预期集合
- 反例测试：改版时故意触碰锁定板框，必须被拒绝并给出冲突项

### P4 端到端生成

- 入口：P2/P3 的校验与差分稳定
- 内容：`spec`（指标/供电/接口/板框/成本）→ 选型 → 模板原理图 → PCB 布局（含人工拖拽后续做）→ 导出
- 承诺范围：只承诺"锂电池 Type-C 充电 + 555 呼吸灯"一族的 `case-generate`
- 出口判据：`case-generate` 通过，且验收表自动生成
- 反例测试：故意让需求缺"输出电压"，必须中断并列出缺失项，不得猜测

### P5 矩阵与交付

- 入口：P4 通过
- 内容：Provider 适配（首发 OpenAI 兼容，首期**先对接 1 家**并跑通全链路）、同一用例矩阵跑批、验收表定稿、演示视频、README 定稿
- 出口判据（2026-12-28 按用户指示收敛）：**至少 1 家厂商有一条可复现真实记录**（qwen / 阿里云百炼 DashScope 已产出）+ 演示视频展示真实输入与可核验结果；其余厂商保持适配器与 `skipped` 如实状态，待有密钥时用同一条命令补齐

## 6. 全局验证纪律

- 每个任务都必须有：正常路径命令、预期输出、**至少一个反例测试**
- 不允许以"看起来对"作为完成依据；判据必须是命令退出码、断言或哈希
- 每完成一个阶段打一个提交，提交信息写明该阶段可验证的判据
- 所有涉及 EDA 客户端的验证，必须记录客户端版本（当前 v4.1.140.8cc86230）

## 7. 风险与回滚

| 风险 | 触发信号 | 回滚方式 |
|---|---|---|
| 新仓库迁移丢文件 | 新仓库 `npm run build` 失败 | 以旧仓库 `d6e67c9` 为源重新复制 |
| 表结构改动过大 | 迁移生成失败 | `db:generate` 前先提交，失败即 `git checkout` |
| 观测层侵入业务逻辑 | `operations.ts` 出现证据相关代码 | 证据逻辑只允许在包装层，出现即重构 |
| 客户端版本漂移 | 命令/API 行为变化 | 以 `capabilities` 探测结果为准，不硬编码 |

## 8. 本计划明确不做

- 不做自动布局/布线算法自研
- 不做多层板生成
- 不做对话式闲聊界面
- 不做器件库维护后台

## 9. P4 调研记录（2026-12-27，真机实测）

已完成（可复现）：`createProject(..., 'eprj3')` → `openProject(uuid)` → `createSchematic()` → `dmt_EditorControl.openDocument/activateDocument/waitForDocumentReady` 全链路可用，工程目录会生成 `<Name>/<Name>.eprj3` 与 `eprj3-intro.md`。

关键事实与障碍：

| 项 | 实测结论 |
|---|---|
| 客户端模式 | `mode query` = `HALF_OFFLINE`，因此本地 eprj3 工程创建生效 |
| 未打开工程时建原理图 | `createSchematic()` 返回 `undefined`；必须先 `openProject` 并等待就绪 |
| 本地器件库 | `~/Documents/LCEDA-Pro/libraries` 为 0 字节空目录，无离线器件可用 |
| 放置器件接口 | `SCH_SourcePrimitiveComponent.addFromLibraryFile` 标记 `@alpha`，help 查不到签名，"运行时可用性以实际调用为准" |
| 库检索接口 | 存在 `ILIB_DeviceBatchSearch*` 等类型，说明有器件库检索能力，但需登录态/网络，未验证 |
| 板框 | 调研时只发现 `zoomToBoardOutline`；后续通过 `pcb_PrimitivePolyline` + layer 11 实测补齐读写，见 §10.6 |

下一步（按"先 API 打通，再固化源码"路线）：

1. 验证库检索 → 放置 → 设置位号/参数的完整调用（需要客户端已登录）
2. 打通后产出最小电路（555 + Type-C 充电），再跑 ERC / 网表 / BOM 三件套

## 10. P2–P5 落地记录（2026-12-27，真机实测）

### 10.1 与提纲的偏差（如实记录）

| 提纲写法 | 实际实现 | 偏差原因 |
|---|---|---|
| P2「新增白名单操作 `validate_file` / `sch_drc` / `pcb_drc` / `netcheck`」 | 统一入口 `POST /api/tasks/:id/checks`（`kinds: ['format'\|'erc'\|'drc'\|'netcheck']`） | `format validate` 是 CLI 子命令而非编辑器 API，做成白名单 operation 会把 CLI 与 invoke 两条链路混在一起；统一成一个校验入口后，逐项留痕与报告落盘只需实现一次 |

P3 的板框与位置锁定最初被误记为 skipped；后续通过本机 `doc api` 和真机读取推翻该结论，现已全部实现，不再属于偏差。

### 10.2 P2 出口判据证据

对真实生成的 eprj3 页面 `.../sch/Schematic1_1/P1.esch2`（2132 行）执行 `format validate`：
`ok: true`，`error: 0`，`warning: 1`（`COMPANION_MISSING`：页面缺 CANVAS 记录），`info: 1`（`REF_UNVERIFIABLE`）。
反例：写坏一份 `.esch2` 后 `format.ok = false` 且 `problems` 非空。

可复现命令 `node server/scripts/smoke/p2-format.mjs`（14 项断言）：在真实 `.esch2`（2248 记录）上删掉中间一行后，`format.ok=false`、`errorCount=3`（`REF_DANGLING`）、`problems` 有明细；两次校验各登记一份 `check_report` 且 sha256 不同；缺 `sourceFile` 记 `skipped` 而非通过；文件不存在 400 `SOURCE_FILE_NOT_FOUND`；HTTP `/checks` 同样判 false。

### 10.3 P3 真机改版与约束

- `POST /api/tasks/:id/revise` 支持定点改值、新增带网络映射的元件、唯一矩形板框加宽；写后等待 `sch_Document.waitForAllDocsConsistent`，PCB 写后保存
- 约束覆盖封装、关键网络、元件位置（按 `primitiveId` 精确识别多子部件）、铜层数与 layer 11 板框
- 获批新增元件只允许其新引脚加入既有网络；其它额外连接仍报冲突。获批板框只覆盖本次实际写回的新几何；不带覆盖值复检仍报冲突
- `p3-revise.mjs`：R1 改值零差异、38 项约束全复核、移动 R1 位置冲突、C4 两个引脚的精确差异、ERC/netcheck、重复位号反例
- `p3-board.mjs`：示例副本板宽 80→85→80mm、82 项约束全复核、未获批板框冲突、改版前后 DRC 分类计数一致（不宣称示例基线零 DRC）
- 所有成功改版都会写 `eval_results(case-revise)`；只有差异精确、约束无冲突且无 skipped、ERC/DRC/netcheck 满足时才记 PASS

### 10.4 P5 模型接入（本轮补齐）

- 供应商扩到 5 家（openai / deepseek / moonshot / zhipu / qwen），共用 OpenAI 兼容适配器；缺 key 时 `configured=false` 并写明原因
- 新增 `POST /api/tasks/:id/spec`：真实调用模型做需求抽取 → `validateSpec` 严格校验 → 写 `model_runs` 留痕；抽取不完整返回 400 + issues + 模型原文预览
- 判据（`node server/scripts/smoke/p5-spec.mjs`，14 项断言全通过）：围栏/寒暄/纯 JSON 均可解析；空内容、无 JSON、未闭合、非法 JSON 一律 422；无密钥时 `/spec` 返回 409 `PROVIDER_NOT_CONFIGURED`；已配置密钥时只认两种诚实结局（201 + 合法 spec，或 400 列出缺失项），且必须有 `model_runs` 真实 token 留痕
- 矩阵已改为真实模型调用：抽取结果与矩阵需求不一致时，在 EDA 生成前失败；一致后才用同一 spec 生成并记录 `model_runs`，不再只贴供应商标签
- **真实厂商记录（qwen / 阿里云百炼 DashScope）**：`p5-provider-real.mjs` 26 项断言全通过；`qwen-plus` 真实调用 prompt 252 / completion 78 tokens、时延 2033ms，矩阵 `PASS`（任务耗时 39.3s），产物网表/BOM 带 sha256，验收表出现该厂商 PASS 行
- 反例（同脚本内）：把 deepseek 配成"有 key 但 base url 指向死端口"，矩阵必须 `failed` 且原因 `fetch failed`，不得 skipped、不得 PASS、无产物、无伪造 token 用量
- 本地桩验证 `p5-provider-stub.mjs`：19 项断言覆盖 `/spec`、矩阵需求不一致反例、真实 HTTP 调用、真机生成、独立 `model_runs` 与验收表；不代表任何真实厂商。为避免本机真实密钥让"其余 skipped"断言偶发失败，桩测试在子进程里显式清空其他厂商 key
- 未完成（2026-12-28 已收敛为可选扩展）：其余 4 家（openai / deepseek / moonshot / zhipu）无密钥，如实 skipped；配置对应 key 后重跑 `p5-provider-real.mjs` 即可各补一条真实记录。P5 出口判据已按用户指示改为"至少 1 家"，不再要求每家一条

### 10.5 case-repair 自动修复

- 新增 `POST /api/tasks/:id/repair`：以基线网表为契约，对已有元件的引脚网络差异定点删/建导线；封装错配按基线 `Supplier Part` 取回 LCSC 原器件并替换
- 真机同时注入 R5.1 断线、R5.2 错接 GND、R1 异封装；修复前确认三类差异，修复后结构化零差异、ERC/netcheck 通过、重复执行幂等
- 元件整体增删返回 `REPAIR_UNSUPPORTED`，不猜测性重建；成功修复写 `eval_results(case-repair)` 与 `repair_report` 产物

### 10.7 Agent 主流程与前端业务流程（本轮补齐）

- 新增 `POST /api/tasks/:id/agent`：一句话需求 → 五个固定阶段 → 判定 + 验收表；阶段定义由 `GET /api/tasks/agent/stages` 下发，前后端不各写一份
- 阶段与留痕：`intake`（校验需求 + 选定已配置供应商）→ `spec_extract`（真实大模型，写 `model_runs`）→ `spec_check`（缺字段即停）→ `generate_sch`（原理图 + ERC + 网表/BOM + netcheck）→ `report`（验收表）；每阶段都经 `recordStep` 写入 `task_steps`，失败也写
- 任务状态机：`pending → running → succeeded/failed`；只有自检真正通过才记 `succeeded`，重复运行的 `INVALID_TRANSITION` 被忽略而不是改写成失败
- 项目名来源：把任务标题作为唯一附加上下文给模型（"需求里没给项目名就用任务标题"），电气参数仍只允许来自用户需求；缺字段照样如实 400
- 前端：任务详情页新增「Agent 运行」卡片，轮询 `/steps` 渲染真实阶段进度（不是前端假进度），结束后展示判定、器件/网络、ERC、网表检查、工程路径、产物下载与验收表；原单步操作收纳进「手工微调（可选）」折叠区
- 判据（`node server/scripts/smoke/p6-agent.mjs`，41 项断言全通过）：阶段顺序与定义一致、五阶段全 succeeded、`qwen-plus` 真实调用、16 器件 / 14 网络、ERC 与 netcheck 通过、`model_runs` 有 token、`eval_results` 有 case-generate PASS、产物含网表/BOM/验收表且 sha256 64 位、验收表含该模型 PASS 行；每类失败都带非空 `nextAction`
- 反例（同脚本内）：空需求 400 停 `intake`；未知供应商 400 `PROVIDER_UNKNOWN` 且无 `model_runs`；需求缺字段 400 停 `spec_extract`/`spec_check` 且零产物；跨用户/不存在任务 404；清空 key 的临时实例返回 409 `PROVIDER_NOT_CONFIGURED` 且无 `model_runs`、零产物
- 浏览器实测（`docs/demo/ui-agent-run.jpg`）：登录 → 任务详情 → 点「运行 Agent」→ 5 条阶段 succeeded（1ms / 2058ms / 0ms / 40012ms / 18ms）、判定 PASS、16 / 14、总耗时 42102ms、验收表折叠项与产物表格均出现

### 10.6 交付物与回归

- 演示视频 `docs/demo/demo.mp4`：十二段真机冒烟、245 项断言（10+19+17+14+20+34+17+13+14+19+26+42）的原始输出按真实时间轴回放（467s，1280×720），每段都有 `[exit] 0`、零 `"pass": false`；`p1-negative.mjs` 覆盖 §4 写明的 T1.1/T1.2/T1.3/T1.4/T1.5/T1.7 反例，`p2-format.mjs` 覆盖 P2「写坏 .esch2」反例，`p5-provider-real.mjs` 覆盖真实厂商记录与端点不可达反例，`p6-agent.mjs` 覆盖 Agent 五阶段与五类反例。`demo.sh` 可一次复现，`build-video.py` 可重新执行并渲染（任一段非零即拒绝生成成功视频）
- 前端「设计操作台」：抽取 → 生成 → 改值 / 新增 C4；服务端验收表包含 generate/revise/repair 评测、DRC 列与产物哈希
- 三件套冒烟增加 Gerber ZIP 文件头与非空检查；网表/BOM/Gerber 各有步骤、工具调用和 sha256 证据
- 真机踩坑：`openDocument` 偶发空 tabId 需有限重试；`pcb_PrimitivePolyline.getAll('', 11)` 会漏板框，必须全量读取后按 layer 11 过滤；多子部件位号相同，位置锁必须带 `primitiveId`

### 10.8 失败归因与业务流程补全（本轮）

- 失败归因可执行化：`nextActionFor(code, issues)` 是纯函数，把错误码映射为 `{ action, hint, fields? }`；`INVALID_BODY→FILL_PROMPT`、`PROVIDER_NOT_CONFIGURED→CONFIGURE_PROVIDER`、`PROVIDER_UNKNOWN→PICK_PROVIDER`、`SPEC_INCOMPLETE→FILL_SPEC_FIELDS`（带缺失字段名）、`SPEC_UNPARSEABLE→REWRITE_PROMPT`、`EDA_CLIENT_NOT_LOGGED_IN→LOGIN_EDA`、`GENERATE_BAD_RESPONSE→RETRY_GENERATE`、`TASK_NOT_FOUND→OPEN_TASK`、其余 `INSPECT_STAGE`。失败响应统一放在 `error.details.nextAction`，前端照实展示，不自己编文案
- 归属校验提前到 `fail()` 内：跨用户/不存在任务过去直接抛给全局 errorHandler（只有一个 code），现在同样带 `nextAction`
- 产物预览 `GET /api/tasks/:id/artifacts/:artifactId/preview`：先验归属再验哈希（不一致 409），非文本 415，按 BOM 解码（EDA 导出的 `bom.csv` 实测是 UTF-16LE 带 BOM，按 utf8 读会全是乱码），返回 `content/truncated/totalLines/delimiter`，上限 8000 字符
- 前端：产物表新增「预览」（BOM 按服务端给的分隔符渲染成表格，网表/验收表按纯文本渲染）、工具栏「下载验收表」；任务列表新增「新建并运行 Agent」（建任务后带 `?autorun=1` 跳详情并自动开跑）
- 浏览器实测：BOM 预览表头含 `Designator`、首行含 `BAT-2P`（[ui-artifact-preview.jpg](../../demo/ui-artifact-preview.jpg)）；新建并运行后 5 阶段全 succeeded、判定 PASS（[ui-agent-autorun.jpg](../../demo/ui-agent-autorun.jpg)）；缺字段反例展示「下一步：需求缺少必填电气参数…」+ 4 个字段标签 + `错误码：SPEC_INCOMPLETE · 动作：FILL_SPEC_FIELDS`（[ui-agent-nextaction.jpg](../../demo/ui-agent-nextaction.jpg)）
- 回归：`npm --prefix server run typecheck`、`npm --prefix server run build`、`npm --prefix web run build` 均通过；`p6-agent.mjs` 41 项断言全 `pass: true`
- 补计划 T1.5「详情含步骤摘要」：`GET /api/tasks/:id` 现在返回 `steps`，前端详情页少一次往返；`p1-evidence.mjs` 增加 3 项 HTTP 断言（详情带步骤、证据包经 HTTP 可下载、HTTP 证据包与本地构建一致）→ 17 项断言
- 回归踩坑与修复（真机复现）：本机 3002 端口被另一个服务占用（返回非本项目的 `code:40101` JSON），`p5-provider-stub.mjs` 的子实例 bind 失败、健康检查却打到别人身上，表现为"桩配置下 openai 未配置"的假故障。改为 `smoke/lib/child-server.mjs`：动态取空闲端口 + 健康检查校验 `data.service === 'jlc-eda-agent-server'`；`p6-agent.mjs` 的无密钥实例同样改为动态端口
- 验收表措辞修正：状态行改为「生成时任务状态」，避免报告在 Agent 收尾前生成时把 `running`/`pending` 写成任务最终状态

### 10.9 P4「一句话到三件套」补齐（本轮）

- `runGeneration` 现在在网表/BOM 之后调用既有 `export_gerber`：生成工程自带一页空白 PCB，因此 Gerber 能真实导出（实测 `gerber.zip` 4.3KB、ZIP 头 `PK`）；导出失败会以 `GENERATE_GERBER_FAILED` 明确失败，不静默跳过
- 验收表 PCB 列区分三种事实：`已生成`（布局完成）/`Gerber 已导出（布局人工）`/`未生成（人工）`；本轮生成案例落在第二种，不宣称"PCB 已设计"
- 判据 `node server/scripts/smoke/p4-generate.mjs`（20 项断言）：三件套齐全、Gerber 是合法 ZIP 且非空、sha256 为 64 位、验收表出现「Gerber 已导出（布局人工）」且不存在「已生成」行；反例①充电电流 0 经 HTTP 返回 400 `SPEC_INCOMPLETE`、逐项 issue 带 `field`、零产物；反例②整个 `inputVoltage` 字段缺失同样 400，且 issue 明确指向 `inputVoltage`、零产物；`p6-agent.mjs` 同步断言 Agent 链路产物含 Gerber（42 项）

### 10.10 迁移基线可复现（本轮）

- `drizzle-kit generate` 输出 `No schema changes, nothing to migrate`：`schema.ts` 与 `drizzle/0000`、`0001` 无漂移
- 新增 `server/scripts/smoke/p0-migrations.mjs`（10 项断言）：① `drizzle-kit migrate` 对真库退出码 0（幂等）；② 把两份迁移 SQL 原样重放到临时 schema（只做 `"public". → 临时 schema` 的机械重定向），验证 9 张表、`artifacts` 的 `(task_id, sha256)` 唯一索引、`task_status` 五值枚举、`user + task` 可插入、指向不存在任务的 `task_steps` 被外键拒绝（23503）；③ 跑完 `DROP SCHEMA`，不碰业务库
- 为什么不用临时库：实测该账号 `CREATE DATABASE` 返回 `42501 permission denied`；而 drizzle 的 `__drizzle_migrations` 台账是库级全局的，直接换 schema 跑 migrate 会被误判"已应用"，故采用"迁移器跑真库（幂等）+ SQL 重放临时 schema（验内容）"两段式
- 该脚本已并入 `demo.sh` 作为第 1 段

### 10.11 负例套件的变异测试（本轮，回应 T1.9 反例检查）

- 做法：直接改编译产物（不改源码、不提交）把 `TASK_TRANSITIONS` 守卫改成恒真，然后跑 `node server/scripts/smoke/p1-negative.mjs`
- 实测：脚本 `exit=1`，首个失败断言为 `FAIL: pending → succeeded 被拒绝 :: null`（说明它确实在查状态机，而不是默认通过）
- 恢复：`npm --prefix server run build` 重新编译后复跑，19/19 `pass: true`、`exit=0`，工作区干净（`git status` 无改动）
- 变异二（本轮补做，覆盖走 HTTP 的路径穿越断言）：把源码 `artifacts/service.ts` 的越界判定改成恒假 → `npm run build` → 重启后端 → `p1-negative.mjs` `exit=1`，失败断言 `越界产物路径被拒绝 :: {"code":"ARTIFACT_FILE_MISSING",...}`；`git checkout` 还原源码、重新 build 并重启后 19/19 `pass: true`、`exit=0`
- 结论：状态机与路径校验两处都被套件真实捕获，不是"永远通过"

### 10.12 验收表对齐设计 §12 模板（本轮）

- 设计文档 §12 要求验收表含「立项目标 / 实现方式 / 证据 / 复现命令 / 状态」。自动验收表此前缺「复现命令」，评审无法"直接拷贝执行"
- `buildAcceptanceReport` 的评测表新增两列：**步骤数**（取自该任务 `task_steps` 行数，作为"实现方式/证据"的可核对摘要）与 **复现命令**（按用例 slug 映射到真实脚本：`case-generate → p4-generate.mjs`、`case-revise → p3-revise.mjs`、`case-repair → p2-repair.mjs`，其余回退 `demo.sh`）
- 实测输出行：`| case-generate | qwen | qwen-plus | PASS | 16 | 14 | 0 | - | 0 | 未生成（人工） | 27 | \`node server/scripts/smoke/p4-generate.mjs\` |`（该行来自历史任务，故 PCB 列仍是旧值；新任务会显示「Gerber 已导出（布局人工）」）
- README §五 验收表同步补「复现命令」列，并把每个用例对应到可执行脚本；断言数未变（p4 20、p6 42，总 245），故演示视频无需重渲染

### 10.13 P5 出口收敛为「先对接 1 家」（2026-12-28，用户指示）

- 变更：P5 出口判据由"每家厂商一条可复现记录"改为"**至少 1 家厂商有一条可复现真实记录** + 视频展示真实输入与可核验结果"
- 依据：`node server/scripts/smoke/p5-provider-real.mjs` 26 项断言全通过——qwen（阿里云百炼 DashScope）`qwen-plus` 真实调用并写 `model_runs`（252 prompt / 78 completion tokens、2033ms），矩阵 `PASS`，验收表出现该厂商 `case-generate` + `qwen` + `qwen-plus` = PASS 行；openai / deepseek / moonshot / zhipu 因无密钥如实 `skipped`（已在全局环境变量、shell 启动文件、`~/Desktop/**/.env*` 三处确认无 key）
- 纪律不变：其余 4 家不伪造记录，保持 `skipped`；配置任一 key 后同一条命令即可追加真实记录
- 该变更只影响 P5 出口口径，P0–P4 的判据与证据不变

仍需外部输入的出口项：①生成案例的人工 PCB 布局/布线产物——只有该产物完成且 DRC 为零时，才能宣称 case-revise 整案的 ERC/DRC 全通过（既定人工范围）；②其余 4 家厂商记录为可选扩展，需要对应 API Key，不阻塞当前交付。

