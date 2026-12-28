"""2026-12-24 全栈深度体检专项回归测试。"""

from __future__ import annotations

import asyncio
import inspect
import json
import struct
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import numpy as np
import pytest
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from shapely.geometry import Point, Polygon

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _make_glb_bytes(gltf_dict: dict) -> bytes:
    """构造仅含 JSON chunk 的最小合法 GLB 字节流。"""
    json_bytes = json.dumps(gltf_dict).encode("utf-8")
    pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * pad
    total_len = 12 + 8 + len(json_bytes)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    chunk_header = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    return header + chunk_header + json_bytes


def test_model3d_engine_dag_visited_guard_prevents_exponential_traversal():
    """共享子节点 DAG（菱形 30 层 = 2^30 路径）必须在毫秒级完成而非指数爆炸。"""
    from domains.tiles.georef.model3d_engine import _parse_glb_enu_bounds

    nodes = []
    depth = 28
    for i in range(depth):
        nodes.append({"children": [i + 1, i + 1]})
    nodes.append({"mesh": 0})
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": nodes,
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"min": [0, 0, 0], "max": [1, 2, 3]}],
    }
    lo, hi = _parse_glb_enu_bounds(_make_glb_bytes(gltf))
    assert np.all(np.isfinite(lo))
    assert np.all(np.isfinite(hi))
    # glTF Y-up [x, y, z] -> ENU (East=x, North=-z, Up=y)
    assert lo.tolist() == pytest.approx([0.0, -3.0, 0.0])
    assert hi.tolist() == pytest.approx([1.0, 0.0, 2.0])


def test_vector_engine_restores_rfc7946_ccw_exterior_ring():
    """投影（含 Y 轴翻转）后外环必须为逆时针（signed area > 0）。"""
    import numpy as np
    from rasterio.io import MemoryFile
    from rasterio.transform import Affine
    from domains.tiles.georef.vectorize_engine import (
        VectorizeClassGroup,
        VectorizeConfig,
        vectorize_raster,
    )

    arr = np.zeros((64, 64, 3), dtype=np.uint8)
    arr[12:52, 12:52] = (239, 68, 68)
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            width=64,
            height=64,
            count=3,
            dtype="uint8",
            crs="EPSG:3857",
            transform=Affine(10.0, 0.0, 12900000.0, 0.0, -10.0, 4850000.0),
            photometric="RGB",
        ) as dst:
            dst.write(np.transpose(arr, (2, 0, 1)))
        tif_bytes = mem.read()

    cfg = VectorizeConfig(
        mode="rgb_direct",
        classes=[VectorizeClassGroup(class_id="building", class_cn="建筑", colors=["#ef4444"])],
        morph_clean=False,
        smooth_contour=False,
        simplify_px=0.0,
        min_area_m2=10.0,
    )
    out_bytes, stats = vectorize_raster(tif_bytes, cfg)
    assert stats["feature_count"] == 1
    out = json.loads(out_bytes.decode("utf-8"))
    coords = out["features"][0]["geometry"]["coordinates"][0]
    area = 0.0
    for i in range(len(coords) - 1):
        x1, y1 = coords[i][:2]
        x2, y2 = coords[i + 1][:2]
        area += (x1 * y2 - x2 * y1)
    assert area > 0, f"外环应为逆时针 (CCW)，实际 signed area={area}"


