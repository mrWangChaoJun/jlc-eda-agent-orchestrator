# 多模型兼容性验证记录

> 参赛话题：`#嘉立创EDA AI生态热身赛`
> 计数口径：使用**同一作品版本和同一组测试样例**验证不同厂商；只统计实测通过的厂商，同一家厂商只计一次。

## 运行基线

| 项 | 值 |
|---|---|
| 作品版本（git commit / tag） | 待 M4 实测时锁定（所有厂商使用同一 commit） |
| 测试样例集版本（`suite_hash`） | `670c6b0fd65ade35e79b6fd43344734c5a56fddb0d545c5406f9d136726bbe1f` |
| `easyeda-cli-skill` 版本 | 官方仓库 main 分支（已安装到 `~/.claude/skills/easyeda-cli`，Apache-2.0） |
| 嘉立创 EDA 专业版版本 | 4.1.140.8cc86230（`lceda-pro`，`npm run detect` 实测 `ok:true`，`versionSource: help`） |
| 验证命令模板 | `node src/main.js run --case all --provider <name> --config config/models.json --project <your.eprj3>` |

> 自动生成的机器可读结果见 `evidence/matrix.json` 与中文 `evidence/REPORT.md`；生成器会强制校验 `commit` 与 `suiteHash` 一致，并自动排除 `simulated: true` 的测试替身运行。

## 模型与结果矩阵

状态说明：`PASS` = 全部必选断言通过；`FAIL` = 存在未通过断言；`NOT_RUN` = 未验证。

| 厂商 | 模型名称 | 模型版本 | T01 | T02 | T03 | T04 | 通过判定 | 运行命令 | 证据目录 |
|---|---|---|---|---|---|---|---|---|---|
| （待实测） | | | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | — | | |

> 当前无任何真实模型实测结果，**不预先声明厂商通过**。每完成一家厂商验证即追加一行并附证据链接；同一厂商只计一次。

## 单家厂商记录模板

### <厂商名> / <模型名称> / <模型版本>

- **运行命令**：
  ```bash
  node src/main.js run --case all --provider <name> --config config/models.json --project <your.eprj3>
  ```
- **环境变量**：`config/models.json` 中 `apiKeyEnv` 指定的环境变量（仅本地配置，不入库）
- **测试样例**：T01 / T02 / T03（必选）+ T04（扩展，详见 `tests/CASES.md`）
- **预期结果**：见 `tests/CASES.md` 各案例断言
- **实测结果**：待填写
- **失败归因（如有）**：待填写
- **证据路径**：`evidence/<run-id>/`
