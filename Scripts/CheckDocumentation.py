"""后端目录树与 TODO 索引门禁（仅依赖标准库）。

后端使用 fenced code 中的 backend/ 树条目重建相对路径，双向比对代码/配置文件；
注释和段落里的路径不参与判定，运行时 data、虚拟环境和缓存明确排除。
TODO 根层每份方案必须登记在 README 索引表中，历史 archive 不逐份要求根层状态。
违规退出 1，必需输入缺失或读取错误退出 2。
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
BACKEND_EXTS = {".py", ".js", ".mjs", ".toml", ".md", ".lock", ".json", ".yml", ".yaml"}
EXCLUDE_DIRS = {".venv", "venv", "data", "__pycache__", ".pytest_cache", "node_modules", ".git"}
TREE_ENTRY = re.compile(r"^(?P<prefix>(?:│   |    )*)(?:├──|└──)\s+(?P<entry>.+)$")


def backend_tree_paths(document: str) -> set[str]:
    """仅解析 backend/ 围栏中的树行；按缩进恢复目录，忽略行尾说明。"""
    paths: set[str] = set()
    directories: dict[int, str] = {}
    in_fence = False
    in_backend_tree = False
    for line in document.splitlines():
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            in_backend_tree = False
            directories.clear()
            continue
        if not in_fence:
            continue
        if line.strip() == "backend/":
            in_backend_tree = True
            continue
        if not in_backend_tree:
            continue
        match = TREE_ENTRY.match(line)
        if not match:
            continue
        depth = len(match.group("prefix")) // 4
        entry = match.group("entry").split("#", 1)[0].strip()
        if not entry:
            continue
        directories = {level: name for level, name in directories.items() if level < depth}
        parent = [directories[level] for level in range(depth) if level in directories]
        relative = Path(*parent, entry.rstrip("/"))
        if entry.endswith("/"):
            directories[depth] = entry.rstrip("/")
        elif relative.suffix in BACKEND_EXTS and not any(part in EXCLUDE_DIRS for part in relative.parts):
            paths.add(relative.as_posix())
    return paths


def disk_backend_paths(backend: Path) -> set[str]:
    """枚举受维护的后端文件，相同扩展名与排除规则用于文档和磁盘两侧。"""
    paths: set[str] = set()
    for directory, dirs, files in os.walk(backend):
        dirs[:] = sorted(name for name in dirs if name not in EXCLUDE_DIRS)
        for name in files:
            path = Path(directory) / name
            if path.suffix in BACKEND_EXTS:
                paths.add(path.relative_to(backend).as_posix())
    return paths


def indexed_todo_names(document: str) -> set[str]:
    """只提取 Markdown 表格首列的文件名，不把正文引用或代码示例当索引。"""
    names: set[str] = set()
    for line in document.splitlines():
        if not line.startswith("|"):
            continue
        first_cell = line.split("|", 2)[1].strip()
        code = re.fullmatch(r"`([^`]+\.md)`", first_cell)
        link = re.fullmatch(r"\[([^]]+)\]\([^)]*\)", first_cell)
        if code or link:
            label = (code or link).group(1).strip("`")
            if label.endswith(".md"):
                names.add(Path(label).name)
    return names


def check(root: Path, quiet: bool = False) -> int:
    """检查后端结构树双向漂移和顶层 TODO 漏索引，返回 CI 退出码。"""
    backend = root / "backend"
    backend_doc = root / "Docs" / "Guide" / "backend-structure.md"
    todo = root / "Docs" / "TODO"
    todo_index = todo / "README.md"
    required = (backend, backend_doc, todo, todo_index)
    for path in required:
        if not path.exists():
            print(f"[文档门禁] 路径缺失：{path}")
            return 2
    try:
        registered = backend_tree_paths(backend_doc.read_text(encoding="utf-8"))
        actual = disk_backend_paths(backend)
        indexed = indexed_todo_names(todo_index.read_text(encoding="utf-8"))
        todo_files = {path.name for path in todo.glob("*.md") if path.name != "README.md"}
    except (OSError, UnicodeError) as error:
        print(f"[文档门禁] 无法读取：{error}")
        return 2
    missing, ghosts = sorted(actual - registered), sorted(registered - actual)
    unindexed = sorted(todo_files - indexed)
    print(f"[后端结构树] 文档 {len(registered)} · 磁盘 {len(actual)} · 漏登记 {len(missing)} · 幽灵条目 {len(ghosts)}")
    print(f"[TODO 索引] 顶层方案 {len(todo_files)} · 漏索引 {len(unindexed)}")
    if not quiet:
        for title, items in (("后端漏登记", missing), ("后端幽灵条目", ghosts), ("TODO 漏索引", unindexed)):
            for item in items:
                print(f"  {title}: {item}")
    return 1 if missing or ghosts or unindexed else 0


def main(argv: list[str] | None = None) -> int:
    """提供 --root 供独立 fixture 验证，默认仓库定位不依赖 cwd。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args(argv)
    return check(args.root.resolve(), args.quiet)


if __name__ == "__main__":
    sys.exit(main())
