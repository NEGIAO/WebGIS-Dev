#!/usr/bin/env python3
"""
前端包体积棘轮门禁（Bundle Budget Gate）。

读取 frontend/dist/index.html 与 frontend/dist/assets/*.js，以确定性 gzip (level=9)
计算核心指标的**静态闭包体积**并与基线 JSON 比对：
- 硬门禁（闭包体积，与分包归属无关）：入口闭包 entry_closure_gzip_kb 及核心路由/重型
  分片闭包 landing_view / home_view / cesium_container；
- 告警指标（受分包归属影响，不计入失败）：entry_js_gzip_kb（入口单分片）。
只允许持平或下降（允许 0.5 kB 跨平台 chunk hash / gzip 抖动容差），超出即退出码 1。

基线只允许由 CI 实测更新：`--update` 在非 CI 环境（未设置 CI=true）直接拒绝，
避免本地陈旧 node_modules / 不同 rolldown 版本的分包结果污染基线；CI 侧由
`.github/workflows/bundle-budget-baseline.yml` 触发实测更新。

默认 dist 模式下还会校验已安装的 vite / rolldown / terser 版本与
frontend/package-lock.json 一致，不一致退出 2 并提示执行 npm ci。

用法：
    python Scripts/CheckBundleBudget.py                  # 按基线校验
    CI=true python Scripts/CheckBundleBudget.py --update # 仅收紧（不升）基线（仅 CI）
    CI=true python Scripts/CheckBundleBudget.py --update --allow-increase  # CI 显式重定基线
    python Scripts/CheckBundleBudget.py --dist <dir> --baseline <json>
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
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
# 匹配静态 import：`from"./x.js"` 与纯副作用 `import"./x.js"`（不匹配动态 import("./x.js")）
STATIC_IMPORT_RE = re.compile(r'(?:from|import)\s*["\']\./([^"\']+\.js)["\']')

# 跨平台 chunk hash 字符差异实测 gzip 抖动 ≤ 0.01 kB；0.5 kB 容差远小于 1% 且仍能拦截真实增长
TOLERANCE_KB = 0.5

NAMED_CLOSURE_METRICS = {
    "landing_view_closure_gzip_kb": "LandingView",
    "home_view_closure_gzip_kb": "HomeView",
    "cesium_container_closure_gzip_kb": "CesiumContainer",
}
HARD_METRICS = ("entry_closure_gzip_kb", *NAMED_CLOSURE_METRICS)
ADVISORY_METRICS = ("entry_js_gzip_kb",)
TOOLCHAIN_PACKAGES = ("vite", "rolldown", "terser")


def gzip_kb(data: bytes) -> float:
    """使用确定性 gzip (mtime=0, compresslevel=9) 计算 kB（1024 字节基准）。"""
    return round(len(gzip.compress(data, compresslevel=9, mtime=0)) / 1024.0, 2)


def is_ci_env() -> bool:
    """仅 GitHub Actions / CI 环境（CI=true）允许更新基线。"""
    return os.environ.get("CI", "").strip().lower() in {"1", "true", "yes"}


def verify_toolchain() -> list[str]:
    """核对已安装构建工具版本与 package-lock.json 一致，返回问题列表。"""
    frontend = ROOT / "frontend"
    lock_path = frontend / "package-lock.json"
    if not lock_path.is_file():
        return [f"缺少 {lock_path}"]
    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"无法读取 {lock_path.name}：{exc}"]
    packages = lock.get("packages", {}) if isinstance(lock, dict) else {}
    problems: list[str] = []
    for name in TOOLCHAIN_PACKAGES:
        expected = packages.get(f"node_modules/{name}", {}).get("version")
        if not expected:
            continue
        installed_path = frontend / "node_modules" / name / "package.json"
        if not installed_path.is_file():
            problems.append(f"{name}: 未安装（lockfile {expected}）")
            continue
        try:
            installed = json.loads(installed_path.read_text(encoding="utf-8")).get("version")
        except (OSError, json.JSONDecodeError) as exc:
            problems.append(f"{name}: 无法读取已安装版本（{exc}）")
            continue
        if installed != expected:
            problems.append(f"{name}: 已安装 {installed} ≠ lockfile {expected}")
    return problems


def find_single_chunk(assets_dir: Path, prefix: str) -> Path | None:
    """按 chunk 前缀匹配单个构建产物（取体积最大项以防同名冲突）。"""
    matches = sorted(assets_dir.glob(f"{prefix}-*.js"), key=lambda p: p.stat().st_size, reverse=True)
    return matches[0] if matches else None


def measure_static_closure_gzip_kb(assets_dir: Path, entry_name: str) -> tuple[float, int]:
    """沿静态 import 引用计算 BFS 闭包 gzip 总量。"""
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

    for metric_key, prefix in NAMED_CLOSURE_METRICS.items():
        chunk = find_single_chunk(assets_dir, prefix)
        if chunk is not None:
            closure_kb, _ = measure_static_closure_gzip_kb(assets_dir, chunk.name)
            metrics[metric_key] = closure_kb
    return metrics, meta


def classify_status(delta: float, advisory: bool) -> str:
    """返回指标状态：告警指标永不 FAIL；硬指标超出容差才 FAIL。"""
    if delta > TOLERANCE_KB:
        return "WARN" if advisory else "FAIL"
    if delta > 0:
        return "WARN" if advisory else "OK"
    if delta < 0:
        return "TIGHTEN"
    return "="


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    parser.add_argument("--update", action="store_true", help="将当前实测值写入基线（仅 CI 环境允许）")
    parser.add_argument("--allow-increase", action="store_true", help="配合 --update 使用，允许显式提高基线")
    parser.add_argument("--quiet", action="store_true", help="仅输出汇总行")
    args = parser.parse_args(argv)

    dist_dir = args.dist.resolve()
    if dist_dir == DEFAULT_DIST.resolve():
        problems = verify_toolchain()
        if problems:
            print("[包体积门禁] 依赖安装与 frontend/package-lock.json 不一致（请先执行 cd frontend && npm ci）：")
            for item in problems:
                print(f"  ! {item}")
            return 2

    try:
        current, meta = measure_dist(dist_dir)
    except (FileNotFoundError, ValueError, OSError) as exc:
        print(f"[包体积门禁] 读取构建产物失败：{exc}")
        return 2

    baseline_path: Path = args.baseline.resolve()
    baseline: dict[str, float] = {}
    if baseline_path.is_file():
        baseline = json.loads(baseline_path.read_text(encoding="utf-8"))

    if args.update:
        if not is_ci_env():
            print("[包体积门禁] 拒绝更新基线：基线只允许由 CI 实测更新（需 CI=true）。")
            print("  本地请仅执行只读校验；更新请触发 GitHub Actions workflow `bundle-budget-baseline`。")
            return 2
        missing_tracked = [k for k in HARD_METRICS if k in baseline and k not in current]
        if missing_tracked:
            print("[包体积门禁] 拒绝更新基线：以下已登记硬指标在当前构建产物中缺失（不允许静默从基线移除）：")
            for item in missing_tracked:
                print(f"  ! {item}")
            return 2
        if baseline and not args.allow_increase:
            regressions = [
                f"{k}: {current[k]:.2f} > {float(baseline[k]):.2f} kB"
                for k in HARD_METRICS
                if k in current and k in baseline and current[k] - float(baseline[k]) > TOLERANCE_KB
            ]
            if regressions:
                print("[包体积门禁] 拒绝更新基线（硬指标体积回退）：")
                for item in regressions:
                    print(f"  ! {item}")
                return 1
        next_baseline = dict(sorted(current.items()))
        baseline_path.write_text(json.dumps(next_baseline, indent=2) + "\n", encoding="utf-8")
        print(f"[包体积门禁] 基线已更新（CI 实测）：{baseline_path.name}")
        for k, v in next_baseline.items():
            old = f" (原 {float(baseline[k]):.2f})" if k in baseline else ""
            tag = " [告警指标]" if k in ADVISORY_METRICS else ""
            print(f"  {k:<34} {v:7.2f} kB{old}{tag}")
        return 0

    if not baseline:
        print(f"[包体积门禁] 基线文件缺失：{baseline_path}（请在 CI 触发 bundle-budget-baseline workflow 初始化）")
        return 2

    regressions: list[str] = []
    if not args.quiet:
        print(
            f"[包体积门禁] 指标（gzip level=9；入口闭包 {meta['entry_closure_chunks']} chunks；"
            f"硬门禁=闭包体积，容差 ±{TOLERANCE_KB} kB；entry_js 单分片仅告警）："
        )
    for key in sorted(set(current) | set(baseline)):
        if key not in HARD_METRICS and key not in ADVISORY_METRICS:
            continue
        advisory = key in ADVISORY_METRICS
        cur_val = current.get(key)
        base_val = float(baseline[key]) if key in baseline else None
        if cur_val is None:
            regressions.append(f"{key}: 构建产物中未找到对应分片（基线 {base_val:.2f} kB）")
            if not args.quiet:
                print(f"  {key:<34} {'—':>10} · 基线 {base_val:7.2f} kB  MISSING FAIL")
            continue
        if base_val is None:
            if advisory:
                if not args.quiet:
                    print(f"  {key:<34} {cur_val:7.2f} kB  (未设基线，告警指标忽略)")
                continue
            regressions.append(f"{key}: 基线缺少该指标（实测 {cur_val:.2f} kB，请在 CI 更新基线）")
            if not args.quiet:
                print(f"  {key:<34} {cur_val:7.2f} kB  (基线缺少) FAIL")
            continue
        delta = cur_val - base_val
        status = classify_status(delta, advisory)
        if status == "FAIL":
            regressions.append(f"{key}: {cur_val:.2f} > {base_val:.2f} kB (+{delta:.2f})")
        if not args.quiet:
            suffix = "  [告警指标，不阻断]" if advisory and status == "WARN" else ""
            print(f"  {key:<34} {cur_val:7.2f} kB · 基线 {base_val:7.2f} kB  ({delta:+.2f}) {status}{suffix}")

    if regressions:
        print("[包体积门禁] FAIL — 存在超出基线的体积回退：")
        for item in regressions:
            print(f"  ! {item}")
        return 1

    print("[包体积门禁] PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
