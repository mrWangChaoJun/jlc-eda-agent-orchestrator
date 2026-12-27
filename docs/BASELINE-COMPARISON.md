# 基线对照表（对应合规自查「坑 3：简单复刻，无明显提升」）

> 依据：官方 `easyeda-cli-skill` 的 `README.md` / `SKILL.md`（已安装到 `~/.claude/skills/easyeda-cli`）与本仓库源码、测试、文档。
> **能力边界**：这是**功能维度对照**，不是性能基准测试，不含量化跑分或第三方产品实测结论；「常见 Agent 框架」为泛指的架构类别，不指向特定版本。

## 对照维度

| 维度 | 官方 easyeda-cli-skill 单独使用 | 通用 Agent + skill（Claude Code 等） | 常见 Agent 框架方案 | 本项目（编排 Agent） |
|---|---|---|---|---|
| 主要目标 | 教会 Agent 驱动 EDA CLI、检测安装 | 用自然语言完成单次硬件设计任务 | 提供通用循环、工具与记忆抽象 | 把「模型 × EDA CLI 任务」变成**可复现、可审计的兼容性矩阵** |
| 命令来源 | 要求以本机 `--help` 为准，运行时发现 | 由 Agent 遵循 skill 指令 | 取决于自建工具层 | `discoverCommands` 从真实 `--help` 动态解析；主命令须在发现集合内才允许执行 |
| 结果判定 | 无内置断言 | 由模型/人判断 | 通常需自行实现 | `verify.js` 逐项客观断言（退出码、信封、文件/格式、器件与网络数、会话清理） |
| 证据留存 | 无 | 会话记录，格式不固定 | 依赖可观测性组件 | 每轮 `trace.jsonl` + `manifest.json`（产物 SHA-256）+ `report.md` + `input.json` / `result.json` |
| 跨模型可比 | 不涉及 | 不涉及 | 需自建 | 强制同一 `commit` + 同一 `suite_hash`，不一致运行被排除；测试替身永不计数 |
| 依赖 | Bash / PowerShell | Agent 运行时 | 框架及依赖树 | **零第三方依赖**，Node ≥ 20.11，`npm test` 一键复现 |
| 安全护栏 | 只读检测脚本 | 依赖 Agent 自律 | 依赖框架配置 | 危险命令黑名单、会话归属校验、写入路径限定 `artifacts/`、`shell:false`、子进程环境隔离 |
| 防「写假产物」 | 不涉及 | 不涉及 | 通常不涉及 | C5–C7 门禁：产物↔工具步来源绑定 + CLI 退出码核验 + 守恒证明（锁定值、未声明变更、另起替代工程） |
| 上下文成本 | 依赖 skill 文档 | 由 Agent 管理 | 框架 abstractions | 显式 `CONTEXT_BUDGET`，头尾保留式裁剪，可度量可回归 |

## 差异化结论（可核验）

1. **不是给 skill 换壳**：不复制官方 skill 源码，通过官方检测脚本与本机 CLI 与之对接；本仓库新增的是断言、证据、矩阵与门禁层。
2. **提升点集中在「可审计性」**：把「某模型能不能干这活」从主观判断变成有命令日志、磁盘产物 SHA-256 与逐项断言的机器可判定结果，且同一版本、同一组样例横向可比。
3. **防伪造是独立一层**：`conservation.js` 的守恒证明与来源绑定，使「写几个假文本 + 占位 CLI」不再能骗过 PASS（见 `tests/conservation.test.js` 的 NC-01 与 `tests/preflight.test.js` 的 NC-03/NC-04）。
4. **代价如实说明**：零依赖换来的是没有长期记忆、没有多 Agent 协作、没有向量库；真实 `.eprj3` 产物与多厂商通过数必须在配置 API Key 后实测，当前为 `NOT_RUN`，详见 `docs/MODEL-MATRIX.md`。

## 复现方式

```
npm run check && npm test && npm run simulate
npm run preflight        # 真实 CLI 只读自检（无需 API Key）
node src/main.js matrix  # 输出矩阵与中文报告，自动排除 simulated
```