def test_spatial_aggregation_flat_top_hexbin_no_overlap_and_convex_hull():
    """平顶 Hexbin 邻格无重叠；convex_hull 对 GeometryCollection 正常工作。"""
    from api.spatial.operations.aggregation import do_spatial_aggregation
    from api.spatial.operations.convex_hull import do_convex_hull
    from shapely.geometry import shape

    res = do_spatial_aggregation(
        [Point(500.0, 500.0), Point(1800.0, 1400.0), Point(3200.0, 600.0)],
        bbox=[0.0, 0.0, 4000.0, 3000.0],
        grid_type="hexbin",
        grid_size=1000.0,
    )
    polys = [shape(f["geometry"]) for f in res["features"]]
    assert len(polys) >= 2
    for i in range(min(len(polys), 30)):
        for j in range(i + 1, min(len(polys), 30)):
            inter_area = polys[i].intersection(polys[j]).area
            min_area = min(polys[i].area, polys[j].area)
            assert inter_area <= min_area * 1e-4, "相邻平顶六边形不应显著重叠"

    hull_fc = do_convex_hull([Point(0, 0), Point(2, 0), Point(1, 2), Polygon([(0, 0), (1, 0), (0, 1)])])
    hull_geom = shape(hull_fc["features"][0]["geometry"])
    assert hull_geom.geom_type == "Polygon"
    # 顶点 (0,0)-(2,0)-(1,2)-(0,1) 的凸包面积为 2.5
    assert hull_geom.area == pytest.approx(2.5, abs=1e-6)


def test_crs_service_rejects_excessive_bands():
    """reproject_geotiff_bytes 应拒绝超过 MAX_RASTER_BANDS 的畸形 GeoTIFF。"""
    from core import crs_service

    band_count = crs_service.MAX_RASTER_BANDS + 1
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=4,
            width=4,
            count=band_count,
            dtype="uint8",
            crs="EPSG:4326",
            transform=from_origin(116.0, 40.0, 0.01, 0.01),
        ) as dst:
            dst.write(np.zeros((band_count, 4, 4), dtype="uint8"))
        tif_bytes = mem.read()

    with pytest.raises(crs_service.UnsupportedRasterError, match="波段数超过上限"):
        crs_service.reproject_geotiff_bytes(tif_bytes, target_crs="EPSG:3857")


def test_monitor_stream_logs_accepts_request_parameter():
    """monitor.stream_logs 必须显式接收 request: Request，避免 NameError。"""
    from api.monitor import stream_logs

    sig = inspect.signature(stream_logs)
    assert "request" in sig.parameters


def test_net_guard_blocks_cgnat_and_ipv6_zone():
    """CGNAT 100.64.0.0/10 与带 %zone 的 IPv6 必须被判定为内网/不安全地址。"""
    from core.net_guard import is_private_ip

    assert is_private_ip("100.64.0.1") is True
    assert is_private_ip("100.127.255.254") is True
    assert is_private_ip("fe80::1%eth0") is True
    assert is_private_ip("1.1.1.1") is False


