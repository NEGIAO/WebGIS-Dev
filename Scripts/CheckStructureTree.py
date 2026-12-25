#!/usr/bin/env python3
"""
结构树漂移门禁：校验 Docs/Guide/frontend-structure.md 与 frontend/src 实际文件的一致性。

原理（按文件名 + 同名计数比对）：
- 从结构树文档提取所有带扩展名的文件名及出现次数；
- 扫描 frontend/src 下实际文件名及出现次数（排除 node_modules 与目录级概括目录）；
- 双向 diff：磁盘存在但文档未登记 → 「漏登记」；文档登记但磁盘不存在 → 「幽灵条目」；
  同名文件计数不一致 → 「同名计数漂移」（捕获新增未登记的 `types.ts`/`index.ts` 或重复条目）。

用法：
    python CheckStructureTree.py            # 报告漂移，存在漂移时退出码 1
    python CheckStructureTree.py --quiet    # 只输出统计行
    python CheckStructureTree.py --root <dir>  # 指定仓库根（供 fixture 单测使用）

局限：按文件名（非全路径）比对，同名文件视为一个条目；作为漂移报警足够，
不替代人工核对目录归属。配套规范见 Docs/Force_command.md 第 5 条。
"""

from __future__ import annotations

import argparse
from collections import Counter
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # 脚本已移入 Scripts/，仓库根为其父目录
DOC = ROOT / "Docs" / "Guide" / "frontend-structure.md"
SRC = ROOT / "frontend" / "src"

# 树文档与磁盘扫描共同关注的扩展名
EXTS = {
    ".vue", ".js", ".mjs", ".ts", ".tsx", ".css", ".json",
    ".frag", ".vert", ".glsl", ".svg", ".md", ".worker.js",
}
# 磁盘扫描排除目录
EXCLUDE_DIRS = {"node_modules", "dist", ".vite", "__pycache__"}

FILENAME_PATTERN = re.compile(r"([A-Za-z0-9_.@-]+\.(?:vue|mjs|ts|tsx|js|css|json|frag|vert|glsl|svg|md))\b")


# 刻意目录级概括的资产/数据目录：文档只登记目录条目，不逐文件展开
SUMMARIZED_DIR_SUFFIXES = (
    "feng-shui-compass-svg/Explanation",
    "feng-shui-compass-svg/themes",
    "feng-shui-compass-svg/types",
    "ShallowWater/shaders",
)


def collect_doc_counts(doc_path: Path) -> Counter[str]:
    # 只扫描树条目行（含 "── "），避免散文/链接中的 Three.js、md 交叉引用误报
    counts: Counter[str] = Counter()
    for line in doc_path.read_text(encoding="utf-8").splitlines():
        if "── " in line:
            # 只取条目本体（# 注释段里的 Three.js 等库名不算文件条目）
            entry_part = line.split("#", 1)[0]
            counts.update(FILENAME_PATTERN.findall(entry_part))
    return counts


def collect_disk_counts(src_path: Path) -> Counter[str]:
    counts: Counter[str] = Counter()
    for path in src_path.rglob("*"):
        if path.is_dir():
            continue
        if any(part in EXCLUDE_DIRS for part in path.parts):
            continue
        parent_posix = path.parent.as_posix()
        if any(parent_posix.endswith(suffix) for suffix in SUMMARIZED_DIR_SUFFIXES):
            continue
        if path.suffix.lower() in EXTS or path.name.endswith(".worker.js"):
            counts[path.name] += 1
    return counts


def main() -> int:
    parser = argparse.ArgumentParser(description="前端结构树漂移门禁")
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()

    doc_path = args.root / "Docs" / "Guide" / "frontend-structure.md"
    src_path = args.root / "frontend" / "src"
    if not doc_path.exists() or not src_path.exists():
        print(f"[结构树门禁] 路径缺失：{doc_path if not doc_path.exists() else src_path}")
        return 2

    doc_counts = collect_doc_counts(doc_path)
    disk_counts = collect_disk_counts(src_path)
    doc_names = set(doc_counts)
    disk_names = set(disk_counts)

    missing_in_doc = sorted(disk_names - doc_names)   # 磁盘有、文档漏登记
    ghost_in_doc = sorted(
        name for name in (doc_names - disk_names)
        # 文档中示例/说明里的文件名（如 README 提到的规范文件）允许少量豁免
        if not name.startswith("frontend-structure")
    )
    count_drifts = sorted(
        (name, doc_counts[name], disk_counts[name])
        for name in (doc_names & disk_names)
        if doc_counts[name] != disk_counts[name]
    )

    print(
        f"[结构树门禁] 文档条目 {sum(doc_counts.values())}({len(doc_names)} 唯一) · "
        f"磁盘文件 {sum(disk_counts.values())}({len(disk_names)} 唯一) · "
        f"漏登记 {len(missing_in_doc)} · 幽灵条目 {len(ghost_in_doc)} · "
        f"同名计数漂移 {len(count_drifts)}"
    )
    if not args.quiet:
        if missing_in_doc:
            print("\n── 磁盘存在但文档未登记（请补录 frontend-structure.md）──")
            for name in missing_in_doc:
                print(f"  + {name}")
        if ghost_in_doc:
            print("\n── 文档登记但磁盘不存在（请从树中移除或核对改名）──")
            for name in ghost_in_doc:
                print(f"  - {name}")
        if count_drifts:
            print("\n── 同名文件计数不一致（请核对重复条目或漏登记同名文件）──")
            for name, d_cnt, k_cnt in count_drifts:
                print(f"  ~ {name}: 文档 {d_cnt} vs 磁盘 {k_cnt}")

    return 1 if (missing_in_doc or ghost_in_doc or count_drifts) else 0


if __name__ == "__main__":
    sys.exit(main())
