"""跨域依赖门禁：common 不得依赖 ol/cesium，ol 与 cesium 不得互相依赖。

默认只扫描本仓 frontend/src；支持单/双引号的静态 import、export-from 和
字面量动态 import()。词法扫描跳过字符串正文与注释，避免注释中的示例误报。
仅使用 Python 标准库；违规退出 1，路径或读取错误退出 2。
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import os
from pathlib import Path
import re
import sys
from typing import Iterator

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SRC = ROOT / "frontend" / "src"
KEYS = ("common->ol", "common->cesium", "cesium->ol", "ol->cesium")
SOURCE_EXTS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue"}
EXCLUDE_DIRS = {"node_modules", "dist", ".vite", ".git", "__pycache__"}
ALIASES = {"@common": "common", "@ol": "ol", "@cesium-domain": "cesium"}


@dataclass(frozen=True)
class Token:
    """记录词法 token 与源码行，供模块声明识别和定位错误。"""
    kind: str
    value: str
    line: int


def tokens(source: str, first_line: int = 1) -> Iterator[Token]:
    """扫描 JS/TS 文本，保留字面量 token，跳过注释和字符串内部代码。"""
    index, line, length = 0, first_line, len(source)
    while index < length:
        char = source[index]
        if char.isspace():
            line += char == "\n"
            index += 1
            continue
        if source.startswith("//", index):
            end = source.find("\n", index + 2)
            index = length if end < 0 else end
            continue
        closing = "*/" if source.startswith("/*", index) else "-->" if source.startswith("<!--", index) else None
        if closing:
            end = source.find(closing, index + 2)
            end = length if end < 0 else end + len(closing)
            line += source[index:end].count("\n")
            index = end
            continue
        if char in ("'", '\"', "`"):
            quote, start_line = char, line
            index += 1
            value = []
            interpolated = False
            while index < length:
                char = source[index]
                if char == "\\" and index + 1 < length:
                    value.append(source[index + 1])
                    line += source[index + 1] == "\n"
                    index += 2
                elif char == quote:
                    index += 1
                    break
                else:
                    interpolated |= quote == "`" and source.startswith("${", index)
                    value.append(char)
                    line += char == "\n"
                    index += 1
            yield Token("template" if interpolated else "string", "".join(value), start_line)
            continue
        if char.isalpha() or char in "_$":
            end = index + 1
            while end < length and (source[end].isalnum() or source[end] in "_$"):
                end += 1
            yield Token("id", source[index:end], line)
            index = end
            continue
        yield Token("punct", char, line)
        index += 1


def module_specifiers(source: str, first_line: int = 1) -> Iterator[tuple[str, int]]:
    """读取 import/export 模块字面量；计算型动态路径无法静态判定，不伪造结果。"""
    items = list(tokens(source, first_line))
    for index, token in enumerate(items):
        if token.kind != "id" or token.value not in {"import", "export"}:
            continue
        if index and items[index - 1].value in {".", "?."}:
            continue
        rest = items[index + 1:]
        if not rest:
            continue
        if token.value == "import" and rest[0].kind == "string":
            yield rest[0].value, token.line
            continue
        if token.value == "import" and rest[0].value == "(":
            if len(rest) > 1 and rest[1].kind == "string":
                yield rest[1].value, token.line
            continue
        if token.value == "import" and rest[0].value == ".":
            continue
        if token.value == "export" and rest[0].value not in {"*", "{", "type"}:
            continue
        for offset, part in enumerate(rest):
            if part.value == ";" or (part.kind == "id" and part.value in {"import", "export"}):
                break
            if part.kind == "id" and part.value == "from":
                if offset + 1 < len(rest) and rest[offset + 1].kind == "string":
                    yield rest[offset + 1].value, token.line
                break


def script_sources(path: Path) -> Iterator[tuple[str, int]]:
    """Vue 只检查 script 块，避免模板说明文字成为 import；其余文件原样扫描。"""
    source = path.read_text(encoding="utf-8")
    if path.suffix != ".vue":
        yield source, 1
        return
    source = re.sub(r"<!--.*?-->", lambda match: "\n" * match.group(0).count("\n"), source, flags=re.S)
    for match in re.finditer(r"<script\b[^>]*>(.*?)</script\s*>", source, flags=re.S | re.I):
        yield match.group(1), source[:match.start(1)].count("\n") + 1


def path_domain(path: Path, src: Path) -> str | None:
    """按 src/domains 目录判定域，避免从含相同片段的外部路径误判。"""
    try:
        parts = path.resolve().relative_to(src.resolve()).parts
    except ValueError:
        return None
    return parts[1] if len(parts) > 2 and parts[0] == "domains" and parts[1] in ALIASES.values() else None


def specifier_domain(specifier: str, source_path: Path, src: Path) -> str | None:
    """解析领域别名、@/domains 和相对导入的目标域，无需加载模块。"""
    specifier = specifier.split("?", 1)[0].split("#", 1)[0]
    for alias, domain in ALIASES.items():
        if specifier == alias or specifier.startswith(alias + "/"):
            return domain
    if specifier.startswith("@/"):
        return path_domain(src / specifier[2:], src)
    if specifier.startswith("."):
        return path_domain(source_path.parent / specifier, src)
    return None


def check(src: Path) -> int:
    """打印越界依赖并给出可供 CI 阻断的退出码。"""
    if not src.is_dir():
        print(f"[域依赖门禁] 源目录不存在：{src}")
        return 2
    buckets: dict[str, list[tuple[str, int, str]]] = {key: [] for key in KEYS}
    try:
        for directory, dirs, files in os.walk(src):
            dirs[:] = sorted(name for name in dirs if name not in EXCLUDE_DIRS)
            for name in sorted(files):
                path = Path(directory) / name
                if path.suffix not in SOURCE_EXTS:
                    continue
                domain = path_domain(path, src)
                if domain is None:
                    continue
                for source, first_line in script_sources(path):
                    for specifier, line in module_specifiers(source, first_line):
                        target = specifier_domain(specifier, path, src)
                        key = f"{domain}->{target}"
                        if key in buckets:
                            buckets[key].append((path.relative_to(src).as_posix(), line, specifier))
    except (OSError, UnicodeError) as error:
        print(f"[域依赖门禁] 无法读取源码：{error}")
        return 2
    total = sum(len(items) for items in buckets.values())
    for key, items in buckets.items():
        print(f"{key}: {len(items)}")
        for path, line, specifier in items:
            print(f"    {path}:{line} -> {specifier}")
    print(f"TOTAL: {total}")
    return 1 if total else 0


def main(argv: list[str] | None = None) -> int:
    """解析可选 src 目录；默认以脚本位置定位仓库前端，不依赖当前目录。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("src", type=Path, nargs="?", default=DEFAULT_SRC)
    return check(parser.parse_args(argv).src.resolve())


if __name__ == "__main__":
    sys.exit(main())
