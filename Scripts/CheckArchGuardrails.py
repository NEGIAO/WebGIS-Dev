#!/usr/bin/env python3
"""架构防腐化门禁（CheckArchGuardrails）。

检查 4 条防腐化规则（任一违规 exit 1）：
  1. 前后端值导入循环依赖硬性为 0（Tarjan SCC）：
     - 前端 frontend/src：解析相对导入与 @/、@common/、@ol/、@cesium-domain/ 别名，
       忽略 import type / export type，并纳入 .vue 的 <script src="./..."> 边。
     - 后端 backend/（排除 tests/__pycache__/.venv/venv/data）：顶层 AST 导入，
       忽略 if TYPE_CHECKING: 分支与函数体内延迟导入。
  2. 禁止遗留聚合桶（frontend/src/utils/index.ts、frontend/src/stores/index.ts）回归，
     并禁止新增纯通配重导出垫片（>=3 条 `export * from` 且无自有运行时声明；
     存量领域桶记录于 Scripts/arch-guardrails-baseline.json）。
  3. 禁止未抽离 X.ts 的 .vue 组件出现 >150 个非空非注释内联 <script> 行。
  4. 大逻辑文件棘轮（只降不增且不得新增新文件）：
     - .ts >700 行（排除 basemap/definitions/、locales/、goldenSoupQuotes.ts、bundledShaders.ts、*.d.ts）
     - 非测试 .py >850 行（排除 config/catalog.py）

用法：
  python Scripts/CheckArchGuardrails.py              # 校验（相对默认基线）
  python Scripts/CheckArchGuardrails.py --quiet      # 精简输出
  python Scripts/CheckArchGuardrails.py --update     # 更新基线（默认拒绝新增/回退）
  python Scripts/CheckArchGuardrails.py --update --allow-init  # 初始化基线
  python Scripts/CheckArchGuardrails.py --root <dir> --baseline <path>  # fixture 单测
"""
from __future__ import annotations

import argparse
import ast
import json
import re
import sys
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BASELINE = Path(__file__).resolve().parent / "arch-guardrails-baseline.json"

FORBIDDEN_LEGACY_BARRELS = (
    "frontend/src/stores/index.ts",
    "frontend/src/utils/index.ts",
)

TS_MAX_LINES = 700
PY_MAX_LINES = 850
VUE_INLINE_MAX_LINES = 150
WILDCARD_SHIM_MIN = 3

TS_EXCLUDE_PREFIXES = (
    "domains/common/basemap/definitions/",
    "locales/",
)
TS_EXCLUDE_NAMES = {"goldenSoupQuotes.ts", "bundledShaders.ts"}
PY_EXCLUDE_DIRS = {"tests", "__pycache__", ".venv", "venv", "data", "node_modules"}
PY_EXCLUDE_FILES = {"config/catalog.py"}

IMP_RE = re.compile(
    r"""(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]""",
    re.MULTILINE,
)
SRC_RE = re.compile(r"""<script[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]""")
SCRIPT_BLOCK_RE = re.compile(r"<script[^>]*>([\s\S]*?)</script>")
OWN_DECL_RE = re.compile(
    r"^\s*(?:export\s+(?:default|function|const|let|var|class|enum|async\s+function)\b|"
    r"(?:function|const|let|var|class|enum)\b)",
    re.MULTILINE,
)
WILDCARD_EXPORT_RE = re.compile(r"""^\s*export\s+\*\s+from\s+['"]""", re.MULTILINE)
BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
LINE_COMMENT_RE = re.compile(r"//.*")


def tarjan_sccs(graph: dict[str, set[str]]) -> list[list[str]]:
    idx = 0
    stack: list[str] = []
    on_stack: set[str] = set()
    indices: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    sccs: list[list[str]] = []

    def strongconnect(node: str) -> None:
        nonlocal idx
        indices[node] = lowlink[node] = idx
        idx += 1
        stack.append(node)
        on_stack.add(node)
        for dep in graph.get(node, ()):
            if dep not in indices:
                strongconnect(dep)
                lowlink[node] = min(lowlink[node], lowlink[dep])
            elif dep in on_stack:
                lowlink[node] = min(lowlink[node], indices[dep])
        if lowlink[node] == indices[node]:
            comp: list[str] = []
            while True:
                w = stack.pop()
                on_stack.remove(w)
                comp.append(w)
                if w == node:
                    break
            if len(comp) > 1:
                sccs.append(sorted(comp))

    for node in sorted(graph):
        if node not in indices:
            strongconnect(node)
    return sccs


def _resolve_fe_spec(fe_root: Path, cur: Path, spec: str) -> str | None:
    aliases = {
        "@common/": fe_root / "domains/common",
        "@ol/": fe_root / "domains/ol",
        "@cesium-domain/": fe_root / "domains/cesium",
        "@/": fe_root,
    }
    base: Path | None = None
    for prefix, target in aliases.items():
        if spec.startswith(prefix):
            base = target / spec[len(prefix):]
            break
    if base is None and spec.startswith("."):
        base = (cur.parent / spec).resolve()
    if base is None:
        return None
    for cand in (
        base,
        base.with_suffix(".ts"),
        base.with_suffix(".js"),
        base / "index.ts",
        base / "index.js",
    ):
        if cand.is_file():
            try:
                return cand.resolve().relative_to(fe_root).as_posix()
            except ValueError:
                return None
    return None


