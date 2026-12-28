# -*- coding: utf-8 -*-
"""影像矢量化引擎与 HTTP 路由回归测试。

覆盖：
1. GeoTIFF 直入（EPSG:3857 与 EPSG:4326，无需 sidecar）；
2. PNG + .georef.json sidecar 与 PNG 内嵌 tEXt 一步直出 GeoJSON；
3. 高德浅色系防吞没回归（#dce9ef 校园底 / #eff1ec 建筑 / #fcf9f2 外背景）：
   - 6-bit 量化 + 贪心合并阈值 <= 11.0 保留全部 3 个独立主色；
   - 未勾选色作为 background_colors (class_id=0) 竞争原型 + 默认 color_tolerance=22.0 仅提取建筑；
4. Alpha 透明通道前景提取及不透明图 400 拒绝；
5. 多色合并（多个相近色归入同一语义类别）；
6. 内环空洞保留/移除开关（keep_holes True/False）；
7. RFC 7946 环序（外环 CCW、内环 CW）与测地线 area_m2/perimeter_m 核对；
8. HTTP 契约、预检免限频、400/413/VRT 注入拒绝、500 不泄露内部细节、CORS 响应头暴露。
"""

from __future__ import annotations

import importlib
import io
import json
import sys
import uuid
from pathlib import Path
from urllib.parse import unquote

import numpy as np
import pytest
import rasterio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin
from pyproj import Geod, Transformer
from rasterio.io import MemoryFile
from rasterio.transform import Affine
from shapely.geometry import LinearRing, MultiPolygon, Polygon, shape
from starlette.middleware.cors import CORSMiddleware

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata, metadata_to_json  # noqa: E402
from domains.tiles.georef.vectorize_engine import (  # noqa: E402
    DEFAULT_COLOR_TOLERANCE,
    VectorizeClassGroup,
    VectorizeConfig,
    inspect_raster_for_vectorize,
    parse_hex_rgb,
    vectorize_raster,
)
from domains.tiles.georef.vectorize_geometry import (  # noqa: E402
    DEFAULT_SIMPLIFY_PX,
    _smooth_polygon_rings,
    filter_thin_ribbons,
    is_linear_class,
)

router_module = importlib.import_module("domains.tiles.georef.router")  # noqa: E402

# 郑州某校园附近 Web Mercator 坐标（约 128m × 128m，每像元 1m）
BASE_TRANSFORM = Affine(1.0, 0.0, 12679000.0, 0.0, -1.0, 4137000.0)
META_128 = GeorefMetadata(
    version=1,
    crs="EPSG:3857",
    crs_wkt="",
    x0=12679000.0,
    y0=4137000.0,
    width_m=128.0,
    height_m=128.0,
    out_w=128,
    out_h=128,
    bbox_4326=[113.897, 34.800, 113.898, 34.801],
)


def _make_geotiff(
    array: np.ndarray,
    crs: str = "EPSG:3857",
    transform: Affine = BASE_TRANSFORM,
    alpha: bool = False,
) -> bytes:
    """array 形状 (H, W, C)。"""
    h, w, c = array.shape
    profile = {
        "driver": "GTiff",
        "width": w,
        "height": h,
        "count": c,
        "dtype": "uint8",
        "crs": crs,
        "transform": transform,
        "photometric": "RGB",
    }
    if alpha and c == 4:
        profile["alpha"] = "yes"
    with MemoryFile() as mem:
        with mem.open(**profile) as dst:
            dst.write(np.transpose(array, (2, 0, 1)))
        return mem.read()


def _make_png(array: np.ndarray, mode: str = "RGB", embedded_meta: GeorefMetadata | None = None) -> bytes:
    buf = io.BytesIO()
    img = Image.fromarray(array, mode)
    png_info = PngImagePlugin.PngInfo()
    if embedded_meta is not None:
        png_info.add_text("georef", metadata_to_json(embedded_meta))
    img.save(buf, format="PNG", pnginfo=png_info if embedded_meta is not None else None)
    return buf.getvalue()


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": f"vec-test-{uuid.uuid4().hex[:10]}",
        "role": "registered",
    }
    return TestClient(app)


