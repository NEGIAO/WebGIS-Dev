#!/usr/bin/env python3
"""
后端热点性能基准脚本（开发期运行，不进入 HF 运行时）。

覆盖：
1. realtime_stats: OnlineUserTracker 500 并发连接 + 500 心跳用户的 p50/p95 与 StatsBroadcaster 200 订阅广播耗时
2. tile_engine: 8×8 (64) 瓦片异步下载期间事件循环最大/p95 阻塞延迟
3. SQLite: 3000 sessions / 3000 visit_tracking_events / 500 user_messages / 500 guest_identity_records 下的
   单次游客访客写入、公告读取、全局实时统计无缓存查询、管理员访问事件分页过滤查询
4. agent_chat: _iter_upstream_chat_events 解析 500 条 SSE delta 事件耗时

用法：
    backend/.venv/Scripts/python.exe Scripts/BenchmarkBackend.py
"""
from __future__ import annotations

import asyncio
import io
import json
import os
import sqlite3
import statistics
import sys
import tempfile
import time
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import numpy as np
from PIL import Image


def pct(samples: List[float], p: float) -> float:
    if not samples:
        return 0.0
    ordered = sorted(samples)
    idx = min(len(ordered) - 1, max(0, int(round((p / 100.0) * (len(ordered) - 1)))))
    return round(ordered[idx], 3)


def make_png_bytes(size: int = 256) -> bytes:
    arr = np.zeros((size, size, 3), dtype=np.uint8)
    arr[:, :, 0] = 60
    arr[:, :, 1] = 140
    arr[:, :, 2] = 90
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


def bench_tracker() -> Dict[str, Any]:
    import api.realtime_stats as rs

    tracker = rs.OnlineUserTracker(window=120)
    # 预置 500 个 SSE 连接 + 500 个兜底心跳用户
    for i in range(500):
        tracker.mark_connection(
            f"u:conn_{i}",
            conn_id=f"c_{i}",
            client_id=f"tab_c_{i}",
            session_sig=f"sig_c_{i}",
            role="registered",
        )
    for i in range(500):
        tracker.mark_heartbeat(
            f"u:beat_{i}",
            client_id=f"tab_b_{i}",
            session_sig=f"sig_b_{i}",
            role="registered",
        )

    hb_samples: List[float] = []
    api_samples: List[float] = []
    conn_samples: List[float] = []
    for i in range(500):
        t0 = time.perf_counter()
        tracker.mark_heartbeat(
            f"u:beat_{i}",
            client_id=f"tab_b_{i}",
            session_sig=f"sig_b_{i}",
            role="registered",
        )
        hb_samples.append((time.perf_counter() - t0) * 1000.0)

        t0 = time.perf_counter()
        tracker.mark_authenticated_activity(
            f"u:conn_{i}",
            client_id=f"tab_c_{i}",
            session_sig=f"sig_c_{i}",
            role="registered",
        )
        api_samples.append((time.perf_counter() - t0) * 1000.0)

        t0 = time.perf_counter()
        tracker.mark_connection(
            f"u:conn_{i}",
            conn_id=f"c_new_{i}",
            client_id=f"tab_c_{i}",
            session_sig=f"sig_c_{i}",
            role="registered",
        )
        conn_samples.append((time.perf_counter() - t0) * 1000.0)

    # 广播耗时（200 订阅队列）
    async def _run_broadcast() -> List[float]:
        bc = rs.StatsBroadcaster(queue_size=4)
        for i in range(200):
            await bc.register(f"u:sub_{i}", conn_id=f"sc_{i}")
        times: List[float] = []
        payload = {"online_users": 500, "online_guests": 100, "total_visit_count": 9999}
        for _ in range(50):
            t0 = time.perf_counter()
            await bc.broadcast("online_stats", payload)
            times.append((time.perf_counter() - t0) * 1000.0)
        return times

    bc_samples = asyncio.run(_run_broadcast())
    return {
        "heartbeat_p50_ms": pct(hb_samples, 50),
        "heartbeat_p95_ms": pct(hb_samples, 95),
        "api_activity_p50_ms": pct(api_samples, 50),
        "api_activity_p95_ms": pct(api_samples, 95),
        "reconnect_p50_ms": pct(conn_samples, 50),
        "reconnect_p95_ms": pct(conn_samples, 95),
        "broadcast_200_p50_ms": pct(bc_samples, 50),
        "broadcast_200_p95_ms": pct(bc_samples, 95),
    }


