#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""版本号一致性门禁。

背景：Force_command §5 要求 README 三处（项目简介行 / 版本演进表首行 / 页脚）与
`Docs/Guide/CHANGELOG.md` 首条版本号一致，且版本演进表恒定 3 行。该规则历史上
至少两次失守（V3.6.36 / V3.7.16 批次），且「项目简介行」是
`frontend/vite.config.js` 正则 `/当前版本[^\\d]*(\\d+\\.\\d+\\.\\d+)/` 的机器读取源，
缺口存续期间构建注入的 `__APP_VERSION__` 与真实发布版本不符（用户可见的版本号错报）。

本脚本只做静态校验，不修改任何文件。

用法：
    python Scripts/CheckVersionConsistency.py            # 校验，失败退出码 1
    python Scripts/CheckVersionConsistency.py --verbose  # 额外打印每个采集点

退出码：
    0  全部一致
    1  存在不一致 / 采集失败 / 表格行数越界
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
README = ROOT / "README.md"
CHANGELOG = ROOT / "Docs" / "Guide" / "CHANGELOG.md"

VERSION_RE = re.compile(r"V?(\d+\.\d+\.\d+)")
INTRO_RE = re.compile(r"当前版本\s*V?(\d+\.\d+\.\d+)")
TABLE_ROW_RE = re.compile(r"^\|\s*\*\*V?(\d+\.\d+\.\d+)\*\*\s*\|")
FOOTER_RE = re.compile(r"<sub>\s*V?(\d+\.\d+\.\d+)")
CHANGELOG_HEAD_RE = re.compile(r"^###\s*V?(\d+\.\d+\.\d+)\s*\(")
EXPECTED_TABLE_ROWS = 3


class CheckError(RuntimeError):
    """采集失败（文件缺失 / 锚点丢失）。"""


def _read(path: Path) -> str:
    if not path.exists():
        raise CheckError(f"文件不存在：{path.relative_to(ROOT)}")
    # 统一按 UTF-8 读取；README/CHANGELOG 均为 UTF-8（含 CRLF 时 splitlines 自动处理）
    return path.read_text(encoding="utf-8")


def collect_readme() -> dict[str, str]:
    text = _read(README)
    lines = text.splitlines()

    intro = INTRO_RE.search(text)
    if not intro:
        raise CheckError("README 未找到「当前版本 Vx.y.z」简介行锚点")

    table_rows: list[str] = []
    footer: str | None = None
    in_table = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("|") and "版本" in stripped and "日期" in stripped:
            in_table = True
            continue
        if in_table:
            if not stripped.startswith("|"):
                in_table = False
                continue
            match = TABLE_ROW_RE.match(stripped)
            if match:
                table_rows.append(match.group(1))
        # 页脚形如 <sub>V3.7.25 · 开发中 · 最后更新 2026-12-09</sub>
        if stripped.startswith("<sub>") and footer is None:
            footer_match = FOOTER_RE.search(stripped)
            if footer_match:
                footer = footer_match.group(1)

    if not table_rows:
        raise CheckError("README 版本演进表未采集到任何 `| **Vx.y.z** |` 行")
    if footer is None:
        raise CheckError("README 页脚未找到 `<sub>Vx.y.z · …</sub>` 锚点")

    return {
        "简介行": intro.group(1),
        "版本表首行": table_rows[0],
        "页脚": footer,
        "_table_row_count": str(len(table_rows)),
        "_table_rows": ",".join(table_rows),
    }


def collect_changelog() -> str:
    text = _read(CHANGELOG)
    for line in text.splitlines():
        match = CHANGELOG_HEAD_RE.match(line.strip())
        if match:
            return match.group(1)
    raise CheckError("CHANGELOG 未找到首条 `### Vx.y.z (日期)` 标题")


def main() -> int:
    parser = argparse.ArgumentParser(description="版本号一致性门禁")
    parser.add_argument("--verbose", action="store_true", help="打印全部采集点")
    args = parser.parse_args()

    try:
        readme = collect_readme()
        changelog_version = collect_changelog()
    except CheckError as exc:
        print(f"[version-consistency] FAIL  {exc}")
        return 1

    points = {
        "README 简介行": readme["简介行"],
        "README 版本表首行": readme["版本表首行"],
        "README 页脚": readme["页脚"],
        "CHANGELOG 首条": changelog_version,
    }

    if args.verbose:
        for name, value in points.items():
            print(f"  {name}: V{value}")

    distinct = set(points.values())
    problems: list[str] = []
    if len(distinct) > 1:
        detail = "、".join(f"{name}=V{value}" for name, value in points.items())
        problems.append(f"版本号不一致（{detail}）")

    row_count = int(readme["_table_row_count"])
    if row_count != EXPECTED_TABLE_ROWS:
        problems.append(
            f"版本演进表应为恒定 {EXPECTED_TABLE_ROWS} 行，实际 {row_count} 行"
            f"（{readme['_table_rows']}）；加行时必须同步删最旧行"
        )

    if problems:
        for problem in problems:
            print(f"[version-consistency] FAIL  {problem}")
        return 1

    print(
        f"[version-consistency] OK  V{distinct.pop()} · "
        f"README 三处 + CHANGELOG 一致，版本表 {row_count} 行"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