def scan_fe_cycles(fe_root: Path) -> list[list[str]]:
    if not fe_root.exists():
        return []
    fe_root = fe_root.resolve()
    graph: dict[str, set[str]] = {}
    for p in sorted(fe_root.rglob("*")):
        if not p.is_file() or p.suffix not in {".ts", ".js", ".vue"}:
            continue
        rel = p.relative_to(fe_root).as_posix()
        text = p.read_text(encoding="utf-8", errors="ignore")
        deps: set[str] = set()
        if p.suffix == ".vue":
            for m in SRC_RE.finditer(text):
                resolved = _resolve_fe_spec(fe_root, p, m.group(1))
                if resolved and resolved != rel:
                    deps.add(resolved)
            blocks = SCRIPT_BLOCK_RE.findall(text)
            text = "\n".join(blocks)
        for m in IMP_RE.finditer(text):
            resolved = _resolve_fe_spec(fe_root, p, m.group(1))
            if resolved and resolved != rel:
                deps.add(resolved)
        graph[rel] = deps
    return tarjan_sccs(graph)


def scan_be_cycles(be_root: Path) -> list[list[str]]:
    if not be_root.exists():
        return []
    be_root = be_root.resolve()
    mods: dict[str, Path] = {}
    for p in sorted(be_root.rglob("*.py")):
        rel_parts = p.relative_to(be_root).parts
        if any(part in PY_EXCLUDE_DIRS for part in rel_parts):
            continue
        mod = ".".join(rel_parts[:-1]) if p.name == "__init__.py" else ".".join((*rel_parts[:-1], p.stem))
        if mod:
            mods[mod] = p
    graph: dict[str, set[str]] = {}
    for mod, p in mods.items():
        try:
            tree = ast.parse(p.read_text(encoding="utf-8"))
        except SyntaxError:
            continue
        deps: set[str] = set()
        pkg = mod if p.name == "__init__.py" else (mod.rsplit(".", 1)[0] if "." in mod else "")
        for node in tree.body:
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name in mods and alias.name != mod:
                        deps.add(alias.name)
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level > 0:
                    parts = pkg.split(".") if pkg else []
                    up = node.level - 1
                    parts = parts[: len(parts) - up] if up else parts
                    full_base = ".".join(parts + ([base] if base else []))
                else:
                    full_base = base
                if full_base in mods and full_base != mod:
                    deps.add(full_base)
                for alias in node.names:
                    cand = f"{full_base}.{alias.name}" if full_base else alias.name
                    if cand in mods and cand != mod:
                        deps.add(cand)
        graph[mod] = deps
    return tarjan_sccs(graph)


def scan_wildcard_barrels(fe_root: Path) -> list[str]:
    if not fe_root.exists():
        return []
    found: list[str] = []
    for p in sorted(fe_root.rglob("*.ts")):
        raw = p.read_text(encoding="utf-8", errors="ignore")
        clean = LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", raw))
        wc = len(WILDCARD_EXPORT_RE.findall(clean))
        if wc >= WILDCARD_SHIM_MIN and not OWN_DECL_RE.search(clean):
            found.append(p.relative_to(fe_root).as_posix())
    return found


def scan_large_vue_inline_scripts(fe_root: Path) -> list[str]:
    if not fe_root.exists():
        return []
    violations: list[str] = []
    for p in sorted(fe_root.rglob("*.vue")):
        text = p.read_text(encoding="utf-8", errors="ignore")
        if SRC_RE.search(text):
            continue
        blocks = SCRIPT_BLOCK_RE.findall(text)
        if not blocks:
            continue
        count = 0
        for sc in blocks:
            cleaned = BLOCK_COMMENT_RE.sub("", sc)
            for line in cleaned.splitlines():
                stripped = line.strip()
                if stripped and not stripped.startswith("//"):
                    count += 1
        if count > VUE_INLINE_MAX_LINES:
            violations.append(f"{p.relative_to(fe_root).as_posix()} ({count} > {VUE_INLINE_MAX_LINES})")
    return violations


def scan_oversized_files(fe_root: Path, be_root: Path) -> tuple[dict[str, int], dict[str, int]]:
    ts_over: dict[str, int] = {}
    if fe_root.exists():
        for p in sorted(fe_root.rglob("*.ts")):
            rel = p.relative_to(fe_root).as_posix()
            if rel.startswith(TS_EXCLUDE_PREFIXES) or p.name.endswith(".d.ts") or p.name in TS_EXCLUDE_NAMES:
                continue
            n = len(p.read_text(encoding="utf-8", errors="ignore").splitlines())
            if n > TS_MAX_LINES:
                ts_over[rel] = n

    py_over: dict[str, int] = {}
    if be_root.exists():
        for p in sorted(be_root.rglob("*.py")):
            rel_parts = p.relative_to(be_root).parts
            if any(part in PY_EXCLUDE_DIRS for part in rel_parts):
                continue
            rel = p.relative_to(be_root).as_posix()
            if rel in PY_EXCLUDE_FILES:
                continue
            n = len(p.read_text(encoding="utf-8", errors="ignore").splitlines())
            if n > PY_MAX_LINES:
                py_over[rel] = n
    return ts_over, py_over


