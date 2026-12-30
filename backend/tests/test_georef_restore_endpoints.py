# -*- coding: utf-8 -*-
"""`/api/georef/restore`（含 `defer_download` 暂存）、`/staged/{raster_id}/download`、
`/restore-3d` 与 `raster_id` 复用矢量化端点的 HTTP 契约回归。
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

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from starlette.middleware.cors import CORSMiddleware

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402
from domains.tiles.georef.raster_cache import clear_staged_rasters  # noqa: E402

router_module = importlib.import_module("domains.tiles.georef.router")  # noqa: E402


META = GeorefMetadata(
    x0=-9215263.8773,
    y0=3238443.8633,
    width_m=256.0,
    height_m=192.0,
    out_w=64,
    out_h=48,
)


def _sidecar() -> tuple[str, bytes, str]:
    return (
        "meta.georef.json",
        META.model_dump_json().encode("utf-8"),
        "application/json",
    )


def _make_png() -> bytes:
    import numpy as np

    arr = np.zeros((48, 64, 3), dtype=np.uint8)
    arr[:, :] = (40, 60, 40)
    arr[10:38, 12:52] = (239, 68, 68)
    buf = io.BytesIO()
    Image.fromarray(arr, "RGB").save(buf, format="PNG")
    return buf.getvalue()


def _make_client(username: str | None = None) -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    user = username or f"georef-endpoint-test-{uuid.uuid4().hex[:10]}"
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": user,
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


def test_restore_staged_download_isolation_and_vectorize_reuse():
    clear_staged_rasters()
    owner_a = f"alice-{uuid.uuid4().hex[:6]}"
    owner_b = f"bob-{uuid.uuid4().hex[:6]}"
    png_bytes = _make_png()

    with _make_client(owner_a) as client_a:
        staged_res = client_a.post(
            "/api/georef/restore",
            params={"defer_download": "true"},
            files={
                "image": ("scene.png", png_bytes, "image/png"),
                "metadata": _sidecar(),
            },
        )
        assert staged_res.status_code == 200, staged_res.text
        staged = staged_res.json()
        assert staged["status"] == "success"
        raster_id = staged["raster_id"]
        assert len(raster_id) == 32
        assert staged["width"] == 64
        assert staged["height"] == 48
        assert staged["size_bytes"] > 0
        assert staged["expires_in_sec"] > 0

        # 本人可按需下载
        dl = client_a.get(f"/api/georef/staged/{raster_id}/download")
        assert dl.status_code == 200
        assert dl.headers["content-type"].startswith("image/tiff")
        assert len(dl.content) == staged["size_bytes"]

        # 复用 raster_id 免上传预检
        inspect_res = client_a.post(
            "/api/georef/vectorize/inspect",
            data={"raster_id": raster_id},
        )
        assert inspect_res.status_code == 200, inspect_res.text
        inspect_json = inspect_res.json()
        assert inspect_json["has_georef"] is True
        assert inspect_json["georef_source"] == "geotiff"

        # 复用 raster_id 免上传矢量化（指定 RGB 直提）
        cfg = json.dumps({
            "mode": "rgb_direct",
            "classes": [{"class_id": "building", "class_cn": "建设用地", "colors": ["#ef4444"]}],
            "color_tolerance": 20,
            "morph_clean": False,
            "smooth_contour": False,
            "simplify_px": 0.0,
            "min_area_m2": 1.0,
        })
        vec_res = client_a.post(
            "/api/georef/vectorize",
            data={"raster_id": raster_id, "config": cfg},
        )
        assert vec_res.status_code == 200, vec_res.text
        assert int(vec_res.headers["x-georef-feature-count"]) == 1
        fc = vec_res.json()
        feat = fc["features"][0]
        assert feat["id"] == feat["properties"]["id"]
        assert feat["properties"]["fill"] == "#ef4444"
        assert feat["properties"]["class"] == "building"

        # 既无 image 也无 raster_id 返回 400
        empty_inspect = client_a.post("/api/georef/vectorize/inspect")
        assert empty_inspect.status_code == 400

        # 非法 / 未知 raster_id 返回 404
        assert client_a.get("/api/georef/staged/not-a-valid-id/download").status_code == 404
        assert client_a.get(f"/api/georef/staged/{'0' * 32}/download").status_code == 404

    # 跨用户隔离：bob 不得访问 alice 的暂存 GeoTIFF
    with _make_client(owner_b) as client_b:
        assert client_b.get(f"/api/georef/staged/{raster_id}/download").status_code == 404
        assert client_b.post("/api/georef/vectorize/inspect", data={"raster_id": raster_id}).status_code == 404

    clear_staged_rasters()


def test_restore_vector_route_removed():
    with _make_client() as client:
        res = client.post("/api/georef/restore-vector")
    assert res.status_code in (404, 405)


def test_restore_3d_http_contract():
    files = {
        "model": ("building.glb", _glb(), "model/gltf-binary"),
        "metadata": _sidecar(),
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
        "x-georef-vectorize-mode",
        "x-georef-vectorize-total-area",
        "x-georef-vectorize-classes",
    } <= exposed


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
            files={"model": ("broken.glb", bad_glb, "model/gltf-binary"), "metadata": _sidecar()},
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


def test_all_georef_routes_allow_guest_without_consuming_quota():
    """全部 9 个 /api/georef/* 端点必须使用 require_api_access_or_guest_noconsume。"""
    from api.auth import require_api_access_or_guest, require_login

    georef_routes = [route for route in router_module.router.routes if hasattr(route, "dependant")]
    assert len(georef_routes) == 9
    for route in georef_routes:
        dep_calls = {dep.call for dep in route.dependant.dependencies}
        assert require_api_access_or_guest_noconsume in dep_calls, f"{route.path} 缺少免配额游客依赖"
        assert require_login not in dep_calls, f"{route.path} 不应再强制登录"
        assert require_api_access_or_guest not in dep_calls, f"{route.path} 不应扣减配额"


def test_guest_sessions_can_use_georef_and_stay_isolated_by_guest_uid():
    """游客会话（role=guest + guest_uid）可直接调用 estimate/restore/download 且互相隔离。"""
    clear_staged_rasters()

    def _make_guest_client(guest_uid: str) -> TestClient:
        app = FastAPI()
        app.include_router(router_module.router)
        app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
            "username": f"guest_{guest_uid}",
            "role": "guest",
            "guest_uid": guest_uid,
        }
        return TestClient(app)

    uid_a = f"g-{uuid.uuid4().hex[:8]}"
    uid_b = f"g-{uuid.uuid4().hex[:8]}"
    with _make_guest_client(uid_a) as guest_a, _make_guest_client(uid_b) as guest_b:
        est = guest_a.get(
            "/api/georef/estimate",
            params={"bbox": "114.30,34.81,114.31,34.82", "max_edge": 1024},
        )
        assert est.status_code == 200, est.text

        staged = guest_a.post(
            "/api/georef/restore",
            params={"defer_download": "true"},
            files={"image": ("guest.png", _make_png(), "image/png"), "metadata": _sidecar()},
        )
        assert staged.status_code == 200, staged.text
        raster_id = staged.json()["raster_id"]

        assert guest_a.get(f"/api/georef/staged/{raster_id}/download").status_code == 200
        assert guest_b.get(f"/api/georef/staged/{raster_id}/download").status_code == 404
