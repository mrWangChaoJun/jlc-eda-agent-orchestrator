#!/usr/bin/env bash
# 七段真机演示，同时作为完整回归。任何脚本失败都会中断，不跳过失败。
# 用法（仓库根目录）：bash docs/demo/demo.sh
# 前置：npm --prefix server run build；Postgres 可用；EDA 客户端已登录；后端在 3001 运行。

set -euo pipefail

CLIENT="/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro"

echo "=================================================================="
echo " JLC EDA Agent · 七段真机演示"
echo " 客户端：嘉立创EDA专业版 v4.1.140.8cc86230（macOS）"
echo " 每一行结论都来自当前执行；失败会中断并显示 FAIL"
echo "=================================================================="
echo

if [ -x "$CLIENT" ]; then
  echo "[0/7] 客户端运行模式"
  env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS "$CLIENT" mode query
  echo
fi

run_step() {
  local index="$1"
  local title="$2"
  local script="$3"
  echo "[$index/7] $title"
  echo "------------------------------------------------------------------"
  node "server/scripts/smoke/$script"
  echo
}

run_step 1 "三件套与证据链：网表 / BOM / Gerber + 哈希篡改检出" "p1-evidence.mjs"
run_step 2 "case-generate：需求 → 原理图 → ERC → 网表/BOM → 验收表" "p4-generate.mjs"
run_step 3 "case-revise：改值 + 新增去耦电容 + 位置/网络约束" "p3-revise.mjs"
run_step 4 "case-repair：断线 + 错接 + 封装错配 → 定点修复" "p2-repair.mjs"
run_step 5 "板框改版：80mm → 85mm → 80mm + DRC 不新增问题" "p3-board.mjs"
run_step 6 "模型接入：解析/校验 + 无密钥必须 409" "p5-spec.mjs"
run_step 7 "本地桩矩阵：真实 HTTP 调用 + 不一致反例 + 真机生成" "p5-provider-stub.mjs"

echo "=================================================================="
echo " 七段演示全部通过（见各段 [smoke] ... OK）"
echo "=================================================================="