def test_verification_non_ascii_and_daily_limit(tmp_path, monkeypatch):
    """非 ASCII 验证码比对不得抛 TypeError/500，且过期记录不绕过每日发码上限。"""
    import sqlite3
    from contextlib import contextmanager

    from api.auth import db as auth_db
    from api.auth import schema as auth_schema
    from api.auth import verification

    db_file = tmp_path / "verify.db"
    conn = sqlite3.connect(str(db_file), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    monkeypatch.setattr(auth_db, "AUTH_DB_PATH", db_file)
    monkeypatch.setattr(auth_schema, "AUTH_DB_PATH", db_file)
    auth_schema.init_auth_tables_sync(conn)
    conn.commit()

    @contextmanager
    def _fake_db_conn():
        yield conn

    monkeypatch.setattr(verification, "_db_connection", _fake_db_conn)
    try:
        # 构造已存在且已过期的当日发码记录达到上限
        email = "audit-limit@example.com"
        now = verification._utc_now()
        old_today = verification._iso(now.replace(hour=0, minute=1, second=0, microsecond=0))
        expired = verification._iso(now.replace(hour=0, minute=6, second=0, microsecond=0))
        for i in range(verification.VERIFICATION_DAILY_LIMIT):
            conn.execute(
                """
                INSERT INTO email_verification_codes (email, code, purpose, created_at, expires_at, used)
                VALUES (?, ?, 'register', ?, ?, 1)
                """,
                (email, f"{i:06d}", old_today, expired),
            )
        future = verification._iso(now.replace(year=now.year + 1))
        conn.execute(
            """
            INSERT INTO email_verification_codes (email, code, purpose, created_at, expires_at, used)
            VALUES (?, ?, 'bind_email', ?, ?, 1)
            """,
            ("nonascii@example.com", "123456", old_today, future),
        )
        conn.commit()

        rl = verification.rate_limit_check(email)
        assert rl["allowed"] is False

        # 非 ASCII 输入不应引发 TypeError
        assert verification.is_email_verified_for_purpose("nonascii@example.com", "bind_email", "验证码") is False
    finally:
        conn.close()


def test_throttle_bucket_sweep_enforces_cap():
    """登录失败桶数量超过上限时 _sweep_if_needed 必须回收至上限内。"""
    from api.auth import throttle

    with throttle._lock:
        throttle._buckets.clear()
        old_ts = throttle._now() - throttle.WINDOW_SECONDS - 10
        cap = throttle._MAX_TRACKED_BUCKETS
        for i in range(cap + 25):
            throttle._buckets[f"ip:10.0.0.{i}"] = {"fails": [old_ts], "locked_until": 0.0}
        throttle._sweep_if_needed()
        assert len(throttle._buckets) <= cap
        throttle._buckets.clear()


def test_agent_upstream_handles_string_error_and_null_delta(monkeypatch):
    """上游 SSE 返回非 dict chunk、delta=null 或字符串 error 时不得崩溃。"""
    from api.agent_chat import upstream

    lines = [
        'data: "noise-string"',
        'data: {"choices":[{"delta":null,"finish_reason":null}]}',
        'data: {"error":"rate limit exceeded"}',
        "data: [DONE]",
    ]

    class FakeResp:
        status_code = 200
        headers = {"content-type": "text/event-stream"}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_lines(self):
            for ln in lines:
                yield ln

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def stream(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr(upstream.httpx, "AsyncClient", FakeClient)

    request = MagicMock(is_disconnected=AsyncMock(return_value=False))

    async def run():
        events = []
        async for evt in upstream._iter_upstream_chat_events(
            request,
            base_url="https://api.example.com/v1",
            api_keys=["test-key"],
            model="test-model",
            messages=[{"role": "user", "content": "hi"}],
            timeout_seconds=10,
            max_tokens=64,
            temperature=0.5,
        ):
            events.append(evt)
        return events

    events = asyncio.run(run())
    assert any(evt.get("type") == "error" and "rate limit exceeded" in str(evt.get("message", "")) for evt in events)


def test_agent_default_proxy_stream_does_not_force_tool_choice_without_tools(monkeypatch):
    """default-proxy/stream 在 tools=None 时不得把 tool_choice 强制改成 'auto'。"""
    from api.agent_chat import routes as agent_routes
    from api.agent_chat.schemas import AgentChatRequest

    captured: dict = {}

    async def fake_iter_events(*args, **kwargs):
        captured.update(kwargs)
        yield {"type": "_done"}

    monkeypatch.setattr(
        agent_routes,
        "_get_default_ai_config_sync",
        lambda: {
            "is_configured": True,
            "api_key": "test-key",
            "base_url": "https://api.example.com/v1",
            "model": "test-model",
            "extra_body": {},
        },
    )
    monkeypatch.setattr(agent_routes, "_resolve_location_context", AsyncMock(return_value=""))
    monkeypatch.setattr(agent_routes, "_record_agent_call_safe", AsyncMock(return_value=None))
    monkeypatch.setattr(agent_routes, "_iter_upstream_chat_events", fake_iter_events)

    payload = AgentChatRequest(message="hello", tools=None, tool_choice=None)
    session = {"username": "tester", "role": "registered"}

    async def run():
        resp = await agent_routes.agent_chat_default_proxy_stream(
            payload,
            MagicMock(),
            session=session,
        )
        chunks = [chunk async for chunk in resp.body_iterator]
        if agent_routes._BACKGROUND_TASKS:
            await asyncio.gather(*list(agent_routes._BACKGROUND_TASKS), return_exceptions=True)
        return chunks

    chunks = asyncio.run(run())
    assert any("[DONE]" in str(c) for c in chunks)
    assert captured["tools"] is None
    assert captured["tool_choice"] is None


def test_admin_archive_and_delete_sessions_sync_uses_sql_and_values(monkeypatch):
    """admin._archive_and_delete_sessions_sync 必须兼容 _build_where_clause 返回的 sql/values。"""
    import sqlite3
    from contextlib import contextmanager

    from api import admin
    from api.auth import session_archive

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute(
        "CREATE TABLE sessions (token TEXT PRIMARY KEY, role TEXT, guest_uid TEXT, guest_device_id TEXT)"
    )
    conn.execute(
        "INSERT INTO sessions (token, role, guest_uid, guest_device_id) VALUES (?, ?, ?, ?)",
        ("tok-1", "guest", "guid-1", "dev-1"),
    )
    conn.commit()

    archived_tokens: list[str] = []

    @contextmanager
    def _fake_db_conn():
        yield conn

    def _fake_archive(c, tokens, reason):
        archived_tokens.extend(tokens)
        c.executemany("DELETE FROM sessions WHERE token = ?", [(t,) for t in tokens])

    monkeypatch.setattr(admin, "_db_connection", _fake_db_conn)
    monkeypatch.setattr(session_archive, "archive_and_delete_tokens_locked", _fake_archive)
    try:
        res = admin._archive_and_delete_sessions_sync({"token": "tok-1"})
        assert res["affected"] == 1
        assert archived_tokens == ["tok-1"]
        assert len(res["session_sigs"]) == 1
        assert res["guest_contexts"] == [{"guest_uid": "guid-1", "guest_device_id": "dev-1"}]
    finally:
        conn.close()


def test_statistics_admin_list_visit_events_count_matches_row_filter(monkeypatch):
    """admin_list_visit_events 的 total 必须与列表查询使用同一 WHERE 口径。"""
    import sqlite3
    from contextlib import contextmanager

    from api import statistics

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """
        CREATE TABLE visit_tracking_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT,
            coord_source TEXT,
            geo_permission TEXT,
            supabase_sync_status TEXT
        )
        """
    )
    conn.executemany(
        """
        INSERT INTO visit_tracking_events (username, coord_source, geo_permission, supabase_sync_status)
        VALUES (?, ?, ?, ?)
        """,
        [
            ("alice", "ip", "granted", "synced"),
            ("alice2", "ip", "granted", "synced"),
            ("bob", "gps", "denied", "pending"),
        ],
    )
    conn.commit()

    @contextmanager
    def _fake_db_conn():
        yield conn

    monkeypatch.setattr(statistics, "_db_connection", _fake_db_conn)
    try:
        res = asyncio.run(
            statistics.admin_list_visit_events(
                limit=100,
                offset=0,
                username="alice",
                coord_source="",
                geo_permission="",
                sync_status="",
                _session={"username": "admin", "role": "admin"},
            )
        )
        assert len(res["data"]) == 1
        assert res["total"] == 1
        assert res["data"][0]["username"] == "alice"
    finally:
        conn.close()


def test_ip_geo_singleflight_cancellation_does_not_hang_follower(monkeypatch):
    """leader 协程被取消时，follower 等待的 future 必须结束而不是永久挂起。"""
    from services.ip_geo import IpGeoService, _cache

    _cache.clear()
    svc = IpGeoService()

    async def run():
        started = asyncio.Event()
        gate = asyncio.Event()

        async def slow_locate(ip: str, *, prefer_amap: bool, key: str):
            started.set()
            await gate.wait()
            return None

        monkeypatch.setattr(svc, "_locate_uncached", slow_locate)

        leader = asyncio.create_task(svc.locate("8.8.4.4", use_cache=False))
        await started.wait()
        follower = asyncio.create_task(svc.locate("8.8.4.4", use_cache=False))
        await asyncio.sleep(0)

        leader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leader

        with pytest.raises((asyncio.CancelledError, Exception)):
            await asyncio.wait_for(follower, timeout=1.0)
        assert "8.8.4.4|amap" not in svc._inflight

    asyncio.run(run())


def test_georef_probe_zoom_valid_rejects_transparent_tiles(monkeypatch):
    """全透明的纯色瓦片（RGBA / LA / P+transparency）必须被判定为无效层级。"""
    import io
    from PIL import Image
    from domains.tiles.georef import georef_engine

    def make_png(mode: str, color, **save_kwargs) -> bytes:
        buf = io.BytesIO()
        Image.new(mode, (4, 4), color).save(buf, format="PNG", **save_kwargs)
        return buf.getvalue()

    transparent_rgba = make_png("RGBA", (0, 0, 0, 0))
    transparent_la = make_png("LA", (0, 0))
    p_img = Image.new("P", (4, 4), 0)
    p_img.putpalette([0, 0, 0] * 256)
    p_buf = io.BytesIO()
    p_img.save(p_buf, format="PNG", transparency=0)
    transparent_p = p_buf.getvalue()
    opaque_rgba = make_png("RGBA", (12, 34, 56, 255))

    bbox = (113.900, 34.800, 113.905, 34.805)

    for label, tile_bytes, expected in (
        ("rgba-transparent", transparent_rgba, False),
        ("la-transparent", transparent_la, False),
        ("p-transparent", transparent_p, False),
        ("rgba-opaque", opaque_rgba, True),
    ):
        async def fake_fetch(client, url, semaphore, retries, timeout, stats=None, _b=tile_bytes):
            return _b

        monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)
        result = asyncio.run(
            georef_engine._probe_zoom_valid(
                None,
                "https://tiles.example.com/{z}/{x}/{y}.png",
                bbox,
                zoom=18,
                semaphore=asyncio.Semaphore(2),
            )
        )
        assert result is expected, f"{label} expected {expected}, got {result}"


