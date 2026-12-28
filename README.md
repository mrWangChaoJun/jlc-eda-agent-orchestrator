# JLC EDA Agent

> 参赛话题：`#嘉立创EDA AI生态热身赛`
> 赛道：AI Agent 赛道 · 方向一（须接入大模型）
> 客户端验证版本：嘉立创EDA专业版 `v4.1.140.8cc86230`（macOS）

立项说明：本项目为赛事期间（2026-12-03 起）重新立项。旧实现（零依赖 CLI）已完整归档到 `origin/legacy` 分支（`3dcef67`），当前 `main` 为新架构重建，设计见
[docs/superpowers/specs](docs/superpowers/specs/2026-12-27-eda-design-agent-design.md)、计划见
[docs/superpowers/plans](docs/superpowers/plans/2026-12-27-eda-agent-implementation-plan.md)。

## 一、技术栈

| 层 | 选型 |
|---|---|
| 前端 | Vue 3 + Element Plus + TypeScript + SCSS（Vite） |
| 后端 | Express + TypeScript + Drizzle ORM |
| 数据 | Postgres（业务表由 Drizzle 管理；LangGraph 官方表由 Agent Server 管理） |
| 编排 | LangGraph Agent Server（待接入） |
| 鉴权 | 自建账号体系（scrypt 口令散列 + JWT） |

## 二、目录

```
server/   Express + TS 后端（鉴权、健康检查、EDA 桥接层）
web/      Vue3 + Element Plus 前端（登录、控制台）
docs/     设计说明与实施计划（superpowers/specs、superpowers/plans）
```

## 三、本地启动

```bash
# 1) 数据库（二选一）
#   macOS 本地：brew install postgresql@16 && brew services start postgresql@16
#   Docker   ：cd server && docker compose up -d

# 2) 后端
cd server
cp .env.example .env      # 填写 DATABASE_URL / JWT_SECRET
npm install
npm run db:generate       # 生成迁移 SQL
npm run db:migrate        # 执行迁移
npm run dev               # http://localhost:3001

# 3) 前端
cd web
npm install
npm run dev               # http://localhost:5173
```

模型供应商（可选，用于 `/spec` 与真实矩阵）：在 `server/.env` 里填任一家的 `*_API_KEY` 即可启用。
阿里云百炼（DashScope）用 `QWEN_API_KEY`（密钥形如 `sk-...`，端点默认走 OpenAI 兼容模式
`https://dashscope.aliyuncs.com/compatible-mode/v1`，模型默认 `qwen-plus`）；缺 key 的供应商在
`/api/eval/providers` 与矩阵里一律如实记 `skipped`，不会伪造通过。真实密钥只写本地 `.env`，`.gitignore` 已排除。