def test_amap_light_palette_preserves_building_and_competes_with_background():
    """回归用户实测调优：#dce9ef 校园底 / #eff1ec 建筑 / #fcf9f2 外背景不互相吞没。"""
    assert DEFAULT_COLOR_TOLERANCE == 22.0
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    img[:, :] = parse_hex_rgb("#fcf9f2")          # 外背景
    img[10:90, 10:90] = parse_hex_rgb("#dce9ef")  # 校园底色
    img[30:65, 30:70] = parse_hex_rgb("#eff1ec")  # 浅色建筑
    tif_bytes = _make_geotiff(img)

    info = inspect_raster_for_vectorize(tif_bytes, max_colors=8)
    assert info["has_georef"] is True
    assert info["georef_source"] == "geotiff"
    assert info["has_alpha"] is False
    assert info["suggested_mode"] == "color_classes"
    assert len(info["palette"]) == 3

    detected_rgbs = [tuple(item["rgb"]) for item in info["palette"]]
    for expected_hex in ("#fcf9f2", "#dce9ef", "#eff1ec"):
        er, eg, eb = parse_hex_rgb(expected_hex)
        min_dist = min(((r - er) ** 2 + (g - eg) ** 2 + (b - eb) ** 2) ** 0.5 for r, g, b in detected_rgbs)
        assert min_dist <= 4.0, f"主色 {expected_hex} 丢失或被合并：{info['palette']}"

    # 仅勾选建筑色，外背景与校园底作为 background_colors (class_id=0) 竞争原型，默认容差 22.0
    cfg = VectorizeConfig(
        mode="color_classes",
        classes=[VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#eff1ec"])],
        background_colors=["#fcf9f2", "#dce9ef"],
        morph_clean=False,
        min_area_m2=10.0,
        simplify_px=0.0,
    )
    raw_geojson, stats = vectorize_raster(tif_bytes, cfg)
    fc = json.loads(raw_geojson)
    assert stats["feature_count"] == 1
    feat = fc["features"][0]
    assert feat["properties"]["class"] == "building"
    assert feat["properties"]["class_cn"] == "建筑"
    # 建筑像素面积为 35 × 40 = 1400 px（绝不能吞入 6400 px 校园底色或 10000 px 全图）
    assert feat["properties"]["pixel_area"] == 1400


def test_geotiff_4326_direct_input_and_geodesic_properties():
    img = np.full((64, 64, 3), (240, 240, 240), dtype=np.uint8)
    img[16:48, 16:48] = (200, 60, 40)
    transform = Affine(0.0001, 0.0, 113.90, 0.0, -0.0001, 34.81)
    tif_bytes = _make_geotiff(img, crs="EPSG:4326", transform=transform)

    cfg = VectorizeConfig(
        mode="color_classes",
        classes=[VectorizeClassGroup(class_id="block", class_cn="区块", colors=["#c83c28"])],
        background_colors=["#f0f0f0"],
        morph_clean=False,
        simplify_px=0.0,
        min_area_m2=1.0,
    )
    raw_geojson, stats = vectorize_raster(tif_bytes, cfg)
    assert stats["feature_count"] == 1
    feat = json.loads(raw_geojson)["features"][0]
    geom = shape(feat["geometry"])
    assert LinearRing(geom.exterior.coords).is_ccw is True

    geod = Geod(ellps="WGS84")
    expected_area, expected_perim = geod.geometry_area_perimeter(geom)
    assert feat["properties"]["area_m2"] == pytest.approx(abs(expected_area), rel=0.01)
    assert feat["properties"]["perimeter_m"] == pytest.approx(abs(expected_perim), rel=0.01)
    assert feat["properties"]["pixel_area"] == 32 * 32


def test_png_sidecar_and_embedded_metadata_roundtrip():
    img = np.zeros((128, 128, 4), dtype=np.uint8)
    img[24:72, 20:84] = (30, 140, 210, 255)

    # 1. PNG + 显式 sidecar
    plain_png = _make_png(img, mode="RGBA")
    info_no_geo = inspect_raster_for_vectorize(plain_png)
    assert info_no_geo["has_georef"] is False
    assert info_no_geo["has_alpha"] is True
    assert info_no_geo["suggested_mode"] == "alpha"

    info_sidecar = inspect_raster_for_vectorize(plain_png, metadata=META_128)
    assert info_sidecar["has_georef"] is True
    assert info_sidecar["georef_source"] == "sidecar"

    cfg = VectorizeConfig(
        mode="alpha",
        alpha_threshold=128,
        alpha_class_id="water",
        alpha_class_cn="水体",
        morph_clean=False,
        simplify_px=0.0,
        min_area_m2=10.0,
    )
    raw_geojson, stats = vectorize_raster(plain_png, cfg, metadata=META_128)
    assert stats["feature_count"] == 1
    feat = json.loads(raw_geojson)["features"][0]
    assert feat["properties"]["class"] == "water"
    assert feat["properties"]["class_cn"] == "水体"
    assert feat["properties"]["source_color"] == "#1e8cd2"
    assert feat["properties"]["pixel_area"] == 48 * 64

    # 校验反投影坐标落在 META_128 范围之内
    geom = shape(feat["geometry"])
    inv = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    xs, ys = inv.transform(*zip(*geom.exterior.coords))
    assert min(xs) == pytest.approx(META_128.x0 + 20.0, abs=1e-4)
    assert max(xs) == pytest.approx(META_128.x0 + 84.0, abs=1e-4)
    assert max(ys) == pytest.approx(META_128.y0 - 24.0, abs=1e-4)
    assert min(ys) == pytest.approx(META_128.y0 - 72.0, abs=1e-4)

    # 2. PNG 内嵌 tEXt 无需 sidecar
    embedded_png = _make_png(img, mode="RGBA", embedded_meta=META_128)
    info_emb = inspect_raster_for_vectorize(embedded_png)
    assert info_emb["has_georef"] is True
    assert info_emb["georef_source"] == "embedded_png"
    raw_emb, stats_emb = vectorize_raster(embedded_png, cfg)
    assert stats_emb["feature_count"] == 1
    assert json.loads(raw_emb)["features"][0]["properties"]["pixel_area"] == 48 * 64


def test_multi_color_merge_and_holes_orientation():
    img = np.full((100, 100, 3), (255, 255, 255), dtype=np.uint8)
    # 两个相近红橙色块合并为同一语义类别「运动场」
    img[15:75, 15:45] = (210, 80, 60)
    img[15:75, 45:75] = (195, 105, 70)
    # 中间挖出 16×16 白色内环空洞
    img[37:53, 37:53] = (255, 255, 255)
    tif_bytes = _make_geotiff(img)

    base_kwargs = dict(
        mode="color_classes",
        classes=[
            VectorizeClassGroup(
                class_id="sports_field",
                class_cn="运动场",
                colors=["#d2503c", "#c36946"],
                display_color="#d2503c",
            )
        ],
        background_colors=["#ffffff"],
        morph_clean=False,
        simplify_px=0.0,
        min_area_m2=10.0,
    )

    raw_keep, stats_keep = vectorize_raster(tif_bytes, VectorizeConfig(**base_kwargs, keep_holes=True))
    assert stats_keep["feature_count"] == 1
    geom_keep = shape(json.loads(raw_keep)["features"][0]["geometry"])
    assert len(geom_keep.interiors) == 1
    # RFC 7946：外环逆时针，内环顺时针
    assert LinearRing(geom_keep.exterior.coords).is_ccw is True
    assert LinearRing(geom_keep.interiors[0].coords).is_ccw is False

    raw_fill, stats_fill = vectorize_raster(tif_bytes, VectorizeConfig(**base_kwargs, keep_holes=False))
    assert stats_fill["feature_count"] == 1
    geom_fill = shape(json.loads(raw_fill)["features"][0]["geometry"])
    assert len(geom_fill.interiors) == 0


def test_alpha_mode_rejects_opaque_and_min_area_filters_slivers():
    img = np.full((64, 64, 3), (255, 255, 255), dtype=np.uint8)
    img[5:8, 5:8] = (20, 120, 60)      # 9 px² 碎斑
    img[20:50, 20:50] = (20, 120, 60)  # 900 px² 主体
    tif_bytes = _make_geotiff(img)

    with pytest.raises(ValueError, match="透明通道"):
        vectorize_raster(tif_bytes, VectorizeConfig(mode="alpha"))

    cfg = VectorizeConfig(
        mode="color_classes",
        classes=[VectorizeClassGroup(class_id="green", class_cn="绿地", colors=["#14783c"])],
        background_colors=["#ffffff"],
        morph_clean=False,
        simplify_px=0.0,
        min_area_m2=50.0,
    )
    raw, stats = vectorize_raster(tif_bytes, cfg)
    assert stats["feature_count"] == 1
    assert stats["filtered_small_count"] == 1
    assert json.loads(raw)["features"][0]["properties"]["pixel_area"] == 900


def test_http_contract_security_and_cors(monkeypatch: pytest.MonkeyPatch):
    img = np.zeros((64, 64, 4), dtype=np.uint8)
    img[16:48, 16:48] = (40, 150, 80, 255)
    tif_bytes = _make_geotiff(img, alpha=True)

    with _make_client() as client:
        # 1. inspect 正常返回
        inspect_resp = client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("mask.tif", tif_bytes, "image/tiff")},
        )
        assert inspect_resp.status_code == 200, inspect_resp.text
        data = inspect_resp.json()
        assert data["status"] == "success"
        assert data["has_georef"] is True
        assert data["has_alpha"] is True

        # 2. vectorize 正常返回 RFC 7946 GeoJSON 与完整统计头
        cfg_json = json.dumps({
            "mode": "alpha",
            "alpha_class_id": "vegetation",
            "alpha_class_cn": "植被",
            "morph_clean": False,
            "min_area_m2": 10,
        })
        vec_resp = client.post(
            "/api/georef/vectorize",
            files={"image": ("mask.tif", tif_bytes, "image/tiff")},
            data={"config": cfg_json},
        )
        assert vec_resp.status_code == 200, vec_resp.text
        assert vec_resp.headers["content-type"].startswith("application/geo+json")
        assert "mask_vectorized.geojson" in vec_resp.headers["content-disposition"]
        assert vec_resp.headers["x-georef-feature-count"] == "1"
        assert vec_resp.headers["x-georef-vectorize-mode"] == "alpha"
        assert float(vec_resp.headers["x-georef-vectorize-total-area"]) > 0
        classes = json.loads(unquote(vec_resp.headers["x-georef-vectorize-classes"]))
        assert classes[0]["class"] == "vegetation"
        assert classes[0]["class_cn"] == "植被"

        # 3. 边界拒绝：空文件 / VRT 伪装 / 畸形 TIFF / 非法配置 JSON
        assert client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("empty.tif", b"", "image/tiff")},
        ).status_code == 400
        vrt_resp = client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("evil.vrt", b"<VRTDataset rasterXSize='1' rasterYSize='1'></VRTDataset>", "application/octet-stream")},
        )
        assert vrt_resp.status_code == 400
        bad_tif = client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("broken.tif", b"II*\x00\xff\xff\xff\xff" + b"\x00" * 16, "image/tiff")},
        )
        assert bad_tif.status_code == 400
        assert "/vsimem" not in bad_tif.text
        assert client.post(
            "/api/georef/vectorize",
            files={"image": ("mask.tif", tif_bytes, "image/tiff")},
            data={"config": "{not-json"},
        ).status_code == 400

    # 4. 超限 413
    monkeypatch.setattr(router_module, "MAX_VECTORIZE_BYTES", 32)
    with _make_client() as client:
        too_big = client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("mask.tif", tif_bytes, "image/tiff")},
        )
    assert too_big.status_code == 413
    monkeypatch.undo()

    # 5. 500 内部异常不泄露敏感信息
    secret = "/secret/internal/vectorize-boom"

    def _boom(*_args, **_kwargs):
        raise RuntimeError(secret)

    monkeypatch.setattr(router_module, "vectorize_raster", _boom)
    with _make_client() as client:
        err_resp = client.post(
            "/api/georef/vectorize",
            files={"image": ("mask.tif", tif_bytes, "image/tiff")},
            data={"config": cfg_json},
        )
    assert err_resp.status_code == 500
    assert secret not in err_resp.text
    assert "矢量化失败" in err_resp.text

    # 6. CORS 显式暴露新增业务头
    import app as app_module

    cors_entries = [
        entry for entry in app_module.app.user_middleware
        if issubclass(entry.cls, CORSMiddleware)
    ]
    assert cors_entries
    exposed = {
        str(name).lower()
        for entry in cors_entries
        for name in entry.kwargs.get("expose_headers", [])
    }
    assert {
        "x-georef-vectorize-mode",
        "x-georef-vectorize-total-area",
        "x-georef-vectorize-classes",
    } <= exposed