def test_georef_restore_strips_mime_params_and_checks_magic():
    """restore 必须剥离 MIME 参数并无条件校验文件魔数，拒绝伪造 image/png。"""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.auth import require_api_access_or_guest_noconsume
    from domains.tiles.georef import router as georef_router

    app = FastAPI()
    app.include_router(georef_router.router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {"username": "magic-tester", "role": "registered"}

    with TestClient(app) as client:
        resp = client.post(
            "/api/georef/restore",
            files={"image": ("fake.png", b"NOT_A_REAL_PNG_BODY", "image/png; charset=utf-8")},
        )
    assert resp.status_code == 400
    assert "PNG / JPEG / WebP" in resp.json()["detail"]


def test_buffer_and_multi_ring_buffer_quad_segs_64_and_finite_validation():
    """buffer 与 multi_ring_buffer 均须保持 quad_segs=64 精度，且拒绝 NaN/inf 距离。"""
    from api.spatial.operations.buffer import do_buffer
    from api.spatial.operations.multi_ring_buffer import do_multi_ring_buffer

    buf_fc = do_buffer([Point(0.0, 0.0)], 100.0)
    assert len(buf_fc["features"][0]["geometry"]["coordinates"][0]) == 257

    ring_fc = do_multi_ring_buffer([Point(0.0, 0.0)], [50.0, 100.0])
    outer_ring_coords = ring_fc["features"][-1]["geometry"]["coordinates"][0]
    assert len(outer_ring_coords) == 257

    for bad_dist in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValueError, match="有限正数"):
            do_multi_ring_buffer([Point(0.0, 0.0)], [bad_dist])