def main() -> int:
    parser = argparse.ArgumentParser(description="架构防腐化门禁")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    parser.add_argument("--update", action="store_true")
    parser.add_argument("--allow-init", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    root = args.root.resolve()
    fe_root = root / "frontend" / "src"
    be_root = root / "backend"

    legacy_hits = [rel for rel in FORBIDDEN_LEGACY_BARRELS if (root / rel).exists()]
    fe_sccs = scan_fe_cycles(fe_root)
    be_sccs = scan_be_cycles(be_root)
    wildcard_barrels = scan_wildcard_barrels(fe_root)
    large_vue = scan_large_vue_inline_scripts(fe_root)
    ts_over, py_over = scan_oversized_files(fe_root, be_root)

    if args.update:
        if args.baseline.exists() and not args.allow_init:
            old = json.loads(args.baseline.read_text(encoding="utf-8"))
            old_barrels = set(old.get("allowed_wildcard_barrels", []))
            old_ts = old.get("oversized_ts_files", {})
            old_py = old.get("oversized_py_files", {})
            regress = (
                (set(wildcard_barrels) - old_barrels)
                or (set(ts_over) - set(old_ts))
                or (set(py_over) - set(old_py))
                or len(ts_over) > len(old_ts)
                or len(py_over) > len(old_py)
            )
            if regress:
                print("[架构门禁] 拒绝更新基线：存在新增纯通配桶或大文件回退")
                return 1
        data = {
            "allowed_wildcard_barrels": wildcard_barrels,
            "oversized_ts_limit": TS_MAX_LINES,
            "oversized_ts_files": ts_over,
            "oversized_py_limit": PY_MAX_LINES,
            "oversized_py_files": py_over,
        }
        args.baseline.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(
            f"[架构门禁] 基线已写入 {args.baseline.name}："
            f"barrels={len(wildcard_barrels)}, ts>{TS_MAX_LINES}={len(ts_over)}, py>{PY_MAX_LINES}={len(py_over)}"
        )
        return 0

    if not args.baseline.exists():
        print(f"[架构门禁] 缺少基线文件：{args.baseline}")
        return 2

    baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
    allowed_barrels = set(baseline.get("allowed_wildcard_barrels", []))
    base_ts = baseline.get("oversized_ts_files", {})
    base_py = baseline.get("oversized_py_files", {})

    errors: list[str] = []
    for rel in legacy_hits:
        errors.append(f"遗留聚合桶禁止回归: {rel}")
    for comp in fe_sccs:
        errors.append(f"前端循环依赖 SCC: {' <-> '.join(comp)}")
    for comp in be_sccs:
        errors.append(f"后端循环依赖 SCC: {' <-> '.join(comp)}")
    for rel in sorted(set(wildcard_barrels) - allowed_barrels):
        errors.append(f"新增纯通配重导出垫片: frontend/src/{rel}")
    for item in large_vue:
        errors.append(f"Vue 内联脚本超过 {VUE_INLINE_MAX_LINES} 行: frontend/src/{item}")

    new_ts = sorted(set(ts_over) - set(base_ts))
    new_py = sorted(set(py_over) - set(base_py))
    if len(ts_over) > len(base_ts):
        errors.append(f"超长 TS 文件数回退: {len(ts_over)} > 基线 {len(base_ts)}")
    for rel in new_ts:
        errors.append(f"新增超长 TS 文件 (>{TS_MAX_LINES} 行): frontend/src/{rel} ({ts_over[rel]})")
    if len(py_over) > len(base_py):
        errors.append(f"超长 PY 文件数回退: {len(py_over)} > 基线 {len(base_py)}")
    for rel in new_py:
        errors.append(f"新增超长 PY 文件 (>{PY_MAX_LINES} 行): backend/{rel} ({py_over[rel]})")

    summary = (
        f"[架构门禁] FE SCC={len(fe_sccs)} · BE SCC={len(be_sccs)} · "
        f"barrels={len(wildcard_barrels)}/{len(allowed_barrels)} · "
        f"inlineVue>{VUE_INLINE_MAX_LINES}={len(large_vue)} · "
        f"TS>{TS_MAX_LINES}={len(ts_over)}/{len(base_ts)} · "
        f"PY>{PY_MAX_LINES}={len(py_over)}/{len(base_py)}"
    )
    print(summary)
    if errors:
        if not args.quiet:
            for err in errors:
                print(f"  FAIL: {err}")
        else:
            for err in errors[:10]:
                print(f"  FAIL: {err}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