后端接口：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务存活 |
| GET | `/api/health/db` | 数据库连通（只读 `select 1`） |
| POST | `/api/auth/register` | 注册并返回 token |
| POST | `/api/auth/login` | 登录并返回 token |
| GET | `/api/auth/me` | 当前登录用户（需 Bearer） |
| POST | `/api/tasks` | 新建任务 |
| GET | `/api/tasks` | 任务列表（`limit` 1-100、`offset`） |
| GET | `/api/tasks/:id` | 任务详情（跨用户 404） |
| GET | `/api/tasks/:id/steps` | 执行步骤证据 |
| GET | `/api/tasks/:id/artifacts` | 产物列表 |
| GET | `/api/tasks/:id/evidence` | 完整证据包 JSON |
| GET | `/api/tasks/:id/artifacts/:artifactId/download` | 下载产物（校验归属、路径与哈希） |
| POST | `/api/tasks/:id/checks` | 校验内核：`format` / `erc` / `drc` / `netcheck` |
| POST | `/api/tasks/:id/constraints` | 采集并锁定设计约束 |
| GET | `/api/tasks/:id/constraints` | 查看锁定约束 |
| POST | `/api/tasks/:id/revision/diff` | 改版前后网表结构化差分 |
| POST | `/api/tasks/:id/revision/verify` | 锁定项校验（冲突返回 409） |
| POST | `/api/tasks/:id/generate` | 需求 → 原理图生成（case-generate） |
| POST | `/api/tasks/:id/agent` | **Agent 主流程**：一句话需求 → 抽取 → 校验 → 生成 → 自检 → 验收表，五阶段全部留痕 |
| GET | `/api/tasks/agent/stages` | Agent 阶段定义（顺序与中文名由服务端给出） |
| GET | `/api/tasks/:id/artifacts/:artifactId/preview` | 产物文本预览（先验归属与哈希；按 BOM 解码；上限 8000 字符） |
| POST | `/api/tasks/:id/spec` | 自然语言需求 → CircuitSpec（真实调用大模型，留痕 model_runs） |
| POST | `/api/tasks/:id/revise` | 真机改版：定点改值 / 新增元件 / 矩形板框加宽 → 差分 → 约束 → ERC/DRC/netcheck |
| POST | `/api/tasks/:id/repair` | 基于基线网表修复断线、错接与可凭 LCSC 料号还原的封装错配 |
| GET | `/api/tasks/:id/acceptance` | 自动生成验收表（Markdown，含 generate/revise/repair 评测与产物哈希） |
| GET | `/api/eval/providers` | 模型供应商配置状态（openai / deepseek / moonshot / zhipu / qwen） |
| POST | `/api/eval/matrix` | 真实模型抽取并核对需求后才跑生成；未配置密钥的供应商记 skipped |

十二个可复现冒烟脚本（真机 + 负例，跑完自动清理测试数据）：

```bash
npm --prefix server run build
node server/scripts/smoke/p0-migrations.mjs  # 迁移基线：空 schema 重放迁移 SQL + 唯一索引/枚举/外键（10 断言）
node server/scripts/smoke/p6-agent.mjs       # Agent 主流程：五阶段 + 真机生成 + 五类反例 + 失败归因（42 断言）
node server/scripts/smoke/p1-negative.mjs   # 负例：外键 / 状态机并发 / 异常留痕 / 路径穿越 / 越权 / 分页 / 写接口越权（19 断言）
node server/scripts/smoke/p1-evidence.mjs   # 三件套 + 证据留痕 + sha 篡改检测 + HTTP 证据包一致性（17 断言）
node server/scripts/smoke/p2-format.mjs     # 格式校验反例：写坏 .esch2 → format.ok=false + problems 非空（14 断言）
node server/scripts/smoke/p4-generate.mjs   # case-generate + 三件套（含 Gerber）+ 反例：越界值/缺字段（20 断言）
node server/scripts/smoke/p3-revise.mjs     # 改值 + 新增 C4 + 位置/网络约束 + 反例（34 断言）
node server/scripts/smoke/p2-repair.mjs     # 断线/错接/封装错配修复 + 基线零差异（17 断言）
node server/scripts/smoke/p3-board.mjs      # 板框 80→85→80mm + 约束 + DRC 不新增问题（13 断言）
node server/scripts/smoke/p5-spec.mjs       # 模型输出解析/校验；漏字段必须如实 400（14 断言）
node server/scripts/smoke/p5-provider-stub.mjs  # 本地桩：真实 HTTP + 矩阵反例 + model_runs（19 断言）
node server/scripts/smoke/p5-provider-real.mjs  # 真实厂商矩阵：需至少一家 *_API_KEY（缺则如实失败，26 断言）
```

也可以一次跑完十二段：`bash docs/demo/demo.sh`（第 11、12 段需要至少一家真实厂商密钥）。

演示视频与演示脚本：