def test_download_conditional_update_does_not_overwrite_cancelled(tmp_path, monkeypatch):
    """并发取消后，update_task_if_active 与 _process_download_task 不得把 cancelled 覆盖为 success。"""
    from types import SimpleNamespace
    from sqlmodel import SQLModel, create_engine
    from domains.tiles.download import download as tile_dl
    from domains.tiles.download import download_task

    engine = create_engine(f"sqlite:///{tmp_path / 'tasks.db'}", echo=False)
    SQLModel.metadata.create_all(engine)
    monkeypatch.setattr(download_task, "_engine", engine)

    download_task.create_task("t-cancel-race", file_path=str(tmp_path / "out.tif"), username="alice", tile_count=4)
    download_task.update_task("t-cancel-race", status="cancelled", message="用户取消")
    assert download_task.update_task_if_active(
        "t-cancel-race",
        status="success",
        progress=100,
        tiles_downloaded=4,
        message="Ready",
    ) is False
    assert download_task.get_task("t-cancel-race").status == "cancelled"

    download_task.create_task("t-worker-race", file_path=str(tmp_path / "worker.tif"), username="alice", tile_count=4)
    out_file = tmp_path / "worker.tif"
    out_file.write_bytes(b"tif")
    refunds = []

    monkeypatch.setattr(tile_dl, "_normalize_bbox", lambda bbox, crs: (0.0, 0.0, 1.0, 1.0))

    async def fake_build(*args, **kwargs):
        # 模拟在写回 success 前另一请求已将 DB 行置为 cancelled（内存标志未触发）
        download_task.update_task("t-worker-race", status="cancelled", message="并发取消")
        return {"downloaded_tiles": 4, "tile_count": 4, "resampled": False}

    monkeypatch.setattr(tile_dl, "build_geotiff_from_tiles", fake_build)
    monkeypatch.setattr(
        tile_dl,
        "_refund_api_quota_sync",
        lambda username, role, **kwargs: refunds.append((username, role, kwargs)),
    )
    monkeypatch.setattr(tile_dl, "_cancelled_tasks", {})

    payload = SimpleNamespace(
        tile_url_template="https://tiles.example/{z}/{x}/{y}.png",
        bbox=[0.0, 0.0, 1.0, 1.0],
        bbox_crs="EPSG:4326",
        zoom=10,
        resolution_m=None,
        resample_to_target=False,
        clip_to_extent=False,
    )
    asyncio.run(
        tile_dl._process_download_task(
            "t-worker-race",
            payload,
            str(out_file),
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=2,
        )
    )
    assert download_task.get_task("t-worker-race").status == "cancelled"
    assert not out_file.exists()
    assert refunds == [("alice", "registered", {"amount": 2, "quota_subject": "alice"})]


