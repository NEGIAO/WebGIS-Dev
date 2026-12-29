# -*- coding: utf-8 -*-
"""本地 CRS / GeoTIFF 重投影路由的接口级测试。

重点（V3.7.43 评审 P0）：上传内容必须是真的 GeoTIFF——VRT / WMS 等能让 GDAL 读取服务器
本地文件或对外发请求的格式必须被 400 拒绝；损坏文件返回 400 而不是 500，且不回显内部路径。
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import require_api_access_or_guest
from api.crs import (
    declared_upload_over_limit,
    raster_upload_size_guard,
    router as crs_router,
)
from core.crs_service import MAX_CRS_QUERY_LENGTH


def _make_geotiff() -> bytes:
    data = np.arange(16 * 16, dtype=np.float32).reshape((16, 16))
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=16,
            width=16,
            count=1,
            dtype="float32",
            crs="EPSG:4547",
            transform=from_origin(500000, 3400000, 100, 100),
        ) as dst:
            dst.write(data, 1)
        return mem.read()


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(crs_router)
    app.dependency_overrides[require_api_access_or_guest] = lambda: {"role": "guest", "username": "guest_1"}
    return TestClient(app)


def test_reproject_route_requires_identity():
    route = next(r for r in crs_router.routes if getattr(r, "path", "") == "/api/geo/raster/reproject")
    dep_calls = [dep.call for dep in route.dependant.dependencies]
    assert require_api_access_or_guest in dep_calls


def test_anonymous_request_is_rejected():
    app = FastAPI()
    app.include_router(crs_router)
    resp = TestClient(app).post("/api/geo/raster/reproject", files={"file": ("a.tif", _make_geotiff())})
    assert resp.status_code == 401


def test_valid_geotiff_is_reprojected_with_meta_headers():
    resp = _make_client().post("/api/geo/raster/reproject", files={"file": ("a.tif", _make_geotiff())})
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("image/tiff")
    assert resp.content.startswith((b"II*\x00", b"MM\x00*"))
    assert "4547" in resp.headers.get("x-source-crs", "")
    assert resp.headers.get("x-target-crs") == "EPSG:4326"


def test_vrt_upload_is_rejected_before_gdal_sees_it():
    """VRT（VRTRawRasterBand 指向本地文件）必须 400，且响应体不包含该文件的任何内容。"""
    secret_path = Path(__file__).resolve().as_posix()
    vrt = f"""<VRTDataset rasterXSize="96" rasterYSize="1">
  <SRS>EPSG:4326</SRS>
  <GeoTransform>114, 0.001, 0, 35, 0, -0.001</GeoTransform>
  <VRTRawRasterBand subClass="VRTRawRasterBand" relativeToVRT="0">
    <SourceFilename>{secret_path}</SourceFilename>
    <ImageOffset>0</ImageOffset>
  </VRTRawRasterBand>
</VRTDataset>""".encode("utf-8")
    resp = _make_client().post(
        "/api/geo/raster/reproject",
        files={"file": ("evil.vrt", vrt, "image/tiff")},
    )
    assert resp.status_code == 400
    assert "仅支持 GeoTIFF" in resp.json()["detail"]
    # 没有任何字节来自被引用的本地文件
    assert b"def test_" not in resp.content
    assert resp.headers.get("content-type", "").startswith("application/json")


def test_wms_like_upload_is_rejected():
    wms = b"""<GDAL_WMS><Service name="TMS"><ServerUrl>http://127.0.0.1:9/tile/${x}/${y}.png</ServerUrl></Service></GDAL_WMS>"""
    resp = _make_client().post(
        "/api/geo/raster/reproject",
        files={"file": ("evil.xml", wms, "image/tiff")},
    )
    assert resp.status_code == 400


def test_tiff_magic_with_non_geotiff_body_returns_400_without_internal_paths():
    body = b"II*\x00" + b"<VRTDataset rasterXSize='4' rasterYSize='4'/>"
    resp = _make_client().post("/api/geo/raster/reproject", files={"file": ("fake.tif", body)})
    assert resp.status_code == 400
    assert "/vsimem" not in resp.json()["detail"]
    assert "not recognized" not in resp.json()["detail"]


