#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全量 import app 门禁（目录搬迁强制项）。

背景：HF 合规要求 Space 无第三方内容中转。本脚本 import 全量 app 并断言
禁止出现 /proxy/*、/tiles/* 等中转路由。/api/download 与 /api/georef 是
本地计算管线（抓瓦片→本地合成 / 回注，非中转），不在禁令内；两者由 app.py
无条件挂载，故 HF 上同样可达，是否开放属部署方平台政策决策。
`api/location.py` 旧 import 直到 Docker 启动才爆炸。本脚本保证：
任何包移动/改名后，`import app` 在**缺三方依赖的环境也能完整执行**
（三方缺件自动桩，第一方缺件则 loud 失败），并断言路由表不变量。

用法（backend/ 目录下）：
    python scripts/check_app_import.py

退出码：0=通过；1=失败（第一方导入失败 / 路由缺失 / 顺序破坏）。
只用标准库；桩名单覆盖 Docker 实有依赖（uv.lock），缺一即补一，
第一方包名（app/api/config/core/domains/services/tests/scripts）永不桩。
"""

from __future__ import annotations

import importlib.machinery
import importlib.util
import sys
import traceback
from pathlib import Path
from unittest.mock import MagicMock

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

# 第一方顶层包：出现在 ModuleNotFoundError 里即直接失败，禁止桩化
# 注：domains/ 为 tiles 域（download/georef）的顶层包，必须受保护，
# 否则内部模块改名/缺失会被 MagicMock 桩化并误报门禁通过。
FIRST_PARTY = {"app", "api", "config", "core", "domains", "services", "tests", "scripts"}

# 三方桩：模块名 -> 需要预置的类级属性（类定义期就会访问的名字）
_STUB_ATTRS: dict[str, list[str]] = {
    "sqlmodel": ["Session"],
    "rasterio.io": ["MemoryFile"],
    "rasterio.transform": ["Affine"],
    "rasterio.windows": ["Window"],
    "apscheduler.schedulers.background": ["BackgroundScheduler"],
    "shapely": ["STRtree", "wkt", "wkb"],
    "shapely.geometry": [
        "shape", "mapping", "Point", "Polygon", "MultiPolygon",
        "box", "LineString", "MultiPoint", "MultiLineString", "GeometryCollection",
    ],
    "shapely.ops": ["unary_union", "transform", "voronoi_diagram", "triangulate", "polygonize"],
    "pyproj": ["Transformer", "CRS"],
}

stubbed: list[str] = []


class _SQLModelBase:
    def __init_subclass__(cls, **kwargs):
        pass


def _ensure_stub(name: str):
    """为缺失的三方模块建空包桩（属性按需自动补 MagicMock）。"""
    if name in sys.modules:
        return sys.modules[name]
    if "." in name:
        parent = _ensure_stub(name.rpartition(".")[0])
    else:
        parent = None
    spec = importlib.machinery.ModuleSpec(name, loader=None, is_package=True)
    mod = importlib.util.module_from_spec(spec)
    mod.__path__ = []
    blanket = MagicMock(name=name)
    for attr in dir(blanket):
        if attr.startswith("__") and attr != "__path__":
            continue
        try:
            if not hasattr(mod, attr):
                setattr(mod, attr, getattr(blanket, attr))
        except Exception:
            pass
    sys.modules[name] = mod
    if parent is not None:
        setattr(parent, name.rpartition(".")[2], mod)
    stubbed.append(name)
    return mod


def _fixups() -> None:
    if "sqlmodel" in sys.modules:
        sm = sys.modules["sqlmodel"]
        sm.SQLModel = _SQLModelBase
        sm.Field = lambda *a, **k: None
        sm.Session = type("Session", (), {})
        sm.create_engine = lambda *a, **k: None
        sm.select = lambda *a, **k: None
    for mod_name, names in _STUB_ATTRS.items():
        if mod_name in sys.modules:
            for attr in names:
                if not hasattr(sys.modules[mod_name], attr):
                    setattr(sys.modules[mod_name], attr, type(attr, (), {}))


def import_app_with_stubs(max_rounds: int = 30):
    """迭代导入：三方缺件桩化重试，第一方缺件立即抛。返回 (app_module, stub_list)。"""
    for _ in range(max_rounds):
        _fixups()
        try:
            import app as app_module

            return app_module, sorted(set(stubbed))
        except ModuleNotFoundError as exc:
            missing = exc.name or ""
            top = missing.split(".")[0]
            if top in FIRST_PARTY:
                raise RuntimeError(
                    f"第一方模块缺失（疑似搬迁漏改 import）：{missing}"
                ) from exc
            _ensure_stub(missing)
    raise RuntimeError("桩迭代超限仍未导入成功，请人工检查")


# HF 合规：本应用不得出现任何瓦片/通用中转路由。
# /api/download 于 2026-12-11 恢复为「本地下载管线」：后端 httpx 直连瓦片模板
# 并用 rasterio 在本地合成 GeoTIFF，不是中转代理，故移出禁令；
# /api/georef 同理（本地回注，无出站中转）。两者均由 app.py 无条件挂载，
# HF 上同样可达——是否开放属部署方平台政策决策，不是本脚本能表达的约束。
FORBIDDEN_PATH_PREFIXES = (
    "/proxy/",
    "/tiles/",
)


def _iter_routes(routes):
    """展开 FastAPI 0.165+ 的延迟路由占位（`_IncludedRouter`）。

    新版 `include_router()` 不再平铺子路由，而是追加仅持 `original_router` 的占位，
    直接遍历 `app.routes` 会漏掉全部业务路由（本脚本因此误报「核心路由缺失 / 总数偏少」）。
    递归展开占位；旧版平铺结构走同一分支，行为不变。
    """
    for route in routes:
        original = getattr(route, "original_router", None)
        if original is not None and getattr(original, "routes", None):
            yield from _iter_routes(original.routes)
            continue
        nested = getattr(route, "routes", None)
        if isinstance(nested, list) and nested and not hasattr(route, "endpoint"):
            yield from _iter_routes(nested)
            continue
        yield route


def check_routes(app_module) -> list[str]:
    """断言路由表不变量，返回错误列表（空=通过）。"""
    errors: list[str] = []
    all_routes = list(_iter_routes(app_module.app.routes))
    paths = [getattr(route, "path", None) for route in all_routes]
    for p in paths:
        if not p:
            continue
        for bad in FORBIDDEN_PATH_PREFIXES:
            if p == bad.rstrip("/") or p.startswith(bad):
                errors.append(f"HF 合规：禁止路由仍存在 {p}")
    # 认证等核心路由必须在
    for expected in ("/api/auth/login", "/api/config/public"):
        if not any((p or "") == expected or (p or "").startswith(expected) for p in paths):
            # 允许实际路径带参数后缀，宽松匹配前缀
            if not any((p or "").startswith(expected.rsplit("/", 1)[0]) for p in paths):
                errors.append(f"核心路由疑似缺失：{expected}")
    if len(paths) < 30:
        errors.append(f"路由总数异常偏少：{len(paths)}")
    return errors


def main() -> int:
    try:
        app_module, used_stubs = import_app_with_stubs()
    except Exception:
        print("[FAIL] import app 失败：")
        traceback.print_exc(limit=12)
        return 1
    tops = sorted({s.split(".")[0] for s in used_stubs})
    print(f"[OK] import app 通过（桩三方：{', '.join(tops) or '无'}）")
    errors = check_routes(app_module)
    if errors:
        print("[FAIL] 路由断言失败：")
        for err in errors:
            print(f"  - {err}")
        return 1
    n_routes = len(list(_iter_routes(app_module.app.routes)))
    # 说明：断言仅禁 /proxy/* 与 /tiles/*（瓦片中转）。
    # /api/download 是本地瓦片下载合成管线、/api/georef 是本地坐标回注，均非中转，
    # 2026-12-11 起放行；两者由 app.py 无条件挂载，HF 上同样可达。
    # V3.6.6 恢复的 external_proxy 挂在 /api/proxy/*（高德/Nominatim/EPSG/IP JSON），
    # 不在本不变量内；是否部署到 HF 仍由用户决策（政策灰区）。
    print(f"[OK] 路由断言通过（共 {n_routes} 条，无 /proxy/* 与 /tiles/* 瓦片中转）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