- [demo.mp4](docs/demo/demo.mp4)：十二段真机执行的原始输出回放（467s，1280×720，245 项断言全部 `pass: true`，十二段均 `[exit] 0`、零失败行），`t=` 为每行真实产生的时间。视频由 `python3 docs/demo/build-video.py` 重新执行全部脚本后渲染，不是屏幕录制
- `bash docs/demo/demo.sh`：一次跑完同样的十二段演示；任何失败都会中断（不跳过、不改写成通过）
- `python3 docs/demo/build-video.py`：重新执行十二段回归并生成视频（需要 Pillow + ffmpeg；任一段非零即不生成成功视频）

负例套件做过**变异测试**（证明它不是"永远通过"）：① 把 `dist` 里状态机守卫改成恒真 → `p1-negative.mjs` 立刻 `exit=1`，失败在 `pending → succeeded 被拒绝`；② 把源码里产物路径越界判定改成恒假 → 重新 build 并重启后端后，`p1-negative.mjs` 再次 `exit=1`，失败在 `越界产物路径被拒绝`。两次都用 `npm --prefix server run build` 还原后 19/19 通过。迁移基线同理：删掉迁移里的外键或唯一索引，`p0-migrations.mjs` 会在对应断言处失败。

Agent 业务流程（前端，实测截图见 [ui-agent-run.jpg](docs/demo/ui-agent-run.jpg)）：

```
一句话需求 ──► intake ──► spec_extract ──► spec_check ──► generate_sch ──► report
             选供应商      真实大模型        缺字段即停       原理图+ERC+网表  验收表+证据
                                                             +BOM+netcheck
```

- 前端任务详情页「Agent 运行」卡片：输入需求 → 点「运行 Agent」→ 阶段时间线按真实耗时推进 → 结束后显示判定、器件/网络、ERC、网表检查、工程路径、产物（可下载/可预览）与验收表
- 进度不是前端假造的：每个阶段都由服务端 `recordStep` 写入 `task_steps`，前端轮询 `/api/tasks/:id/steps` 渲染；失败会指出卡在哪一阶段并带错误码
- 失败不只给一句错误：服务端在 `error.details.nextAction` 里给出 `{ action, hint, fields? }`，前端照实展示「下一步」与缺失字段（例如 `SPEC_INCOMPLETE` → `FILL_SPEC_FIELDS` + `inputVoltage`/`chargeCurrentMa` 等），映射是纯函数 `nextActionFor`，不靠前端猜
- 产物可预览：`GET /api/tasks/:id/artifacts/:artifactId/preview` 先验归属再验哈希（不一致 409），非文本 415；`bom.csv` 实测是 UTF-16LE 带 BOM，服务端按 BOM 解码后按制表符交给前端渲染表格
- 任务列表可「新建并运行 Agent」：建任务后带 `?autorun=1` 进入详情页并自动开跑，省掉「再点一次运行」
- 任务状态机随之推进：`pending → running → succeeded / failed`；只有自检真正通过才记 `succeeded`
- 缺字段（如"做个充电板，带灯"）会停在 `spec_check` 且不生成任何产物；无密钥会停在 `intake` 并返回 409

实测截图：[ui-agent-run.jpg](docs/demo/ui-agent-run.jpg)（阶段时间线与判定）、[ui-artifact-preview.jpg](docs/demo/ui-artifact-preview.jpg)（BOM 预览表格）、[ui-agent-autorun.jpg](docs/demo/ui-agent-autorun.jpg)（新建并自动运行）、[ui-agent-nextaction.jpg](docs/demo/ui-agent-nextaction.jpg)（失败归因与缺失字段）。

## 四、当前状态