def _geom_to_3857(geojson_geom: dict):
    inv = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
    geom = shape(geojson_geom)
    from shapely import transform as shapely_transform

    def _fn(coords: np.ndarray) -> np.ndarray:
        x, y = inv.transform(coords[:, 0], coords[:, 1])
        return np.column_stack((x, y))

    return shapely_transform(geom, _fn, include_z=False)


def _count_dense_90_steps(geom_3857) -> int:
    pts = np.asarray(geom_3857.exterior.coords[:-1], dtype=np.float64)
    if len(pts) < 3:
        return 0
    u = np.roll(pts, 1, axis=0) - pts
    v = np.roll(pts, -1, axis=0) - pts
    lu = np.linalg.norm(u, axis=1)
    lv = np.linalg.norm(v, axis=1)
    cos_a = np.clip(np.sum(u * v, axis=1) / np.maximum(lu * lv, 1e-12), -1.0, 1.0)
    angles = np.degrees(np.arccos(cos_a))
    return int(np.sum((np.abs(angles - 90.0) < 8.0) & ((lu <= 3.5) | (lv <= 3.5))))


def test_antialiased_halo_ribbons_eliminated_and_no_overlap():
    """合成带 1–2 px 错分类抗锯齿过渡圈与游离细丝带的场景，默认管线零鬼影、无重叠。"""
    yy, xx = np.mgrid[0:180, 0:180]
    img = np.full((180, 180, 3), parse_hex_rgb("#fcf9f2"), dtype=np.uint8)
    green_rgb = parse_hex_rgb("#5ca458")
    bldg_rgb = parse_hex_rgb("#d8a07a")

    park = ((xx - 52) ** 2 + (yy - 52) ** 2) <= 32 ** 2
    park_halo_2px = (((xx - 52) ** 2 + (yy - 52) ** 2) <= 34 ** 2) & (~park)
    bldg = (yy >= 105) & (yy < 145) & (xx >= 95) & (xx < 135)
    bldg_halo_1px = (yy >= 104) & (yy < 146) & (xx >= 94) & (xx < 136) & (~bldg)

    img[park] = green_rgb
    img[park_halo_2px] = bldg_rgb
    img[bldg] = bldg_rgb
    img[bldg_halo_1px] = green_rgb
    img[20:22, 110:160] = bldg_rgb  # 游离 2×50 px 细丝带

    tif_bytes = _make_geotiff(img)
    classes = [
        VectorizeClassGroup(class_id="green", class_cn="绿地", colors=["#5ca458"]),
        VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#d8a07a"]),
    ]

    # 对照：关闭去噪与平滑会产生包边鬼影与细丝带
    raw_geojson, raw_stats = vectorize_raster(
        tif_bytes,
        VectorizeConfig(
            mode="color_classes",
            classes=classes,
            background_colors=["#fcf9f2"],
            morph_clean=False,
            smooth_contour=False,
            simplify_px=0.0,
            min_area_m2=10.0,
        ),
    )
    assert raw_stats["feature_count"] >= 4
    assert len(json.loads(raw_geojson)["features"]) >= 4

    # 默认开启去噪、平滑与 simplify_px=1.1
    assert DEFAULT_SIMPLIFY_PX == 1.1
    clean_cfg = VectorizeConfig(
        mode="color_classes",
        classes=classes,
        background_colors=["#fcf9f2"],
        min_area_m2=10.0,
    )
    assert clean_cfg.morph_clean is True
    assert clean_cfg.smooth_contour is True
    assert clean_cfg.simplify_px == 1.1

    clean_geojson, clean_stats = vectorize_raster(tif_bytes, clean_cfg)
    feats = json.loads(clean_geojson)["features"]
    assert clean_stats["feature_count"] == 2
    assert {f["properties"]["class"] for f in feats} == {"green", "building"}

    geoms_3857 = []
    for feat in feats:
        g4326 = shape(feat["geometry"])
        assert g4326.is_valid
        assert LinearRing(g4326.exterior.coords).is_ccw is True
        geoms_3857.append(_geom_to_3857(feat["geometry"]))
    assert geoms_3857[0].intersection(geoms_3857[1]).area == pytest.approx(0.0, abs=1e-4)


