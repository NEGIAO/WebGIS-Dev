"""高德路径规划代理端点单测（V3.7.54）。

覆盖四条硬约束：

1. **坐标必须校验**：`origin` / `destination` 只接受 `lng,lat`，格式或范围非法直接 400，
   避免把畸形参数透传给上游（上游会返回含糊的 INVALID_PARAMS，排查成本高）。
2. **驾车固定 extensions=all**：否则拿不到分段 polyline 与 tmcs 路况，前端无法符号化。
3. **公交必填 city 由后端补齐**：缺省时用逆地理编码解析起点城市；跨城才补 `cityd`；
   解析失败必须报错，不允许猜城市。
4. **骑行走 v4**：端点路径与 v3 不同；v4 用 `errcode`/`errmsg` 而非 `status`/`infocode`，
   必须先归一化信封再交给统一通道，否则成功响应会被判成 502。
5. **对外路径单前缀**：direction router 自带 `/api/proxy` 并在 `app.py` 与 `external_proxy.router`
   **并列**挂载（禁止嵌套 include 造成双前缀），前端请求单前缀可达。
6. **多方案与扩展参数**：驾车 `strategy` 支持 0..20（10~20 为多方案族），支持可选 `cartype`/`ferry`
   与公交 `nightflag` 透传；未传时不额外写入上游参数；越界 HTTP 请求返回 422。

测试直接调用路由协程并 mock `_request_amap_json`，不依赖真实 key 与网络；
路由路径、HTTP 参数边界与 v4 信封另用「读真实 app OpenAPI」「TestClient + 依赖覆盖」「走统一通道」回归。
"""

import asyncio
import sys
import unittest
from pathlib import Path
from unittest import mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api import amap_direction, external_proxy
from api.auth import require_api_access_or_guest


def _run(coro):
    return asyncio.run(coro)


class NormalizeLocationTests(unittest.TestCase):
    def test_valid_location_is_normalized_to_six_decimals(self):
        self.assertEqual(
            amap_direction._normalize_amap_location("116.3974,39.9093", "origin"),
            "116.397400,39.909300",
        )

    def test_surrounding_whitespace_is_tolerated(self):
        self.assertEqual(
            amap_direction._normalize_amap_location("  116.3974,39.9093  ", "origin"),
            "116.397400,39.909300",
        )

    def test_invalid_format_rejected(self):
        for raw in ("abc", "116.3974", "116.3974,39.9093,1", "1e2,39"):
            with self.subTest(raw=raw):
                with self.assertRaises(HTTPException) as ctx:
                    amap_direction._normalize_amap_location(raw, "origin")
                self.assertEqual(ctx.exception.status_code, 400)

    def test_out_of_range_rejected(self):
        with self.assertRaises(HTTPException) as ctx:
            amap_direction._normalize_amap_location("181.0,39.9", "destination")
        self.assertEqual(ctx.exception.status_code, 400)

        with self.assertRaises(HTTPException) as ctx:
            amap_direction._normalize_amap_location("116.3,-91.0", "destination")
        self.assertEqual(ctx.exception.status_code, 400)


