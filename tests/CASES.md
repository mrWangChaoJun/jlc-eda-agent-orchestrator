# 测试案例规格与运行说明（4 个可运行案例）

> 所有厂商必须使用**同一版本、同一组样例**运行；断言以客观可核验结果为准。
> 参赛话题：`#嘉立创EDA AI生态热身赛`
> 状态：M1–M3 及门禁加固已实现，`npm test` 22/22 PASS；嘉立创 EDA 专业版客户端已安装、`npm run preflight` 6/6 通过；真实 EDA/模型结果仍待 M4 实测（缺 API Key）。
> 样例集哈希：`670c6b0fd65ade35e79b6fd43344734c5a56fddb0d545c5406f9d136726bbe1f`

## 统一运行方式

```bash
npm test                                        # 一键跑通 4 个案例 + 安全/矩阵护栏
npm run simulate                                # 测试替身逐案例运行并落盘 evidence/
node src/main.js run --case T01 --provider <name> --config config/models.json   # 真实运行
```

`npm test` 使用显式测试替身（模拟 CLI 可执行文件 + 本地 OpenAI 兼容 HTTP 服务），走与生产完全相同的 `agent → cli → evidence → verify` 代码路径；结果标记 `simulated: true`，不计入赛事兼容性通过厂商数。

## T01 · 环境探测与 CLI 能力发现

- **输入**：本机嘉立创 EDA 专业版安装环境
- **操作**：调用官方 `detect-easyeda-cli.sh` / `.ps1` + `<exe> --help` 动态发现命令
- **运行命令**：`node src/main.js run --case T01 --provider <name> --config config/models.json`
- **预期结果**：
  1. `artifacts/environment.json` 中 `ok=true`，发行版为 `lceda-pro` / `easyeda-pro`；
  2. `version`、`executable`、`commands` 均存在且命令数 ≥ 3（不依赖预置命令表）；
  3. 未执行禁用命令，本轮会话已清理。
- **证据**：`evidence/T01-<provider>-<timestamp>/`

## T02 · `.eprj3` 工程读取与导出

- **输入**：`--project` 指定的真实 `.eprj3` 工程（仿真测试使用 `fixtures/sample.eprj3` 测试替身目录）
- **操作**：在隔离会话中打开工程，导出 netlist、BOM、Gerber
- **运行命令**：`node src/main.js run --case T02 --provider <name> --config config/models.json --project <your.eprj3>`
- **预期结果**：
  1. 导出命令退出码为 0，CLI 响应信封 `ok=true`；
  2. `artifacts/netlist.txt` / `bom.csv` / `gerber.gbr` 均存在、非空且含对应格式标志；
  3. 本轮创建的会话全部以 `--destroy` 关闭，无残留。
- **证据**：`evidence/T02-<provider>-<timestamp>/`

## T03 · 自然语言生成电路

- **输入**：固定提示词 —— `做一块锂电池供电的 555 呼吸灯板，要能 Type-C 充电`（赛事练习提示词，固定用于跨模型对比）
- **操作**：模型通过官方 Skill 与本机 CLI 生成并保存新 `.eprj3` 工程，再导出网表与 BOM
- **运行命令**：`node src/main.js run --case T03 --provider <name> --config config/models.json`
- **预期结果**：
  1. `artifacts/breath555.eprj3` 存在且非空；
  2. `artifacts/netlist.txt` 与 `artifacts/bom.csv` 存在，网表器件数 ≥ 6、网络数 ≥ 4；
  3. 完整保留 detect / help / cli 工具调用序列与命令输出日志；
  4. 若模型未能完成，如实记为 `FAIL` 并留存失败阶段与原始输出。
- **证据**：`evidence/T03-<provider>-<timestamp>/`

## T04 · 增量改版（扩展案例）

- **输入**：原工程 + 追加需求「把供电改为 5V Type-C 直接供电并保持 LED 限流约束」
- **操作**：先导出改版前网表，再在原工程上增量修改并导出改版后网表与 BOM，写入 diff
- **运行命令**：`node src/main.js run --case T04 --provider <name> --config config/models.json --project <your.eprj3>`
- **预期结果**：
  1. `artifacts/before/netlist.txt` 与 `artifacts/after/netlist.txt` 均存在且内容不同；
  2. 锁定约束 `R1`（LED 限流）在改版前后均存在；
  3. `artifacts/diff.json` 含 `changed` 与 `locked` 字段。
- **证据**：`evidence/T04-<provider>-<timestamp>/`
