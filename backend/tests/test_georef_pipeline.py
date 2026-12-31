# -*- coding: utf-8 -*-
"""AI 影像地理重建一键流水线后端测试（覆盖底图/GeoTIFF 全链路、配额、SSRF、取消与跨用户隔离）。"""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path
import sys
import time

from fastapi import FastAPI
from fastapi.testclient import TestClient
import numpy as np
from PIL import Image
import pytest
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef import (
    ai_generate_router,
    pipeline_engine,
    pipeline_router,
    raster_cache,
    router as georef_router_mod,
    throttle,
)
from domains.tiles.georef.metadata import GeorefMetadata


def _make_png_bytes(width: int = 64, height: int = 64, color=(34, 197, 94)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_parcel_png_bytes(width: int = 64, height: int = 64) -> bytes:
    arr = np.full((height, width, 3), (220, 220, 220), dtype=np.uint8)
    # 黑色细轮廓包围一块高饱和绿色地块
    arr[10:50, 10:50] = (0, 0, 0)
    arr[12:48, 12:48] = (34, 197, 94)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


def _make_geotiff_bytes(width: int = 64, height: int = 64) -> bytes:
    arr = np.full((3, height, width), 120, dtype=np.uint8)
    transform = from_bounds(113.9, 34.8, 113.91, 34.81, width, height)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=height,
            width=width,
            count=3,
            dtype="uint8",
            crs="EPSG:4326",
            transform=transform,
        ) as dst:
            dst.write(arr)
        return mem.read()


def _make_metadata(w: int = 64, h: int = 64) -> GeorefMetadata:
    return GeorefMetadata(
        version=1,
        crs="EPSG:4326",
        crs_wkt="",
        x0=113.9,
        y0=34.81,
        width_m=0.01,
        height_m=0.01,
        out_w=w,
        out_h=h,
        bbox_4326=[113.9, 34.8, 113.91, 34.81],
        basemap_name="test-basemap",
        exported_at="2026-12-30T10:00:00+08:00",
    )


