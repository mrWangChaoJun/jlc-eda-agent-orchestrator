# 演示视频脚本（M4）

> 赛事要求：须展示使用场景、真实输入、操作过程与可核验结果，并演示条件变化或异常处理；视频简介须完整保留 `#嘉立创EDA AI生态热身赛`。
> 建议时长：3–5 分钟，不要求露脸或专业剪辑，屏幕录制 + 旁白即可。

## 发布简介（逐字保留话题）

```
嘉立创EDA AI驱动硬件开发工具生态热身赛 · AI Agent 赛道作品：JLC EDA 多模型硬件设计编排 Agent
以官方 easyeda-cli-skill 与本机 JLCEDA Pro CLI 为底座，同一组标准化任务（T01–T04）横向验证多家大模型，自动留存命令、产物 SHA-256 与逐项断言证据，生成严格合规的多模型兼容性矩阵。
#嘉立创EDA AI生态热身赛
```

## 分镜

| 段落 | 时长 | 画面 | 旁白要点 |
|---|---|---|---|
| 1. 场景与痛点 | 0:00–0:40 | 展示 README 与 `docs/DEVELOPMENT-PLAN.md` | 目标用户是嘉立创 EDA 使用者与模型选型团队；解决「模型在 EDA CLI 上到底能不能可靠干活」缺少可复现证据的问题 |
| 2. 环境与真实输入 | 0:40–1:10 | 执行 `npm run detect`、`npm run preflight`、`node src/main.js suite-hash`，展示官方检测器输出、6 项就绪断言与动态命令发现 | 不硬编码 CLI 命令，一切以本机 `--help` 为准；preflight 先把环境就绪与模型能力分开；固定样例集哈希保证跨模型可比 |
| 3. 真实操作与结果 | 1:10–2:40 | 运行 `node src/main.js run --case all --provider <实测厂商> --config config/models.json`，随后打开 `evidence/<run-id>/report.md`、`trace.jsonl`、`manifest.json` | 逐项展示 T01–T04 断言通过依据、产物文件与 SHA-256；运行 `node src/main.js matrix` 展示兼容性报告 |
| 4. 条件变化与异常处理 | 2:40–3:30 | 故意不设置 `apiKeyEnv` 或传入未安装 CLI 的环境，展示 `FAIL` 证据与 `trace.jsonl` 中的失败阶段、原始输出与会话清理；随后展示 `npm test` 测试替身全绿且被矩阵排除 | 异常不掩盖、不虚报；测试替身只验证编排器，实测通过厂商才计入赛事矩阵 |
| 5. 完成情况与复现 | 3:30–4:00 | 对照 `docs/ACCEPTANCE.md` 与 `git log`，展示安装步骤与复现命令 | 说明已实现功能、现有限制（依赖本机客户端与 API Key）与一键复现方法 |

## 录制前检查清单

- [x] 本机已安装嘉立创 EDA 专业版 v4.1.70+，`npm run detect` 返回 `ok:true`（实测 4.1.140.8cc86230）
- [x] `npm run preflight` 6/6 通过（真实 CLI 只读自检，不调用模型 API）
- [ ] `config/models.json` 已由 `models.example.json` 生成；**实测模型版本待填写**，API Key 仅通过环境变量注入（M4 最后一步）
- [ ] 所有实测厂商使用同一 `git commit` 与同一 `suite_hash`
- [ ] 视频简介完整包含 `#嘉立创EDA AI生态热身赛`
- [ ] 视频在评审期间可正常访问