def test_ribbon_filter_and_linear_road_exemption():
    """细长条带与中空包边环被剔除；显式道路/线状类豁免开运算与条带过滤。"""
    assert is_linear_class("road", "") is True
    assert is_linear_class("campus_road", "") is True
    assert is_linear_class("class_1", "校园道路") is True
    assert is_linear_class("building", "建筑") is False
    assert is_linear_class("broad_park", "公园绿地") is False
    assert is_linear_class("outline_area", "边界区域") is False

    strip = Polygon([(0, 0), (80, 0), (80, 2), (0, 2), (0, 0)])
    ring = Polygon(
        [(0, 0), (40, 0), (40, 40), (0, 40), (0, 0)],
        [[(2, 2), (2, 38), (38, 38), (38, 2), (2, 2)]],
    )
    block = Polygon([(100, 100), (120, 100), (120, 120), (100, 120), (100, 100)])

    kept, dropped = filter_thin_ribbons(MultiPolygon([strip, ring, block]))
    assert dropped == 2
    assert kept is not None
    assert kept.geom_type == "Polygon"
    assert kept.area == pytest.approx(400.0)

    # 3×70 px 细长条带：道路类保留，普通建筑类剔除
    img = np.full((100, 100, 3), parse_hex_rgb("#fcf9f2"), dtype=np.uint8)
    img[40:43, 15:85] = parse_hex_rgb("#708090")
    tif_bytes = _make_geotiff(img)

    _, road_stats = vectorize_raster(
        tif_bytes,
        VectorizeConfig(
            mode="color_classes",
            classes=[VectorizeClassGroup(class_id="road", class_cn="道路", colors=["#708090"])],
            background_colors=["#fcf9f2"],
            morph_clean=True,
            min_area_m2=10.0,
        ),
    )
    assert road_stats["feature_count"] == 1
    assert road_stats["filtered_ribbon_count"] == 0

    _, bldg_stats = vectorize_raster(
        tif_bytes,
        VectorizeConfig(
            mode="color_classes",
            classes=[VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#708090"])],
            background_colors=["#fcf9f2"],
            morph_clean=True,
            min_area_m2=10.0,
        ),
    )
    assert bldg_stats["feature_count"] == 0


def test_diagonal_45_and_circle_contour_smoothing_accuracy():
    """45° 斜边与圆形平滑后顶点精简、零 90° 台阶锯齿、面积误差 < 3%；正交建筑锁定 4 顶点。"""
    yy, xx = np.mgrid[0:140, 0:140]
    cases = [
        ("tri45", (yy >= 20) & (yy < 90) & (xx >= 20) & (xx - 20 <= yy - 20), 8),
        ("circle", ((xx - 70) ** 2 + (yy - 70) ** 2) <= 32 ** 2, 28),
        ("rect", (yy >= 30) & (yy < 65) & (xx >= 30) & (xx < 70), 4),
    ]
    fg_rgb = parse_hex_rgb("#2f855a")
    bg_rgb = parse_hex_rgb("#fcf9f2")

    for name, mask, max_vertices in cases:
        img = np.full((140, 140, 3), bg_rgb, dtype=np.uint8)
        img[mask] = fg_rgb
        tif_bytes = _make_geotiff(img)
        true_px_area = float(mask.sum())

        raw_fc = json.loads(
            vectorize_raster(
                tif_bytes,
                VectorizeConfig(
                    mode="color_classes",
                    classes=[VectorizeClassGroup(class_id="land", class_cn="地块", colors=["#2f855a"])],
                    background_colors=["#fcf9f2"],
                    morph_clean=False,
                    smooth_contour=False,
                    simplify_px=0.0,
                    min_area_m2=10.0,
                ),
            )[0]
        )
        raw_geom = _geom_to_3857(raw_fc["features"][0]["geometry"])
        raw_v = len(raw_geom.exterior.coords) - 1

        sm_fc = json.loads(
            vectorize_raster(
                tif_bytes,
                VectorizeConfig(
                    mode="color_classes",
                    classes=[VectorizeClassGroup(class_id="land", class_cn="地块", colors=["#2f855a"])],
                    background_colors=["#fcf9f2"],
                    morph_clean=True,
                    smooth_contour=True,
                    simplify_px=1.1,
                    min_area_m2=10.0,
                ),
            )[0]
        )
        assert len(sm_fc["features"]) == 1
        sm_geom = _geom_to_3857(sm_fc["features"][0]["geometry"])
        sm_v = len(sm_geom.exterior.coords) - 1
        area_err = abs(sm_geom.area - true_px_area) / true_px_area

        assert sm_geom.is_valid
        assert sm_v <= max_vertices, f"{name}: 顶点数 {sm_v} 超过 {max_vertices}"
        assert _count_dense_90_steps(sm_geom) == 0, f"{name}: 仍存在 90° 短边台阶锯齿"
        if name == "rect":
            assert sm_v == 4
            assert area_err < 0.005, f"rect 面积误差过高：{area_err:.4%}"
        else:
            assert raw_v > sm_v * 4, f"{name}: 顶点未大幅精简 raw={raw_v} sm={sm_v}"
            assert _count_dense_90_steps(raw_geom) > 50
            assert area_err < 0.03, f"{name} 面积误差过高：{area_err:.4%}"


def test_mutually_exclusive_priority_prevents_double_lines():
    """相邻大主类与小类间夹 1 px 过渡色像素时，过渡带清除且输出几何互不重叠。"""
    img = np.full((120, 140, 3), parse_hex_rgb("#fcf9f2"), dtype=np.uint8)
    img[15:95, 15:95] = parse_hex_rgb("#489c5e")   # 大面积绿地 (80×80)
    img[35:65, 95:96] = parse_hex_rgb("#8899aa")   # 1 px 过渡杂色边
    img[35:65, 96:126] = parse_hex_rgb("#d48c70")  # 小面积建筑 (30×30)
    tif_bytes = _make_geotiff(img)

    raw_geojson, stats = vectorize_raster(
        tif_bytes,
        VectorizeConfig(
            mode="color_classes",
            classes=[
                VectorizeClassGroup(class_id="green", class_cn="绿地", colors=["#489c5e"]),
                VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#d48c70"]),
                VectorizeClassGroup(class_id="edge", class_cn="过渡", colors=["#8899aa"]),
            ],
            background_colors=["#fcf9f2"],
            min_area_m2=10.0,
        ),
    )
    feats = json.loads(raw_geojson)["features"]
    assert stats["feature_count"] == 2
    assert {f["properties"]["class"] for f in feats} == {"green", "building"}

    g0 = _geom_to_3857(feats[0]["geometry"])
    g1 = _geom_to_3857(feats[1]["geometry"])
    assert g0.intersection(g1).area == pytest.approx(0.0, abs=1e-4)


def test_palette_filters_antialiased_transition_halos():
    """8 邻域平坦度门禁剔除 2 px 抗锯齿混合过渡色，并对高频纹理图自动回退全像元采样。"""
    yy, xx = np.mgrid[0:100, 0:100]
    img = np.full((100, 100, 3), parse_hex_rgb("#dce9ef"), dtype=np.uint8)
    circle = ((xx - 50) ** 2 + (yy - 50) ** 2) <= 25 ** 2
    halo = (((xx - 50) ** 2 + (yy - 50) ** 2) <= 27 ** 2) & (~circle)
    img[circle] = parse_hex_rgb("#cfe8a7")
    img[halo] = parse_hex_rgb("#d5e8cb")  # 混合抗锯齿过渡色

    info = inspect_raster_for_vectorize(_make_geotiff(img), max_colors=8)
    palette_hexes = {item["hex"] for item in info["palette"]}
    assert palette_hexes == {"#dce9ef", "#cfe8a7"}

    # 高频随机噪声影像（平坦像元远低于 15%）自动回退全像元采样且正常返回非空色板
    rng = np.random.default_rng(42)
    noisy = rng.integers(0, 256, size=(64, 64, 3), dtype=np.uint8)
    noisy_info = inspect_raster_for_vectorize(_make_geotiff(noisy), max_colors=8)
    assert len(noisy_info["palette"]) >= 2


def test_small_noise_pinholes_filtered_while_real_courtyards_kept():
    """keep_holes+morph_clean 下滤除小于 min_area_m2 的噪点孔洞，保留真实天井并生成顺序 id。"""
    img = np.full((120, 120, 3), parse_hex_rgb("#fcf9f2"), dtype=np.uint8)
    img[20:100, 20:100] = parse_hex_rgb("#d8a07a")  # 80×80 主体建筑
    img[32:35, 32:35] = parse_hex_rgb("#fcf9f2")    # 3×3 噪点小洞（9 px²）
    img[55:73, 55:73] = parse_hex_rgb("#fcf9f2")    # 18×18 真实天井（324 px²）

    raw_geojson, stats = vectorize_raster(
        _make_geotiff(img),
        VectorizeConfig(
            mode="color_classes",
            classes=[VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#d8a07a"])],
            background_colors=["#fcf9f2"],
            morph_clean=True,
            keep_holes=True,
            min_area_m2=25.0,
        ),
    )
    feats = json.loads(raw_geojson)["features"]
    assert stats["feature_count"] == 1
    feat = feats[0]
    assert feat["properties"]["id"] == "building_001"
    geom = shape(feat["geometry"])
    assert len(geom.interiors) == 1
    assert LinearRing(geom.interiors[0].coords).is_ccw is False


def test_uint16_rgba_float32_nodata_paletted_and_complex_geotiffs():
    """回归：uint16 全不透明 RGBA、float32+nodata、1 波段调色板及复数 GeoTIFF 拒绝。"""
    # 1. uint16 RGBA（全不透明 alpha=65535）不得被误判为全透明
    u16 = np.zeros((4, 64, 64), dtype=np.uint16)
    u16[0:3, :, :] = 60000
    u16[0, 16:48, 16:48] = 10000
    u16[1, 16:48, 16:48] = 45000
    u16[2, 16:48, 16:48] = 20000
    u16[3, :, :] = 65535
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", width=64, height=64, count=4, dtype="uint16",
            crs="EPSG:3857", transform=BASE_TRANSFORM, photometric="RGB", alpha="yes",
        ) as dst:
            dst.write(u16)
        u16_bytes = mem.read()
    u16_info = inspect_raster_for_vectorize(u16_bytes, max_colors=6)
    assert u16_info["has_alpha"] is False
    assert u16_info["suggested_mode"] == "color_classes"
    assert len(u16_info["palette"]) == 2
    fg_hex = min(u16_info["palette"], key=lambda item: item["ratio"])["hex"]
    bg_hex = max(u16_info["palette"], key=lambda item: item["ratio"])["hex"]
    _, u16_stats = vectorize_raster(
        u16_bytes,
        VectorizeConfig(
            mode="color_classes",
            classes=[VectorizeClassGroup(class_id="patch", class_cn="区块", colors=[fg_hex])],
            background_colors=[bg_hex], morph_clean=False, simplify_px=0.0, min_area_m2=10.0,
        ),
    )
    assert u16_stats["feature_count"] == 1

    # 2. float32 + nodata=-9999.0：nodata 不得压扁有效色域
    f32 = np.full((3, 64, 64), -9999.0, dtype=np.float32)
    f32[:, 8:56, 8:56] = np.array([0.9, 0.9, 0.9], dtype=np.float32)[:, None, None]
    f32[:, 20:44, 20:44] = np.array([0.1, 0.5, 0.2], dtype=np.float32)[:, None, None]
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", width=64, height=64, count=3, dtype="float32",
            crs="EPSG:3857", transform=BASE_TRANSFORM, nodata=-9999.0,
        ) as dst:
            dst.write(f32)
        f32_bytes = mem.read()
    f32_info = inspect_raster_for_vectorize(f32_bytes, max_colors=6)
    assert f32_info["has_alpha"] is True
    assert len(f32_info["palette"]) == 2
    p0, p1 = f32_info["palette"][0]["rgb"], f32_info["palette"][1]["rgb"]
    assert sum((a - b) ** 2 for a, b in zip(p0, p1)) ** 0.5 > 100.0

    # 3. 1 波段调色板 GeoTIFF 按 colormap 展开真实 RGB
    pal = np.zeros((1, 64, 64), dtype=np.uint8)
    pal[0, 16:48, 16:48] = 1
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", width=64, height=64, count=1, dtype="uint8",
            crs="EPSG:3857", transform=BASE_TRANSFORM,
        ) as dst:
            dst.write(pal)
            dst.write_colormap(1, {0: (252, 249, 242, 255), 1: (72, 156, 94, 255)})
        pal_bytes = mem.read()
    pal_info = inspect_raster_for_vectorize(pal_bytes, max_colors=6)
    assert {item["hex"] for item in pal_info["palette"]} == {"#fcf9f2", "#489c5e"}

    # 4. 复数波段 GeoTIFF 返回 400 拒绝
    c64 = np.ones((1, 16, 16), dtype=np.complex64)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", width=16, height=16, count=1, dtype="complex64",
            crs="EPSG:3857", transform=BASE_TRANSFORM,
        ) as dst:
            dst.write(c64)
        c64_bytes = mem.read()
    with _make_client() as client:
        resp = client.post(
            "/api/georef/vectorize/inspect",
            files={"image": ("complex.tif", c64_bytes, "image/tiff")},
        )
    assert resp.status_code == 400
    assert "复数" in resp.json()["detail"]