def test_tile_engine_resizes_non_uint8_multiband_tile():
    """非 uint8 多波段瓦片缩放不得因 PIL Image.fromarray(hwc) 抛 TypeError。"""
    from domains.tiles.download import tile_engine

    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=256,
            width=256,
            count=3,
            dtype="uint16",
            crs="EPSG:3857",
            transform=from_origin(0.0, 0.0, 1.0, 1.0),
        ) as dst:
            arr = np.full((3, 512, 512), 1000, dtype=np.uint16)
            tile_engine._write_tile_array(dst, arr, 0, 0, 0, 0, 256)
            written = dst.read()
    assert written.shape == (3, 256, 256)
    assert written.dtype == np.uint16
    assert int(written.min()) == 1000


def test_agent_upstream_non_sse_utf8_over_limit_errors(monkeypatch):
    """非 SSE 响应按 UTF-8 字节数超过 1 MiB 时必须报错而非静默截断 JSON。"""
    from api.agent_chat import upstream

    # 400,000 个中文字符 = 400,000 chars，但 UTF-8 占 1,200,000 bytes > 1,048,576
    oversized_line = '{"choices":[{"message":{"content":"' + ("测" * 400_000) + '"}}]}'
    assert len(oversized_line) < 1_048_576
    assert len(oversized_line.encode("utf-8")) > 1_048_576

    class FakeResp:
        status_code = 200
        headers = {"content-type": "application/json"}

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_lines(self):
            yield oversized_line

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        def stream(self, *args, **kwargs):
            return FakeResp()

    monkeypatch.setattr(upstream.httpx, "AsyncClient", FakeClient)
    request = MagicMock(is_disconnected=AsyncMock(return_value=False))

    async def run():
        return [
            evt
            async for evt in upstream._iter_upstream_chat_events(
                request,
                base_url="https://api.example.com/v1",
                api_keys=["test-key"],
                model="test-model",
                messages=[{"role": "user", "content": "hi"}],
                timeout_seconds=10,
                max_tokens=64,
                temperature=0.5,
            )
        ]

    events = asyncio.run(run())
    assert any(evt.get("type") == "error" and "超过 1MB" in str(evt.get("message", "")) for evt in events)


