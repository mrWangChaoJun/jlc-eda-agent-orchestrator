# 实施计划：从一句话到可制造工程的 EDA 设计 Agent

- 状态：待执行
- 日期：2026-12-27
- 对应设计：[2026-12-27-eda-design-agent-design.md](../specs/2026-12-27-eda-design-agent-design.md)
- 已确认前置决策：①新建独立公开仓库承接本项目；②`case-generate` 只承诺"锂电池 Type-C + 555 呼吸灯"；③PCB 布局允许人工拖拽后由 Agent 续做

## 1. 目的与范围

把设计文档落成可执行增量：每阶段结束时，仓库里存在一个**能跑、能验证、能出证据**的最小闭环。本计划详细展开 P0–P1，P2–P5 只给入口/出口判据，待前置阶段结论稳定后再细化（避免为未验证的假设写死任务）。

## 2. 阶段总览

| 阶段 | 目标 | 出口判据 |
|---|---|---|
| P0 仓库与合规 | 新仓库可访问、首提交干净、README 有话题标签 | 远端 main 有提交，`README.md` 含 `#嘉立创EDA AI生态热身赛` |
| P1 观测层 | 任何一次 EDA 操作都留痕并可回放 | 时间线 UI 能展示一次真实导出的完整步骤链，证据包可下载 |
| P2 校验内核 | 对任意工程产出体检报告 | `case-repair` 的"检出"部分可自动跑 |
| P3 增量改版 | 定点修改且锁定项零破坏 | `case-revise` 通过 |
| P4 端到端生成 | 一句话到三件套 | `case-generate` 通过 |
| P5 矩阵与交付 | 多模型记录 + 验收表 + 视频 | 赛事交付物齐全 |

## 3. 阶段 0：仓库与合规

### T0.1 新建公开仓库

- 动作：在 GitHub 创建 `jlc-eda-design-agent`（公开），License 选 Apache-2.0（与官方 skill 一致，便于复用其文档表述）
- 判据：仓库可匿名访问；`main` 分支存在
- 反例检查：未登录浏览器访问仓库 README 不返回 404

### T0.2 迁移代码到新仓库（保留实现，不保留旧历史）

做法：新建本地目录 → `git init` → 复制 `server/`、`web/`、`.gitignore`、`README.md` 模板、`docs/` → 首个提交 `chore: 初始化赛事仓库（承接已完成的技术预研）`

- 判据：新仓库首个提交即包含可编译的 `server` 与 `web`
- 反例检查：新仓库 `git log` 中不存在 2026-12-03 之前的提交
- 注意：旧仓库继续保留，作为技术预研记录，不删除

### T0.3 README 初版

必须包含：一句话定位、能力边界（做什么/不做什么）、安装与运行、3 个案例占位与预期、目标验收表占位、验证版本（客户端 v4.1.140.8cc86230）、参赛话题标签。

- 判据：按 README 从零执行可启动 `server` 与 `web`
- 反例检查：文档中不出现"已实现"但实际不存在的命令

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

### P1 完成定义

1. `npm run typecheck`、`npm run build` 通过（server 与 web）
2. `node scripts/smoke/p1-evidence.mjs` 通过
3. 任务详情页可回放一次真实导出
4. 证据包 JSON 可下载，且能被脚本二次校验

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
- 内容：Provider 适配（首发 OpenAI 兼容，扩到 3–5 家）、同一用例矩阵跑批、验收表定稿、演示视频、README 定稿
- 出口判据：每家厂商一条可复现记录；演示视频展示真实输入与可核验结果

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