def test_rotated_geotiff_bbox_and_geometry_edge_fixes(monkeypatch: pytest.MonkeyPatch):
    """回归：45° 旋转 GeoTIFF bbox 非退化、英文 class_cn 线状豁免、紧凑小方保留与内环回退。"""
    img = np.full((64, 64, 3), (240, 240, 240), dtype=np.uint8)
    rot_transform = Affine.translation(12679000.0, 4137000.0) * Affine.rotation(45.0) * Affine.scale(1.0, -1.0)
    info = inspect_raster_for_vectorize(_make_geotiff(img, transform=rot_transform))
    min_lon, min_lat, max_lon, max_lat = info["bbox_4326"]
    assert max_lon > min_lon + 1e-4
    assert max_lat > min_lat + 1e-4

    # 英文 class_cn 道路词识别
    assert is_linear_class("class_2", "Road") is True
    assert is_linear_class("class_3", "Main Street") is True
    assert is_linear_class("class_4", "Building") is False

    # filter_thin_ribbons 保留紧凑 7×7 方块，仍剔除细丝带与中空包边环
    strip = Polygon([(0, 0), (80, 0), (80, 2), (0, 2), (0, 0)])
    ring = Polygon([(0, 0), (40, 0), (40, 40), (0, 40), (0, 0)], [[(2, 2), (2, 38), (38, 38), (38, 2), (2, 2)]])
    compact_7x7 = Polygon([(50, 50), (57, 50), (57, 57), (50, 57), (50, 50)])
    kept, dropped = filter_thin_ribbons(MultiPolygon([strip, ring, compact_7x7]))
    assert dropped == 2
    assert kept is not None and kept.geom_type == "Polygon" and kept.area == pytest.approx(49.0)

    # _smooth_polygon_rings 内环平滑退化时回退保留原内环
    courtyard = Polygon([(0, 0), (40, 0), (40, 40), (0, 40), (0, 0)], [[(10, 10), (10, 25), (25, 25), (25, 10), (10, 10)]])
    orig_smooth = importlib.import_module("domains.tiles.georef.vectorize_geometry").smooth_ring_taubin
    calls = {"n": 0}

    def _degenerate_hole(coords, *args, **kwargs):
        calls["n"] += 1
        return orig_smooth(coords, *args, **kwargs) if calls["n"] == 1 else np.empty((0, 2), dtype=np.float64)

    monkeypatch.setattr("domains.tiles.georef.vectorize_geometry.smooth_ring_taubin", _degenerate_hole)
    rebuilt, _ = _smooth_polygon_rings(courtyard)
    assert rebuilt is not None and len(rebuilt.interiors) == 1