class DirectionEndpointTests(unittest.TestCase):
    def setUp(self):
        self.calls = []

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, endpoint_name, dict(params or {})))
            return {"status": "1", "infocode": "10000", "route": {"paths": []}}

        self.patcher = mock.patch.object(
            external_proxy, "_request_amap_json", side_effect=fake_request
        )
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()

    def test_driving_forces_extensions_all_and_strategy(self):
        payload = _run(
            amap_direction.proxy_amap_direction_driving(
                request=None,
                origin="116.3974,39.9093",
                destination="121.4737,31.2304",
                strategy=4,
                _current_user={},
            )
        )
        self.assertEqual(payload["status"], "1")
        path, name, params = self.calls[0]
        self.assertEqual(path, "/v3/direction/driving")
        self.assertEqual(name, "direction_driving")
        self.assertEqual(params["origin"], "116.397400,39.909300")
        self.assertEqual(params["destination"], "121.473700,31.230400")
        self.assertEqual(params["strategy"], 4)
        self.assertEqual(params["extensions"], "all")

    def test_walking_and_riding_use_expected_paths(self):
        _run(
            amap_direction.proxy_amap_direction_walking(
                request=None,
                origin="116.3974,39.9093",
                destination="116.4074,39.9193",
                _current_user={},
            )
        )
        _run(
            amap_direction.proxy_amap_direction_riding(
                request=None,
                origin="116.3974,39.9093",
                destination="116.4074,39.9193",
                _current_user={},
            )
        )
        self.assertEqual(self.calls[0][0], "/v3/direction/walking")
        self.assertEqual(self.calls[1][0], "/v4/direction/bicycling")
        self.assertNotIn("strategy", self.calls[0][2])
        self.assertNotIn("strategy", self.calls[1][2])

    def test_transit_with_explicit_city_only_resolves_destination(self):
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, endpoint_name, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": "010"}},
                }
            return {"status": "1", "infocode": "10000", "route": {"transits": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin="116.3974,39.9093",
                    destination="116.4074,39.9193",
                    city="010",
                    cityd="",
                    strategy=2,
                    _current_user={},
                )
            )
        self.assertEqual([call[0] for call in self.calls], [
            "/v3/geocode/regeo",
            "/v3/direction/transit/integrated",
        ])
        path, _name, params = self.calls[-1]
        self.assertEqual(path, "/v3/direction/transit/integrated")
        self.assertEqual(params["city"], "010")
        self.assertEqual(params["strategy"], 2)
        self.assertEqual(params["extensions"], "all")
        self.assertNotIn("cityd", params)

    def test_transit_resolves_city_and_cross_city_cityd(self):
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, endpoint_name, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                location = str((params or {}).get("location") or "")
                citycode = "010" if location.startswith("116.") else "021"
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": citycode, "city": []}},
                }
            return {"status": "1", "infocode": "10000", "route": {"transits": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin="116.3974,39.9093",
                    destination="121.4737,31.2304",
                    city="",
                    cityd="",
                    strategy=0,
                    _current_user={},
                )
            )

        self.assertEqual([call[0] for call in self.calls], [
            "/v3/geocode/regeo",
            "/v3/geocode/regeo",
            "/v3/direction/transit/integrated",
        ])
        transit_params = self.calls[-1][2]
        self.assertEqual(transit_params["city"], "010")
        self.assertEqual(transit_params["cityd"], "021")

    def test_transit_same_city_omits_cityd(self):
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, endpoint_name, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": "010"}},
                }
            return {"status": "1", "infocode": "10000", "route": {"transits": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin="116.3974,39.9093",
                    destination="116.4074,39.9193",
                    city="",
                    cityd="",
                    strategy=0,
                    _current_user={},
                )
            )

        self.assertEqual(len(self.calls), 3)
        self.assertNotIn("cityd", self.calls[-1][2])

    def test_transit_city_resolve_failure_raises_502(self):
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, endpoint_name, dict(params or {})))
            return {"status": "1", "infocode": "10000", "regeocode": {"addressComponent": {}}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            with self.assertRaises(HTTPException) as ctx:
                _run(
                    amap_direction.proxy_amap_direction_transit(
                        request=None,
                        origin="116.3974,39.9093",
                        destination="116.4074,39.9193",
                        city="",
                        cityd="",
                        strategy=0,
                        _current_user={},
                    )
                )
        self.assertEqual(ctx.exception.status_code, 502)
        # P5.4 起起点/终点均缺省时并行逆地理编码，两个 regeo 请求同时发出且未调用公交规划接口
        self.assertEqual(len(self.calls), 2)
        self.assertTrue(all(call[0] == "/v3/geocode/regeo" for call in self.calls))


class RouterMountTests(unittest.TestCase):
    """回归：direction 端点对外必须是单前缀 `/api/proxy/amap/direction/*`。

    曾因「子 router 自带 /api/proxy 前缀 + 被 include 进同样带 /api/proxy 的父 router」
    拼成 `/api/proxy/api/proxy/...` 双前缀，前端请求单前缀恒 404。这里直接读真实 app，
    同时核对 OpenAPI 与注册路由表（`_iter_registered_routes` 展开后的 path）。
    """

    def test_direction_paths_are_single_prefixed(self):
        from app import _iter_registered_routes, app

        paths = set(app.openapi()["paths"].keys())
        for mode in ("driving", "transit", "walking", "riding"):
            self.assertIn(f"/api/proxy/amap/direction/{mode}", paths)

        doubled = sorted(path for path in paths if path.startswith("/api/proxy/api/proxy"))
        self.assertEqual(doubled, [], f"出现双前缀路由：{doubled}")

        registered = {route.path for route in _iter_registered_routes(app.routes)}
        for mode in ("driving", "transit", "walking", "riding"):
            self.assertIn(f"/api/proxy/amap/direction/{mode}", registered)


class V4EnvelopeTests(unittest.TestCase):
    """回归：高德 v4（骑行）用 errcode/errmsg，没有 status/infocode，必须先归一化再进统一通道。"""

    def test_success_payload_gets_v3_status(self):
        payload = {"errcode": 0, "errmsg": "OK", "data": {"paths": [{"distance": 100}]}}
        normalized = amap_direction._normalize_amap_v4_payload(payload)

        self.assertEqual(normalized["status"], "1")
        self.assertNotIn("infocode", normalized)
        self.assertEqual(normalized["data"], payload["data"])
        # 原载荷不被就地改写
        self.assertNotIn("status", payload)

    def test_failure_payload_maps_errcode_to_infocode(self):
        normalized = amap_direction._normalize_amap_v4_payload(
            {"errcode": 10001, "errmsg": "INVALID_USER_KEY", "errdetail": "key error"}
        )

        self.assertEqual(normalized["status"], "0")
        self.assertEqual(normalized["infocode"], "10001")
        self.assertEqual(normalized["info"], "INVALID_USER_KEY")

    def test_v3_payload_is_returned_as_is(self):
        payload = {"status": "1", "infocode": "10000", "route": {"paths": []}}
        self.assertIs(amap_direction._normalize_amap_v4_payload(payload), payload)

    def test_shared_channel_accepts_v4_success(self):
        async def fake_upstream(_request, _url, *, params=None, headers=None):
            return {"errcode": 0, "errmsg": "OK", "data": {"paths": [{"distance": 1200}]}}

        with mock.patch.object(external_proxy, "_request_upstream_json", side_effect=fake_upstream), \
             mock.patch.object(external_proxy, "_resolve_amap_key_candidates", return_value=["fake-key"]):
            payload = _run(
                external_proxy._request_amap_json(
                    None,
                    "/v4/direction/bicycling",
                    "direction_riding",
                    params={"origin": "116.300000,39.900000", "destination": "116.400000,39.900000"},
                    payload_transform=amap_direction._normalize_amap_v4_payload,
                )
            )

        self.assertEqual(payload["status"], "1")
        self.assertEqual(payload["data"]["paths"][0]["distance"], 1200)

    def test_shared_channel_maps_v4_failure_to_http_status(self):
        async def fake_upstream(_request, _url, *, params=None, headers=None):
            return {"errcode": 10001, "errmsg": "INVALID_USER_KEY"}

        with mock.patch.object(external_proxy, "_request_upstream_json", side_effect=fake_upstream), \
             mock.patch.object(external_proxy, "_resolve_amap_key_candidates", return_value=["fake-key"]):
            with self.assertRaises(HTTPException) as ctx:
                _run(
                    external_proxy._request_amap_json(
                        None,
                        "/v4/direction/bicycling",
                        "direction_riding",
                        params={},
                        payload_transform=amap_direction._normalize_amap_v4_payload,
                    )
                )

        self.assertEqual(ctx.exception.status_code, 403)
        self.assertIn("INVALID_USER_KEY", ctx.exception.detail)

    def test_riding_endpoint_forwards_v4_transform(self):
        captured = {}

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            captured["path"] = endpoint_path
            captured["transform"] = kwargs.get("payload_transform")
            return {"status": "1", "data": {"paths": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_riding(
                    request=None,
                    origin="116.3974,39.9093",
                    destination="116.4074,39.9193",
                    _current_user={},
                )
            )

        self.assertEqual(captured["path"], "/v4/direction/bicycling")
        self.assertIs(captured["transform"], amap_direction._normalize_amap_v4_payload)

    def test_v3_endpoints_do_not_pass_transform(self):
        captured = {}

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            captured["transform"] = kwargs.get("payload_transform")
            return {"status": "1", "infocode": "10000", "route": {"paths": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_driving(
                    request=None,
                    origin="116.3974,39.9093",
                    destination="116.4074,39.9193",
                    strategy=0,
                    _current_user={},
                )
            )

        self.assertIsNone(captured["transform"])


class DirectionExtendedParamsTests(unittest.TestCase):
    """多方案策略族（strategy 10..20）与 cartype / ferry / nightflag 扩展参数。"""

    ORIGIN = "116.3974,39.9093"
    DEST = "116.4074,39.9193"

    def test_driving_passes_strategy_10_20_and_optional_extras(self):
        calls = []

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            calls.append((endpoint_path, dict(params or {})))
            return {"status": "1", "infocode": "10000", "route": {"paths": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_driving(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    strategy=10,
                    cartype=1,
                    ferry=1,
                    _current_user={},
                )
            )
            _run(
                amap_direction.proxy_amap_direction_driving(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    strategy=19,
                    cartype=None,
                    ferry=None,
                    _current_user={},
                )
            )

        self.assertEqual(calls[0][0], "/v3/direction/driving")
        self.assertEqual(calls[0][1]["strategy"], 10)
        self.assertEqual(calls[0][1]["cartype"], 1)
        self.assertEqual(calls[0][1]["ferry"], 1)
        self.assertEqual(calls[1][1]["strategy"], 19)
        self.assertNotIn("cartype", calls[1][1])
        self.assertNotIn("ferry", calls[1][1])

    def test_driving_direct_call_omitting_extras_keeps_legacy_upstream_params(self):
        captured = {}

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            captured.update(params or {})
            return {"status": "1", "route": {"paths": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_driving(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    strategy=4,
                    _current_user={},
                )
            )

        self.assertEqual(captured["strategy"], 4)
        self.assertNotIn("cartype", captured)
        self.assertNotIn("ferry", captured)

    def test_driving_direct_call_out_of_range_extras_raise_400(self):
        for field, value in (("cartype", 3), ("cartype", -1), ("ferry", 2)):
            with self.subTest(field=field, value=value):
                kwargs = {"cartype": None, "ferry": None, field: value}
                with self.assertRaises(HTTPException) as ctx:
                    _run(
                        amap_direction.proxy_amap_direction_driving(
                            request=None,
                            origin=self.ORIGIN,
                            destination=self.DEST,
                            strategy=10,
                            _current_user={},
                            **kwargs,
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 400)

    def test_transit_nightflag_only_forwarded_when_explicit(self):
        calls = []

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            calls.append((endpoint_path, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": "010"}},
                }
            return {"status": "1", "infocode": "10000", "route": {"transits": []}}

        with mock.patch.object(external_proxy, "_request_amap_json", side_effect=fake_request):
            _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    city="010",
                    cityd="",
                    strategy=1,
                    nightflag=1,
                    _current_user={},
                )
            )
            _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    city="010",
                    cityd="",
                    strategy=1,
                    _current_user={},
                )
            )

        transit_calls = [call for call in calls if call[0] == "/v3/direction/transit/integrated"]
        self.assertEqual(len(transit_calls), 2)
        self.assertEqual(transit_calls[0][1]["nightflag"], 1)
        self.assertEqual(transit_calls[0][1]["strategy"], 1)
        self.assertNotIn("nightflag", transit_calls[1][1])


class DirectionHttpBoundaryTests(unittest.TestCase):
    """走真实 FastAPI 查询参数校验：确认 422 / 200，而不只是 Python 协程内部逻辑。"""

    ORIGIN = "116.3974,39.9093"
    DEST = "116.4074,39.9193"

    def setUp(self):
        self.captured = []

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.captured.append((endpoint_path, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": "010"}},
                }
            return {"status": "1", "infocode": "10000", "route": {}}

        app = FastAPI()
        app.include_router(amap_direction.router)
        app.dependency_overrides[require_api_access_or_guest] = lambda: {"role": "guest"}
        self.patcher = mock.patch.object(
            external_proxy, "_request_amap_json", side_effect=fake_request
        )
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.client = TestClient(app)

    def test_driving_strategy_boundaries_0_to_20(self):
        for strategy in (0, 10, 20):
            with self.subTest(strategy=strategy):
                resp = self.client.get(
                    "/api/proxy/amap/direction/driving",
                    params={"origin": self.ORIGIN, "destination": self.DEST, "strategy": strategy},
                )
                self.assertEqual(resp.status_code, 200, resp.text)
                self.assertEqual(self.captured[-1][1]["strategy"], strategy)

        for strategy in (-1, 21):
            with self.subTest(strategy=strategy):
                resp = self.client.get(
                    "/api/proxy/amap/direction/driving",
                    params={"origin": self.ORIGIN, "destination": self.DEST, "strategy": strategy},
                )
                self.assertEqual(resp.status_code, 422)

    def test_driving_cartype_and_ferry_boundaries(self):
        resp = self.client.get(
            "/api/proxy/amap/direction/driving",
            params={
                "origin": self.ORIGIN,
                "destination": self.DEST,
                "strategy": 14,
                "cartype": 2,
                "ferry": 1,
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        params = self.captured[-1][1]
        self.assertEqual(params["strategy"], 14)
        self.assertEqual(params["cartype"], 2)
        self.assertEqual(params["ferry"], 1)

        for extra in ({"cartype": 3}, {"cartype": -1}, {"ferry": 2}, {"ferry": -1}):
            with self.subTest(extra=extra):
                bad = self.client.get(
                    "/api/proxy/amap/direction/driving",
                    params={"origin": self.ORIGIN, "destination": self.DEST, **extra},
                )
                self.assertEqual(bad.status_code, 422)

    def test_transit_nightflag_boundaries(self):
        base = {"origin": self.ORIGIN, "destination": self.DEST, "city": "010"}
        ok = self.client.get(
            "/api/proxy/amap/direction/transit", params={**base, "nightflag": 1}
        )
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(self.captured[-1][1]["nightflag"], 1)

        bad = self.client.get(
            "/api/proxy/amap/direction/transit", params={**base, "nightflag": 2}
        )
        self.assertEqual(bad.status_code, 422)


class DirectionFullCapabilityTests(unittest.TestCase):
    """途经点 waypoints、避让区域 avoidpolygons、限行号牌 province/number、公交 date/time 打通。"""

    ORIGIN = "116.3974,39.9093"
    DEST = "116.4074,39.9193"

    def setUp(self):
        self.calls = []

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None, **kwargs):
            self.calls.append((endpoint_path, dict(params or {})))
            if endpoint_path == "/v3/geocode/regeo":
                return {
                    "status": "1",
                    "infocode": "10000",
                    "regeocode": {"addressComponent": {"citycode": "010"}},
                }
            return {"status": "1", "infocode": "10000", "route": {}}

        self.patcher = mock.patch.object(
            external_proxy, "_request_amap_json", side_effect=fake_request
        )
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def _drive(self, **extra):
        return _run(
            amap_direction.proxy_amap_direction_driving(
                request=None,
                origin=self.ORIGIN,
                destination=self.DEST,
                strategy=10,
                _current_user={},
                **extra,
            )
        )

    def _last_drive_params(self):
        return [c for c in self.calls if c[0] == "/v3/direction/driving"][-1][1]

    def test_waypoints_normalized_and_omitted_by_default(self):
        self._drive()
        self.assertNotIn("waypoints", self._last_drive_params())

        self._drive(waypoints=" 116.4,39.91 ; 116.405,39.915 ")
        params = self._last_drive_params()
        self.assertEqual(params["waypoints"], "116.400000,39.910000;116.405000,39.915000")
        self.assertEqual(params["strategy"], 10)

    def test_waypoints_bounds_and_format_rejected(self):
        too_many = ";".join(f"116.{i},39.9" for i in range(17))
        for bad in (too_many, "not-a-coord", "116.4,39.9;abc,39.1"):
            with self.subTest(bad=bad[:30]):
                with self.assertRaises(HTTPException) as ctx:
                    self._drive(waypoints=bad)
                self.assertEqual(ctx.exception.status_code, 400)

    def test_avoidpolygons_valid_and_area_limit_precheck(self):
        poly1 = "116.38,39.90;116.39,39.90;116.39,39.91;116.38,39.91"
        poly2 = "116.40,39.91;116.41,39.91;116.41,39.92"
        self._drive(avoidpolygons=f"{poly1}|{poly2}")
        self.assertEqual(
            self._last_drive_params()["avoidpolygons"],
            "116.380000,39.900000;116.390000,39.900000;116.390000,39.910000;116.380000,39.910000"
            "|116.400000,39.910000;116.410000,39.910000;116.410000,39.920000",
        )

        # 约 20km × 20km（>81 km²）必须 400 预检拦截，避免上游静默失效
        big_poly = "116.0,39.0;116.22,39.0;116.22,39.2;116.0,39.2"
        two_vertices = "116.38,39.90;116.39,39.90"
        too_many_polys = "|".join([poly1] * 33)
        for bad in (big_poly, two_vertices, too_many_polys):
            with self.subTest(kind=len(bad)):
                with self.assertRaises(HTTPException) as ctx:
                    self._drive(avoidpolygons=bad)
                self.assertEqual(ctx.exception.status_code, 400)

    def test_plate_cleaning_pairing_and_roadaggregation(self):
        self._drive(province="豫", number="a·12345", roadaggregation=True)
        params = self._last_drive_params()
        self.assertEqual(params["province"], "豫")
        self.assertEqual(params["number"], "A12345")
        self.assertEqual(params["roadaggregation"], "true")

        # number 里连省份一起输入也能自动剥掉省份前缀
        self._drive(province="京", number="京nh1n11")
        params = self._last_drive_params()
        self.assertEqual(params["number"], "NH1N11")

        with self.assertRaises(HTTPException) as ctx:
            self._drive(province="京", number="")
        self.assertEqual(ctx.exception.status_code, 400)

        with self.assertRaises(HTTPException) as ctx2:
            self._drive(province="京", number="bad!!")
        self.assertEqual(ctx2.exception.status_code, 400)

    def test_transit_date_and_time_only_forwarded_when_valid_and_present(self):
        def _transit(**extra):
            return _run(
                amap_direction.proxy_amap_direction_transit(
                    request=None,
                    origin=self.ORIGIN,
                    destination=self.DEST,
                    city="010",
                    cityd="010",
                    strategy=0,
                    _current_user={},
                    **extra,
                )
            )

        _transit()
        last = [c for c in self.calls if c[0] == "/v3/direction/transit/integrated"][-1][1]
        self.assertNotIn("date", last)
        self.assertNotIn("time", last)

        _transit(date="2026-12-26", time="22:30", nightflag=1)
        last = [c for c in self.calls if c[0] == "/v3/direction/transit/integrated"][-1][1]
        self.assertEqual(last["date"], "2026-12-26")
        self.assertEqual(last["time"], "22:30")
        self.assertEqual(last["nightflag"], 1)

        _transit(time="9:05")
        last = [c for c in self.calls if c[0] == "/v3/direction/transit/integrated"][-1][1]
        self.assertEqual(last["time"], "09:05")
        self.assertNotIn("date", last)

        for extra in ({"date": "2026-02-30"}, {"date": "2026-1-5"}, {"time": "25:00"}):
            with self.subTest(extra=extra):
                with self.assertRaises(HTTPException) as ctx:
                    _transit(**extra)
                self.assertEqual(ctx.exception.status_code, 400)

    def test_http_openapi_exposes_and_accepts_new_params(self):
        app = FastAPI()
        app.include_router(amap_direction.router)
        app.dependency_overrides[require_api_access_or_guest] = lambda: {"role": "guest"}
        client = TestClient(app)

        drive_spec = app.openapi()["paths"]["/api/proxy/amap/direction/driving"]["get"]
        drive_param_names = {p["name"] for p in drive_spec["parameters"]}
        self.assertTrue(
            {"waypoints", "avoidpolygons", "province", "number", "roadaggregation"}.issubset(drive_param_names)
        )
        transit_spec = app.openapi()["paths"]["/api/proxy/amap/direction/transit"]["get"]
        transit_param_names = {p["name"] for p in transit_spec["parameters"]}
        self.assertTrue({"date", "time", "nightflag"}.issubset(transit_param_names))

        resp = client.get(
            "/api/proxy/amap/direction/driving",
            params={
                "origin": self.ORIGIN,
                "destination": self.DEST,
                "strategy": 10,
                "waypoints": "116.40,39.91;116.41,39.92",
                "province": "豫",
                "number": "A12345",
            },
        )
        self.assertEqual(resp.status_code, 200, resp.text)
        last = [c for c in self.calls if c[0] == "/v3/direction/driving"][-1][1]
        self.assertEqual(last["waypoints"], "116.400000,39.910000;116.410000,39.920000")
        self.assertEqual(last["province"], "豫")
        self.assertEqual(last["number"], "A12345")


if __name__ == "__main__":
    unittest.main()
