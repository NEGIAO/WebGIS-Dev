#!/usr/bin/env python3
"""
配置登记门禁扫描（三层配置架构·阶段 6）。

检查项（任一违规 exit 1，供 CR / 本地自检 / CI 使用）：
  [B1] 后端业务代码禁止裸读 os.getenv / os.environ（仅 backend/config 包内允许）
  [B2] 后端经 config helper（get_str/get_int/get_float/get_bool/get_effective_*）读取的字面量 key
       必须已登记 backend/config/catalog.py（平台注入变量白名单除外）
  [B3] catalog 全部 key 必须出现在deploy/.env.example（登记门禁：先登记再写代码）
  [B4] deploy/.env.example 的非 VITE_/L2_ key 必须存在于 catalog（防清单孤儿）
  [B5] 后端 config helper 传入的字面量默认值必须与 catalog.default 一致（防止隐性口径漂移）
  [F1] 前端业务代码禁止散落 import.meta.env.VITE_*（仅 src/config/publicRuntime.ts 允许）
  [F2] 前端使用到的 VITE_* key 必须登记在deploy/.env.example
  [F3] 前端 src 禁止硬编码原作者后端域名

用法：
  python CheckConfigRegistry.py          # 全量检查
  python CheckConfigRegistry.py -q       # 只输出违规与结论
  python CheckConfigRegistry.py --root <dir>  # 指定仓库根（供 fixture 单测使用）
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from pathlib import Path

DEFAULT_ROOT = Path(__file__).resolve().parent.parent  # 脚本已移入 Scripts/，仓库根为其父目录
ROOT = DEFAULT_ROOT
BACKEND = ROOT / "backend"
FRONTEND_SRC = ROOT / "frontend" / "src"
ENV_EXAMPLE = ROOT / "deploy" / ".env.example"  # 环境文件已收敛至 deploy/

# 平台自动注入 / 诊断变量：允许经 config helper 读取但不强制登记 catalog
PLATFORM_KEY_ALLOWLIST = {
    "SPACE_ID",
    "HF_SPACE_ID",
    "SPACE_REPO_NAME",
    "SPACE_AUTHOR_NAME",
}

# 允许业务代码字面量默认值与 catalog.default 不同的 key（豁免 B5 默认值漂移检查）
DEFAULT_DRIFT_ALLOWLIST = {
    "GEOREF_TILE_CONCURRENCY",
}

# 前端允许读取 import.meta.env 的文件（单点派生模块）
FRONTEND_ENV_ALLOWLIST = {"config/publicRuntime.ts"}

# 前端禁止出现的硬编码部署域名
FORBIDDEN_FRONTEND_DOMAIN = re.compile(r"negiao-webgis\.hf\.space")

CONFIG_HELPERS = {
    "get_str",
    "get_int",
    "get_float",
    "get_bool",
    "get_effective_str",
    "get_effective_int",
    "get_effective_float",
    "get_effective_bool",
}

# 后端扫描排除目录：config 包（helper 定义处）、缓存/虚拟环境，以及 tests（单元测试为验证 env 加载
# 需直接操作 os.environ，属测试写法而非业务代码裸读；B1 规则按「业务代码」意图对齐）
BACKEND_EXCLUDE_DIRS = {"config", "__pycache__", ".venv", "venv", "data", "node_modules", "tests"}


def _iter_backend_py(backend_dir: Path):
    """遍历 backend 业务 .py（排除 config 包与缓存目录）。"""
    if not backend_dir.exists():
        return
    for path in backend_dir.rglob("*.py"):
        rel = path.relative_to(backend_dir)
        if any(part in BACKEND_EXCLUDE_DIRS for part in rel.parts):
            continue
        yield path, rel


def _load_catalog(backend_dir: Path) -> dict[str, dict]:
    """导入 backend/config/catalog.py（纯标准库）获取完整登记表。"""
    catalog_file = backend_dir / "config" / "catalog.py"
    if not catalog_file.exists():
        return {}
    sys.path.insert(0, str(backend_dir))
    saved = sys.modules.pop("config.catalog", None)
    saved_pkg = sys.modules.pop("config", None)
    try:
        from config.catalog import CONFIG_CATALOG  # type: ignore
        return dict(CONFIG_CATALOG)
    finally:
        sys.path.pop(0)
        sys.modules.pop("config.catalog", None)
        sys.modules.pop("config", None)
        if saved_pkg is not None:
            sys.modules["config"] = saved_pkg
        if saved is not None:
            sys.modules["config.catalog"] = saved


def _is_os_environ_node(node: ast.AST) -> bool:
    """匹配 os.getenv / os.environ 的 AST 引用。"""
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        if node.value.id == "os" and node.attr in {"getenv", "environ"}:
            return True
    return False


def _defaults_match(code_val, cat_val) -> bool:
    if str(code_val).lower() == str(cat_val).lower():
        return True
    if isinstance(code_val, (int, float)) and not isinstance(code_val, bool):
        try:
            return float(code_val) == float(cat_val)
        except (TypeError, ValueError):
            return False
    return False


def scan_backend(catalog: dict[str, dict], backend_dir: Path = BACKEND):
    """扫描后端：裸 os 读取（B1）、未登记 helper key（B2）与字面量默认值漂移（B5）。"""
    catalog_keys = set(catalog.keys())
    bare_env: list[str] = []
    unregistered: list[str] = []
    default_drifts: list[str] = []
    for path, rel in _iter_backend_py(backend_dir):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"))
        except SyntaxError as exc:  # 语法错误由编译门禁负责，此处提示即可
            bare_env.append(f"{rel}: 解析失败 {exc}")
            continue
        for node in ast.walk(tree):
            if _is_os_environ_node(node):
                bare_env.append(f"backend/{rel}:{node.lineno}: 裸 os.{node.attr} 读取")
            if isinstance(node, ast.Call):
                func = node.func
                name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
                if name in CONFIG_HELPERS and node.args:
                    first = node.args[0]
                    if isinstance(first, ast.Constant) and isinstance(first.value, str):
                        key = first.value
                        if (
                            key
                            and key.isupper()
                            and key not in catalog_keys
                            and key not in PLATFORM_KEY_ALLOWLIST
                        ):
                            unregistered.append(
                                f"backend/{rel}:{node.lineno}: {name}(\"{key}\") 未登记 catalog"
                            )
                        spec = catalog.get(key)
                        if spec and "default" in spec and key not in DEFAULT_DRIFT_ALLOWLIST:
                            default_arg = node.args[1] if len(node.args) >= 2 else None
                            if default_arg is None:
                                for kw in node.keywords:
                                    if kw.arg == "default":
                                        default_arg = kw.value
                                        break
                            if default_arg is not None:
                                try:
                                    code_val = ast.literal_eval(default_arg)
                                except Exception:
                                    code_val = None
                                    has_literal = False
                                else:
                                    has_literal = True
                                if has_literal and not _defaults_match(code_val, spec["default"]):
                                    default_drifts.append(
                                        f"backend/{rel}:{node.lineno}: {name}(\"{key}\") 默认值 {code_val!r} != catalog {spec['default']!r}"
                                    )
    return bare_env, unregistered, default_drifts


def scan_frontend(frontend_src: Path = FRONTEND_SRC, root_dir: Path = ROOT):
    """扫描前端：散落 env 读取（F1）、使用到的 VITE_ key（F2 输入）、硬编码域名（F3）。"""
    scattered: list[str] = []
    domain_hits: list[str] = []
    used_vite: set[str] = set()
    pattern = re.compile(r"import\.meta\.env\.(VITE_[A-Z0-9_]+)")
    helper_pattern = re.compile(
        r"\b(?:positiveNumberEnv|csvEnv|boolEnv|strEnv)\(\s*['\"](VITE_[A-Z0-9_]+)['\"]"
    )
    vite_config_pattern = re.compile(
        r"(?:\b(?:import\.meta\.env|process\.env|env)\.(VITE_[A-Z0-9_]+)\b|['\"](VITE_[A-Z0-9_]+)['\"])"
    )
    if frontend_src.exists():
        for path in frontend_src.rglob("*"):
            if path.suffix not in {".js", ".ts", ".vue", ".jsx", ".tsx"}:
                continue
            rel = path.relative_to(frontend_src).as_posix()
            try:
                text = path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            for match in pattern.finditer(text):
                used_vite.add(match.group(1))
                if rel not in FRONTEND_ENV_ALLOWLIST:
                    line_no = text.count("\n", 0, match.start()) + 1
                    scattered.append(
                        f"frontend/src/{rel}:{line_no}: 散落读取 import.meta.env.{match.group(1)}"
                    )
            if rel in FRONTEND_ENV_ALLOWLIST:
                for match in helper_pattern.finditer(text):
                    used_vite.add(match.group(1))
            for match in FORBIDDEN_FRONTEND_DOMAIN.finditer(text):
                line_no = text.count("\n", 0, match.start()) + 1
                domain_hits.append(f"frontend/src/{rel}:{line_no}: 硬编码部署域名")
    # vite.config.ts / vite.config.js 属构建配置，允许读 env，但其 VITE_ key 仍需登记
    for config_name in ("vite.config.ts", "vite.config.js"):
        vite_config = root_dir / "frontend" / config_name
        if vite_config.exists():
            for match in vite_config_pattern.finditer(vite_config.read_text(encoding="utf-8")):
                key = match.group(1) or match.group(2)
                if key:
                    used_vite.add(key)
    return scattered, used_vite, domain_hits


def check_env_example(catalog_keys: set[str], used_vite: set[str], env_example: Path = ENV_EXAMPLE):
    """B3/B4/F2：catalog ↔ .env.example ↔ 前端 VITE 使用三方一致性。"""
    text = env_example.read_text(encoding="utf-8") if env_example.exists() else ""

    def registered(key: str) -> bool:
        return re.search(rf"^\s*#?\s*{re.escape(key)}=", text, re.MULTILINE) is not None

    catalog_missing = sorted(k for k in catalog_keys if not registered(k))
    vite_missing = sorted(k for k in used_vite if not registered(k))

    example_keys = {
        m.group(1)
        for m in re.finditer(r"^\s*#?\s*([A-Z][A-Z0-9_]*)=", text, re.MULTILINE)
    }
    orphan = sorted(
        k
        for k in example_keys
        if not k.startswith(("VITE_", "L2_"))
        and k not in catalog_keys
        and k not in PLATFORM_KEY_ALLOWLIST
    )
    return catalog_missing, vite_missing, orphan


def main() -> int:
    parser = argparse.ArgumentParser(description="检查三层配置登记一致性")
    parser.add_argument("-q", "--quiet", action="store_true", help="只输出违规与结论")
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="仓库根目录")
    args = parser.parse_args()

    quiet = args.quiet
    root_dir = args.root.resolve()
    backend_dir = root_dir / "backend"
    frontend_src = root_dir / "frontend" / "src"
    env_example = root_dir / "deploy" / ".env.example"
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:
        pass

    catalog = _load_catalog(backend_dir)
    catalog_keys = set(catalog.keys())
    bare_env, unregistered, default_drifts = scan_backend(catalog, backend_dir)
    scattered, used_vite, domain_hits = scan_frontend(frontend_src, root_dir)
    catalog_missing, vite_missing, orphan = check_env_example(catalog_keys, used_vite, env_example)

    sections = [
        ("[B1] 后端裸 os.getenv/os.environ", bare_env),
        ("[B2] 后端 helper key 未登记 catalog", unregistered),
        ("[B3] catalog key 未登记deploy/.env.example", catalog_missing),
        ("[B4] .env.example 孤儿 key（catalog 缺失）", orphan),
        ("[B5] 后端 helper 默认值与 catalog 不一致", default_drifts),
        ("[F1] 前端散落 import.meta.env", scattered),
        ("[F2] 前端 VITE_ key 未登记deploy/.env.example", vite_missing),
        ("[F3] 前端硬编码部署域名", domain_hits),
    ]

    violations = 0
    for title, items in sections:
        if items:
            violations += len(items)
            print(f"✘ {title} ({len(items)})")
            for item in items:
                print(f"    {item}")
        elif not quiet:
            print(f"✔ {title}: 通过")

    if not quiet:
        print(
            f"\n统计：catalog {len(catalog_keys)} key · 前端使用 VITE_ {len(used_vite)} 个"
        )
    if violations:
        print(f"\n结论：发现 {violations} 处违规（登记规则见deploy/.env.example 头部与 Docs/Guide/configuration.md）")
        return 1
    print("\n结论：配置登记门禁全部通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