def test_oversized_classes_header_bounded_and_inspect_rate_limit():
    """回归：超长中文类表头 <= 3072 字节；/vectorize/inspect 独立限频触发 429 且不耗主桶。"""
    img = np.full((128, 128, 3), (250, 250, 250), dtype=np.uint8)
    classes_cfg = []
    for idx in range(16):
        r, c = divmod(idx, 4)
        color = (20 + idx * 14, 230 - idx * 12, 40 + (idx % 4) * 50)
        img[r * 32 + 4:r * 32 + 28, c * 32 + 4:c * 32 + 28] = color
        classes_cfg.append({
            "class_id": f"超级长地类编号_{idx:02d}_" + "甲" * 40,
            "class_cn": f"超高密度建筑群分类名称_{idx:02d}_" + "乙" * 40,
            "colors": [f"#{color[0]:02x}{color[1]:02x}{color[2]:02x}"],
        })
    tif_bytes = _make_geotiff(img)
    cfg_json = json.dumps({
        "mode": "color_classes", "classes": classes_cfg, "background_colors": ["#fafafa"],
        "color_tolerance": 8.0, "morph_clean": False, "simplify_px": 0.0, "min_area_m2": 10.0,
    })

    app = FastAPI()
    app.include_router(router_module.router)
    fixed_user = {"username": f"vec-hdr-{uuid.uuid4().hex[:10]}", "role": "registered"}
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: fixed_user

    with TestClient(app) as client:
        vec_resp = client.post(
            "/api/georef/vectorize",
            files={"image": ("many.tif", tif_bytes, "image/tiff")},
            data={"config": cfg_json},
        )
        assert vec_resp.status_code == 200, vec_resp.text
        hdr = vec_resp.headers["x-georef-vectorize-classes"]
        assert len(hdr.encode("ascii")) <= 3072
        parsed = json.loads(unquote(hdr))
        assert isinstance(parsed, list) and len(parsed) >= 1
        assert all(len(item["class"]) <= 32 and len(item["class_cn"]) <= 32 for item in parsed)

        # /vectorize/inspect 独立限频桶：超出上限后返回 429，且主桶仍可正常 /vectorize
        tiny_tif = _make_geotiff(np.full((16, 16, 3), (40, 120, 60), dtype=np.uint8))
        inspect_limit = max(router_module.RATE_LIMIT_MAX * 2, 24)
        for _ in range(inspect_limit):
            ok = client.post("/api/georef/vectorize/inspect", files={"image": ("t.tif", tiny_tif, "image/tiff")})
            assert ok.status_code == 200
        blocked = client.post("/api/georef/vectorize/inspect", files={"image": ("t.tif", tiny_tif, "image/tiff")})
        assert blocked.status_code == 429
        assert "retry-after" in blocked.headers

        # 主桶未受预检耗尽影响
        still_ok = client.post(
            "/api/georef/vectorize",
            files={"image": ("many.tif", tif_bytes, "image/tiff")},
            data={"config": cfg_json},
        )
        assert still_ok.status_code == 200


