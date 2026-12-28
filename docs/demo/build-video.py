#!/usr/bin/env python3
"""生成 docs/demo/demo.mp4：先真机跑完全部冒烟脚本并逐行记录「相对耗时 + 原始输出」，再按真实时间轴渲染成视频。

用法（仓库根目录）：
    python3 docs/demo/build-video.py

依赖（本机已具备）：python3 + Pillow、ffmpeg、本地 Postgres、嘉立创EDA 客户端已登录、后端已在 3001 运行。

纪律：视频只是「真实输出的回放」，不做任何改写；失败行（含 FAIL / "pass": false）会被标红，
      所以脚本跑挂时视频也会诚实地显示失败。
"""
import json
import os
import shutil
import subprocess
import time

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
LOG = "/tmp/jlc-demo-log.jsonl"
FRAMES = "/tmp/jlc-demo-frames"
OUT_MP4 = os.path.join(ROOT, "docs/demo/demo.mp4")

WIDTH, HEIGHT = 1280, 720
FPS = 5
PAD = 36
TITLE_H = 56
FOOTER_H = 34
LINE_H = 23
FONT_PATH = "/System/Library/Fonts/Hiragino Sans GB.ttc"

STEPS = [
    ("[1/12] 迁移基线：空 schema 重放迁移 SQL + 唯一索引 / 枚举 / 外键", "node server/scripts/smoke/p0-migrations.mjs"),
    ("[2/12] P1 负例：外键 / 状态机并发 / 异常留痕 / 路径穿越 / 越权", "node server/scripts/smoke/p1-negative.mjs"),
    ("[3/12] 三件套与证据链：网表 / BOM / Gerber + 哈希篡改检出", "node server/scripts/smoke/p1-evidence.mjs"),
    ("[4/12] 格式校验反例：写坏 .esch2 → format.ok=false 且 problems 非空", "node server/scripts/smoke/p2-format.mjs"),
    ("[5/12] case-generate：一句话需求 → 原理图 → ERC → 三件套 → 验收表", "node server/scripts/smoke/p4-generate.mjs"),
    ("[6/12] case-revise：改值 + 新增去耦电容 + 位置/网络约束", "node server/scripts/smoke/p3-revise.mjs"),
    ("[7/12] case-repair：断线 + 错接 + 封装错配 → 定点修复 → 基线零差异", "node server/scripts/smoke/p2-repair.mjs"),
    ("[8/12] 板框改版：80mm → 85mm → 80mm + DRC 不新增问题", "node server/scripts/smoke/p3-board.mjs"),
    ("[9/12] 模型接入：需求抽取解析/校验 + 漏字段必须如实拒绝", "node server/scripts/smoke/p5-spec.mjs"),
    ("[10/12] 本地桩矩阵：真实 HTTP 调用 + 需求不一致反例 + 真机生成", "node server/scripts/smoke/p5-provider-stub.mjs"),
    ("[11/12] 真实厂商矩阵：qwen 真实调用并落库 + 端点不可达反例", "node server/scripts/smoke/p5-provider-real.mjs"),
    ("[12/12] Agent 主流程：需求 → 抽取 → 校验 → 生成 → 自检 → 验收表", "node server/scripts/smoke/p6-agent.mjs"),
]

HEADER = [
    "JLC EDA Agent · 真机演示（原始输出回放，非合成结果）",
    "客户端：嘉立创EDA专业版 v4.1.140.8cc86230（macOS）",
    "命令：node server/scripts/smoke/*.mjs   —— 下面每一行都是原始输出",
    "",
]

BG = (11, 15, 20)
BAR = (18, 24, 32)
FG = (214, 222, 235)
DIM = (120, 134, 152)
OK = (86, 200, 120)
ERR = (235, 100, 110)
ACCENT = (86, 156, 240)


def capture():
    entries = []
    start = time.time()

    def emit(text):
        t = round(time.time() - start, 2)
        entries.append({"t": t, "text": text})
        print(f"[{t:7.2f}s] {text}", flush=True)

    for line in HEADER:
        emit(line)
    for title, cmd in STEPS:
        emit("=" * 78)
        emit(title)
        emit("$ " + cmd)
        emit("-" * 78)
        process = subprocess.Popen(
            cmd, shell=True, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1
        )
        assert process.stdout is not None
        for raw in process.stdout:
            emit(raw.rstrip("\n"))
        code = process.wait()
        emit(f"[exit] {code}")
        emit("")
        if code != 0:
            raise RuntimeError(f"演示命令失败（exit {code}）：{cmd}；不生成成功视频")
    emit("=" * 78)
    emit(f"演示结束：{len(STEPS)} 条脚本断言全部通过（见 [smoke] ... OK）")
    emit("=" * 78)
    emit(f"[总耗时] {round(time.time() - start, 1)}s")

    with open(LOG, "w", encoding="utf-8") as fh:
        for entry in entries:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entries


def color_for(text):
    low = text.lower()
    if "fail" in low or '"pass": false' in low:
        return ERR
    if "ok" in low or "pass" in low or '"pass": true' in low:
        return OK
    if text.startswith("$ ") or (text.startswith("[") and f"/{len(STEPS)}]" in text[:6]):
        return ACCENT
    if text.startswith("=" * 10):
        return DIM
    return FG


def render(entries):
    total = entries[-1]["t"]
    duration = total + 2.5
    font = ImageFont.truetype(FONT_PATH, 17)
    font_small = ImageFont.truetype(FONT_PATH, 15)
    font_title = ImageFont.truetype(FONT_PATH, 21)
    visible_rows = (HEIGHT - TITLE_H - FOOTER_H - PAD) // LINE_H

    if os.path.isdir(FRAMES):
        shutil.rmtree(FRAMES)
    os.makedirs(FRAMES)

    index = 0
    t = 0.0
    while t < duration:
        shown = [e for e in entries if e["t"] <= t][-visible_rows:]
        img = Image.new("RGB", (WIDTH, HEIGHT), BG)
        draw = ImageDraw.Draw(img)
        draw.rectangle([0, 0, WIDTH, TITLE_H], fill=BAR)
        draw.text((PAD, 16), "JLC EDA Agent · 真机演示（原始输出回放）", font=font_title, fill=FG)
        draw.text((WIDTH - 250, 20), f"t = {t:6.1f}s / {total:5.1f}s", font=font_small, fill=DIM)

        y = TITLE_H + 20
        for entry in shown:
            draw.text((PAD, y), entry["text"][:112], font=font, fill=color_for(entry["text"]))
            y += LINE_H

        ratio = min(1.0, t / total) if total > 0 else 0.0
        draw.rectangle([PAD, HEIGHT - FOOTER_H + 8, WIDTH - PAD, HEIGHT - FOOTER_H + 14], fill=BAR)
        draw.rectangle(
            [PAD, HEIGHT - FOOTER_H + 8, PAD + int((WIDTH - 2 * PAD) * ratio), HEIGHT - FOOTER_H + 14],
            fill=ACCENT,
        )

        img.save(f"{FRAMES}/{index:05d}.png")
        index += 1
        t += 1.0 / FPS

    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-framerate", str(FPS), "-i", f"{FRAMES}/%05d.png",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23",
            "-movflags", "+faststart", OUT_MP4,
        ],
        check=True,
    )
    print(f"frames={index} duration={duration:.1f}s -> {OUT_MP4}")


if __name__ == "__main__":
    render(capture())
