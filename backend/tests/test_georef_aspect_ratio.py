# -*- coding: utf-8 -*-
"""后端导出 PNG 精确像素比例回归测试（杜绝 clip 整像元吸附造成的 768×767 等 1px 误差）。"""

from __future__ import annotations

import io
from pathlib import Path
import sys
import uuid

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest
import rasterio
from rasterio.transform import Affine
from rasterio.warp import transform_bounds

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.download.tile_engine import INITIAL_RESOLUTION  # noqa: E402
from domains.tiles.georef import georef_engine, pipeline_router, router as router_mod  # noqa: E402
from domains.tiles.georef.metadata import (  # noqa: E402
    STANDARD_ASPECT_RATIOS,
    compute_export_dimensions,
    parse_aspect_ratio_spec,
)


def _mercator_bbox_to_4326(left: float, bottom: float, right: float, top: float) -> tuple[float, float, float, float]:
    return transform_bounds("EPSG:3857", "EPSG:4326", left, bottom, right, top, densify_pts=21)


def _write_mosaic_tif(path: Path, left: float, top: float, width: int, height: int, res: float) -> None:
    data = np.zeros((3, height, width), dtype=np.uint8)
    data[0] = np.linspace(20, 220, width, dtype=np.uint8)[None, :]
    data[1] = np.linspace(40, 200, height, dtype=np.uint8)[:, None]
    data[2] = 128
    transform = Affine(res, 0.0, left, 0.0, -res, top)
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=width,
        height=height,
        count=3,
        dtype="uint8",
        crs="EPSG:3857",
        transform=transform,
    ) as dst:
        dst.write(data)


@pytest.mark.parametrize("ratio_id,pair", list(STANDARD_ASPECT_RATIOS.items()))
@pytest.mark.parametrize("max_edge", [1024, 1536, 2048])
def test_plan_export_exact_standard_ratios(ratio_id: str, pair: tuple[int, int], max_edge: int) -> None:
    """所有标准画幅 × 三档清晰度，plan_export 的 out_w/out_h 必须严格满足整数比例。"""
    rw, rh = pair
    cx, cy = 12679000.0, 4137000.0
    unit_m = 400.0
    half_w = unit_m * rw / 2.0
    half_h = unit_m * rh / 2.0
    bbox = _mercator_bbox_to_4326(cx - half_w, cy - half_h, cx + half_w, cy + half_h)

    plan = georef_engine.plan_export(bbox, max_edge=max_edge, aspect_ratio=ratio_id)
    assert plan["out_w"] * rh == plan["out_h"] * rw
    assert max(plan["out_w"], plan["out_h"]) == max_edge


