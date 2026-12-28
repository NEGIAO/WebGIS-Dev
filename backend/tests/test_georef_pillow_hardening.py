# -*- coding: utf-8 -*-
"""Pillow 解码入口加固与畸形图片拒绝回归测试（Dependabot #188 / CVE-2026-137940）。

本测试仅使用良性最小样本与畸形头部，不构造真实漏洞利用载荷。
验证：
1. Image.MAX_IMAGE_PIXELS 已与 georef_engine.MAX_IMAGE_EDGE（8192）显式对齐；
2. /api/georef/restore 拒绝 TIFF、畸形 TIFF 与损坏 PNG/JPEG/WebP，返回 400 且不泄露内部细节；
3. 绕过路由魔数校验直调引擎与元数据解析时，formats 白名单仍拒绝 TIFF；
4. 超限尺寸头（12000×12000 良性最小 PNG 头）在解码前返回 400；
5. _probe_zoom_valid 拒绝 TIFF 与超过 4096px 的 PNG（不触发 getextrema），同时保留 GIF 瓦片兼容；
6. /api/geo/raster/reproject 拒绝畸形 TIFF IFD，返回 400 且不泄露 /vsimem。
"""

from __future__ import annotations

import asyncio
import importlib
import io
import struct
import sys
import uuid
import zlib
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest, require_api_access_or_guest_noconsume  # noqa: E402
from api.crs import router as crs_router  # noqa: E402
from domains.tiles.georef import georef_engine  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402

georef_router = importlib.import_module("domains.tiles.georef.router")  # noqa: E402

META = GeorefMetadata(
    x0=0.0,
    y0=100.0,
    width_m=100.0,
    height_m=100.0,
    out_w=64,
    out_h=64,
    bbox_4326=[0.0, 0.0, 0.001, 0.001],
)


def _sidecar_field() -> tuple[str, bytes, str]:
    return ("meta.georef.json", META.model_dump_json().encode("utf-8"), "application/json")


def _make_georef_client() -> TestClient:
    app = FastAPI()
    app.include_router(georef_router.router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": f"pillow-hardening-{uuid.uuid4().hex[:12]}",
        "role": "registered",
    }
    return TestClient(app)


def _make_crs_client() -> TestClient:
    app = FastAPI()
    app.include_router(crs_router)
    app.dependency_overrides[require_api_access_or_guest] = lambda: {
        "username": f"crs-hardening-{uuid.uuid4().hex[:12]}",
        "role": "guest",
    }
    return TestClient(app)


def _minimal_tiff_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (10, 20, 30)).save(buf, format="TIFF")
    return buf.getvalue()


def _minimal_gif_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (40, 80, 120)).save(buf, format="GIF")
    return buf.getvalue()


def _png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def _header_only_png(width: int, height: int) -> bytes:
    """构造仅声明尺寸的良性最小 PNG 头（无实际大图膨胀载荷）。"""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(b"\x00\x00\x00\x00"))
        + _png_chunk(b"IEND", b"")
    )


def test_pillow_max_image_pixels_matches_georef_edge_limit():
    expected = georef_engine.MAX_IMAGE_EDGE * georef_engine.MAX_IMAGE_EDGE
    assert georef_engine.MAX_IMAGE_EDGE == 8192
    assert georef_engine.MAX_IMAGE_PIXELS == expected == 67_108_864
    assert Image.MAX_IMAGE_PIXELS == expected