def test_truncated_geotiff_is_a_client_error_not_500():
    raw = _make_geotiff()
    resp = _make_client().post(
        "/api/geo/raster/reproject",
        files={"file": ("cut.tif", raw[: len(raw) // 2])},
    )
    assert resp.status_code == 400


@pytest.mark.filterwarnings("ignore::rasterio.errors.NotGeoreferencedWarning")
def test_empty_and_ungeoreferenced_uploads_are_rejected():
    client = _make_client()
    assert client.post("/api/geo/raster/reproject", files={"file": ("empty.tif", b"")}).status_code == 400

    with MemoryFile() as mem:
        with mem.open(driver="GTiff", height=4, width=4, count=1, dtype="uint8", crs="EPSG:4326") as dst:
            dst.write(np.zeros((4, 4), dtype=np.uint8), 1)
        ungeoreferenced = mem.read()
    resp = client.post("/api/geo/raster/reproject", files={"file": ("nogeo.tif", ungeoreferenced)})
    assert resp.status_code == 400
    assert "地理参考" in resp.json()["detail"]


def test_oversized_upload_is_rejected_as_413(monkeypatch):
    import api.crs as crs_module

    monkeypatch.setattr(crs_module, "MAX_RASTER_UPLOAD_BYTES", 1024)
    resp = _make_client().post("/api/geo/raster/reproject", files={"file": ("big.tif", _make_geotiff())})
    assert resp.status_code == 413


def test_declared_content_length_over_limit_is_rejected_before_reading(monkeypatch):
    """声明体积超限：中间件直接 413，不进入 multipart 解析、不读请求体。"""
    import api.crs as crs_module

    monkeypatch.setattr(crs_module, "MAX_RASTER_UPLOAD_BYTES", 1024)
    app = FastAPI()
    app.include_router(crs_router)
    app.dependency_overrides[require_api_access_or_guest] = lambda: {"role": "guest"}
    app.middleware("http")(raster_upload_size_guard)
    client = TestClient(app)

    resp = client.post(
        "/api/geo/raster/reproject",
        content=b"not-a-multipart-body",
        headers={"Content-Length": str(10 * 1024 * 1024)},
    )
    assert resp.status_code == 413
    assert resp.json() == {"detail": "GeoTIFF 文件超过 100 MB 上限"}

    # 判定函数本身与其它路径不受中间件影响
    assert declared_upload_over_limit("1024") is False
    assert declared_upload_over_limit("") is False
    assert declared_upload_over_limit("abc") is False
    assert declared_upload_over_limit("²") is False
    assert client.get("/api/geo/crs/resolve").status_code == 405

    # 纯 ASGI RasterUploadSizeGuardMiddleware：chunked 无 Content-Length 超限同样前置 413
    import asyncio
    from api.crs import RasterUploadSizeGuardMiddleware

    asgi_app = FastAPI()
    asgi_app.include_router(crs_router)
    asgi_app.dependency_overrides[require_api_access_or_guest] = lambda: {"role": "guest"}
    asgi_app.add_middleware(RasterUploadSizeGuardMiddleware)

    async def _send_chunked():
        sent = False
        messages = []

        async def receive():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": b"a" * (5 * 1024 * 1024), "more_body": False}
            return {"type": "http.disconnect"}

        async def send(msg):
            messages.append(msg)

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/geo/raster/reproject",
            "raw_path": b"/api/geo/raster/reproject",
            "query_string": b"",
            "headers": [(b"content-type", b"multipart/form-data; boundary=abc")],
            "client": ("127.0.0.1", 1234),
            "server": ("testserver", 80),
        }
        await asgi_app(scope, receive, send)
        return messages

    msgs = asyncio.run(_send_chunked())
    assert msgs[0]["status"] == 413


def test_oversized_source_crs_and_bad_target_are_client_errors():
    client = _make_client()
    raw = _make_geotiff()
    too_long = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("a.tif", raw)},
        data={"source_crs": "EPSG:" + "1" * (MAX_CRS_QUERY_LENGTH + 10)},
    )
    assert too_long.status_code == 400
    bad_target = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("a.tif", raw)},
        data={"target_crs": "EPSG:2154"},
    )
    assert bad_target.status_code == 400


def test_response_header_text_is_truncated():
    from pyproj import CRS

    long_name = "N" * 2000
    long_wkt = CRS.from_epsg(4326).to_wkt().replace('"WGS 84"', f'"{long_name}"', 1)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", height=8, width=8, count=1, dtype="uint8",
            crs=long_wkt, transform=from_origin(10, 40, 0.01, 0.01),
        ) as dst:
            dst.write(np.zeros((8, 8), dtype=np.uint8), 1)
        raw = mem.read()
    resp = _make_client().post("/api/geo/raster/reproject", files={"file": ("a.tif", raw)})
    assert resp.status_code == 200
    # percent-encoding 会膨胀，但原文截断到 200 字符后远小于原长
    assert len(resp.headers.get("x-source-crs-name", "")) < 1500


