"""配额状态码与扣费边界回归单测（V3.7.27）。

覆盖三条硬约束：

1. **状态码分工**：平台额度耗尽用 402（`QUOTA_EXCEEDED`），上游限流仍用 429。
   此前两者共用 429，前端只能靠 detail.code 猜，搜索链路甚至退化成
   「地点搜索失败，请稍后重试」这类与真实原因无关的通用文案。
2. **管理端点不扣费**：`require_admin` 只校验登录态与角色，不触碰配额池。
   修复前它委托 `require_api_access`，管理员每刷一次后台列表就掉 1 次额度。
3. **免计费端点清单**：进站埋点、站内留言、运行时配置读取均不产生上游计费调用，
   必须挂 `require_api_access_or_guest_noconsume`；反之逆地理/ IP 定位这类
   真实调用高德的端点必须挂计费依赖。
"""

import asyncio
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import dependencies as deps
from api.auth import quota as quota_module
from api.auth.constants import STATUS_QUOTA_EXHAUSTED


class QuotaDetailTests(unittest.TestCase):
    """402 响应体必须能直接驱动前端「登录提升额度」引导。"""

    def test_guest_detail_offers_login_upgrade(self):
        with mock.patch.object(quota_module, "get_role_daily_quota", return_value=1000):
            detail = quota_module.quota_exceeded_detail(
                {"limit": 100, "used": 100, "remaining": 0}, "guest"
            )
        self.assertEqual(detail["code"], "QUOTA_EXCEEDED")
        self.assertTrue(detail["can_upgrade"])
        self.assertEqual(detail["registered_limit"], 1000)
        self.assertIn("登录", detail["message"])
        self.assertEqual(detail["remaining"], 0)

    def test_registered_detail_has_no_self_service_upgrade(self):
        detail = quota_module.quota_exceeded_detail(
            {"limit": 1000, "used": 1000, "remaining": 0}, "registered"
        )
        self.assertFalse(detail["can_upgrade"])
        self.assertIsNone(detail["registered_limit"])
        self.assertIn("联系管理员", detail["message"])

    def test_admin_detail_points_to_admin_panel(self):
        detail = quota_module.quota_exceeded_detail(
            {"limit": 9999, "used": 9999, "remaining": 0}, "admin"
        )
        self.assertFalse(detail["can_upgrade"])
        self.assertIn("管理后台", detail["message"])


class QuotaPrecheckTests(unittest.TestCase):
    """预检必须是只读判断，额度不够就不能进入扣减链路。"""

    def _precheck(self, remaining):
        snapshot = {
            "limit": 100,
            "used": 100 - remaining,
            "remaining": remaining,
            "usage_date": "2026-12-10",
            "quota_subject": "guest_x",
        }
        with mock.patch.object(
            quota_module, "get_user_quota_snapshot_sync", return_value=snapshot
        ):
            return quota_module._precheck_api_quota_sync("guest_x", "guest", "guest_x")

    def test_exhausted_quota_is_insufficient(self):
        result = self._precheck(0)
        self.assertFalse(result["sufficient"])
        self.assertEqual(result["required"], 1)

    def test_remaining_quota_is_sufficient(self):
        result = self._precheck(5)
        self.assertTrue(result["sufficient"])

    def test_cost_is_respected(self):
        with mock.patch.object(
            quota_module,
            "get_user_quota_snapshot_sync",
            return_value={
                "limit": 100,
                "used": 98,
                "remaining": 2,
                "usage_date": "2026-12-10",
                "quota_subject": "u",
            },
        ):
            result = quota_module._precheck_api_quota_sync("u", "registered", "u", cost=5)
        self.assertFalse(result["sufficient"])
        self.assertEqual(result["required"], 5)


class AdminDependencyTests(unittest.TestCase):
    """管理端点不得扣额度。"""

    def test_require_admin_never_touches_quota_pool(self):
        session = {"username": "admin", "role": "admin"}
        forbidden = mock.Mock(side_effect=AssertionError("管理端点不得扣配额"))
        with (
            mock.patch.object(deps, "require_login", mock.AsyncMock(return_value=session)),
            mock.patch.object(deps, "_precheck_api_quota_sync", forbidden),
            mock.patch.object(deps, "_consume_api_quota_sync", forbidden),
        ):
            result = asyncio.run(deps.require_admin(None))
        self.assertIs(result, session)
        forbidden.assert_not_called()

    def test_require_admin_rejects_non_admin(self):
        session = {"username": "alice", "role": "registered"}
        with mock.patch.object(deps, "require_login", mock.AsyncMock(return_value=session)):
            with self.assertRaises(HTTPException) as ctx:
                asyncio.run(deps.require_admin(None))
        self.assertEqual(ctx.exception.status_code, 403)


