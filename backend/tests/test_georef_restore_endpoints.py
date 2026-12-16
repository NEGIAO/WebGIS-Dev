# -*- coding: utf-8 -*-
"""`/api/georef/restore-vector` 与 `/restore-3d` 的 HTTP 契约回归（V3.7.38 审查修复）。

引擎单测只覆盖坐标数学；本文件固定前端实际依赖的传输契约：
登录/限频、强制 sidecar、400/413 错误、Content-Disposition、统计响应头与 CORS 暴露。
"""

from __future__ import annotations

import importlib
import io
import json
import struct
import sys
import uuid
import zipfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware.cors import CORSMiddleware

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_login  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402

router_module = importlib.import_module("domains.tiles.georef.router")  # noqa: E402


META = GeorefMetadata(
    x0=-9215263.8773,
    y0=3238443.8633,
    width_m=256.0,
    height_m=192.0,
    out_w=1024,
    out_h=768,
)


def _sidecar() -> tuple[tuple[str, bytes, str], ...]:
    return (
        ("meta.georef.json", META.model_dump_json().encode("utf-8"), "application/json"),
    )


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    app.dependency_overrides[require_login] = lambda: {
        "username": f"georef-endpoint-test-{uuid.uuid4().hex[:10]}",
        "role": "registered",
    }
    return TestClient(app)


def _glb() -> bytes:
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"min": [-1.0, 0.0, -1.0], "max": [1.0, 2.0, 1.0]}],
    }
    body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    body += b" " * ((4 - len(body) % 4) % 4)
    return (
        struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
        + struct.pack("<II", len(body), 0x4E4F534A)
        + body
    )


def test_restore_vector_http_contract():
    geojson = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": {"type": "Polygon", "coordinates": [[
                [0, 0], [1024, 0], [1024, 768], [0, 768], [0, 0],
            ]]},
            "properties": {"name": "A"},
        }],
    }
    files = {
        "geojson": ("local.geojson", json.dumps(geojson).encode("utf-8"), "application/geo+json"),
        "metadata": _sidecar()[0],
    }
    with _make_client() as client:
        response = client.post("/api/georef/restore-vector", files=files)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/geo+json")
    assert "attachment;" in response.headers["content-disposition"]
    assert "local_restored.geojson" in response.headers["content-disposition"]
    assert response.headers["x-georef-feature-count"] == "1"
    assert "x-georef-repaired-features" not in response.headers
    assert "x-georef-out-of-bounds" not in response.headers
    payload = response.json()
    assert payload["type"] == "FeatureCollection"
    assert payload["features"][0]["properties"] == {"name": "A"}


def test_restore_vector_requires_metadata_and_rejects_empty(monkeypatch):
    empty = ("local.geojson", b"", "application/geo+json")
    with _make_client() as client:
        # FastAPI 在端点前拦截缺失的 multipart 字段
        missing = client.post("/api/georef/restore-vector", files={"geojson": empty})
        no_data = client.post(
            "/api/georef/restore-vector",
            files={"geojson": empty, "metadata": _sidecar()[0]},
        )
    assert missing.status_code == 422
    assert no_data.status_code == 400
    assert "为空" in no_data.json()["detail"]

    # 缩小运行时上限，避免为 413 分支分配 16MB 测试载荷
    monkeypatch.setattr(router_module, "MAX_GEOJSON_BYTES", 16)
    payload = b'{"type":"Point","coordinates":[0,0]}'
    with _make_client() as client:
        oversize = client.post(
            "/api/georef/restore-vector",
            files={
                "geojson": ("local.geojson", payload, "application/geo+json"),
                "metadata": _sidecar()[0],
            },
        )
    assert oversize.status_code == 413
    assert "16MB" in oversize.json()["detail"]


def test_restore_3d_http_contract():
    files = {
        "model": ("building.glb", _glb(), "model/gltf-binary"),
        "metadata": _sidecar()[0],
    }
    with _make_client() as client:
        response = client.post(
            "/api/georef/restore-3d",
            files=files,
            params={"scale_mode": "canvas_fit", "altitude_m": 12.5, "heading_deg": 30},
        )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/zip")
    assert "building_3dtiles.zip" in response.headers["content-disposition"]
    assert response.headers["x-georef-3d-scale-mode"] == "canvas_fit"
    assert "x" in response.headers["x-georef-3d-ground-size"]
    assert float(response.headers["x-georef-3d-auto-scale"]) > 0
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert sorted(archive.namelist()) == ["model.glb", "tileset.json"]
        assert archive.read("model.glb") == _glb()


def test_cors_exposes_new_georef_headers():
    """跨源时浏览器只放行安全列表头；未登记则前端摘要区永远读到 null。"""
    import app as app_module

    cors_entries = [
        entry for entry in app_module.app.user_middleware
        if issubclass(entry.cls, CORSMiddleware)
    ]
    assert cors_entries, "app.py 未注册 CORS 中间件"
    exposed = {
        str(name).lower()
        for entry in cors_entries
        for name in entry.kwargs.get("expose_headers", [])
    }
    assert {
        "x-georef-feature-count",
        "x-georef-repaired-features",
        "x-georef-out-of-bounds",
        "x-georef-3d-scale-mode",
        "x-georef-3d-ground-size",
        "x-georef-3d-auto-scale",
    } <= exposed


@pytest.mark.parametrize("bad_mode", ["normalized_2", "canvas_fit"])
def test_restore_vector_rejects_invalid_coord_space(bad_mode):
    files = {
        "geojson": ("local.geojson", b'{"type":"Point","coordinates":[0,0]}', "application/geo+json"),
        "metadata": _sidecar()[0],
    }
    with _make_client() as client:
        response = client.post(
            "/api/georef/restore-vector", files=files, params={"coord_space": bad_mode}
        )
    assert response.status_code == 400


def test_restore_3d_returns_400_for_malformed_glb_and_invalid_crs():
    """畸形 GLB / 无效 sidecar CRS 属输入错误：必须 400，不得 500 或回显 pyproj 内部细节。"""
    def glb_with(gltf: dict) -> bytes:
        body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        body += b" " * ((4 - len(body) % 4) % 4)
        return (
            struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
            + struct.pack("<II", len(body), 0x4E4F534A)
            + body
        )

    bad_glb = glb_with({
        "asset": {"version": "2.0"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": ["bad"],
        "accessors": [{"min": [0, 0, 0], "max": [1, 1, 1]}],
    })
    bad_crs_meta = META.model_copy(update={"crs": "EPSG:999999"}).model_dump_json().encode("utf-8")
    with _make_client() as client:
        malformed = client.post(
            "/api/georef/restore-3d",
            files={"model": ("broken.glb", bad_glb, "model/gltf-binary"), "metadata": _sidecar()[0]},
        )
        invalid_crs = client.post(
            "/api/georef/restore-3d",
            files={
                "model": ("building.glb", _glb(), "model/gltf-binary"),
                "metadata": ("meta.georef.json", bad_crs_meta, "application/json"),
            },
        )
    assert malformed.status_code == 400
    assert invalid_crs.status_code == 400
    assert "CRS" in invalid_crs.json()["detail"]
    assert "proj_create" not in invalid_crs.json()["detail"]
