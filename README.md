# JLC EDA Agent（重建中）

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
| POST | `/api/tasks/:id/spec` | 自然语言需求 → CircuitSpec（真实调用大模型，留痕 model_runs） |
| POST | `/api/tasks/:id/revise` | 真机改版：按位号改值 → 导出网表 → 差分 → 锁定校验 |
| GET | `/api/tasks/:id/acceptance` | 自动生成验收表（Markdown，含产物哈希） |
| GET | `/api/eval/providers` | 模型供应商配置状态（openai / deepseek / moonshot / zhipu / qwen） |
| POST | `/api/eval/matrix` | 多模型矩阵跑批（未配置密钥的供应商记 skipped） |

四个可复现冒烟脚本（真机，跑完自动清理测试数据）：

```bash
npm --prefix server run build
node server/scripts/smoke/p1-evidence.mjs   # P1：导出两件产物 + sha 一致性 + 篡改检测
node server/scripts/smoke/p3-revise.mjs     # P3：生成 → 锁定约束 → 改值 → 网表零差异 → 反例被拒
node server/scripts/smoke/p4-generate.mjs   # P4：需求 → 原理图 → ERC → 网表/BOM → 验收表
node server/scripts/smoke/p5-spec.mjs       # P5：需求抽取解析/校验 + 无密钥时必须 409
node server/scripts/smoke/p5-provider-stub.mjs  # P5：本地桩验证 HTTP → 解析 → 校验 → model_runs 落库
```

演示视频与演示脚本：

- [demo.mp4](docs/demo/demo.mp4)：真实执行的回放（95s，1280×720），画面逐行来自三条冒烟脚本的原始输出，`t=` 为真实耗时
- `bash docs/demo/demo.sh`：同样的演示，手动跑一遍即可得到与视频一致的内容
- `python3 docs/demo/build-video.py`：重新采集并生成 demo.mp4（需要 Pillow + ffmpeg）

## 四、当前状态

- ✅ 前后端骨架、自建账号鉴权、健康检查、构建通过
- ✅ EDA 基线层：客户端发现、命令树解析、会话生命周期、白名单操作、`invoke --code-file`
- ✅ 三件套导出：网表 / BOM（xlsx、csv）/ Gerber，已在官方示例工程 `示例工程_快速入门.eprj2` 上实测成功，产物落盘并记录 sha256
- ✅ P1 观测层：8 张证据表、任务状态机（并发安全）、`recordStep` 步骤留痕、工具调用留痕、证据 API、时间线 UI、产物下载（哈希复查）
- ✅ P2 校验内核：`format validate`、原理图 ERC、PCB DRC、网表检查（悬空引脚 / 单引脚网络），报告落盘为产物
- ✅ P3 增量改版内核：约束锁定（封装 / 关键网络 / 铜层数）、网表结构化差分、锁定项校验（冲突 409）
- ✅ P3 真机改版写入：`POST /revise` 在编辑器内按位号改参数并回读，改完导出网表做差分与锁定校验（`p3-revise.mjs` 11 项断言通过）
- ✅ P4 case-generate：Type-C + TP4056 充电 + NE555 呼吸灯，16 器件 / 14 网络，ERC 0 error、网表检查 0 error，自动产出网表、BOM 与验收表；生成结果回传工程落盘路径，可直接接 `/revise`
- ✅ P5 模型接入：5 家 OpenAI 兼容供应商（openai / deepseek / moonshot / zhipu / qwen）、`POST /tasks/:id/spec` 真实调用大模型做需求抽取并写 `model_runs`、矩阵跑批（无密钥如实 skipped）、验收表自动生成
- ✅ 前端「设计操作台」：任务详情页内完成 抽取 → 生成 → 改版，结果（判定 / 器件数 / 网络数 / ERC / 网表检查 / 工程路径）就地展示；浏览器实测 16 器件 / 14 网络、PASS、耗时 40s
- ✅ 演示视频：`docs/demo/demo.mp4`（真实输出回放，95s）
- ⏳ PCB 布局与 Gerber（按既定决策由人工完成）、LangGraph 编排、生产库与多用户部署