def _poll_until_done(client: TestClient, job_id: str, timeout_s: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        resp = client.get(f"/api/georef/pipeline/{job_id}")
        assert resp.status_code == 200
        body = resp.json()
        if body["state"] in {"completed", "failed", "cancelled"}:
            return body
        time.sleep(0.03)
    raise AssertionError(f"流水线任务 {job_id} 在 {timeout_s}s 内未结束")


@pytest.fixture()
def pipeline_env(monkeypatch):
    """搭建隔离的 FastAPI TestClient 与假配额/假配置环境。"""
    pipeline_engine.clear_pipeline_jobs()
    raster_cache.clear_staged_rasters()
    throttle.reset_subject("guest_uid_a")
    throttle.reset_subject("guest_uid_b")
    throttle.reset_subject("guest:guest_uid_a")
    throttle.reset_subject("guest:guest_uid_b")
    throttle.reset_subject("guest_a")
    throttle.reset_subject("guest_b")

    state = {
        "user": {"username": "guest_a", "role": "guest", "guest_uid": "guest_uid_a"},
        "remaining": 100,
        "consumed": 0,
        "platform_cfg": {
            "is_configured": True,
            "api_url": "https://ai.example.com/v1/images/edits",
            "api_key": "sk-platform-secret-xyz",
            "model": "test-img-model",
            "protocol": "openai_edits",
            "extra_body": {},
            "quota_cost": 10,
        },
        "captured_token_seen": False,
    }

    app = FastAPI()
    app.include_router(georef_router_mod.router)
    app.include_router(ai_generate_router.ai_generate_router)
    app.include_router(pipeline_router.pipeline_router)

    async def _fake_user():
        return dict(state["user"])

    app.dependency_overrides[require_api_access_or_guest_noconsume] = _fake_user

    async def _allow_tile_url(_tpl: str):
        return None

    async def _allow_ai_url(url: str):
        if url.startswith("http://") or "127.0.0.1" in url or "192.168." in url:
            raise ValueError("生图 API URL 必须是公网 HTTPS 地址")
        return url, False

    def _fake_precheck(_u: str, _r: str, _s: str, cost: int):
        return {
            "limit": 100,
            "used": 100 - state["remaining"],
            "remaining": state["remaining"],
            "sufficient": state["remaining"] >= cost,
            "required": cost,
        }

    def _fake_consume(_u: str, _r: str, _s: str, cost: int = 1, action: str = "", cap_on_exceed: bool = False):
        _ = (action, cap_on_exceed)
        state["consumed"] += cost
        state["remaining"] = max(0, state["remaining"] - cost)
        return {
            "allowed": True,
            "limit": 100,
            "used": 100 - state["remaining"],
            "remaining": state["remaining"],
        }

    def _fake_refund(_u: str, _r: str, amount: int, _s: str = ""):
        state["consumed"] = max(0, state["consumed"] - int(amount))
        state["remaining"] = min(100, state["remaining"] + int(amount))

    monkeypatch.setattr(pipeline_router, "_validate_tile_template_async", _allow_tile_url)
    monkeypatch.setattr(pipeline_router, "validate_ai_generate_url_async", _allow_ai_url)
    monkeypatch.setattr(
        pipeline_router,
        "get_platform_image_gen_config_sync",
        lambda: dict(state["platform_cfg"]),
    )
    monkeypatch.setattr(pipeline_router, "get_georef_ai_quota_cost_sync", lambda: 10)
    monkeypatch.setattr(pipeline_router, "_precheck_api_quota_sync", _fake_precheck)
    monkeypatch.setattr(pipeline_engine, "_precheck_api_quota_sync", _fake_precheck)
    monkeypatch.setattr(pipeline_engine, "_consume_api_quota_sync", _fake_consume)
    monkeypatch.setattr(pipeline_engine, "_refund_api_quota_sync", _fake_refund)

    async def _fake_export_png(_tpl, _plan, basemap_name="", exported_at=""):
        _ = (basemap_name, exported_at)
        return {
            "png_bytes": _make_png_bytes(64, 64, (100, 120, 140)),
            "metadata": _make_metadata(64, 64),
            "info": {"zoom": 16, "planned_zoom": 16, "tile_count": 4, "out_w": 64, "out_h": 64},
        }

    async def _fake_generate(**kwargs):
        img = _make_parcel_png_bytes(64, 64)
        return {
            "image_bytes": img,
            "width": 64,
            "height": 64,
            "mime_type": "image/png",
            "size_bytes": len(img),
            "preview_data_url": "data:image/jpeg;base64,fake-ai-preview",
            "protocol_used": kwargs.get("protocol") or "openai_edits",
            "text_note": "ok",
        }

    monkeypatch.setattr(pipeline_engine, "export_png", _fake_export_png)
    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _fake_generate)

    with TestClient(app) as client:
        yield client, state

    pipeline_engine.clear_pipeline_jobs()
    raster_cache.clear_staged_rasters()
    throttle.reset_subject("guest_uid_a")
    throttle.reset_subject("guest_uid_b")
    throttle.reset_subject("guest:guest_uid_a")
    throttle.reset_subject("guest:guest_uid_b")
    throttle.reset_subject("guest_a")
    throttle.reset_subject("guest_b")


