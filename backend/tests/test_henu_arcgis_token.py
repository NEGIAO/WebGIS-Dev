"""henu_arcgis_token L2 运行时地图 Token 池注册与下发测试。"""

import asyncio
from unittest.mock import patch

from starlette.requests import Request

from api import api_keys_management as mod


def _make_request() -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/runtime-config/map-tokens",
        "headers": [],
        "query_string": b"",
    }
    return Request(scope)


def test_henu_arcgis_token_registered_in_allowlist_and_runtime_keys() -> None:
    assert "henu_arcgis_token" in mod.ALLOWED_API_KEYS
    assert "henu_arcgis_token" in mod.FRONTEND_RUNTIME_KEYS


def test_runtime_map_tokens_includes_henu_arcgis_token() -> None:
    fake_map = {
        "tianditu_tk": "",
        "cesium_ion_token": "",
        "amap_key": "",
        "ovital_tdtkey": "",
        "henu_arcgis_token": "fake-henu-primary",
    }
    fake_pools = {
        "tianditu_tk": [],
        "cesium_ion_token": [],
        "amap_key": [],
        "ovital_tdtkey": [],
        "henu_arcgis_token": ["fake-henu-primary", "fake-henu-backup"],
    }

    with (
        patch.object(mod, "_get_api_keys_sync", return_value=fake_map),
        patch.object(
            mod,
            "_get_api_key_candidates_sync",
            side_effect=lambda name: fake_pools.get(name, []),
        ),
    ):
        payload = asyncio.run(mod.get_runtime_map_tokens(_make_request(), {}))

    data = payload["data"]
    assert payload["status"] == "success"
    assert data["henu_arcgis_token"] == "fake-henu-primary"
    assert data["token_pools"]["henu_arcgis_token"] == [
        "fake-henu-primary",
        "fake-henu-backup",
    ]
    assert data["is_set"]["henu_arcgis_token"] is True