- ✅ 前后端骨架、自建账号鉴权、健康检查、构建通过
- ✅ EDA 基线层：客户端发现、命令树解析、会话生命周期、白名单操作、`invoke --code-file`
- ✅ 三件套导出：网表 / BOM（xlsx、csv）/ Gerber，已在官方示例工程 `示例工程_快速入门.eprj2` 上实测成功，产物落盘并记录 sha256
- ✅ P1 观测层：8 张证据表、任务状态机（并发安全）、`recordStep` 步骤留痕、工具调用留痕、证据 API、时间线 UI、产物下载与预览（哈希复查）、任务详情接口带步骤摘要
- ✅ P2 校验与修复：`format validate`、ERC、PCB DRC、网表检查；基于基线网表定点修复断线、错接及封装错配，修复后必须基线零差异
- ✅ P3 增量改版：封装 / 关键网络 / 元件位置 / 铜层数 / 矩形板框约束；R1 改值、新增 C4、板框加宽 5mm 均有真机写入与反例
- ✅ P4 case-generate：Type-C + TP4056 充电 + NE555 呼吸灯，16 器件 / 14 网络，ERC 0 error、网表检查 0 error，自动产出网表、BOM、Gerber 与验收表；工程路径可直接接 `/revise` 与 `/repair`；Gerber 为空板制造文件，布局/布线仍由人工完成（验收表如实标注，不宣称 PCB 已设计）
- ✅ P5 模型接入：5 家 OpenAI 兼容适配器；`/spec` 与矩阵都真实调用模型并写 `model_runs`，矩阵只有在抽取结果与需求一致后才生成，杜绝“贴供应商标签的假通过”
- ✅ **P5 出口（按 2026-12-28 用户指示收敛为「先对接 1 家」）**：真实厂商记录（qwen / 阿里云百炼 DashScope）——`qwen-plus` 真实调用 252 prompt + 78 completion tokens、时延 2033ms，矩阵 `PASS`，产物与验收表可核对；其余 4 家为可选扩展，无密钥时如实 `skipped`，不阻塞交付
- ✅ **Agent 主流程（`POST /api/tasks/:id/agent`）**：一句话需求 → 五阶段（intake / spec_extract / spec_check / generate_sch / report）→ 判定与验收表；每阶段写 `task_steps`，任务状态机 `pending → running → succeeded/failed`
- ✅ 前端「Agent 运行」卡片：实时阶段时间线（轮询真实证据）+ 判定/器件网络/ERC/网表检查/工程路径 + 产物下载与预览 + 验收表下载；失败时展示服务端 `nextAction`（动作码 + 中文指引 + 缺失字段）；单步操作收纳进「手工微调（可选）」折叠区
- ✅ 演示材料：十二段真机演示脚本与原始输出回放视频（含迁移基线段、P1 负例段、格式校验反例段、真实厂商段与 Agent 流程段）+ UI 实测截图
- ⏳ PCB 布局/布线由人工完成；其余 4 家厂商为可选扩展（不阻塞 P5 出口）；LangGraph 编排与生产部署未接入

## 五、目标验收表（2026-12-27 实测）

