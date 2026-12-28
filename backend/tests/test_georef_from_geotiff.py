# -*- coding: utf-8 -*-
"""自有 GeoTIFF 提取 `.georef.json` 与导出内嵌坐标 PNG 的单元测试与路由回归。"""

from __future__ import annotations

import base64
import io
import math
import sys
import uuid
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.enums import ColorInterp
from rasterio.io import MemoryFile
from rasterio.transform import Affine

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef import router as router_module  # noqa: E402
from domains.tiles.georef.georef_engine import restore_geotiff  # noqa: E402
from domains.tiles.georef.geotiff_import import extract_from_geotiff  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata, parse_metadata  # noqa: E402


def _make_tiff(
    data: np.ndarray,
    *,
    crs: str | None = "EPSG:32649",
    transform: Affine | None = None,
    nodata: float | int | None = None,
    alpha_band: bool = False,
) -> bytes:
    """构造测试用内存 GeoTIFF（支持 H×W 或 H×W×C 数组）。"""
    if data.ndim == 2:
        bands = data[None, :, :]
    else:
        bands = np.transpose(data, (2, 0, 1))
    count, height, width = bands.shape
    profile = {
        "driver": "GTiff",
        "width": width,
        "height": height,
        "count": count,
        "dtype": str(bands.dtype),
    }
    if crs is not None:
        profile["crs"] = crs
    if transform is not None:
        profile["transform"] = transform
    if nodata is not None:
        profile["nodata"] = nodata
    with MemoryFile() as mem:
        with mem.open(**profile) as ds:
            ds.write(bands)
            if alpha_band and count == 4:
                ds.colorinterp = (ColorInterp.red, ColorInterp.green, ColorInterp.blue, ColorInterp.alpha)
        return mem.read()


def _build_client() -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    user = {"username": f"tif-imp-{uuid.uuid4().hex[:10]}", "role": "registered"}
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: user
    return TestClient(app)


def test_metadata_only_utm_roundtrip():
    """UTM 影像仅提取 .georef.json：零像素输出，且元数据可无损回注还原相同范围。"""
    arr = np.full((64, 80, 3), (80, 150, 90), dtype=np.uint8)
    tf = Affine(0.5, 0.0, 500000.0, 0.0, -0.5, 3850000.0)
    tif = _make_tiff(arr, crs="EPSG:32649", transform=tf)

    res = extract_from_geotiff(tif, filename="aerial_utm.tif", include_png=False, max_edge=1024)
    assert res["image_base64"] == ""
    assert res["metadata_filename"] == "aerial_utm.georef.json"
    assert res["info"]["native_w"] == 80
    assert res["info"]["native_h"] == 64
    assert res["info"]["out_w"] == 80
    assert res["info"]["out_h"] == 64
    assert res["info"]["north_up_warped"] is False

    meta = parse_metadata(res["metadata"])
    assert meta.extent() == pytest.approx((500000.0, 3849968.0, 500040.0, 3850000.0), abs=1e-6)

    # 模拟用户将本地 PNG 回注为 GeoTIFF
    png_buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(png_buf, format="PNG")
    restored = restore_geotiff(png_buf.getvalue(), meta)
    assert restored["width"] == 80 and restored["height"] == 64
    assert restored["extent_drift"] <= 1e-6


def test_uint16_rgba_nodata_exports_png_with_embedded_georef():
    """16 位带透明/NoData 影像转 PNG+JSON：保留透明通道、内嵌 tEXt 元数据且可无损往返。"""
    arr = np.full((48, 64, 4), 40000, dtype=np.uint16)
    arr[..., 0] = 60000
    arr[..., 1] = 20000
    arr[..., 2] = 10000
    arr[..., 3] = 65535
    # 左上角设为透明
    arr[0:12, 0:16, 3] = 0
    tf = Affine(1.0, 0.0, 450000.0, 0.0, -1.0, 3900000.0)
    tif = _make_tiff(arr, crs="EPSG:32649", transform=tf, alpha_band=True)

    res = extract_from_geotiff(tif, filename="drone16.tiff", include_png=True, max_edge=2048)
    assert res["info"]["has_alpha"] is True
    assert res["image_base64"]

    png_bytes = base64.b64decode(res["image_base64"])
    with Image.open(io.BytesIO(png_bytes)) as im:
        assert im.mode == "RGBA"
        assert im.size == (64, 48)
        assert im.getpixel((2, 2))[3] == 0
        assert im.getpixel((40, 30))[3] == 255
        embedded = im.info.get("georef")
        assert embedded
        parsed = parse_metadata(embedded)
        assert parsed.out_w == 64 and parsed.out_h == 48

    restored = restore_geotiff(png_bytes, parse_metadata(res["metadata"]))
    assert restored["alpha_preserved"] is True
    assert restored["band_count"] == 4