def test_basemap_oneclick_pipeline_full_flow_guest_quota_and_downloads(pipeline_env):
    client, state = pipeline_env
    start = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "basemap_name": "demo",
            "task_preset": "croplandParcel",
            "prompt": "提取闭合纯色耕地地块",
            "ai_mode": "platform",
            "auto_vectorize": "true",
        },
    )
    assert start.status_code == 200
    job_id = start.json()["job_id"]
    final = _poll_until_done(client, job_id)

    assert final["state"] == "completed"
    assert [s["status"] for s in final["stages"]] == ["done", "done", "done", "done"]
    assert final["ref_preview_data_url"].startswith("data:image/")
    assert final["ai_preview_data_url"] == "data:image/jpeg;base64,fake-ai-preview"
    assert "sk-platform-secret-xyz" not in json.dumps(final)
    assert state["consumed"] == 10
    assert final["quota"]["remaining"] == 90

    staged = final["result"]["staged"]
    assert staged["has_source_image"] is True
    assert staged["has_vector"] is True
    assert final["result"]["vector"]["feature_count"] >= 1

    vec_resp = client.get(f"/api/georef/staged/{staged['raster_id']}/vector")
    assert vec_resp.status_code == 200
    assert vec_resp.headers["content-type"].startswith("application/geo+json")
    gj = vec_resp.json()
    assert gj["type"] == "FeatureCollection"
    assert len(gj["features"]) >= 1

    tif_resp = client.get(f"/api/georef/staged/{staged['raster_id']}/download")
    assert tif_resp.status_code == 200
    assert tif_resp.content[:4] in (b"II*\x00", b"MM\x00*")

    src_resp = client.get(f"/api/georef/staged/{staged['raster_id']}/source-image")
    assert src_resp.status_code == 200
    assert src_resp.content.startswith(b"\x89PNG")


def test_local_geotiff_pipeline_and_landcover_vectorize(pipeline_env, monkeypatch):
    client, state = pipeline_env

    async def _gen_landcover(**_kwargs):
        arr = np.full((64, 64, 3), (250, 204, 21), dtype=np.uint8)
        arr[:, 32:] = (37, 99, 235)
        buf = io.BytesIO()
        Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
        img = buf.getvalue()
        return {
            "image_bytes": img,
            "width": 64,
            "height": 64,
            "mime_type": "image/png",
            "size_bytes": len(img),
            "preview_data_url": "data:image/jpeg;base64,lc",
            "protocol_used": "openai_edits",
            "text_note": "",
        }

    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _gen_landcover)

    resp = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "geotiff",
            "max_edge": "1024",
            "task_preset": "landCoverClassify",
            "prompt": "六类地类分割",
            "ai_mode": "platform",
            "auto_vectorize": "true",
        },
        files={"geotiff_file": ("field.tif", _make_geotiff_bytes(), "image/tiff")},
    )
    assert resp.status_code == 200
    final = _poll_until_done(client, resp.json()["job_id"])
    assert final["state"] == "completed"
    assert final["result"]["staged"]["has_vector"] is True
    assert final["result"]["vector"]["feature_count"] == 2
    assert state["consumed"] == 10


def test_enhancement_preset_skip_and_auto_fallback(pipeline_env):
    client, _state = pipeline_env

    # 关闭 auto_vectorize：第 4 阶段 skipped
    r1 = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "超分增强",
            "ai_mode": "platform",
            "auto_vectorize": "false",
        },
    )
    assert r1.status_code == 200
    f1 = _poll_until_done(client, r1.json()["job_id"])
    assert f1["state"] == "completed"
    assert f1["stages"][3]["status"] == "skipped"
    assert f1["result"]["staged"]["has_vector"] is False

    # 开启 auto_vectorize：走预检智能兜底，不崩溃
    r2 = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "超分增强并智能提取",
            "ai_mode": "platform",
            "auto_vectorize": "true",
        },
    )
    assert r2.status_code == 200
    f2 = _poll_until_done(client, r2.json()["job_id"])
    assert f2["state"] == "completed"
    assert f2["stages"][3]["status"] in {"done", "error"}
    assert f2["result"]["staged"]["raster_id"]


def test_quota_402_precheck_and_zero_deduct_on_upstream_failure(pipeline_env, monkeypatch):
    client, state = pipeline_env
    state["remaining"] = 5

    r_low = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "测试余额不足",
            "ai_mode": "platform",
            "auto_vectorize": "false",
        },
    )
    assert r_low.status_code == 402
    assert r_low.json()["detail"]["code"] == "QUOTA_EXCEEDED"
    assert state["consumed"] == 0

    state["remaining"] = 50

    async def _fail_gen(**_kwargs):
        raise pipeline_engine.AiImageUpstreamError("上游异常", status_code=502)

    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _fail_gen)
    r_fail = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "测试上游失败不扣费",
            "ai_mode": "platform",
            "auto_vectorize": "false",
        },
    )
    assert r_fail.status_code == 200
    f_fail = _poll_until_done(client, r_fail.json()["job_id"])
    assert f_fail["state"] == "failed"
    assert state["consumed"] == 0


