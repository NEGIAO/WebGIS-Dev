"""
`/api/info` 路由展开回归单测（V3.7.26）。

背景：FastAPI 0.165 起 `include_router()` 不再把子路由平铺进 `app.routes`，
而是追加仅持 `original_router` 的 `_IncludedRouter` 占位。直接遍历 `app.routes`
会让 `/api/info` 的接口清单与 `scripts/check_app_import.py` 的路由断言同时失效
（实测：126 条真实路由被折叠成 23 条，`/api/auth/login` 判定为缺失）。
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi import APIRouter, FastAPI

import app as app_module


class IterRegisteredRoutesTests(unittest.TestCase):
    def test_expands_included_router_placeholders(self):
        sub = APIRouter(prefix="/api/demo")

        @sub.get("/ping")
        async def ping():  # pragma: no cover - 仅注册，不调用
            return {"ok": True}

        parent = APIRouter(prefix="/api/nested")
        parent.include_router(sub)

        application = FastAPI()
        application.include_router(parent)

        paths = {
            route.path
            for route in app_module._iter_registered_routes(application.routes)
            if hasattr(route, "path")
        }

        # 占位必须被展开到叶子路由（FastAPI 对「router 再 include router」的中间
        # prefix 处理与直挂不同，此处只断言叶子路径可达、且不再残留占位对象）
        self.assertIn("/api/demo/ping", paths)
        self.assertTrue(all(hasattr(route, "path") for route in app_module._iter_registered_routes(application.routes)))

    def test_real_app_exposes_core_routes(self):
        paths = {
            getattr(route, "path", None)
            for route in app_module._iter_registered_routes(app_module.app.routes)
        }
        self.assertIn("/api/auth/login", paths)
        self.assertIn("/api/config/public", paths)
        self.assertGreater(len(paths), 30)


if __name__ == "__main__":
    unittest.main()
