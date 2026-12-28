#!/usr/bin/env bash
# 十二段真机演示，同时作为完整回归。任何脚本失败都会中断，不跳过失败。
# 用法（仓库根目录）：bash docs/demo/demo.sh
# 前置：npm --prefix server run build；Postgres 可用；EDA 客户端已登录；后端在 3001 运行；
#       至少配置一家真实厂商密钥（第 11、12 段要真实调用，缺密钥会如实失败而不是跳过）。

set -euo pipefail

CLIENT="/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro"
TOTAL=12

echo "=================================================================="
echo " JLC EDA Agent · 十二段真机演示"
echo " 客户端：嘉立创EDA专业版 v4.1.140.8cc86230（macOS）"
echo " 每一行结论都来自当前执行；失败会中断并显示 FAIL"
echo "=================================================================="
echo

if [ -x "$CLIENT" ]; then
  echo "[0/$TOTAL] 客户端运行模式"
  env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS "$CLIENT" mode query
  echo
fi

run_step() {
  local index="$1"
  local title="$2"
  local script="$3"
  echo "[$index/$TOTAL] $title"
  echo "------------------------------------------------------------------"
  node "server/scripts/smoke/$script"
  echo
}

run_step 1 "迁移基线：空 schema 重放迁移 SQL + 唯一索引 / 枚举 / 外键" "p0-migrations.mjs"
run_step 2 "P1 负例：外键 / 状态机并发 / 异常留痕 / 路径穿越 / 越权" "p1-negative.mjs"
run_step 3 "三件套与证据链：网表 / BOM / Gerber + 哈希篡改检出" "p1-evidence.mjs"
run_step 4 "格式校验反例：写坏 .esch2 → format.ok=false 且 problems 非空" "p2-format.mjs"
run_step 5 "case-generate：需求 → 原理图 → ERC → 三件套 → 验收表" "p4-generate.mjs"
run_step 6 "case-revise：改值 + 新增去耦电容 + 位置/网络约束" "p3-revise.mjs"
run_step 7 "case-repair：断线 + 错接 + 封装错配 → 定点修复" "p2-repair.mjs"
run_step 8 "板框改版：80mm → 85mm → 80mm + DRC 不新增问题" "p3-board.mjs"
run_step 9 "模型接入：解析/校验 + 漏字段必须如实拒绝" "p5-spec.mjs"
run_step 10 "本地桩矩阵：真实 HTTP 调用 + 不一致反例 + 真机生成" "p5-provider-stub.mjs"
run_step 11 "真实厂商矩阵：qwen 真实调用 + 端点不可达反例" "p5-provider-real.mjs"
run_step 12 "Agent 主流程：需求 → 抽取 → 校验 → 生成 → 自检 → 验收表" "p6-agent.mjs"

echo "=================================================================="
echo " 十二段演示全部通过（见各段 [smoke] ... OK）"
echo "=================================================================="