@pytest.mark.parametrize("with_sidecar", [False, True])
@pytest.mark.parametrize(
    "filename,payload,mime",
    [
        ("valid.tif", _minimal_tiff_bytes(), "image/tiff"),
        ("valid.tif", _minimal_tiff_bytes(), "application/octet-stream"),
        ("disguised.png", _minimal_tiff_bytes(), "image/png"),
        ("malformed.tif", b"II*\x00\xff\xff\xff\xff" + b"\x00" * 16, "image/tiff"),
        ("corrupt.png", b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\x0dIHDRcorrupt", "image/png"),
        ("corrupt.jpg", b"\xff\xd8\xff\xe0not-a-valid-jpeg", "image/jpeg"),
        ("corrupt.webp", b"RIFF\x10\x00\x00\x00WEBPbroken", "image/webp"),
    ],
)
def test_restore_endpoint_rejects_tiff_and_corrupt_images_with_400(
    with_sidecar: bool,
    filename: str,
    payload: bytes,
    mime: str,
):
    files = {"image": (filename, payload, mime)}
    if with_sidecar:
        files["metadata"] = _sidecar_field()
    with _make_georef_client() as client:
        resp = client.post("/api/georef/restore", files=files)
    assert resp.status_code == 400, f"{filename} ({mime}, sidecar={with_sidecar}): {resp.status_code} {resp.text}"
    detail = str(resp.json().get("detail", ""))
    assert "Traceback" not in detail
    assert "backend/" not in detail
    assert "backend\\" not in detail


def test_restore_engine_and_metadata_reject_tiff_directly():
    tiff_bytes = _minimal_tiff_bytes()
    with pytest.raises(ValueError, match="无法解析"):
        georef_engine.restore_geotiff(tiff_bytes, META)
    with pytest.raises(ValueError, match="读取失败"):
        georef_router._read_embedded_metadata(tiff_bytes)


@pytest.mark.parametrize("with_sidecar", [False, True])
def test_decompression_bomb_header_returns_400_without_decoding(with_sidecar: bool):
    bomb_header = _header_only_png(12000, 12000)
    files = {"image": ("oversized.png", bomb_header, "image/png")}
    if with_sidecar:
        files["metadata"] = _sidecar_field()
    with _make_georef_client() as client:
        resp = client.post("/api/georef/restore", files=files)
    assert resp.status_code == 400, resp.text
    assert "8192px" in str(resp.json().get("detail", ""))


def test_warning_band_header_without_sidecar_returns_400_edge_limit():
    """9000×9000 落入 Pillow 1×–2× MAX_IMAGE_PIXELS 告警区间，必须立即按 8192px 拒绝。"""
    warning_band_header = _header_only_png(9000, 9000)
    files = {"image": ("warning_band.png", warning_band_header, "image/png")}
    with _make_georef_client() as client:
        resp = client.post("/api/georef/restore", files=files)
    assert resp.status_code == 400, resp.text
    detail = str(resp.json().get("detail", ""))
    assert "8192px" in detail
    assert "未找到坐标元数据" not in detail


def test_probe_zoom_valid_rejects_tiff_and_oversized_png_but_allows_gif(
    monkeypatch: pytest.MonkeyPatch,
):
    bbox = (113.900, 34.800, 113.905, 34.805)
    tiff_bytes = _minimal_tiff_bytes()
    oversized_png = _header_only_png(5000, 5000)
    gif_bytes = _minimal_gif_bytes()

    async def _run_probe(tile_bytes: bytes) -> bool:
        async def fake_fetch(client, url, semaphore, retries, timeout, stats=None, _b=tile_bytes):
            return _b

        monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)
        return await georef_engine._probe_zoom_valid(
            None,
            "https://tiles.example.com/{z}/{x}/{y}.png",
            bbox,
            zoom=18,
            semaphore=asyncio.Semaphore(2),
        )

    assert asyncio.run(_run_probe(tiff_bytes)) is False

    called: list[str] = []

    def fail_getextrema(self):
        called.append("getextrema")
        raise AssertionError("超过 MAX_PROBE_TILE_EDGE 的图片不得进入像素解码")

    def fail_load(self):
        called.append("load")
        raise AssertionError("超过 MAX_PROBE_TILE_EDGE 的图片不得进入像素解码")

    monkeypatch.setattr(Image.Image, "getextrema", fail_getextrema)
    monkeypatch.setattr(Image.Image, "load", fail_load)
    assert asyncio.run(_run_probe(oversized_png)) is False
    assert not called, f"超过 MAX_PROBE_TILE_EDGE 的图片触发了像素解码：{called}"
    monkeypatch.undo()

    assert asyncio.run(_run_probe(gif_bytes)) is True


def test_reproject_endpoint_rejects_malformed_tiff_ifd_with_400():
    malformed_tiff = b"II*\x00\x08\x00\x00\x00\xff\xff" + b"\x00" * 32
    with _make_crs_client() as client:
        resp = client.post(
            "/api/geo/raster/reproject",
            files={"file": ("malformed.tif", malformed_tiff, "image/tiff")},
        )
    assert resp.status_code == 400, resp.text
    assert "/vsimem" not in str(resp.json().get("detail", ""))