| 案例 | 立项目标（输入） | 实现方式与判定依据 | 复现命令 | 状态 |
|---|---|---|---|---|
| **Agent 主流程** | 一句话需求（含任务标题作为项目名来源） | 五阶段顺序固定且全 succeeded；`qwen-plus` 真实调用（token/时延入 `model_runs`）；16 器件 / 14 网络；ERC 与网表检查通过；产物含网表/BOM/验收表并带 sha256；任务状态 `succeeded`；产物可预览；UI 实测 PASS | `node server/scripts/smoke/p6-agent.mjs` | ✅ 通过（42 断言 + 浏览器实测） |
| Agent 反例 | 空需求 / 未知供应商 / 需求缺字段 / 跨用户 / 无密钥 | 空需求 400 停在 `intake`；未知供应商 400 `PROVIDER_UNKNOWN` 且无 `model_runs`；缺字段 400 停在 `spec_extract`/`spec_check` 且零产物；跨用户与不存在任务 404；无密钥 409 `PROVIDER_NOT_CONFIGURED`、无 `model_runs`、零产物；以上失败均带非空 `nextAction` 且指向正确动作（实测见 [ui-agent-nextaction.jpg](docs/demo/ui-agent-nextaction.jpg)） | 同上 | ✅ 通过 |
| P1 负例 | 外键不存在 / 越权状态迁移 / 并发 finish / 未知操作 / 越界路径 / 跨用户 / 非法 id / 分页 / 写接口越权 | 外键 23503；`pending→succeeded` 与 `succeeded→running` 均 409；并发仅一次成功；未知操作留 `ok=false` + `EDA_OPERATION_UNKNOWN`；失败步骤 `status=failed`；越界路径 400 `ARTIFACT_PATH_INVALID`；跨用户 404；缺凭证 401；`limit=0` 400；跨用户写接口 404 | `node server/scripts/smoke/p1-negative.mjs` | ✅ 通过（19 断言） |
| 迁移基线 | server/.env 的 DATABASE_URL | `drizzle-kit migrate` 对真库 exit 0；两份迁移 SQL 重放到临时 schema 后 9 表、唯一索引、枚举、外键均生效（23503），跑完 DROP SCHEMA | `node server/scripts/smoke/p0-migrations.mjs` | ✅ 通过（10 断言） |
| P2 格式校验反例 | 删掉真实 `.esch2` 中间一行 | 有效文件 `format.ok=true` 且 0 error；写坏后 `format.ok=false`、`errorCount>0`、逐条 `problems`；两次报告各登记一份 `check_report` 且 sha256 不同；缺 `sourceFile` 记 `skipped`；文件不存在 400 `SOURCE_FILE_NOT_FOUND`；HTTP 接口同样判 false | `node server/scripts/smoke/p2-format.mjs` | ✅ 通过（14 断言） |
| 三件套与证据链 | 官方示例工程导出网表 / BOM / Gerber | 三个步骤与工具调用全部留痕；Gerber 非空且有 ZIP 文件头；下载哈希一致；篡改返回 409，恢复后重新可读；HTTP 证据包与本地构建一致 | `node server/scripts/smoke/p1-evidence.mjs` | ✅ 通过（17 断言） |
| case-generate | “锂电池 Type-C 充电 + 555 呼吸灯” | 16 器件 / 14 网络；ERC 0 error 0 warning；网表检查 0 error；三件套齐全（网表 / BOM / Gerber，Gerber 为合法 ZIP 且带 sha256）；验收表标注「Gerber 已导出（布局人工）」 | `node server/scripts/smoke/p4-generate.mjs` | ✅ 通过（布局/布线人工） |
| case-generate 反例 | 需求缺字段 / 充电电流 0 / 跨用户读取 | 400 `SPEC_INCOMPLETE` + 逐项 issues（缺 `inputVoltage` 时明确指向该字段）；越界值 400；跨用户 404；两类反例均零产物 | 同上 | ✅ 通过 |
| case-revise：改值 | R1 从 1.2k 改 1.5k | 38 项约束全部实际复核；网表 `changeCount=0`；移动 R1 会报位置冲突，恢复后通过 | `node server/scripts/smoke/p3-revise.mjs` | ✅ 通过（34 断言） |
| case-revise：新增去耦电容 | C4 100nF 接 BAT+ / GND | 差异恰好为新增 C4 及两个预期网络成员；无其它元件、封装或引脚变化；ERC/netcheck 通过；重复位号被拒 | 同上 | ✅ 通过 |
| case-revise：板框 | 示例工程副本板宽加 5mm | 80→85→80mm；82 项约束全复核；未带获批覆盖值时报板框冲突；改版前后 DRC 分类计数一致 | `node server/scripts/smoke/p3-board.mjs` | ✅ 几何与增量检查通过（示例基线并非零 DRC） |
| case-repair | 注入 R5.1 断线、R5.2 错接 GND、R1 异封装 | 修复前检出两类引脚差异和 1 处封装差异；定点修复后与基线零差异，ERC/netcheck 通过；重复执行幂等；整体删元件返回 `REPAIR_UNSUPPORTED` | `node server/scripts/smoke/p2-repair.mjs` | ✅ 通过（限定可判定差异） |
| 模型接入：无密钥 | 未配置任何 `*_API_KEY` | 5 家供应商如实未配置；`/spec` 409；矩阵全 skipped | `node server/scripts/smoke/p5-spec.mjs` | ✅ 拒绝伪造通过 |
| 模型接入：本地桩矩阵 | 本地 OpenAI 兼容 HTTP 桩 | 需求不一致时生成前失败且零产物；一致时真实调用模型、写 `model_runs`、真机生成并进入验收表 | `node server/scripts/smoke/p5-provider-stub.mjs` | ✅ 链路通过（不代表真实厂商） |
| 真实厂商：qwen（阿里云百炼） | `qwen-plus`，矩阵需求与原需求一致 | `model_runs` 记录 252 prompt / 78 completion tokens、时延 2033ms；矩阵 `PASS`、矩阵任务 39.3s；产物网表/BOM 带 sha256；验收表出现该厂商 `case-generate` + `qwen` + `qwen-plus` = PASS 的行 | `node server/scripts/smoke/p5-provider-real.mjs` | ✅ 通过（26 断言） |
| 真实厂商反例：端点不可达 | 配置了 key 但 base url 指向死端口 | 该供应商 `failed`（不是 skipped、不是 passed），原因 `fetch failed`；无产物、无 PASS 的 `eval_results`、无伪造 token 用量 | 同上 | ✅ 通过 |

