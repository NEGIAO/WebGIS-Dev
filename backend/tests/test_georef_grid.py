# -*- coding: utf-8 -*-
"""大范围分幅切割、并行流水线断点续跑与第三方 ZIP 融合拼接测试。"""

from __future__ import annotations

import asyncio
import io
import json
import sys
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import pytest
import rasterio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from PIL import Image
from rasterio.io import MemoryFile
from rasterio.transform import Affine

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from domains.tiles.georef import grid_engine, grid_mosaic, grid_router, pipeline_engine, pipeline_router, router
from domains.tiles.georef.raster_cache import clear_staged_rasters
from domains.tiles.georef.throttle import reset_subject as reset_throttle
from domains.tiles.georef.vectorize_engine import VectorizeClassGroup, VectorizeConfig, vectorize_raster


def _make_synth_geotiff(width: int = 512, height: int = 512, *, categorical: bool = False) -> bytes:
    arr = np.zeros((height, width, 3), dtype=np.uint8)
    if categorical:
        # 白色背景 + 跨中心十字与斜向建筑纯品红 (#ff00ff) 区域
        arr[:] = (240, 240, 240)
        arr[height // 2 - 24:height // 2 + 24, 40:width - 40] = (255, 0, 255)
        arr[40:height - 40, width // 2 - 20:width // 2 + 20] = (255, 0, 255)
    else:
        # 平滑自然渐变背景 + 跨缝连续网格纹理
        yy, xx = np.mgrid[0:height, 0:width]
        arr[..., 0] = np.clip(60 + xx * 140 // width, 0, 255).astype(np.uint8)
        arr[..., 1] = np.clip(80 + yy * 120 // height, 0, 255).astype(np.uint8)
        arr[..., 2] = np.clip(110 + (xx + yy) * 60 // (width + height), 0, 255).astype(np.uint8)
        # 贯穿中心拼缝的斜向道路
        road_mask = np.abs((yy - xx)) < 10
        arr[road_mask] = (200, 195, 185)

    left, bottom, right, top = 12680000.0, 4136000.0, 12682048.0, 4138048.0
    tf = Affine((right - left) / width, 0.0, left, 0.0, -(top - bottom) / height, top)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff", width=width, height=height, count=3, dtype="uint8",
            crs="EPSG:3857", transform=tf, compress="LZW",
        ) as dst:
            dst.write(np.transpose(arr, (2, 0, 1)))
        return mem.read()


def _strip_png_text(raw: bytes, *, resize_to: tuple[int, int] | None = None, shift: int = 0) -> bytes:
    with Image.open(io.BytesIO(raw)) as img:
        out = img.convert("RGB")
        if resize_to is not None:
            out = out.resize(resize_to, Image.Resampling.NEAREST)
        if shift != 0:
            a = np.clip(np.asarray(out, dtype=np.int16) + shift, 0, 255).astype(np.uint8)
            out = Image.fromarray(a, mode="RGB")
        buf = io.BytesIO()
        out.save(buf, format="PNG")
        return buf.getvalue()


@pytest.fixture
def grid_env(monkeypatch):
    clear_staged_rasters()
    pipeline_engine.clear_pipeline_jobs()
    reset_throttle("guest_uid_g")

    app = FastAPI()
    app.include_router(router.router)
    app.include_router(pipeline_router.pipeline_router)
    app.include_router(grid_router.grid_router)

    async def _fake_user():
        return {"username": "guest_g", "role": "guest", "guest_uid": "guest_uid_g"}

    app.dependency_overrides[router.require_api_access_or_guest_noconsume] = _fake_user
    app.dependency_overrides[pipeline_router.require_api_access_or_guest_noconsume] = _fake_user
    app.dependency_overrides[grid_router.require_api_access_or_guest_noconsume] = _fake_user

    quota_state = {"limit": 100, "used": 0}

    def _precheck(_u, _r, subject=None, cost=1):
        rem = quota_state["limit"] - quota_state["used"]
        return {"limit": quota_state["limit"], "used": quota_state["used"], "remaining": rem, "sufficient": rem >= cost, "required": cost, "usage_date": "2026-12-31", "quota_subject": subject}

    def _consume(_u, _r, subject=None, cost=1, **_kw):
        if quota_state["used"] + cost > quota_state["limit"]:
            return {"allowed": False, "limit": quota_state["limit"], "used": quota_state["used"], "remaining": quota_state["limit"] - quota_state["used"]}
        quota_state["used"] += cost
        return {"allowed": True, "limit": quota_state["limit"], "used": quota_state["used"], "remaining": quota_state["limit"] - quota_state["used"], "usage_date": "2026-12-31", "quota_subject": subject}

    def _refund(_u, _r, cost=1, subject=None):
        quota_state["used"] = max(0, quota_state["used"] - cost)
        return {"limit": quota_state["limit"], "used": quota_state["used"], "remaining": quota_state["limit"] - quota_state["used"], "usage_date": "2026-12-31", "quota_subject": subject}

    monkeypatch.setattr(pipeline_router, "get_platform_image_gen_config_sync", lambda: {
        "is_configured": True, "api_url": "https://img.example.com/v1/images/edits",
        "api_key": "sk-secret-grid", "model": "gpt-image-1", "protocol": "openai_edits",
        "extra_body": {}, "quota_cost": 10,
    })
    monkeypatch.setattr(pipeline_router, "_precheck_api_quota_sync", _precheck)
    import domains.tiles.georef.pipeline_grid_runner as pgr
    monkeypatch.setattr(pgr, "_precheck_api_quota_sync", _precheck)
    monkeypatch.setattr(pgr, "_consume_api_quota_sync", _consume)
    monkeypatch.setattr(pgr, "_refund_api_quota_sync", _refund)

    yield app, quota_state, pgr
    pipeline_engine.clear_pipeline_jobs()
    clear_staged_rasters()
    reset_throttle("guest_uid_g")


def test_plan_tiled_export_bounds_and_limits(monkeypatch):
    bbox = [113.90, 34.80, 113.94, 34.84]
    tp = grid_engine.plan_tiled_export(bbox, 1024, 2, 2, 0.06)
    pl, pb, pr, pt = tp["parent_bounds_3857"]
    assert tp["sub_count"] == 4
    assert tp["mosaic_w"] >= 1500
    assert tp["mosaic_h"] >= 1500
    # 核心格网严格钳制并无缝铺满父范围；外扩 Halo 对称加在四边，保证全部子图尺寸完全一致
    sizes = {(sp["out_w"], sp["out_h"]) for sp in tp["sub_plans"]}
    assert len(sizes) == 1
    for sp in tp["sub_plans"]:
        cl, cb, cr, ct = sp["core_extent"]
        assert cl >= pl - 1e-6 and cr <= pr + 1e-6 and cb >= pb - 1e-6 and ct <= pt + 1e-6
        if sp["col"] == 1:
            assert abs(cl - pl) < 1e-6
        if sp["col"] == 2:
            assert abs(cr - pr) < 1e-6
        if sp["row"] == 1:
            assert abs(ct - pt) < 1e-6
        if sp["row"] == 2:
            assert abs(cb - pb) < 1e-6
        sl, sb, sr, st = sp["extent"]
        assert sl <= cl + 1e-6 and sr >= cr - 1e-6 and sb <= cb + 1e-6 and st >= ct - 1e-6
    with pytest.raises(ValueError):
        grid_engine.plan_tiled_export(bbox, 1024, 5, 2, 0.06)
    monkeypatch.setattr(grid_engine, "MAX_TILED_EXPORT_TILES", 4)
    with pytest.raises(ValueError):
        grid_engine.plan_tiled_export(bbox, 2048, 2, 2, 0.06)


def test_stitch_feather_and_center_crop_quality():
    # Feather mode reduces brightness jump across seam
    src_cont = _make_synth_geotiff(512, 512, categorical=False)
    sliced = grid_engine.slice_geotiff_to_grid(src_cont, grid_cols=2, grid_rows=2, max_edge=512, overlap_ratio=0.08)
    shifts = {"r01_c01": -8, "r01_c02": 8, "r02_c01": 6, "r02_c02": -6}
    matched_cont = {t["tile_id"]: _strip_png_text(t["png_bytes"], shift=shifts[t["tile_id"]]) for t in sliced["tiles"]}
    feathered = grid_mosaic.stitch_grid_to_geotiff(matched_cont, sliced["manifest"], blend_mode="feather")
    hard = grid_mosaic.stitch_grid_to_geotiff(matched_cont, sliced["manifest"], blend_mode="center_crop")
    assert feathered["drift"] if "drift" in feathered else feathered["extent_drift"] < 1e-6
    with MemoryFile(feathered["tif_bytes"]) as m1, m1.open() as d1, MemoryFile(hard["tif_bytes"]) as m2, m2.open() as d2:
        a_f = d1.read(1).astype(np.float32)
        a_h = d2.read(1).astype(np.float32)
        mid = a_f.shape[1] // 2
        jump_f = float(np.mean(np.abs(a_f[:, mid] - a_f[:, mid - 1])))
        jump_h = float(np.mean(np.abs(a_h[:, mid] - a_h[:, mid - 1])))
        assert jump_f < jump_h * 0.45

    # Center crop mode keeps pure Chroma-Key color across seam even after resolution scaling and vectorizes cleanly
    # Also verify isotropic canvas aspect preservation when AI returns square tiles for a rectangular scene
    rect_tif = _make_synth_geotiff(400, 600, categorical=False)
    sliced_rect = grid_engine.slice_geotiff_to_grid(rect_tif, grid_cols=2, grid_rows=2, max_edge=512, overlap_ratio=0.06)
    sq_tiles = {t["tile_id"]: _strip_png_text(t["png_bytes"], resize_to=(512, 512)) for t in sliced_rect["tiles"]}
    sq_mosaic = grid_mosaic.stitch_grid_to_geotiff(sq_tiles, sliced_rect["manifest"], blend_mode="feather")
    pm = sliced_rect["manifest"].parent_metadata
    assert abs((sq_mosaic["width"] / sq_mosaic["height"]) / (pm.width_m / pm.height_m) - 1.0) < 0.01

    src_cat = _make_synth_geotiff(512, 512, categorical=True)
    sliced_cat = grid_engine.slice_geotiff_to_grid(src_cat, grid_cols=2, grid_rows=2, max_edge=512, overlap_ratio=0.08)
    matched_cat = {}
    for t in sliced_cat["tiles"]:
        with Image.open(io.BytesIO(t["png_bytes"])) as im:
            nw, nh = int(im.width * 1.5), int(im.height * 1.5)
        matched_cat[t["tile_id"]] = _strip_png_text(t["png_bytes"], resize_to=(nw, nh))
    stitched_cat = grid_mosaic.stitch_grid_to_geotiff(matched_cat, sliced_cat["manifest"], blend_mode="auto", task_preset="roadExtract")
    assert stitched_cat["blend_mode_used"] == "center_crop"
    cfg = VectorizeConfig(
        mode="rgb_direct",
        classes=[VectorizeClassGroup(class_id="road", class_cn="道路", colors=["#ff00ff"], display_color="#ff00ff")],
        color_tolerance=20.0, morph_clean=False, smooth_contour=False, simplify_px=0.5,
    )
    vec_bytes, stats = vectorize_raster(stitched_cat["tif_bytes"], cfg, None)
    assert stats["feature_count"] == 1
    assert len(json.loads(vec_bytes.decode("utf-8"))["features"]) == 1


@pytest.mark.anyio
async def test_third_party_4x4_zip_roundtrip_and_security(grid_env):
    app, _quota, _pgr = grid_env
    tif_bytes = _make_synth_geotiff(512, 512, categorical=False)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Invalid grid_cols=5 rejected
        r_bad = await client.post(
            "/api/georef/from-geotiff-grid",
            files={"image": ("scene.tif", tif_bytes, "image/tiff")},
            data={"grid_cols": "5", "grid_rows": "2"},
        )
        assert r_bad.status_code == 400

        # 2. Export 4x4 grid ZIP
        r_exp = await client.post(
            "/api/georef/from-geotiff-grid",
            files={"image": ("scene.tif", tif_bytes, "image/tiff")},
            data={"grid_cols": "4", "grid_rows": "4", "overlap_ratio": "0.06"},
        )
        assert r_exp.status_code == 200
        assert r_exp.headers["x-georef-tile-count"] == "16"
        zip_bytes = r_exp.content

        # Verify ZIP layout
        upload_files = []
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            names = zf.namelist()
            assert "manifest.georef-grid.json" in names
            assert "README.txt" in names
            png_names = sorted(n for n in names if n.startswith("tiles/") and n.endswith(".png"))
            assert len(png_names) == 16
            for pn in png_names:
                stripped = _strip_png_text(zf.read(pn))
                edited_name = pn.split("/")[-1].replace(".png", "_ai_done.png")
                upload_files.append(("images", (edited_name, stripped, "image/png")))

        # 3. Restore grid with stripped images + original ZIP as manifest
        r_res = await client.post(
            "/api/georef/restore-grid?defer_download=true",
            files=[*upload_files, ("manifest", ("scene_grid_4x4.zip", zip_bytes, "application/zip"))],
            data={"blend_mode": "feather", "output_name": "merged_4x4"},
        )
        assert r_res.status_code == 200, r_res.text
        body = r_res.json()
        assert body["matched_tiles"] == 16
        assert body["total_tiles"] == 16
        assert body["missing_tiles"] == []
        assert body["blend_mode_used"] == "feather"

        # 4. Zip-slip rejection
        bad_zip_buf = io.BytesIO()
        with zipfile.ZipFile(bad_zip_buf, "w") as bz:
            bz.writestr("../evil.png", b"\x89PNG\r\n\x1a\n")
        r_slip = await client.post(
            "/api/georef/restore-grid",
            files=[("images", ("evil.zip", bad_zip_buf.getvalue(), "application/zip"))],
        )
        assert r_slip.status_code == 400


@pytest.mark.anyio
async def test_tiled_pipeline_parallel_partial_failure_refund_and_resume(grid_env, monkeypatch):
    app, quota_state, pgr = grid_env
    tif_bytes = _make_synth_geotiff(512, 512, categorical=True)

    calls: List[str] = []
    fail_once = {"r02_c02": True}
    overlap_tracker = {"active": 0, "max_active": 0}

    async def _fake_gen(*, ref_bytes: bytes, ref_filename: str, **_kw):
        calls.append(ref_filename)
        overlap_tracker["active"] += 1
        overlap_tracker["max_active"] = max(overlap_tracker["max_active"], overlap_tracker["active"])
        try:
            await asyncio.sleep(0.05)
            if "r02_c02" in ref_filename and fail_once["r02_c02"]:
                fail_once["r02_c02"] = False
                raise RuntimeError("simulated upstream failure")
            return {
                "image_bytes": ref_bytes, "mime_type": "image/png",
                "width": 280, "height": 280, "protocol_used": "openai_edits",
                "text_note": "", "preview_data_url": "data:image/png;base64,AA==",
            }
        finally:
            overlap_tracker["active"] -= 1

    monkeypatch.setattr(pgr, "generate_image_via_api", _fake_gen)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. Start 2x2 job (quota cost = 40, limit = 100)
        r_start = await client.post(
            "/api/georef/pipeline/start",
            files={"geotiff_file": ("area.tif", tif_bytes, "image/tiff")},
            data={
                "source_mode": "geotiff", "task_preset": "roadExtract", "prompt": "extract roads",
                "ai_mode": "platform", "auto_vectorize": "true",
                "grid_cols": "2", "grid_rows": "2", "overlap_ratio": "0.06", "blend_mode": "auto",
            },
        )
        assert r_start.status_code == 200, r_start.text
        job1 = r_start.json()["job_id"]

        snap1: Dict[str, Any] = {}
        for _ in range(80):
            snap1 = (await client.get(f"/api/georef/pipeline/{job1}")).json()
            if snap1["state"] in {"completed", "failed", "cancelled"}:
                break
            await asyncio.sleep(0.05)

        assert snap1["state"] == "failed"
        assert snap1["error_code"] == "GRID_PARTIAL_FAILED"
        assert snap1["resumable"] is True
        assert snap1["resume_from_stage"] == "generate"
        assert snap1["tile_grid"]["completed"] == 3
        assert snap1["tile_grid"]["failed"] == 1
        assert overlap_tracker["max_active"] >= 2
        # 3 succeeded × 10 = 30 net charged (10 refunded automatically)
        assert quota_state["used"] == 30
        assert len(calls) == 4

        # 2. Resume job: MUST only call AI for the 1 failed tile, charging 10 more (total 40)
        r_res = await client.post(f"/api/georef/pipeline/{job1}/resume", data={})
        assert r_res.status_code == 200, r_res.text
        job2 = r_res.json()["job_id"]

        snap2: Dict[str, Any] = {}
        for _ in range(80):
            snap2 = (await client.get(f"/api/georef/pipeline/{job2}")).json()
            if snap2["state"] in {"completed", "failed", "cancelled"}:
                break
            await asyncio.sleep(0.05)

        assert snap2["state"] == "completed", snap2
        assert len(calls) == 5
        assert "r02_c02" in calls[-1]
        assert quota_state["used"] == 40
        assert snap2["result"]["vector"]["feature_count"] == 1
        assert snap2["result"]["staged"]["width"] > 0


@pytest.mark.anyio
async def test_basemap_4x4_export_grid_and_pipeline(grid_env, monkeypatch):
    """覆盖在线底图分幅路径（_compose_sub_png_sync → rasterio.open → _build_quick_overview）。"""
    app, quota_state, pgr = grid_env

    async def _fake_resolve_zoom(*_args, **_kw):
        return 17

    async def _fake_build_tif(tile_url_template, bbox4326, resolution_m, out_path, zoom=17, **_kw):
        del tile_url_template, resolution_m, zoom
        from rasterio.warp import transform_bounds
        w, h = 128, 128
        left, bottom, right, top = transform_bounds("EPSG:4326", "EPSG:3857", *bbox4326, densify_pts=11)
        tf = Affine((right - left) / w, 0.0, left, 0.0, -(top - bottom) / h, top)
        arr = np.full((3, h, w), 140, dtype=np.uint8)
        with rasterio.open(
            out_path, "w", driver="GTiff", width=w, height=h, count=3, dtype="uint8",
            crs="EPSG:3857", transform=tf, compress="LZW",
        ) as dst:
            dst.write(arr)
        return {"zoom": 17, "tile_count": 4, "downloaded_tiles": 4}

    async def _fake_validate_tpl(_tpl):
        return None

    async def _fake_gen(*, ref_bytes: bytes, **_kw):
        return {
            "image_bytes": ref_bytes, "mime_type": "image/png",
            "width": 128, "height": 128, "protocol_used": "openai_edits",
            "text_note": "", "preview_data_url": "data:image/png;base64,AA==",
        }

    monkeypatch.setattr(grid_engine, "_resolve_valid_zoom", _fake_resolve_zoom)
    monkeypatch.setattr(grid_engine, "build_geotiff_from_tiles", _fake_build_tif)
    monkeypatch.setattr(grid_router, "_validate_tile_template_async", _fake_validate_tpl)
    monkeypatch.setattr(pipeline_router, "_validate_tile_template_async", _fake_validate_tpl)
    monkeypatch.setattr(pgr, "generate_image_via_api", _fake_gen)

    quota_state["limit"] = 500
    bbox = [114.88, 34.30, 114.92, 34.33]
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # 1. export-grid basemap 4x4
        r_exp = await client.post("/api/georef/export-grid", json={
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": bbox, "max_edge": 1024, "grid_cols": 4, "grid_rows": 4, "overlap_ratio": 0.06,
        })
        assert r_exp.status_code == 200, r_exp.text
        with zipfile.ZipFile(io.BytesIO(r_exp.content), "r") as zf:
            pngs = [n for n in zf.namelist() if n.startswith("tiles/") and n.endswith(".png")]
            assert len(pngs) == 16

        # 2. pipeline start basemap 4x4
        r_pipe = await client.post("/api/georef/pipeline/start", data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": ",".join(str(x) for x in bbox),
            "max_edge": "1024", "grid_cols": "4", "grid_rows": "4", "overlap_ratio": "0.06",
            "task_preset": "superResolution", "prompt": "enhance", "ai_mode": "platform",
            "auto_vectorize": "false",
        })
        assert r_pipe.status_code == 200, r_pipe.text
        jid = r_pipe.json()["job_id"]
        snap: Dict[str, Any] = {}
        for _ in range(100):
            snap = (await client.get(f"/api/georef/pipeline/{jid}")).json()
            if snap["state"] in {"completed", "failed", "cancelled"}:
                break
            await asyncio.sleep(0.03)
        assert snap["state"] == "completed", snap
        assert snap["tile_grid"]["completed"] == 16
        assert quota_state["used"] == 160


@pytest.mark.parametrize("ratio_id,pair", [
    ("1:1", (1, 1)), ("4:3", (4, 3)), ("3:4", (3, 4)), ("16:9", (16, 9)), ("9:16", (9, 16)),
])
@pytest.mark.parametrize("grid_n", [2, 3, 4])
@pytest.mark.parametrize("overlap", [0.0, 0.06])
def test_plan_tiled_export_exact_aspect_and_pixel_conservation(ratio_id: str, pair: tuple[int, int], grid_n: int, overlap: float):
    """标准画幅 × 分幅规格 × 有无重叠：总画布零比例误差、零丢行丢列、镜像子图严格全等。"""
    from rasterio.warp import transform_bounds
    rw, rh = pair
    cx, cy = 12679000.0, 4137000.0
    half_w, half_h = 800.0 * rw, 800.0 * rh
    bbox = list(transform_bounds("EPSG:3857", "EPSG:4326", cx - half_w, cy - half_h, cx + half_w, cy + half_h, densify_pts=21))

    tp = grid_engine.plan_tiled_export(bbox, 1024, grid_n, grid_n, overlap, aspect_ratio=ratio_id)
    assert tp["mosaic_w"] * rh == tp["mosaic_h"] * rw
    # 核心像素矩形严丝合缝铺满总画布，不丢一行也不丢一列
    row1 = [sp for sp in tp["sub_plans"] if sp["row"] == 1]
    col1 = [sp for sp in tp["sub_plans"] if sp["col"] == 1]
    assert sum(sp["core_px_rect"][2] - sp["core_px_rect"][0] for sp in row1) == tp["mosaic_w"]
    assert sum(sp["core_px_rect"][3] - sp["core_px_rect"][1] for sp in col1) == tp["mosaic_h"]
    for i in range(len(row1) - 1):
        assert row1[i]["core_px_rect"][2] == row1[i + 1]["core_px_rect"][0]
    for i in range(len(col1) - 1):
        assert col1[i]["core_px_rect"][3] == col1[i + 1]["core_px_rect"][1]
    # 所有子图（边角/边缘/中心）即使在 overlap>0 时也必须尺寸 100% 全等且严格满足标准比例
    tile_sizes = {(sp["out_w"], sp["out_h"]) for sp in tp["sub_plans"]}
    assert len(tile_sizes) == 1
    tw, th = next(iter(tile_sizes))
    assert tw * rh == th * rw
    assert max(tw, th) <= 1024


def test_compose_sub_png_ignores_clip_snap_and_stitch_single_round(tmp_path: Path):
    """复现 live_4x4：clip 整像元吸附不得改变子图尺寸/边界，拼接不得双重取整（7022×8192 而非 7021/7725×7723）。"""
    from domains.tiles.download.tile_engine import INITIAL_RESOLUTION
    from domains.tiles.georef.metadata import GeorefMetadata

    bbox = [114.875, 34.285, 114.930, 34.338]
    tp = grid_engine.plan_tiled_export(bbox, 1024, 4, 4, 0.06, aspect_ratio="free")
    by_rc = {(sp["row"], sp["col"]): sp for sp in tp["sub_plans"]}
    # 镜像列像素宽高必须严格全等（旧版曾为 928 vs 927、877 vs 878）
    assert (by_rc[(1, 2)]["out_w"], by_rc[(1, 2)]["out_h"]) == (by_rc[(1, 3)]["out_w"], by_rc[(1, 3)]["out_h"])
    assert (by_rc[(1, 1)]["out_w"], by_rc[(1, 1)]["out_h"]) == (by_rc[(1, 4)]["out_w"], by_rc[(1, 4)]["out_h"])

    # 模拟源 GeoTIFF 故意偏移半个像元以触发 clip_geotiff_to_bbox 的 floor/ceil 不对称吸附
    zoom = tp["zoom"]
    res = INITIAL_RESOLUTION / (2 ** zoom)
    sp_a, sp_b = by_rc[(1, 2)], by_rc[(1, 3)]
    for sp, off in ((sp_a, 0.13), (sp_b, 0.67)):
        sl, sb, sr, st = sp["extent"]
        tif_path = tmp_path / f"{sp['tile_id']}.tif"
        pad_l = sl - (2.0 + off) * res
        pad_t = st + (2.0 + off) * res
        nw = int(np.ceil((sr - pad_l) / res)) + 4
        nh = int(np.ceil((pad_t - sb) / res)) + 4
        tf = Affine(res, 0.0, pad_l, 0.0, -res, pad_t)
        with rasterio.open(
            tif_path, "w", driver="GTiff", width=nw, height=nh, count=3, dtype="uint8",
            crs="EPSG:3857", transform=tf,
        ) as dst:
            dst.write(np.full((3, nh, nw), 120, dtype=np.uint8))
        out = grid_engine._compose_sub_png_sync(str(tif_path), sp, "test", "2026-12-31T14:00:00+08:00", sp["tile_id"])
        with Image.open(io.BytesIO(out["png_bytes"])) as im:
            assert im.size == (sp["out_w"], sp["out_h"])
        meta = out["metadata"]
        assert abs(meta.x0 - sl) < 1e-6 and abs(meta.y0 - st) < 1e-6
        assert abs(meta.width_m - (sr - sl)) < 1e-6 and abs(meta.height_m - (st - sb)) < 1e-6

    # 用 16 张 2048×2048 正方形 AI 图回注：单次取整必须为 7022×8192（不是 7725×7723 或 7021×8192）
    pl, pb, pr, pt = tp["parent_bounds_3857"]
    parent_meta = GeorefMetadata(
        crs="EPSG:3857", x0=pl, y0=pt, width_m=pr - pl, height_m=pt - pb,
        out_w=tp["mosaic_w"], out_h=tp["mosaic_h"], bbox_4326=bbox,
    )
    specs = []
    matched = {}
    sq_buf = io.BytesIO()
    Image.new("RGB", (2048, 2048), (128, 128, 128)).save(sq_buf, format="PNG")
    sq_bytes = sq_buf.getvalue()
    for sp in tp["sub_plans"]:
        sl, sb, sr, st = sp["extent"]
        m = GeorefMetadata(
            crs="EPSG:3857", x0=sl, y0=st, width_m=sr - sl, height_m=st - sb,
            out_w=sp["out_w"], out_h=sp["out_h"], bbox_4326=sp["bbox_4326"],
        )
        specs.append(grid_engine.GridTileSpec(
            tile_id=sp["tile_id"], row=sp["row"], col=sp["col"], stem=sp["tile_id"],
            image_filename=f"{sp['tile_id']}.png", metadata_filename=f"{sp['tile_id']}.georef.json",
            core_extent=sp["core_extent"], metadata=m,
        ))
        matched[sp["tile_id"]] = sq_bytes
    manifest = grid_engine.GridManifest(
        grid_cols=4, grid_rows=4, overlap_ratio=0.06, aspect_ratio="free",
        parent_metadata=parent_meta, mosaic_w=tp["mosaic_w"], mosaic_h=tp["mosaic_h"], tiles=specs,
    )
    res_mosaic = grid_mosaic.stitch_grid_to_geotiff(matched, manifest, blend_mode="center_crop")
    assert (res_mosaic["width"], res_mosaic["height"]) == (7022, 8192)
    assert res_mosaic["extent_drift"] < 1e-6

    # 1:1 场景 + 4×4 + overlap=6%：全部 16 张子图均为精确 1024×1024；
    # 送入 16 张 2048×2048 AI 图回拼必须严格输出 7312×7312（精确 2× 无畸变、extent_drift=0）
    from rasterio.warp import transform_bounds
    cx, cy = 12679000.0, 4137000.0
    sq_bbox = list(transform_bounds("EPSG:3857", "EPSG:4326", cx - 5000.0, cy - 5000.0, cx + 5000.0, cy + 5000.0, densify_pts=21))
    tp_11 = grid_engine.plan_tiled_export(sq_bbox, 1024, 4, 4, 0.06, aspect_ratio="1:1")
    assert (tp_11["mosaic_w"], tp_11["mosaic_h"]) == (3656, 3656)
    assert {(sp["out_w"], sp["out_h"]) for sp in tp_11["sub_plans"]} == {(1024, 1024)}
    pl1, pb1, pr1, pt1 = tp_11["parent_bounds_3857"]
    sq_parent = GeorefMetadata(crs="EPSG:3857", x0=pl1, y0=pt1, width_m=pr1 - pl1, height_m=pt1 - pb1, out_w=3656, out_h=3656)
    specs_sq = [
        grid_engine.GridTileSpec(
            tile_id=sp["tile_id"], row=sp["row"], col=sp["col"], stem=sp["tile_id"],
            image_filename=f"{sp['tile_id']}.png", metadata_filename=f"{sp['tile_id']}.georef.json",
            core_extent=sp["core_extent"],
            metadata=GeorefMetadata(
                crs="EPSG:3857", x0=sp["extent"][0], y0=sp["extent"][3],
                width_m=sp["extent"][2] - sp["extent"][0], height_m=sp["extent"][3] - sp["extent"][1],
                out_w=sp["out_w"], out_h=sp["out_h"],
            ),
        )
        for sp in tp_11["sub_plans"]
    ]
    mf_sq = grid_engine.GridManifest(
        grid_cols=4, grid_rows=4, overlap_ratio=0.06, aspect_ratio="1:1",
        parent_metadata=sq_parent, mosaic_w=3656, mosaic_h=3656, tiles=specs_sq,
    )
    res_sq = grid_mosaic.stitch_grid_to_geotiff({s.tile_id: sq_bytes for s in specs_sq}, mf_sq, blend_mode="feather")
    assert (res_sq["width"], res_sq["height"]) == (7312, 7312)
    assert res_sq["extent_drift"] < 1e-6

    # 4:3 场景 + 4×4 + overlap=6%：全部 16 张子图均为精确 1024×768（4:3 零偏差）
    b43 = list(transform_bounds("EPSG:3857", "EPSG:4326", cx - 4000.0, cy - 3000.0, cx + 4000.0, cy + 3000.0, densify_pts=21))
    tp_43 = grid_engine.plan_tiled_export(b43, 1024, 4, 4, 0.06, aspect_ratio="4:3")
    assert {(sp["out_w"], sp["out_h"]) for sp in tp_43["sub_plans"]} == {(1024, 768)}


def test_slice_geotiff_non_divisible_exact_roundtrip():
    """非整除尺寸 GeoTIFF (511×513, 3×3) 无损往返：零丢行零丢列、原尺寸拼接零重采样。"""
    raw = _make_synth_geotiff(511, 513, categorical=False)
    sliced = grid_engine.slice_geotiff_to_grid(raw, grid_cols=3, grid_rows=3, max_edge=512, overlap_ratio=0.06)
    mf = sliced["manifest"]
    assert (mf.mosaic_w, mf.mosaic_h) == (511, 513)
    matched = {t["tile_id"]: t["png_bytes"] for t in sliced["tiles"]}
    restored = grid_mosaic.stitch_grid_to_geotiff(matched, mf, blend_mode="center_crop")
    assert (restored["width"], restored["height"]) == (511, 513)
    # 像素级与源 GeoTIFF 完全一致（无损）
    with MemoryFile(raw) as m_src, m_src.open() as d_src, MemoryFile(restored["tif_bytes"]) as m_dst, m_dst.open() as d_dst:
        assert np.array_equal(d_src.read(), d_dst.read())
