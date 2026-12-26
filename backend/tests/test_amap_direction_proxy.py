"""高德路径规划代理端点单测（V3.7.54）。

覆盖四条硬约束：

1. **坐标必须校验**：`origin` / `destination` 只接受 `lng,lat`，格式或范围非法直接 400，
   避免把畸形参数透传给上游（上游会返回含糊的 INVALID_PARAMS，排查成本高）。
2. **驾车固定 extensions=all**：否则拿不到分段 polyline 与 tmcs 路况，前端无法符号化。
3. **公交必填 city 由后端补齐**：缺省时用逆地理编码解析起点城市；跨城才补 `cityd`；
   解析失败必须报错，不允许猜城市。
4. **骑行走 v4**：端点路径与 v3 不同，状态映射沿用统一逻辑。

测试直接调用路由协程并 mock `_request_amap_json`，不依赖真实 key 与网络。
"""

import asyncio
import sys
import unittest
from pathlib import Path
from unittest import mock

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api import amap_direction, external_proxy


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

        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None):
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
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None):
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
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None):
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
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None):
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
        async def fake_request(_request, endpoint_path, endpoint_name, *, params=None):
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
        self.assertEqual(len(self.calls), 1)


if __name__ == "__main__":
    unittest.main()