## 六、明确未覆盖（如实声明）

1. **PCB 布局与布线**：按既定决策由人工完成。生成链路会为新建工程导出**空板 Gerber**（三件套齐全，验收表标注「Gerber 已导出（布局人工）」），本仓库也能读取/修改矩形板框、跑 DRC 并导出已有 PCB 的 Gerber，但不自动布局布线。
2. **修复范围**：只自动修复基线已有元件的引脚网络差异，以及可凭 LCSC 料号还原的封装错配；元件整体增删、非矩形板框和任意人工拓扑变更不做猜测性修复。
3. **真实模型跑批记录（P5 出口已收敛为 1 家）**：5 家适配器与真实调用矩阵已实现；**qwen（阿里云百炼 DashScope）已产出真实记录并通过矩阵**（`qwen-plus`，见验收表），满足"先对接 1 家"的出口判据。其余 4 家（openai / deepseek / moonshot / zhipu）本机无密钥，如实 `skipped`，属可选扩展；配置 key 后跑 `node server/scripts/smoke/p5-provider-real.mjs` 即可补齐各自记录。
4. **LangGraph 编排与生产部署**：未接入；当前是确定性服务端 Agent 编排（五阶段 + 状态机 + 逐步留痕）+ 真实模型需求抽取，证据留痕、状态机和产物哈希可复用。
5. **演示视频性质**：`docs/demo/demo.mp4` 是十二段真机冒烟原始输出按真实时间轴的回放，不是屏幕录制、无旁白；`bash docs/demo/demo.sh` 可现场复现（第 11、12 段需要至少一家真实厂商密钥）。前端 UI 另有实测截图 `docs/demo/ui-agent-run.jpg`。

## 七、待补齐（阻塞项）

1. 生成案例的人工 PCB 布局/布线产物（用于整案 DRC=0 复验）
2. Agent 服务形态：LangGraph 官方云 / 自有云主机自托管
3. 生产 Postgres 连接串与账号权限
4. `LANGSMITH_API_KEY`、`LANGGRAPH_CLOUD_LICENSE_KEY`（若走自托管生产）
5. 其余厂商模型 API Key（openai / deepseek / moonshot / zhipu）——可选扩展，用于追加各自一条真实记录，不阻塞当前交付