def test_rgb_direct_land_cover_preserves_thin_road_and_writes_simplestyle():
    """指定 RGB 直提：6 类土地利用固定配色，跳过 5×5 开运算保留 2px 细路并写入 simplestyle。"""
    img = np.full((100, 100, 3), (34, 197, 94), dtype=np.uint8)   # 林地植被
    img[10:40, 10:40] = (250, 204, 21)                             # 耕地
    img[60:90, 10:45] = (37, 99, 235)                              # 水体
    img[15:35, 60:88] = (239, 68, 68)                              # 建设用地
    img[50:52, 5:95] = (168, 85, 247)                              # 仅 2px 宽细长道路
    img[70:92, 62:90] = (217, 119, 6)                              # 裸土
    tif = _make_geotiff(img)

    cfg = VectorizeConfig(
        mode="rgb_direct",
        classes=[
            VectorizeClassGroup(class_id="cropland", class_cn="耕地", colors=["#facc15"]),
            VectorizeClassGroup(class_id="forest", class_cn="林地植被", colors=["#22c55e"]),
            VectorizeClassGroup(class_id="water", class_cn="水体", colors=["#2563eb"]),
            VectorizeClassGroup(class_id="building", class_cn="建设用地", colors=["#ef4444"]),
            VectorizeClassGroup(class_id="road", class_cn="道路交通", colors=["#a855f7"]),
            VectorizeClassGroup(class_id="bare_soil", class_cn="裸土", colors=["#d97706"]),
        ],
        color_tolerance=12.0,
        morph_clean=True,
        smooth_contour=False,
        simplify_px=0.0,
        min_area_m2=10.0,
    )
    raw, stats = vectorize_raster(tif, cfg)
    fc = json.loads(raw)
    classes = {f["properties"]["class"] for f in fc["features"]}
    assert classes == {"cropland", "forest", "water", "building", "road", "bare_soil"}
    assert stats["feature_count"] == 6
    for feat in fc["features"]:
        props = feat["properties"]
        assert feat["id"] == props["id"]
        assert props["fill"] == props["source_color"]
        assert props["stroke"].startswith("#")
        assert props["fill-opacity"] == 1.0
        assert props["stroke-width"] == 1.5


def test_parcel_instances_splits_closed_colored_parcels_without_overlap_or_merging():
    """纯色闭合地块实例提取：自然背景噪点 + 细黑轮廓邻接 + 无缝异色邻接 + 狭长弯曲地块。"""
    rng = np.random.default_rng(42)
    base = np.stack([
        rng.integers(58, 78, size=(120, 140), dtype=np.uint8),
        rng.integers(72, 92, size=(120, 140), dtype=np.uint8),
        rng.integers(55, 72, size=(120, 140), dtype=np.uint8),
    ], axis=-1)

    # 地块 1 与地块 2：被 2px 黑色轮廓分隔
    base[12:48, 12:48] = (34, 197, 94)      # 亮绿
    base[12:48, 50:86] = (249, 115, 22)     # 亮橙
    base[11:49, 11:87][0, :] = (0, 0, 0)
    base[11:49, 11:87][-1, :] = (0, 0, 0)
    base[11:49, 11] = (0, 0, 0)
    base[11:49, 48:50] = (0, 0, 0)
    base[11:49, 86] = (0, 0, 0)

    # 地块 3 与地块 4：直接无缝接触（无黑边），靠颜色梯度自然断开
    base[62:96, 14:46] = (6, 182, 212)      # 青色
    base[62:96, 46:78] = (168, 85, 247)     # 紫色

    # 地块 5：狭长弯曲 L 形梯田地块（不得被细长条带过滤删掉）
    base[16:96, 102:108] = (239, 68, 68)
    base[90:96, 102:130] = (239, 68, 68)

    tif = _make_geotiff(base)
    info = inspect_raster_for_vectorize(tif, max_colors=8)
    assert info["parcel_candidate_ratio"] > 0.15

    cfg = VectorizeConfig(
        mode="parcel_instances",
        parcel_class_id="cropland",
        parcel_class_cn="耕地地块",
        parcel_min_saturation=120,
        parcel_flat_tol=12,
        parcel_border_max_v=55,
        parcel_border_expand_px=1,
        smooth_contour=False,
        simplify_px=0.0,
        min_area_m2=10.0,
    )
    raw, stats = vectorize_raster(tif, cfg)
    fc = json.loads(raw)
    assert stats["feature_count"] == 5, f"期望 5 个独立地块，实际 {stats['feature_count']}"
    assert len(stats["classes"]) == 1
    assert stats["classes"][0]["count"] == 5

    colors = {f["properties"]["source_color"] for f in fc["features"]}
    assert len(colors) == 5, f"5 个地块应保有各自独立色值：{colors}"

    polys = [shape(f["geometry"]) for f in fc["features"]]
    for i, feat in enumerate(fc["features"]):
        props = feat["properties"]
        assert feat["id"] == props["id"]
        assert props["class"] == "cropland"
        assert props["fill"] == props["source_color"]
        assert props["fill-opacity"] == 0.78
        assert props["stroke"] == "#111827"
        assert props["parcel_id"] >= 1
        assert LinearRing(feat["geometry"]["coordinates"][0]).is_ccw
        for j in range(i + 1, len(polys)):
            assert polys[i].intersection(polys[j]).area <= 1e-12, f"地块 {i} 与 {j} 存在重叠"


