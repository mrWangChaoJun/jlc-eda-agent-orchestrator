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

P1 证据链冒烟（真机导出两件产物 + 篡改校验，跑完自动清理）：

```bash
npm --prefix server run build
node server/scripts/smoke/p1-evidence.mjs
```

## 四、当前状态

- ✅ 前后端骨架、自建账号鉴权、健康检查、构建通过
- ✅ EDA 基线层：客户端发现、命令树解析、会话生命周期、白名单操作、`invoke --code-file`
- ✅ 三件套导出：网表 / BOM（xlsx、csv）/ Gerber，已在官方示例工程 `示例工程_快速入门.eprj2` 上实测成功，产物落盘并记录 sha256
- ✅ P1 观测层：8 张证据表、任务状态机（并发安全）、`recordStep` 步骤留痕、工具调用留痕、证据 API、时间线 UI、产物下载（哈希复查）
- ⏳ P2 校验内核、P3 增量改版、P4 端到端生成、P5 多模型矩阵
- ⏳ LangGraph 编排、生产库与多用户部署

## 五、目标验收表（待 P1 完成后由报告自动生成）

| 案例 | 输入 | 预期 | 状态 |
|---|---|---|---|
| case-generate | "锂电池 Type-C 充电 + 555 呼吸灯" | 工程通过格式校验与 DRC，三件套导出成功，验收表齐全 | 未实现 |
| case-revise | 在 case-generate 产物上改限流电阻、加去耦、板框加宽 5mm | 锁定约束零破坏，网表差异仅限预期范围 | 未实现 |
| case-repair | 人为注入漏接引脚 / 短路 / 封装错配 | 全部检出并修复，不出现"通过但实际错误" | 未实现 |

## 六、待补齐（阻塞项）

1. Agent 服务形态：LangGraph 官方云 / 自有云主机自托管
2. 生产 Postgres 连接串与账号权限
3. `LANGSMITH_API_KEY`、`LANGGRAPH_CLOUD_LICENSE_KEY`（若走自托管生产）
4. 模型 API Key（至少一家，建议 2–3 家）
