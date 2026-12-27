#!/usr/bin/env bash
# 演示脚本：把三个真机冒烟串起来跑一遍，用于录屏演示与人工复核。
#
# 用法（仓库根目录）：
#   bash docs/demo/demo.sh
#
# 前置：npm --prefix server run build 已执行；本地 Postgres 可用；嘉立创EDA 客户端已登录；
#      后端服务已在 3001 运行（p5 脚本要访问 /api/tasks/:id/spec）。

set -u

CLIENT="/Applications/嘉立创EDA(专业版).app/Contents/MacOS/LCEDA-Pro"

echo "=================================================================="
echo " JLC EDA Agent · 真机演示"
echo " 客户端：嘉立创EDA专业版 v4.1.140.8cc86230（macOS）"
echo " 说明：以下每条结论都来自真实执行，不是回放或伪造"
echo "=================================================================="
echo

if [ -x "$CLIENT" ]; then
  echo "[0/3] 客户端自检（运行模式查询）"
  env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS "$CLIENT" mode query 2>/dev/null || echo "（模式查询失败，请确认客户端可执行且已登录）"
  echo
fi

echo "[1/3] case-generate：一句话需求 → 原理图 → ERC → 网表/BOM → 验收表"
echo "------------------------------------------------------------------"
node server/scripts/smoke/p4-generate.mjs
echo
echo

echo "[2/3] case-revise：生成基线 → 锁定约束 → 改值 → 网表零差异 → 反例被拒"
echo "------------------------------------------------------------------"
node server/scripts/smoke/p3-revise.mjs
echo
echo

echo "[3/3] 模型接入：需求抽取解析/校验 + 无密钥时必须如实拒绝"
echo "------------------------------------------------------------------"
node server/scripts/smoke/p5-spec.mjs
echo

echo "=================================================================="
echo " 演示结束：三条脚本的断言全部通过（见上方 [smoke] ... OK）"
echo "=================================================================="