def bench_tile_download_loop_stall() -> Dict[str, Any]:
    from domains.tiles.download import tile_engine

    png = make_png_bytes(256)

    async def _fake_fetch(*_args: Any, **_kwargs: Any) -> bytes:
        await asyncio.sleep(0.001)
        return png

    async def _run() -> Dict[str, Any]:
        stalls: List[float] = []
        done = asyncio.Event()

        async def _probe() -> None:
            while not done.is_set():
                t0 = time.perf_counter()
                await asyncio.sleep(0.005)
                actual_ms = (time.perf_counter() - t0) * 1000.0
                stalls.append(max(0.0, actual_ms - 5.0))

        with tempfile.TemporaryDirectory() as tmp:
            out_path = str(Path(tmp) / "bench.tif")
            # zoom=10 约 8x8 瓦片网格
            bbox = (114.0, 34.0, 116.5, 36.0)
            probe_task = asyncio.create_task(_probe())
            try:
                with patch.object(tile_engine, "_fetch_tile_bytes", side_effect=_fake_fetch):
                    t0 = time.perf_counter()
                    res = await tile_engine.build_geotiff_from_tiles(
                        "https://example.invalid/{z}/{x}/{y}.png",
                        bbox,
                        resolution_m=100.0,
                        output_path=out_path,
                        zoom=10,
                    )
                    total_ms = (time.perf_counter() - t0) * 1000.0
            finally:
                done.set()
                await probe_task
            return {
                "tile_count": res["tile_count"],
                "total_ms": round(total_ms, 2),
                "loop_stall_p50_ms": pct(stalls, 50),
                "loop_stall_p95_ms": pct(stalls, 95),
                "loop_stall_max_ms": round(max(stalls) if stalls else 0.0, 3),
            }

    return asyncio.run(_run())


