#!/usr/bin/env python3
"""
前端包体积棘轮门禁（Bundle Budget Gate）。

读取 frontend/dist/index.html 与 frontend/dist/assets/*.js，以确定性 gzip (level=9)
计算入口 JS、入口静态闭包及核心路由/重型模块分片体积，与基线 JSON 比对：
只允许持平或下降，超过基线即退出码 1。

用法：
    python Scripts/CheckBundleBudget.py                  # 按基线校验
    python Scripts/CheckBundleBudget.py --update         # 仅收紧（不升）基线
    python Scripts/CheckBundleBudget.py --update --allow-increase  # 显式重定基线
    python Scripts/CheckBundleBudget.py --dist <dir> --baseline <json>
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIST = ROOT / "frontend" / "dist"
DEFAULT_BASELINE = ROOT / "Scripts" / "bundle-budget-baseline.json"

ENTRY_SCRIPT_RE = re.compile(
    r'<script\b[^>]*type=["\']module["\'][^>]*src=["\'](?:\./|/)?assets/([^"\']+\.js)["\']',
    re.IGNORECASE,
)
STATIC_IMPORT_RE = re.compile(r'from"\./([^"]+\.js)"')


def gzip_kb(data: bytes) -> float:
    """使用确定性 gzip (mtime=0, compresslevel=9) 计算 kB（1024 字节基准）。"""
    return round(len(gzip.compress(data, compresslevel=9, mtime=0)) / 1024.0, 2)


def find_single_chunk(assets_dir: Path, prefix: str) -> Path | None:
    """按 chunk 前缀匹配单个构建产物（取体积最大项以防同名冲突）。"""
    matches = sorted(assets_dir.glob(f"{prefix}-*.js"), key=lambda p: p.stat().st_size, reverse=True)
    return matches[0] if matches else None


def measure_static_closure_gzip_kb(assets_dir: Path, entry_name: str) -> tuple[float, int]:
    """沿静态 from"./xxx.js" 引用计算 BFS 闭包 gzip 总量。"""
    seen: set[str] = set()
    queue = [entry_name]
    total_bytes = 0
    while queue:
        name = queue.pop(0)
        if name in seen:
            continue
        seen.add(name)
        chunk_path = assets_dir / name
        if not chunk_path.is_file():
            continue
        data = chunk_path.read_bytes()
        total_bytes += len(gzip.compress(data, compresslevel=9, mtime=0))
        text = data.decode("utf-8", errors="ignore")
        for imp in STATIC_IMPORT_RE.findall(text):
            if imp not in seen:
                queue.append(imp)
    return round(total_bytes / 1024.0, 2), len(seen)


def measure_dist(dist_dir: Path) -> tuple[dict[str, float], dict[str, int]]:
    """读取构建目录并返回核心体积指标（kB gzip）与元数据。"""
    index_html = dist_dir / "index.html"
    assets_dir = dist_dir / "assets"
    if not index_html.is_file() or not assets_dir.is_dir():
        raise FileNotFoundError(f"构建产物不存在：{index_html} 或 {assets_dir}")

    html_text = index_html.read_text(encoding="utf-8", errors="ignore")
    entry_match = ENTRY_SCRIPT_RE.search(html_text)
    if not entry_match:
        raise ValueError(f"无法在 {index_html} 中定位入口 module script")
    entry_name = entry_match.group(1)
    entry_path = assets_dir / entry_name
    if not entry_path.is_file():
        raise FileNotFoundError(f"入口 chunk 不存在：{entry_path}")

    closure_kb, closure_count = measure_static_closure_gzip_kb(assets_dir, entry_name)
    metrics: dict[str, float] = {
        "entry_js_gzip_kb": gzip_kb(entry_path.read_bytes()),
        "entry_closure_gzip_kb": closure_kb,
    }
    meta: dict[str, int] = {"entry_closure_chunks": closure_count}

    named_chunks = {
        "landing_view_gzip_kb": "LandingView",
        "home_view_gzip_kb": "HomeView",
        "cesium_container_gzip_kb": "CesiumContainer",
    }
    for metric_key, prefix in named_chunks.items():
        chunk = find_single_chunk(assets_dir, prefix)
        if chunk is not None:
            metrics[metric_key] = gzip_kb(chunk.read_bytes())
    return metrics, meta


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    parser.add_argument("--update", action="store_true", help="将当前实测值写入基线（默认仅允许收紧）")
    parser.add_argument("--allow-increase", action="store_true", help="配合 --update 使用，允许显式提高基线")
    parser.add_argument("--quiet", action="store_true", help="仅输出汇总行")
    args = parser.parse_args(argv)

    try:
        current, meta = measure_dist(args.dist.resolve())
    except (FileNotFoundError, ValueError, OSError) as exc:
        print(f"[包体积门禁] 读取构建产物失败：{exc}")
        return 2

    baseline_path: Path = args.baseline.resolve()
    baseline: dict[str, float] = {}
    if baseline_path.is_file():
        baseline = json.loads(baseline_path.read_text(encoding="utf-8"))

    if args.update:
        if baseline and not args.allow_increase:
            regressions = [
                f"{k}: {current[k]:.2f} > {float(baseline[k]):.2f} kB"
                for k in current
                if k in baseline and current[k] > float(baseline[k])
            ]
            if regressions:
                print("[包体积门禁] 拒绝更新基线（体积回退）：")
                for item in regressions:
                    print(f"  ! {item}")
                return 1
        next_baseline = dict(sorted(current.items()))
        baseline_path.write_text(json.dumps(next_baseline, indent=2) + "\n", encoding="utf-8")
        print(f"[包体积门禁] 基线已更新：{baseline_path.name}")
        for k, v in next_baseline.items():
            old = f" (原 {float(baseline[k]):.2f})" if k in baseline else ""
            print(f"  {k:<28} {v:7.2f} kB{old}")
        return 0

    if not baseline:
        print(f"[包体积门禁] 基线文件缺失：{baseline_path}（请先运行 --update 初始化）")
        return 2

    regressions: list[str] = []
    if not args.quiet:
        print(f"[包体积门禁] 指标（gzip level=9；入口闭包 {meta['entry_closure_chunks']} chunks）：")
    for key in sorted(current.keys()):
        cur_val = current[key]
        if key not in baseline:
            if not args.quiet:
                print(f"  {key:<28} {cur_val:7.2f} kB  (未设基线)")
            continue
        base_val = float(baseline[key])
        delta = cur_val - base_val
        status = "FAIL" if delta > 0 else ("TIGHTEN" if delta < 0 else "=")
        if delta > 0:
            regressions.append(f"{key}: {cur_val:.2f} > {base_val:.2f} kB (+{delta:.2f})")
        if not args.quiet:
            print(f"  {key:<28} {cur_val:7.2f} kB · 基线 {base_val:7.2f} kB  ({delta:+.2f}) {status}")

    if regressions:
        print("[包体积门禁] FAIL — 存在超出基线的体积回退：")
        for item in regressions:
            print(f"  ! {item}")
        return 1

    print("[包体积门禁] PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