def test_rgb_direct_seamless_partition_eliminates_gaps_and_overlaps():
    """无缝全图 6 类划分：含 2px 抗锯齿过渡色、孤立岛洞、平滑与抽稀后仍零缝隙零重叠。"""
    from shapely.ops import unary_union

    # 构造 100x100 全图 6 类 + 蓝水体嵌套在绿林环内的岛洞 + 边界 2px 混色过渡带
    img = np.full((100, 100, 3), (250, 204, 21), dtype=np.uint8)   # 耕地（黄）
    img[:50, :50] = (34, 197, 94)                                  # 林地（绿）
    img[15:35, 15:35] = (37, 99, 235)                              # 水体（蓝，嵌套在绿林内）
    img[:50, 50:] = (239, 68, 68)                                  # 建筑（红）
    img[50:56, :] = (168, 85, 247)                                 # 道路（紫）
    img[72:96, 65:95] = (217, 119, 6)                              # 裸土（橙）
    # 人为注入抗锯齿过渡色带（到所有 6 类欧氏距离均 > 32，模拟 AI 导出的 JPEG/抗锯齿边）
    img[49:51, :50] = (101, 141, 170)                              # 绿↔紫混色
    img[:50, 49:51] = (136, 132, 81)                               # 绿↔红混色
    img[15:35, 15] = (36, 148, 165)                                # 绿↔蓝混色
    img[72, 65:95] = (233, 161, 14)                                # 黄↔橙混色
    # 注入一个 1px 孤立杂点（seamless 下应由 sieve 并入邻接主类，不挖白洞）
    img[80, 20] = (239, 68, 68)

    tif = _make_geotiff(img)
    classes = [
        VectorizeClassGroup(class_id="cropland", class_cn="耕地", colors=["#facc15"]),
        VectorizeClassGroup(class_id="forest", class_cn="林地植被", colors=["#22c55e"]),
        VectorizeClassGroup(class_id="water", class_cn="水体", colors=["#2563eb"]),
        VectorizeClassGroup(class_id="building", class_cn="建设用地", colors=["#ef4444"]),
        VectorizeClassGroup(class_id="road", class_cn="道路交通", colors=["#a855f7"]),
        VectorizeClassGroup(class_id="bare_soil", class_cn="裸土", colors=["#d97706"]),
    ]

    # 对照组：seamless=False 会因过渡色带与独立平滑产生空隙
    non_seamless_cfg = VectorizeConfig(
        mode="rgb_direct",
        classes=classes,
        color_tolerance=24.0,
        morph_clean=False,
        smooth_contour=True,
        simplify_px=0.8,
        min_area_m2=10.0,
        seamless=False,
    )
    ns_raw, ns_stats = vectorize_raster(tif, non_seamless_cfg)
    assert ns_raw
    # 实验组：seamless=True（含平滑与抽稀）必须覆盖全图、零缝隙、零重叠
    seamless_cfg = VectorizeConfig(
        mode="rgb_direct",
        classes=classes,
        color_tolerance=24.0,
        morph_clean=False,
        smooth_contour=True,
        simplify_px=0.8,
        min_area_m2=10.0,
        seamless=True,
    )
    s_raw, s_stats = vectorize_raster(tif, seamless_cfg)
    fc = json.loads(s_raw)
    polys = [shape(f["geometry"]) for f in fc["features"]]
    assert len(polys) >= 6
    assert all(p.is_valid and not p.is_empty for p in polys)

    # 覆盖全部 6 类
    found_classes = {f["properties"]["class"] for f in fc["features"]}
    assert found_classes == {"cropland", "forest", "water", "building", "road", "bare_soil"}

    # 总面积显著大于有白缝的对照组，且无重叠（union 面积 == 各面面积之和）
    union_geom = unary_union(polys)
    sum_area = sum(p.area for p in polys)
    assert s_stats["total_area_m2"] > ns_stats["total_area_m2"]
    assert abs(union_geom.area - sum_area) <= union_geom.area * 1e-9

    # 用全图无过渡纯色基准获取精确地理外包矩形面积，断言 100% 无缝覆盖
    full_raw, full_stats = vectorize_raster(
        _make_geotiff(np.full((100, 100, 3), (250, 204, 21), dtype=np.uint8)),
        VectorizeConfig(mode="rgb_direct", classes=classes[:1], color_tolerance=12.0, smooth_contour=False, simplify_px=0.0, min_area_m2=0.0),
    )
    full_poly = shape(json.loads(full_raw)["features"][0]["geometry"])
    sym_diff = union_geom.symmetric_difference(full_poly)
    assert sym_diff.area <= full_poly.area * 1e-9
    assert s_stats["total_area_m2"] == pytest.approx(full_stats["total_area_m2"], rel=1e-4)