def test_custom_mode_zero_quota_ssrf_and_token_redaction(pipeline_env, monkeypatch):
    client, state = pipeline_env
    secret_tok = "sk-user-custom-secret-99999"

    # SSRF / 明文 http 拦截
    bad = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "ssrf",
            "ai_mode": "custom",
            "api_url": "http://127.0.0.1:8080/v1/images/edits",
            "api_token": secret_tok,
        },
    )
    assert bad.status_code == 400

    # 自定义成功：0 平台额度扣减且响应不含 token
    ok = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "custom ok",
            "ai_mode": "custom",
            "api_url": "https://custom.example.com/v1/images/edits",
            "api_token": secret_tok,
            "auto_vectorize": "false",
        },
    )
    assert ok.status_code == 200
    f_ok = _poll_until_done(client, ok.json()["job_id"])
    assert f_ok["state"] == "completed"
    assert state["consumed"] == 0
    assert secret_tok not in json.dumps(f_ok)

    # 自定义异常包含 token 时必须脱敏
    async def _leak_gen(**_kwargs):
        raise ValueError(f"upstream echoed {secret_tok}")

    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _leak_gen)
    r_leak = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "leak test",
            "ai_mode": "custom",
            "api_url": "https://custom.example.com/v1/images/edits",
            "api_token": secret_tok,
            "auto_vectorize": "false",
        },
    )
    assert r_leak.status_code == 200
    f_leak = _poll_until_done(client, r_leak.json()["job_id"])
    assert f_leak["state"] == "failed"
    assert secret_tok not in json.dumps(f_leak)
    assert "***" in f_leak["error"]


def test_owner_isolation_and_cancel_and_zero_feature_graceful_fallback(pipeline_env, monkeypatch):
    client, state = pipeline_env

    # 阶段 4 零要素：仍 completed 并保留 GeoTIFF + warning
    async def _plain_white(**_kwargs):
        img = _make_png_bytes(64, 64, (255, 255, 255))
        return {
            "image_bytes": img,
            "width": 64,
            "height": 64,
            "mime_type": "image/png",
            "size_bytes": len(img),
            "preview_data_url": "data:image/jpeg;base64,white",
            "protocol_used": "openai_edits",
            "text_note": "",
        }

    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _plain_white)
    r_zero = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "croplandParcel",
            "prompt": "无高饱和地块测试",
            "ai_mode": "platform",
            "auto_vectorize": "true",
        },
    )
    assert r_zero.status_code == 200
    job_id = r_zero.json()["job_id"]
    f_zero = _poll_until_done(client, job_id)
    assert f_zero["state"] == "completed"
    assert f_zero["result"]["staged"]["has_vector"] is False
    assert f_zero["warning"]
    raster_id = f_zero["result"]["staged"]["raster_id"]

    # 切换至游客 B：读任务/取消/下载矢量均 404
    state["user"] = {"username": "guest_b", "role": "guest", "guest_uid": "guest_uid_b"}
    assert client.get(f"/api/georef/pipeline/{job_id}").status_code == 404
    assert client.post(f"/api/georef/pipeline/{job_id}/cancel").status_code == 404
    assert client.get(f"/api/georef/staged/{raster_id}/vector").status_code == 404

    # 取消在途任务：不扣额度
    consumed_before = state["consumed"]

    async def _slow_gen(**_kwargs):
        await asyncio.sleep(5)
        raise AssertionError("should have been cancelled")

    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _slow_gen)
    r_slow = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "slow cancel test",
            "ai_mode": "platform",
            "auto_vectorize": "false",
        },
    )
    assert r_slow.status_code == 200
    slow_id = r_slow.json()["job_id"]
    cancel = client.post(f"/api/georef/pipeline/{slow_id}/cancel")
    assert cancel.status_code == 200
    assert cancel.json()["state"] == "cancelled"
    assert state["consumed"] == consumed_before