def bench_sqlite() -> Dict[str, Any]:
    import api.auth.db as auth_db
    import api.auth.schema as auth_schema
    import api.statistics as stats_pkg
    import api.statistics.center as stats_center
    import api.statistics.realtime as stats_realtime
    import api.statistics.visits as stats_visits

    with tempfile.TemporaryDirectory() as tmp:
        tmp_db = Path(tmp) / "bench_auth.db"
        orig_path = auth_db.AUTH_DB_PATH
        orig_ready = auth_db._auth_storage_ready
        try:
            auth_db.AUTH_DB_PATH = tmp_db
            auth_db._auth_storage_ready = False
            auth_db._bump_conn_generation()
            auth_db._drop_thread_conn()

            with auth_db._db_connection() as conn:
                now_iso = auth_db._iso(auth_db._utc_now())
                future_iso = "2099-01-01T00:00:00+08:00"
                # 预置数据：3000 sessions / 3000 visit_tracking_events / 500 user_messages / 500 guest_identity_records
                conn.executemany(
                    """
                    INSERT OR IGNORE INTO sessions (token, username, role, created_at, expires_at, last_seen_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    [(f"tok_{i}", f"user_{i % 300}", "registered", now_iso, future_iso, now_iso) for i in range(3000)],
                )
                conn.executemany(
                    """
                    INSERT INTO visit_tracking_events (
                        username, role, guest_uid, quota_subject, ip, ip_city, ip_region, ip_country,
                        coord_source, geo_permission, encoded_pos, visit_time, user_agent, created_at,
                        supabase_sync_status, supabase_sync_error
                    ) VALUES (?, 'guest', ?, ?, '1.2.3.4', 'X', 'Y', 'CN', 'ip', 'unknown', '0', ?, 'bench', ?, 'pending', '')
                    """,
                    [(f"guest_{i % 500}", f"g_{i % 500}", f"g_{i % 500}", now_iso, now_iso) for i in range(3000)],
                )
                conn.executemany(
                    "INSERT INTO user_messages (username, content, created_at, is_visible) VALUES (?, ?, ?, 1)",
                    [(f"user_{i}", f"msg {i}", now_iso) for i in range(500)],
                )
                conn.executemany(
                    """
                    INSERT OR IGNORE INTO guest_identity_records (
                        guest_uid, username, role, guest_device_id, ip, coord_source, geo_permission,
                        encoded_pos, user_agent, visit_count, first_seen_at, last_seen_at
                    ) VALUES (?, ?, 'guest', 'dev', '1.2.3.4', 'ip', 'unknown', '0', 'bench', 1, ?, ?)
                    """,
                    [(f"g_{i}", f"guest_{i}", now_iso, now_iso) for i in range(500)],
                )
                conn.commit()

            # (a) 100 次访客日志写入（对比多事务 vs 单事务）
            write_samples: List[float] = []
            has_bundle = hasattr(stats_visits, "_record_visit_bundle_sync")
            for i in range(100):
                vr = {"ip": "1.2.3.4", "city": "ZZ", "latitude": 34.7, "longitude": 113.6, "visit_time": now_iso, "user_agent": "bench"}
                er = {
                    "username": f"guest_w_{i}", "role": "guest", "guest_uid": f"gw_{i}", "quota_subject": f"gw_{i}",
                    "ip": "1.2.3.4", "ip_city": "ZZ", "ip_region": "HN", "ip_country": "CN",
                    "latitude": 34.7, "longitude": 113.6, "coord_source": "ip", "geo_permission": "unknown",
                    "gps_accuracy": None, "gps_error": "", "gps_timestamp": now_iso, "encoded_pos": "abc",
                    "visit_time": now_iso, "user_agent": "bench", "created_at": now_iso,
                    "supabase_sync_status": "pending", "supabase_sync_error": "", "supabase_synced_at": None,
                }
                gr = {
                    "guest_uid": f"gw_{i}", "username": f"guest_w_{i}", "role": "guest", "guest_device_id": "d",
                    "ip": "1.2.3.4", "coord_source": "ip", "geo_permission": "unknown", "encoded_pos": "abc",
                    "latitude": 34.7, "longitude": 113.6, "user_agent": "bench",
                }
                t0 = time.perf_counter()
                if has_bundle:
                    stats_visits._record_visit_bundle_sync(f"guest_w_{i}", vr, er, gr)
                else:
                    stats_visits._record_visit_sync(f"guest_w_{i}", vr)
                    stats_visits._insert_visit_tracking_event_sync(er)
                    stats_visits._upsert_guest_identity_record_sync(gr)
                write_samples.append((time.perf_counter() - t0) * 1000.0)

            # (b) 200 次公告读取（无活跃公告场景）
            ann_samples: List[float] = []
            for _ in range(200):
                t0 = time.perf_counter()
                stats_center._get_active_announcement_sync("user_1")
                ann_samples.append((time.perf_counter() - t0) * 1000.0)

            # (c) 50 次全局实时统计无缓存 DB 查询
            global_samples: List[float] = []
            for _ in range(50):
                with stats_pkg._stats_db_cache_lock:
                    stats_pkg._stats_db_cache["data"] = None
                    stats_pkg._stats_db_cache["ts"] = 0.0
                t0 = time.perf_counter()
                stats_realtime._get_realtime_global_stats_sync()
                global_samples.append((time.perf_counter() - t0) * 1000.0)

            # (d) 50 次管理访问事件过滤查询
            list_samples: List[float] = []
            for _ in range(50):
                t0 = time.perf_counter()
                stats_visits._list_visit_tracking_events_sync(100, 0, "guest_10", "ip", "unknown", "pending")
                list_samples.append((time.perf_counter() - t0) * 1000.0)

            return {
                "visit_write_mode": "bundle" if has_bundle else "3-tx",
                "visit_write_p50_ms": pct(write_samples, 50),
                "visit_write_p95_ms": pct(write_samples, 95),
                "announcement_read_p50_ms": pct(ann_samples, 50),
                "announcement_read_p95_ms": pct(ann_samples, 95),
                "global_stats_uncached_p50_ms": pct(global_samples, 50),
                "global_stats_uncached_p95_ms": pct(global_samples, 95),
                "visit_list_p50_ms": pct(list_samples, 50),
                "visit_list_p95_ms": pct(list_samples, 95),
            }
        finally:
            auth_db._drop_thread_conn()
            auth_db.AUTH_DB_PATH = orig_path
            auth_db._auth_storage_ready = orig_ready
            auth_db._bump_conn_generation()


def bench_agent_sse_parse() -> Dict[str, Any]:
    from api.agent_chat.upstream_stream import (
        _stream_extract_delta,
        _stream_extract_reasoning,
    )

    lines = [
        f'data: {json.dumps({"choices": [{"delta": {"content": f"token_{i} ", "reasoning_content": ""}}]})}'
        for i in range(500)
    ] + ["data: [DONE]"]

    samples: List[float] = []
    for _ in range(30):
        t0 = time.perf_counter()
        count = 0
        for raw in lines:
            if not raw.startswith("data:"):
                continue
            payload = raw[5:].strip()
            if payload == "[DONE]":
                break
            chunk = json.loads(payload)
            if _stream_extract_delta(chunk) or _stream_extract_reasoning(chunk):
                count += 1
        samples.append((time.perf_counter() - t0) * 1000.0)
    return {
        "sse_500_lines_p50_ms": pct(samples, 50),
        "sse_500_lines_p95_ms": pct(samples, 95),
    }


def bench_sqlite_contention() -> Dict[str, Any]:
    """8 线程混合读写压测（严守 journal_mode=DELETE + synchronous=FULL）。"""
    import api.auth.db as auth_db
    import api.auth.quota as auth_quota
    import api.statistics as stats_pkg
    import api.statistics.center as stats_center
    import api.statistics.realtime as stats_realtime
    import api.statistics.visits as stats_visits

    with tempfile.TemporaryDirectory() as tmp:
        tmp_db = Path(tmp) / "bench_contention.db"
        orig_path = auth_db.AUTH_DB_PATH
        orig_ready = auth_db._auth_storage_ready
        try:
            auth_db.AUTH_DB_PATH = tmp_db
            auth_db._auth_storage_ready = False
            auth_db._bump_conn_generation()
            auth_db._drop_thread_conn()

            with auth_db._db_connection() as conn:
                jm = str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower()
                sm = int(conn.execute("PRAGMA synchronous").fetchone()[0])
                now_iso = auth_db._iso(auth_db._utc_now())
                future_iso = "2099-01-01T00:00:00+08:00"
                conn.executemany(
                    "INSERT OR IGNORE INTO sessions (token, username, role, created_at, expires_at, last_seen_at) VALUES (?, ?, 'registered', ?, ?, ?)",
                    [(f"tok_{i}", f"user_{i % 300}", now_iso, future_iso, now_iso) for i in range(3000)],
                )
                conn.executemany(
                    "INSERT INTO user_messages (username, content, created_at, is_visible) VALUES (?, ?, ?, 1)",
                    [(f"user_{i}", f"msg {i}", now_iso) for i in range(500)],
                )
                conn.commit()

            read_samples: List[float] = []
            write_samples: List[float] = []
            lock_errors = 0

            def _worker(idx: int) -> None:
                nonlocal lock_errors
                now_iso_w = auth_db._iso(auth_db._utc_now())
                try:
                    for step in range(25):
                        if (idx + step) % 4 == 0:
                            vr = {"ip": "1.2.3.4", "city": "ZZ", "latitude": 34.7, "longitude": 113.6, "visit_time": now_iso_w, "user_agent": "bench"}
                            er = {
                                "username": f"g_{idx}_{step}", "role": "guest", "guest_uid": f"g_{idx}_{step}", "quota_subject": f"g_{idx}_{step}",
                                "ip": "1.2.3.4", "ip_city": "ZZ", "ip_region": "HN", "ip_country": "CN",
                                "latitude": 34.7, "longitude": 113.6, "coord_source": "ip", "geo_permission": "unknown",
                                "gps_accuracy": None, "gps_error": "", "gps_timestamp": now_iso_w, "encoded_pos": "abc",
                                "visit_time": now_iso_w, "user_agent": "bench", "created_at": now_iso_w,
                                "supabase_sync_status": "pending", "supabase_sync_error": "", "supabase_synced_at": None,
                            }
                            t0 = time.perf_counter()
                            stats_visits._record_visit_bundle_sync(f"g_{idx}_{step}", vr, er, None)
                            write_samples.append((time.perf_counter() - t0) * 1000.0)
                        else:
                            t0 = time.perf_counter()
                            stats_center._get_active_announcement_sync(f"user_{idx}")
                            stats_realtime._get_realtime_global_stats_sync()
                            auth_quota.get_user_quota_snapshot_sync(f"user_{idx}", "registered", f"user_{idx}")
                            read_samples.append((time.perf_counter() - t0) * 1000.0)
                except sqlite3.OperationalError as exc:
                    if "locked" in str(exc).lower() or "busy" in str(exc).lower():
                        lock_errors += 1
                    else:
                        raise
                finally:
                    auth_db._drop_thread_conn()

            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(_worker, range(8)))

            return {
                "journal_mode": jm,
                "synchronous": sm,
                "lock_errors": lock_errors,
                "read_p50_ms": pct(read_samples, 50),
                "read_p95_ms": pct(read_samples, 95),
                "write_p50_ms": pct(write_samples, 50),
                "write_p95_ms": pct(write_samples, 95),
            }
        finally:
            auth_db._drop_thread_conn()
            auth_db.AUTH_DB_PATH = orig_path
            auth_db._auth_storage_ready = orig_ready
            auth_db._bump_conn_generation()


def bench_hot_readonly_endpoints() -> Dict[str, Any]:
    """压测 runtime_defaults / admin_overview / statistics_center 热点只读路径。"""
    import api.admin as admin_api
    import api.auth.db as auth_db
    import api.auth.system_config as sys_cfg
    import api.statistics.center as stats_center

    with tempfile.TemporaryDirectory() as tmp:
        tmp_db = Path(tmp) / "bench_hot.db"
        orig_path = auth_db.AUTH_DB_PATH
        orig_ready = auth_db._auth_storage_ready
        try:
            auth_db.AUTH_DB_PATH = tmp_db
            auth_db._auth_storage_ready = False
            auth_db._bump_conn_generation()
            auth_db._drop_thread_conn()

            with auth_db._db_connection() as conn:
                now_iso = auth_db._iso(auth_db._utc_now())
                future_iso = "2099-01-01T00:00:00+08:00"
                conn.executemany(
                    "INSERT OR IGNORE INTO users (username, password_hash, role, created_at) VALUES (?, 'x', 'registered', ?)",
                    [(f"u_{i}", now_iso) for i in range(300)],
                )
                conn.executemany(
                    "INSERT OR IGNORE INTO sessions (token, username, role, created_at, expires_at, last_seen_at) VALUES (?, ?, 'registered', ?, ?, ?)",
                    [(f"tok_{i}", f"u_{i % 300}", now_iso, future_iso, now_iso) for i in range(3000)],
                )
                conn.executemany(
                    "INSERT INTO user_messages (username, content, created_at, is_visible) VALUES (?, ?, ?, 1)",
                    [(f"u_{i % 300}", f"hello {i}", now_iso) for i in range(500)],
                )
                conn.commit()
            sys_cfg._set_default_basemap_index_sync(2)

            def _time_calls(fn: Callable[[], Any], n: int = 200) -> Dict[str, float]:
                samples: List[float] = []
                for _ in range(n):
                    t0 = time.perf_counter()
                    fn()
                    samples.append((time.perf_counter() - t0) * 1000.0)
                return {"p50_ms": pct(samples, 50), "p95_ms": pct(samples, 95)}

            return {
                "runtime_defaults": _time_calls(sys_cfg._get_default_basemap_index_sync, 200),
                "admin_overview": _time_calls(admin_api._get_admin_overview_sync, 100),
                "recent_messages": _time_calls(lambda: stats_center._list_recent_messages_sync(30), 200),
            }
        finally:
            auth_db._drop_thread_conn()
            auth_db.AUTH_DB_PATH = orig_path
            auth_db._auth_storage_ready = orig_ready
            auth_db._bump_conn_generation()


def bench_agent_sse_stream_and_tools() -> Dict[str, Any]:
    """压测 1000 条混合内容/思考/分片 tool_calls 的 SSE 解析与峰值内存。"""
    from api.agent_chat.upstream_stream import (
        _assemble_stream_tool_calls,
        _merge_stream_tool_calls,
        _stream_extract_delta,
        _stream_extract_reasoning,
    )

    chunks = []
    for i in range(1000):
        frag = f'{{"coord":[114.{i % 1000:03d},34.{i % 1000:03d}]}},'
        chunks.append({
            "choices": [{
                "delta": {
                    "content": f"tok_{i} " if i % 2 == 0 else "",
                    "reasoning_content": f"r_{i} " if i % 3 == 0 else "",
                    "tool_calls": [{"index": 0, "id": "call_0" if i == 0 else None, "function": {"name": "add_layer" if i == 0 else "", "arguments": frag}}],
                }
            }]
        })

    samples: List[float] = []
    peak_bytes = 0
    for run in range(10):
        if run == 0:
            tracemalloc.start()
        t0 = time.perf_counter()
        acc: Dict[int, Dict[str, Any]] = {}
        c_parts: List[str] = []
        r_parts: List[str] = []
        for chunk in chunks:
            d = _stream_extract_delta(chunk)
            if d:
                c_parts.append(d)
            r = _stream_extract_reasoning(chunk)
            if r:
                r_parts.append(r)
            delta_obj = (chunk.get("choices") or [{}])[0].get("delta") or {}
            _merge_stream_tool_calls(acc, delta_obj.get("tool_calls"))
        assembled = _assemble_stream_tool_calls(acc)
        _ = len("".join(c_parts)) + len("".join(r_parts)) + len(assembled[0]["function"]["arguments"])
        samples.append((time.perf_counter() - t0) * 1000.0)
        if run == 0:
            _, peak_bytes = tracemalloc.get_traced_memory()
            tracemalloc.stop()
    return {
        "sse_tools_1000_p50_ms": pct(samples, 50),
        "sse_tools_1000_p95_ms": pct(samples, 95),
        "peak_alloc_kb": round(peak_bytes / 1024.0, 2),
    }


def bench_download_concurrency() -> Dict[str, Any]:
    """压测下载调度器 8 并发状态读写与过期清理边界。"""
    import uuid
    from sqlmodel import SQLModel, create_engine
    from domains.tiles.download import download_task as dt
    from domains.tiles.download import task_scheduler as ts

    with tempfile.TemporaryDirectory() as tmp:
        orig_engine = dt._engine
        temp_engine = create_engine(
            f"sqlite:///{(Path(tmp) / 'dl.db').as_posix()}",
            echo=False,
            connect_args={"check_same_thread": False, "timeout": 30},
        )
        try:
            dt._engine = temp_engine
            SQLModel.metadata.create_all(temp_engine)
            ids = [uuid.uuid4().hex for _ in range(16)]
            for tid in ids:
                dt.create_task(tid, file_path=str(Path(tmp) / f"{tid}.tif"), username="u1", tile_count=100, estimated_seconds=5)

            samples: List[float] = []
            errors = 0

            def _worker(tid: str) -> None:
                nonlocal errors
                try:
                    for step in range(10):
                        t0 = time.perf_counter()
                        dt.update_task_if_active(tid, status="downloading", progress=min(95, step * 10), tiles_downloaded=step * 10)
                        _ = dt.get_task(tid)
                        samples.append((time.perf_counter() - t0) * 1000.0)
                    dt.update_task_if_active(tid, status="cancelled", message="done")
                except Exception:
                    errors += 1

            with ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(_worker, ids))
            removed = ts.cleanup_expired_tasks(batch_size=100)
            return {
                "ops_p50_ms": pct(samples, 50),
                "ops_p95_ms": pct(samples, 95),
                "errors": errors,
                "cleanup_removed": removed,
            }
        finally:
            dt._engine = orig_engine
            temp_engine.dispose()


def main() -> int:
    # 抑制无关 SQLite/info 日志噪声
    import logging
    logging.disable(logging.CRITICAL)
    report: Dict[str, Any] = {
        "tracker": bench_tracker(),
        "tile_download": bench_tile_download_loop_stall(),
        "sqlite": bench_sqlite(),
        "sqlite_contention": bench_sqlite_contention(),
        "hot_readonly": bench_hot_readonly_endpoints(),
    }
    try:
        report["agent_sse"] = bench_agent_sse_parse()
        report["agent_sse_tools"] = bench_agent_sse_stream_and_tools()
    except Exception as exc:
        report["agent_sse"] = {"skipped": str(exc)}
    try:
        report["download_concurrency"] = bench_download_concurrency()
    except Exception as exc:
        report["download_concurrency"] = {"skipped": str(exc)}
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