## 五、目标验收表（2026-12-27 实测）

| 案例 | 输入 | 判定依据 | 状态 |
|---|---|---|---|
| case-generate | "锂电池 Type-C 充电 + 555 呼吸灯" | 16 器件 / 14 网络；ERC 0 error 0 warning；网表检查 0 error（1 warning：单引脚网络）；网表与 BOM 已导出并记录 sha256 | ✅ 通过（无 PCB，Gerber 由人工完成） |
| case-generate 反例 | 需求缺 5 个字段 / 充电电流 0 | 均返回 400 `SPEC_INCOMPLETE`，`details.issues` 逐项列出字段与原因（5 项 / 1 项）；跨用户读任务 404 | ✅ 通过 |
| case-revise | 生成基线 → 锁定约束 → 把 R1 由 1.2k 改 1.5k | 约束锁定 21 项；改动前后值回读为 `1.2k → 1.5k`；改后网表差分 `changeCount = 0`；锁定项全通过 | ✅ 通过（真机写入） |
| case-revise 反例 | 把不存在的位号 `R99` 改值 | 编辑器内查不到位号即报错（502 `EXECUTION_ERROR`：图页内找不到位号），不静默跳过 | ✅ 通过 |
| case-revise 早期验证 | 改动封装 / 引脚网络 / 关键网络 | 自比对 0 差异；改动后差分精确指出 1 处封装 + 1 处引脚网络；触碰锁定返回 409 并列出冲突项 | ✅ 通过 |
| case-repair | 人为注入悬空引脚等缺陷 | 网表检查检出 17 处悬空/未映射引脚（修复前），修复后归零；坏 `.esch2` 的 `format.ok=false` 且 problems 非空；真实生成的 `.esch2`（2132 行）`format.ok=true`（error 0 / warning 1 / info 1） | ✅ 检出能力通过；自动修复未实现 |
| 模型接入 | 未配置任何 `*_API_KEY` | 5 家供应商状态如实 `configured=false` 并写明原因；`POST /tasks/:id/spec` 返回 409 `PROVIDER_NOT_CONFIGURED`；矩阵记 skipped | ✅ 拒绝伪造通过 |
| 模型接入（链路） | 本地 OpenAI 兼容桩（127.0.0.1） | `/spec` 返回 201；模型输出带 ```json 围栏也能解析；`model_runs` 落库 `provider=openai`、`promptTokens=123`/`completionTokens=45` | ✅ 链路通过（不代表任何真实厂商） |

## 六、明确未覆盖（如实声明）

1. **PCB 布局与 Gerber**：按既定决策由人工拖拽完成，本仓库不生成。
2. **位置类约束**：坐标只能通过常驻编辑器会话读取（`getState_X/Y`），当前锁定/差分链路是离线网表驱动，因此只锁封装、关键网络、铜层数三类；板框无读接口，同样未锁。
3. **case-repair 的自动修复**：只做检出，不做自动改图。
4. **真实模型跑批记录**：5 家适配器已就位且 `POST /tasks/:id/spec` 会真实调用模型并留痕 `model_runs`，但本机未配置任何 `*_API_KEY`，因此矩阵里全部如实记 skipped，没有"假通过"记录。配置任一 key 后同一条命令即可产出真实记录（代码路径已用本地桩验证，见验收表）。
5. **LangGraph 编排与生产部署**：未接入；当前生成链路是确定性的服务端编排（证据留痕、状态机、产物哈希均已就位，可被后续编排层复用）。
6. **演示视频**：`docs/demo/demo.mp4` 是三条真机冒烟原始输出的按真实时间轴回放（非屏幕录制，也没有旁白），可以 `bash docs/demo/demo.sh` 现场复现同样内容。

## 七、待补齐（阻塞项）

1. Agent 服务形态：LangGraph 官方云 / 自有云主机自托管
2. 生产 Postgres 连接串与账号权限
3. `LANGSMITH_API_KEY`、`LANGGRAPH_CLOUD_LICENSE_KEY`（若走自托管生产）
4. 模型 API Key（至少一家，建议 2–3 家）