def test_compose_fixes_clip_snap_768x767_bug(tmp_path: Path) -> None:
    """复现 clip_geotiff_to_bbox 整像元吸附产生 768×767 的场景：修复后必须严格输出 768×768 且范围零偏移。"""
    zoom = 12
    res = INITIAL_RESOLUTION / (2 ** zoom)
    # 故意构造一个精确 1:1 的目标框，使其左右跨越 0.1~0.9 像元、上下跨越 0.4~0.6 像元，
    # 让 clip_geotiff_to_bbox 的 floor/ceil 产生 768×767 的不对称整数窗口！
    mosaic_left = 12600000.0
    mosaic_top = 4200000.0
    _write_mosaic_tif(tmp_path / "mosaic.tif", mosaic_left, mosaic_top, 1024, 1024, res)

    span_m = 766.8 * res  # 精确正方形
    req_left = mosaic_left + 100.15 * res   # floor=100, ceil=867 -> width = 767? 100.15+766.8=866.95 -> 767
    req_top = mosaic_top - 100.45 * res     # floor=100, ceil=868 -> 100.45+766.8=867.25 -> 768
    req_right = req_left + span_m
    req_bottom = req_top - span_m
    bbox4326 = _mercator_bbox_to_4326(req_left, req_bottom, req_right, req_top)

    # 先验证该构造确实触发了旧版 clip 吸附的 767×768 不对称
    probe_tif = tmp_path / "probe.tif"
    _write_mosaic_tif(probe_tif, mosaic_left, mosaic_top, 1024, 1024, res)
    georef_engine.clip_geotiff_to_bbox(str(probe_tif), bbox4326)
    with rasterio.open(probe_tif) as clipped:
        assert (clipped.width, clipped.height) == (767, 768)

    # 现在跑修复后的 _compose_exported_png_sync（模拟 zoom 回退后 native ≈ 766.8 < max_edge=1024）
    plan = {
        "bbox_4326": list(bbox4326),
        "zoom": zoom + 1,
        "tile_count": 16,
        "x0": req_left,
        "y0": req_top,
        "width_m": span_m,
        "height_m": span_m,
        "max_edge": 1024,
        "aspect_ratio": "1:1",
    }
    exported = georef_engine._compose_exported_png_sync(
        str(tmp_path / "mosaic.tif"),
        bbox4326,
        plan,
        {"zoom": zoom, "tile_count": 16, "downloaded_tiles": 16},
        planned_zoom=zoom + 1,
        actual_zoom=zoom,
        basemap_name="test",
        exported_at="2026-12-31T13:00:00+08:00",
    )

    with Image.open(io.BytesIO(exported["png_bytes"])) as img:
        assert img.size == (767, 767)
    meta = exported["metadata"]
    assert meta.out_w == 767 and meta.out_h == 767
    assert abs(meta.x0 - req_left) < 1e-6
    assert abs(meta.y0 - req_top) < 1e-6
    assert abs(meta.width_m - span_m) < 1e-6
    assert abs(meta.height_m - span_m) < 1e-6
    assert exported["info"]["resampled"] is True

    # 回注同样尺寸后：零比例告警、零范围偏移、sx == sy
    restored = georef_engine.restore_geotiff(exported["png_bytes"], meta)
    assert restored["aspect_warning"] is False
    assert restored["extent_drift"] < 1e-6
    sx, sy = restored["resolution"]
    assert abs(sx - sy) < 1e-9


def test_compose_4_3_exact_ratio_under_zoom_fallback_and_clip_snap(tmp_path: Path) -> None:
    """4:3 比例在 zoom 回退与 clip 吸附下仍必须严格满足 4:3（如 768×576）。"""
    zoom = 11
    res = INITIAL_RESOLUTION / (2 ** zoom)
    mosaic_left = 12600000.0
    mosaic_top = 4200000.0
    _write_mosaic_tif(tmp_path / "mosaic43.tif", mosaic_left, mosaic_top, 1024, 1024, res)

    w_m = 767.2 * res
    h_m = w_m * 3.0 / 4.0
    req_left = mosaic_left + 80.1 * res
    req_top = mosaic_top - 80.4 * res
    bbox4326 = _mercator_bbox_to_4326(req_left, req_top - h_m, req_left + w_m, req_top)
    plan = {
        "bbox_4326": list(bbox4326),
        "zoom": zoom + 1,
        "tile_count": 16,
        "x0": req_left,
        "y0": req_top,
        "width_m": w_m,
        "height_m": h_m,
        "max_edge": 1024,
        "aspect_ratio": "4:3",
    }
    exported = georef_engine._compose_exported_png_sync(
        str(tmp_path / "mosaic43.tif"),
        bbox4326,
        plan,
        {"zoom": zoom, "tile_count": 16, "downloaded_tiles": 16},
        planned_zoom=zoom + 1,
        actual_zoom=zoom,
        basemap_name="test",
        exported_at="2026-12-31T13:00:00+08:00",
    )
    with Image.open(io.BytesIO(exported["png_bytes"])) as img:
        assert img.size == (768, 576)
        assert img.size[0] * 3 == img.size[1] * 4