def test_concurrent_warp_semaphore_is_bounded():
    import api.crs as crs_module

    assert crs_module.MAX_CONCURRENT_RASTER_WARPS == 2
    assert crs_module._raster_warp_semaphore._value == 2


def test_reproject_builds_overviews_and_tiles_for_large_output():
    import rasterio

    data = np.random.randint(0, 255, size=(640, 640), dtype=np.uint8)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=640,
            width=640,
            count=1,
            dtype="uint8",
            crs="EPSG:4547",
            transform=from_origin(500000, 3400000, 10, 10),
        ) as dst:
            dst.write(data, 1)
        raw = mem.read()

    resp = _make_client().post(
        "/api/geo/raster/reproject",
        files={"file": ("large.tif", raw)},
        data={"target_crs": "EPSG:3857"},
    )
    assert resp.status_code == 200
    with MemoryFile(resp.content) as out_mem:
        with out_mem.open(driver="GTiff") as src:
            assert src.crs.to_string() == "EPSG:3857"
            assert bool(src.profile.get("tiled")) is True
            assert len(src.overviews(1)) > 0


def test_reproject_clamps_max_pixels_parameter():
    from core.crs_service import MAX_RASTER_OUTPUT_PIXELS

    data = np.zeros((640, 640), dtype=np.uint8)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=640,
            width=640,
            count=1,
            dtype="uint8",
            crs="EPSG:4547",
            transform=from_origin(500000, 3400000, 10, 10),
        ) as dst:
            dst.write(data, 1)
        raw = mem.read()

    client = _make_client()
    capped = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("cap.tif", raw)},
        data={"target_crs": "EPSG:3857", "max_pixels": "65536"},
    )
    assert capped.status_code == 200
    with MemoryFile(capped.content) as out_mem:
        with out_mem.open(driver="GTiff") as src:
            assert src.width * src.height <= 65_536

    oversized = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("huge.tif", raw)},
        data={"target_crs": "EPSG:3857", "max_pixels": "999999999"},
    )
    assert oversized.status_code == 200
    with MemoryFile(oversized.content) as out_mem:
        with out_mem.open(driver="GTiff") as src:
            assert src.width * src.height <= MAX_RASTER_OUTPUT_PIXELS


def test_reproject_skips_overviews_when_disabled():
    data = np.random.randint(0, 255, size=(640, 640), dtype=np.uint8)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=640,
            width=640,
            count=1,
            dtype="uint8",
            crs="EPSG:4547",
            transform=from_origin(500000, 3400000, 10, 10),
        ) as dst:
            dst.write(data, 1)
        raw = mem.read()

    client = _make_client()
    with_ov = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("with_ov.tif", raw)},
        data={"target_crs": "EPSG:4326", "include_overviews": "true"},
    )
    without_ov = client.post(
        "/api/geo/raster/reproject",
        files={"file": ("no_ov.tif", raw)},
        data={"target_crs": "EPSG:4326", "include_overviews": "false"},
    )
    assert with_ov.status_code == 200
    assert without_ov.status_code == 200
    with MemoryFile(without_ov.content) as out_mem:
        with out_mem.open(driver="GTiff") as src:
            assert src.overviews(1) == []
    assert len(without_ov.content) < len(with_ov.content)


def test_reproject_returns_503_when_semaphore_busy(monkeypatch):
    import asyncio
    import api.crs as crs_module

    monkeypatch.setattr(crs_module, "RASTER_WARP_QUEUE_TIMEOUT_SECONDS", 0.05)

    async def _acquire_twice():
        await crs_module._raster_warp_semaphore.acquire()
        await crs_module._raster_warp_semaphore.acquire()

    asyncio.run(_acquire_twice())
    try:
        resp = _make_client().post(
            "/api/geo/raster/reproject",
            files={"file": ("busy.tif", _make_geotiff())},
            data={"target_crs": "EPSG:3857"},
        )
        assert resp.status_code == 503
        assert "繁忙" in resp.json()["detail"]
    finally:
        crs_module._raster_warp_semaphore.release()
        crs_module._raster_warp_semaphore.release()