def test_ttl_40min_and_checkpoint_resume_skip_stages_without_double_charge(pipeline_env, monkeypatch):
    from domains.tiles.georef import pipeline_checkpoint

    client, state = pipeline_env
    assert pipeline_engine.PIPELINE_JOB_TTL_SECONDS == 2400
    assert raster_cache.STAGED_TTL_SECONDS == 2400
    assert pipeline_checkpoint.CHECKPOINT_TTL_SECONDS == 2400

    export_calls = 0
    gen_calls = 0
    restore_calls = 0
    fail_mode = {"gen": False, "restore": False, "vec": False}
    orig_export = pipeline_engine.export_png
    orig_restore = pipeline_engine.restore_geotiff
    orig_vec = pipeline_engine.vectorize_raster

    async def _counted_export(tpl, plan, basemap_name="", exported_at=""):
        nonlocal export_calls
        export_calls += 1
        return await orig_export(tpl, plan, basemap_name=basemap_name, exported_at=exported_at)

    async def _counted_gen(**kwargs):
        nonlocal gen_calls
        gen_calls += 1
        if fail_mode["gen"]:
            raise pipeline_engine.AiImageUpstreamError("gen timeout", status_code=504)
        img = _make_parcel_png_bytes(64, 64)
        return {
            "image_bytes": img,
            "width": 64,
            "height": 64,
            "mime_type": "image/png",
            "size_bytes": len(img),
            "preview_data_url": "data:image/jpeg;base64,resume-gen",
            "protocol_used": kwargs.get("protocol") or "openai_edits",
            "text_note": "",
        }

    def _counted_restore(img_bytes, meta):
        nonlocal restore_calls
        restore_calls += 1
        if fail_mode["restore"]:
            raise ValueError("restore failed temporarily")
        return orig_restore(img_bytes, meta)

    def _counted_vec(tif_bytes, cfg, meta):
        if fail_mode["vec"]:
            raise ValueError("vec failed temporarily")
        return orig_vec(tif_bytes, cfg, meta)

    monkeypatch.setattr(pipeline_engine, "export_png", _counted_export)
    monkeypatch.setattr(pipeline_engine, "generate_image_via_api", _counted_gen)
    monkeypatch.setattr(pipeline_engine, "restore_geotiff", _counted_restore)
    monkeypatch.setattr(pipeline_engine, "vectorize_raster", _counted_vec)

    # 1) generate 失败 → resume from generate 跳过 prepare
    fail_mode["gen"] = True
    r1 = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "croplandParcel",
            "prompt": "提取耕地",
            "ai_mode": "platform",
            "auto_vectorize": "true",
        },
    )
    j1 = r1.json()["job_id"]
    f1 = _poll_until_done(client, j1)
    assert f1["state"] == "failed"
    assert f1["resumable"] is True
    assert f1["resume_from_stage"] == "generate"
    assert f1["resume_expires_in_sec"] > 0
    assert export_calls == 1 and gen_calls == 1 and state["consumed"] == 0

    # 2) resume from generate 成功，但在 restore 失败 → resume from restore 零生图调用、零重复扣费
    fail_mode["gen"] = False
    fail_mode["restore"] = True
    r2 = client.post(f"/api/georef/pipeline/{j1}/resume", data={})
    assert r2.status_code == 200
    j2 = r2.json()["job_id"]
    f2 = _poll_until_done(client, j2)
    assert f2["state"] == "failed"
    assert f2["resumable"] is True
    assert f2["resume_from_stage"] == "restore"
    assert export_calls == 1 and gen_calls == 2 and restore_calls == 1
    assert state["consumed"] == 10

    fail_mode["restore"] = False
    fail_mode["vec"] = True
    r3 = client.post(f"/api/georef/pipeline/{j2}/resume", data={})
    assert r3.status_code == 200
    j3 = r3.json()["job_id"]
    f3 = _poll_until_done(client, j3)
    assert f3["state"] == "completed"
    assert f3["stages"][3]["status"] == "error"
    assert f3["resumable"] is True
    assert f3["resume_from_stage"] == "vectorize"
    assert export_calls == 1 and gen_calls == 2 and restore_calls == 2
    assert state["consumed"] == 10  # 零重复扣费！

    # 3) resume from vectorize 复用 staged_raster_id，不重新 prepare/generate/restore
    fail_mode["vec"] = False
    r4 = client.post(f"/api/georef/pipeline/{j3}/resume", data={"from_stage": "vectorize"})
    assert r4.status_code == 200
    j4 = r4.json()["job_id"]
    f4 = _poll_until_done(client, j4)
    assert f4["state"] == "completed"
    assert f4["stages"][3]["status"] == "done"
    assert f4["result"]["staged"]["raster_id"] == f3["result"]["staged"]["raster_id"]
    assert export_calls == 1 and gen_calls == 2 and restore_calls == 2
    assert state["consumed"] == 10

    # 4) 跨用户 resume 返回 404
    state["user"] = {"username": "guest_b", "role": "guest", "guest_uid": "guest_uid_b"}
    assert client.post(f"/api/georef/pipeline/{j1}/resume", data={}).status_code == 404
    state["user"] = {"username": "guest_a", "role": "guest", "guest_uid": "guest_uid_a"}

    # 5) 过期检查点返回 410 GEOREF_CHECKPOINT_EXPIRED
    pipeline_checkpoint.delete_checkpoint(j1)
    r_exp = client.post(f"/api/georef/pipeline/{j1}/resume", data={})
    assert r_exp.status_code == 410
    assert r_exp.json()["detail"]["code"] == "GEOREF_CHECKPOINT_EXPIRED"

    # 6) 自定义 API 续跑 generate 必须重新提供凭证，且检查点对象不含 token/url
    secret_tok = "sk-custom-resume-secret-xyz"
    fail_mode["gen"] = True
    r_cust = client.post(
        "/api/georef/pipeline/start",
        data={
            "source_mode": "basemap",
            "tile_url_template": "https://tiles.example.com/{z}/{x}/{y}.png",
            "bbox": "113.9,34.8,113.91,34.81",
            "max_edge": "1024",
            "task_preset": "superResolution",
            "prompt": "custom resume",
            "ai_mode": "custom",
            "api_url": "https://custom.example.com/v1/images/edits",
            "api_token": secret_tok,
            "auto_vectorize": "false",
        },
    )
    jc = r_cust.json()["job_id"]
    fc = _poll_until_done(client, jc)
    assert fc["state"] == "failed" and fc["resume_from_stage"] == "generate"
    cp = pipeline_checkpoint.get_checkpoint(jc, "guest_uid_a")
    assert cp is not None
    assert secret_tok not in repr(cp)
    assert "custom.example.com" not in repr(cp)
    assert client.post(f"/api/georef/pipeline/{jc}/resume", data={}).status_code == 400

    # 7) 克隆检查点失败不得遗留孤儿 queued 任务占用用户并发槽位
    monkeypatch.setattr(pipeline_router, "clone_checkpoint_for_resume", lambda *_a, **_kw: None)
    r_clone_fail = client.post(f"/api/georef/pipeline/{j3}/resume", data={"from_stage": "vectorize"})
    assert r_clone_fail.status_code == 410
    assert pipeline_engine.count_active_jobs("guest_uid_a") == (0, 0)

    # 8) 运行中任务续跑返回 409
    job_active = pipeline_engine.create_pipeline_job(owner_subject="guest_uid_a", auto_vectorize=False, quota_cost=0)
    r_409 = client.post(f"/api/georef/pipeline/{job_active.job_id}/resume", data={})
    assert r_409.status_code == 409
    assert r_409.json()["detail"]["code"] == "GEOREF_PIPELINE_RUNNING"