def test_compute_export_dimensions_rounding_and_free_mode() -> None:
    """微弱浮点漂移自动吸附标准比；显式 free 不强制吸附；非法比例报错。"""
    # 0.1% 漂移（模拟 toFixed(6) 序列化误差）
    assert compute_export_dimensions(1000.0, 999.0, 1024, 768.0, "1:1") == (768, 768)
    assert compute_export_dimensions(1000.0, 999.0, 1024, 768.0, None) == (768, 768)
    assert compute_export_dimensions(4000.0, 2997.0, 1024, 1500.0, "4:3") == (1024, 768)
    assert compute_export_dimensions(4000.0, 2997.0, 1024, 1500.0, None) == (1024, 768)
    assert compute_export_dimensions(4000.0, 3000.0, 1024, 767.3, "4:3") == (768, 576)

    # free 模式不强行吸附到 1:1
    assert compute_export_dimensions(1000.0, 999.0, 1024, 768.0, "free") == (768, 767)
    assert compute_export_dimensions(1200.0, 700.0, 1024, 1500.0, "free") == (1024, 597)

    # 显式标准比但 bbox 严重不符（>5%）时，回退 bbox 真实比例避免静默压扁
    assert compute_export_dimensions(2000.0, 1000.0, 1024, 1500.0, "4:3") == (1024, 512)

    with pytest.raises(ValueError, match="aspect_ratio"):
        parse_aspect_ratio_spec("5:7")


def test_estimate_and_export_routes_forward_aspect_ratio(monkeypatch: pytest.MonkeyPatch) -> None:
    """/estimate 与 /export 均接收并透传 aspect_ratio，非法值返回 400。"""
    seen: list[str | None] = []
    orig_plan = georef_engine.plan_export

    def spy_plan(bbox, max_edge=1024, max_zoom=None, aspect_ratio=None):
        seen.append(aspect_ratio)
        return orig_plan(bbox, max_edge=max_edge, max_zoom=max_zoom, aspect_ratio=aspect_ratio)

    async def fake_validate(_tpl: str) -> None:
        return None

    async def fake_export(_tpl, plan, basemap_name="", exported_at=""):
        buf = io.BytesIO()
        Image.new("RGB", (plan["out_w"], plan["out_h"]), (10, 20, 30)).save(buf, format="PNG")
        meta = georef_engine.GeorefMetadata(
            crs="EPSG:3857",
            x0=plan["x0"],
            y0=plan["y0"],
            width_m=plan["width_m"],
            height_m=plan["height_m"],
            out_w=plan["out_w"],
            out_h=plan["out_h"],
            bbox_4326=plan["bbox_4326"],
        )
        return {
            "png_bytes": buf.getvalue(),
            "metadata": meta,
            "info": {
                "zoom": plan["zoom"],
                "tile_count": plan["tile_count"],
                "out_w": plan["out_w"],
                "out_h": plan["out_h"],
                "resolution_m": plan["resolution_m"],
            },
        }

    monkeypatch.setattr(router_mod, "plan_export", spy_plan)
    monkeypatch.setattr(router_mod, "_validate_tile_template_async", fake_validate)
    monkeypatch.setattr(router_mod, "export_png", fake_export)

    app = FastAPI()
    app.include_router(router_mod.router)
    app.include_router(pipeline_router.pipeline_router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": f"ratio-test-{uuid.uuid4().hex[:6]}",
        "role": "registered",
    }

    cx, cy = 12679000.0, 4137000.0
    bbox = _mercator_bbox_to_4326(cx - 800.0, cy - 600.0, cx + 800.0, cy + 600.0)
    with TestClient(app) as client:
        est = client.get(
            "/api/georef/estimate",
            params={"bbox": ",".join(str(v) for v in bbox), "max_edge": 1024, "aspect_ratio": "4:3"},
        )
        assert est.status_code == 200, est.text
        assert (est.json()["out_w"], est.json()["out_h"]) == (1024, 768)

        bad = client.get(
            "/api/georef/estimate",
            params={"bbox": ",".join(str(v) for v in bbox), "max_edge": 1024, "aspect_ratio": "7:9"},
        )
        assert bad.status_code == 400

        exp = client.post(
            "/api/georef/export",
            json={
                "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
                "bbox": list(bbox),
                "max_edge": 1024,
                "aspect_ratio": "4:3",
            },
        )
        assert exp.status_code == 200, exp.text
        assert (exp.json()["info"]["out_w"], exp.json()["info"]["out_h"]) == (1024, 768)

    assert seen[:1] == ["4:3"]
    assert seen[-1] == "4:3"
