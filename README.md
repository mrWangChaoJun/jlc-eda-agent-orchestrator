# JLC EDA Agent（重建中）

> 参赛话题：`#嘉立创EDA AI生态热身赛`
> 赛道：AI Agent 赛道 · 多模型硬件设计编排

旧实现（零依赖 CLI）已完整归档到 `origin/legacy` 分支（`3dcef67`），本仓库按新架构从零重建。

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
server/   Express + TS 后端（鉴权、健康检查，后续接 EDA 与 Agent）
web/      Vue3 + Element Plus 前端（登录、控制台）
docs/     文档（待重建）
```

## 三、本地启动

```bash
# 1) 数据库（需已安装 Docker）
cd server && docker compose up -d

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

## 四、当前状态

- ✅ 阶段 0：前后端骨架、鉴权、健康检查、构建通过
- ⏳ 阶段 1：EDA 基线层（`open → invoke(--code-file) → session close --destroy`）
- ⏳ 阶段 2：LangGraph 图与 Agent Server
- ⏳ 阶段 3：生产库、多用户、Bridge 与前端业务页

## 五、待补齐（阻塞项）

1. Agent 服务形态：LangGraph 官方云 / 自有云主机自托管
2. 生产 Postgres 连接串与账号权限
3. `LANGSMITH_API_KEY`、`LANGGRAPH_CLOUD_LICENSE_KEY`（若走自托管生产）
4. 模型 API Key（至少一家，建议 2–3 家）