class ApiAccessDependencyTests(unittest.TestCase):
    """计费端点：额度不足 402，且不得继续扣减。"""

    def test_exhausted_quota_returns_402_without_consuming(self):
        session = {"username": "guest_1", "role": "guest", "guest_uid": "guest_1"}
        precheck = {
            "limit": 100,
            "used": 100,
            "remaining": 0,
            "required": 1,
            "sufficient": False,
            "usage_date": "2026-12-10",
            "quota_subject": "guest_1",
        }
        consume = mock.Mock()
        with (
            mock.patch.object(deps, "require_login", mock.AsyncMock(return_value=session)),
            mock.patch.object(deps, "_precheck_api_quota_sync", mock.Mock(return_value=precheck)),
            mock.patch.object(deps, "_consume_api_quota_sync", consume),
        ):
            with self.assertRaises(HTTPException) as ctx:
                asyncio.run(deps.require_api_access(None))
        self.assertEqual(ctx.exception.status_code, STATUS_QUOTA_EXHAUSTED)
        self.assertEqual(ctx.exception.detail["code"], "QUOTA_EXCEEDED")
        consume.assert_not_called()

    def test_consume_race_still_returns_402(self):
        """并发下预检通过但扣减撞上限：语义必须与预检失败一致。"""
        session = {"username": "guest_1", "role": "guest", "guest_uid": "guest_1"}
        precheck = {
            "limit": 100,
            "used": 99,
            "remaining": 1,
            "required": 1,
            "sufficient": True,
        }
        consumed = {
            "allowed": False,
            "limit": 100,
            "used": 100,
            "remaining": 0,
            "usage_date": "2026-12-10",
            "quota_subject": "guest_1",
        }
        with (
            mock.patch.object(deps, "require_login", mock.AsyncMock(return_value=session)),
            mock.patch.object(deps, "_precheck_api_quota_sync", mock.Mock(return_value=precheck)),
            mock.patch.object(
                deps, "_consume_api_quota_sync", mock.Mock(return_value=consumed)
            ),
        ):
            with self.assertRaises(HTTPException) as ctx:
                asyncio.run(deps.require_api_access(None))
        self.assertEqual(ctx.exception.status_code, STATUS_QUOTA_EXHAUSTED)


class RouteDependencyBoundaryTests(unittest.TestCase):
    """按真实注册路由核对扣费边界，防止后续把依赖挂错。"""

    @classmethod
    def setUpClass(cls):
        from app import _iter_registered_routes, app

        cls.routes = list(_iter_registered_routes(app.routes))

    def _dep_names(self, path, method):
        for route in self.routes:
            if route.path == path and method in (route.methods or set()):
                return [dep.call.__name__ for dep in route.dependant.dependencies]
        self.fail(f"路由未注册: {method} {path}")

    def test_non_billable_endpoints_use_noconsume_dependency(self):
        cases = [
            ("/api/log-visit", "POST"),
            ("/api/statistics/messages", "POST"),
            ("/api/runtime-config/map-tokens", "GET"),
            ("/api/runtime-config/defaults", "GET"),
        ]
        for path, method in cases:
            with self.subTest(path=path):
                names = self._dep_names(path, method)
                self.assertIn("require_api_access_or_guest_noconsume", names)
                self.assertNotIn("require_api_access_or_guest", names)

    def test_upstream_billable_endpoints_consume_quota(self):
        cases = [
            ("/api/v1/location/reverse", "POST"),
            ("/api/v1/location/ip-locate", "POST"),
            ("/api/proxy/amap/place/text", "GET"),
            ("/api/proxy/amap/direction/driving", "GET"),
            ("/api/proxy/amap/direction/transit", "GET"),
            ("/api/proxy/amap/direction/walking", "GET"),
            ("/api/proxy/amap/direction/riding", "GET"),
        ]
        for path, method in cases:
            with self.subTest(path=path):
                self.assertIn("require_api_access_or_guest", self._dep_names(path, method))

    def test_admin_endpoints_are_quota_free(self):
        names = self._dep_names("/api/admin/overview", "GET")
        self.assertIn("require_admin", names)
        self.assertNotIn("require_api_access", names)


class QuotaErrorEnvelopeTests(unittest.TestCase):
    """402 错误体必须保留结构化配额字段。

    回归背景：全局 `http_exception_handler` 原先只取 `code` + `message`，
    把 `limit/used/role/can_upgrade` 全部丢弃，前端只能渲染
    「今日 API 调用额度已用完（?/?）」——用户看不出用掉多少、能否自助提升。
    """

    def _body(self, detail):
        from fastapi import HTTPException

        from app import http_exception_handler

        response = asyncio.run(
            http_exception_handler(None, HTTPException(status_code=402, detail=detail))
        )
        return json.loads(response.body)

    def test_quota_fields_survive_global_handler(self):
        with mock.patch.object(quota_module, "get_role_daily_quota", return_value=1000):
            detail = quota_module.quota_exceeded_detail(
                {"limit": 100, "used": 100, "remaining": 0}, "guest"
            )
        body = self._body(detail)
        self.assertEqual(body["code"], 402)
        self.assertEqual(body["detail_code"], "QUOTA_EXCEEDED")
        self.assertEqual(body["detail"]["limit"], 100)
        self.assertEqual(body["detail"]["used"], 100)
        self.assertTrue(body["detail"]["can_upgrade"])
        self.assertEqual(body["detail"]["registered_limit"], 1000)

    def test_legacy_error_body_has_no_extra_detail_key(self):
        """只含 code+message 的旧错误体不得多出 detail 键（保持既有契约）。"""
        body = self._body({"code": "SESSION_EXPIRED", "message": "会话过期，请重新登陆"})
        self.assertEqual(body["detail_code"], "SESSION_EXPIRED")
        self.assertNotIn("detail", body)

    def test_used_is_clamped_to_limit_for_display(self):
        """管理员下调额度后历史 calls 可能大于新 limit，展示应钳到上限。"""
        detail = quota_module.quota_exceeded_detail(
            {"limit": 1000, "used": 1500, "remaining": 0}, "registered"
        )
        self.assertEqual(detail["used"], 1000)
        self.assertIn("1000/1000", detail["message"])


if __name__ == "__main__":
    unittest.main()