def test_cgcs2000_zone_prefixed_bounds_allowed_while_3857_overflow_rejected():
    """CGCS2000 3° 带号东偏（42,500,000）放行，EPSG:3857 超界仍拒绝。"""
    cgcs_meta = GeorefMetadata(
        crs="EPSG:4528",
        x0=42_500_000.0,
        y0=3_850_000.0,
        width_m=500.0,
        height_m=400.0,
        out_w=100,
        out_h=80,
    )
    cgcs_meta.validate_bounds()

    # 3857 越界仍严格拒绝
    merc_bad = GeorefMetadata(
        crs="EPSG:3857",
        x0=50_000_000.0,
        y0=3_850_000.0,
        width_m=500.0,
        height_m=400.0,
        out_w=100,
        out_h=80,
    )
    with pytest.raises(ValueError, match="Web Mercator"):
        merc_bad.validate_bounds()

    # 端到端通过 extract_from_geotiff 验证
    arr = np.full((32, 32, 3), 120, dtype=np.uint8)
    tif = _make_tiff(arr, crs="EPSG:4528", transform=Affine(1.0, 0.0, 42_500_000.0, 0.0, -1.0, 3_850_000.0))
    res = extract_from_geotiff(tif, filename="cgcs42.tif", include_png=False)
    assert res["metadata"]["x0"] == pytest.approx(42_500_000.0)


def test_rotated_geotiff_rejects_json_only_and_warps_north_up_with_png():
    """含旋转仿射参数的 GeoTIFF：纯 JSON 模式拒绝，PNG 模式自动校正为正北并透明填边。"""
    arr = np.full((48, 48, 3), (220, 120, 40), dtype=np.uint8)
    angle = math.radians(20.0)
    cos_a, sin_a = math.cos(angle), math.sin(angle)
    tf = Affine(cos_a, -sin_a, 500000.0, -sin_a, -cos_a, 3850000.0)
    tif = _make_tiff(arr, crs="EPSG:32649", transform=tf)

    with pytest.raises(ValueError, match="正北"):
        extract_from_geotiff(tif, filename="rotated.tif", include_png=False)

    res = extract_from_geotiff(tif, filename="rotated.tif", include_png=True, max_edge=1024)
    assert res["info"]["north_up_warped"] is True
    assert res["info"]["has_alpha"] is True
    png_bytes = base64.b64decode(res["image_base64"])
    with Image.open(io.BytesIO(png_bytes)) as im:
        assert im.mode == "RGBA"
        # 旋转后正北外接矩形角点应为透明
        assert im.getpixel((0, 0))[3] == 0
    meta = parse_metadata(res["metadata"])
    assert meta.width_m > 48.0 and meta.height_m > 48.0


def test_from_geotiff_endpoint_contracts_and_errors():
    """HTTP /api/georef/from-geotiff：非 TIFF/无坐标/损坏均返回 400，合法 TIFF 返回 200。"""
    arr = np.full((32, 40, 3), (40, 120, 200), dtype=np.uint8)
    valid_tif = _make_tiff(arr, crs="EPSG:3857", transform=Affine(1.0, 0.0, 12679000.0, 0.0, -1.0, 4136000.0))
    ungeoref_tif = _make_tiff(arr, crs=None, transform=None)

    with _build_client() as client:
        r_png = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("fake.tif", b"\x89PNG\r\n\x1a\n" + b"0" * 32, "image/tiff")},
            data={"include_png": "false"},
        )
        assert r_png.status_code == 400

        r_empty = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("empty.tif", b"", "image/tiff")},
            data={"include_png": "false"},
        )
        assert r_empty.status_code == 400

        r_ungeo = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("nogeo.tif", ungeoref_tif, "image/tiff")},
            data={"include_png": "false"},
        )
        assert r_ungeo.status_code == 400

        r_corrupt = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("bad.tif", b"II*\x00" + b"\xff" * 64, "image/tiff")},
            data={"include_png": "true"},
        )
        assert r_corrupt.status_code == 400

        r_ok = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("aerial.tif", valid_tif, "image/tiff")},
            data={"include_png": "true", "max_edge": "1024"},
        )
        assert r_ok.status_code == 200, r_ok.text
        body = r_ok.json()
        assert body["status"] == "success"
        assert body["image_filename"] == "aerial.png"
        assert body["metadata_filename"] == "aerial.georef.json"
        assert body["image_base64"]
        assert body["info"]["out_w"] == 40
        assert body["info"]["out_h"] == 32

        # 无效 max_edge 返回 400
        r_bad_edge = client.post(
            "/api/georef/from-geotiff",
            files={"image": ("aerial.tif", valid_tif, "image/tiff")},
            data={"include_png": "true", "max_edge": "999"},
        )
        assert r_bad_edge.status_code == 400