def test_agent_user_config_allows_clearing_extra_body(monkeypatch):
    """_upsert_agent_user_config_sync 传入 extra_body=None 时必须清空库中 extra_body。"""
    import sqlite3
    from contextlib import contextmanager
    from api.agent_chat import db as agent_db

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.row_factory = sqlite3.Row

    @contextmanager
    def _fake_db_conn():
        yield conn

    monkeypatch.setattr(agent_db, "_db_connection", _fake_db_conn)
    monkeypatch.setattr(agent_db, "_ensure_agent_chat_tables_ready_gen", -1)
    try:
        agent_db._upsert_agent_user_config_sync("alice", {"extra_body": {"enable_thinking": True}})
        row = agent_db._read_agent_user_config_row_sync("alice")
        assert row is not None and row["extra_body"] is not None

        saved = agent_db._upsert_agent_user_config_sync("alice", {"extra_body": None})
        row_after = agent_db._read_agent_user_config_row_sync("alice")
        assert row_after is not None and row_after["extra_body"] is None
        assert saved["provider_overrides"]["extra_body"] is None
    finally:
        conn.close()


def test_model3d_engine_detects_web_mercator_via_pyproj_crs():
    """model3d_engine 应通过 pyproj CRS 识别 Web Mercator（含小写/别名），并应用 cos(lat) 缩放。"""
    import math
    from domains.tiles.georef.metadata import GeorefMetadata
    from domains.tiles.georef.model3d_engine import restore_model3d_tileset

    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"min": [0, 0, 0], "max": [1, 1, 1]}],
    }
    meta = GeorefMetadata(
        crs="epsg:900913",
        crs_wkt="",
        x0=12900000.0,
        y0=4850000.0,
        width_m=1000.0,
        height_m=1000.0,
        out_w=1000,
        out_h=1000,
    )
    res = restore_model3d_tileset(_make_glb_bytes(gltf), meta)
    expected_scale = math.cos(math.radians(res["center_lat"]))
    assert res["true_width_m"] == pytest.approx(1000.0 * expected_scale, rel=1e-6)
    assert res["true_width_m"] < 900.0


def test_tile_download_rejects_excessive_tile_count(monkeypatch):
    """单次下载瓦片数超过上限 10,000 时必须返回 400。"""
    from fastapi import HTTPException
    from domains.tiles.download import download as tile_dl
    from domains.tiles.download.download import CreateDownloadTaskRequest, create_download_task

    monkeypatch.setattr(tile_dl, "_validate_tile_template_async", AsyncMock(return_value=None))

    req = CreateDownloadTaskRequest(
        tile_url_template="https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        bbox=[115.0, 39.0, 118.0, 41.0],
        zoom=14,
    )
    bg = MagicMock()
    user = {"username": "tester", "role": "admin"}

    async def run():
        with pytest.raises(HTTPException) as exc:
            await create_download_task(req, bg, _current_user=user)
        return exc.value

    err = asyncio.run(run())
    assert err.status_code == 400
    assert "超过系统上限" in str(err.detail)
