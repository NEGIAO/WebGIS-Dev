"""W2-A 后端性能优化回归与边界测试。

覆盖：
1. OnlineUserTracker 二级索引一致性（重连/跨身份迁移/掉线/过期清理）及孤儿内存回收；
2. build_geotiff_from_tiles 非阻塞 GDAL 写入与异常/取消句柄关闭；
3. _record_visit_bundle_sync 单事务原子性与 4 表数据等价性；
4. 活跃公告缓存命中、失效与数据库代际重置。
"""
from __future__ import annotations

import asyncio
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image


def _make_png(size: int = 256) -> bytes:
    arr = np.full((size, size, 3), 120, dtype=np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


class TestBackendPerfOptimizations(unittest.TestCase):
    def test_tracker_secondary_indexes_and_cleanup_invariants(self):
        import api.realtime_stats as rs

        t_val = [1000.0]

        class _Clock:
            @staticmethod
            def monotonic() -> float:
                return t_val[0]

        tracker = rs.OnlineUserTracker(window=60)
        with patch.object(rs, "_time", _Clock):
            # 游客先在 tab_alpha_1 活跃（client_id 需满足长度 ≥ 8 归一化契约）
            tracker.mark_heartbeat("g:dev1", client_id="tab_alpha_1", session_sig="sg1", role="guest")
            tracker.mark_connection("g:dev1", conn_id="c1", client_id="tab_alpha_1", session_sig="sg1", role="guest")
            self.assertEqual(tracker._client_beat_pids.get("tab_alpha_1"), {"g:dev1"})
            self.assertEqual(tracker._client_conns.get("tab_alpha_1"), {"c1"})
            self.assertEqual(tracker.conn_ids_for_client("g:dev1", "tab_alpha_1"), ["c1"])

            # 同标签页登录为注册用户：迁移 heartbeat 并接管连接
            tracker.mark_connection("u:alice", conn_id="c2", client_id="tab_alpha_1", session_sig="su1", role="registered")
            tracker.mark_heartbeat("u:alice", client_id="tab_alpha_1", session_sig="su1", role="registered")
            self.assertEqual(tracker._client_beat_pids.get("tab_alpha_1"), {"u:alice"})
            self.assertEqual(tracker._client_conns.get("tab_alpha_1"), {"c2"})
            self.assertEqual(tracker.conn_ids_for_client("g:dev1", "tab_alpha_1"), [])
            self.assertEqual(tracker.conn_ids_for_client("u:alice", "tab_alpha_1"), ["c2"])

            # 掉线清理全部索引
            tracker.drop_presence("", client_id="tab_alpha_1")
            self.assertNotIn("tab_alpha_1", tracker._client_beat_pids)
            self.assertNotIn("tab_alpha_1", tracker._client_conns)

            # 模拟过期与长时间滞留活动记录，_cleanup 后应回收孤儿键
            tracker.mark_heartbeat("u:old", client_id="tab_old_123", session_sig="sold", role="registered")
            tracker.mark_authenticated_activity("u:old", client_id="tab_old_123", session_sig="sold", role="registered")
            t_val[0] += 4000.0
            tracker._cleanup(t_val[0])
            self.assertNotIn("tab_old_123", tracker._client_beat_pids)
            self.assertNotIn("u:old", tracker._roles)
            self.assertNotIn(("u:old", "tab_old_123"), tracker._api_activity)

    def test_visit_bundle_single_tx_atomic_and_announcement_cache(self):
        import api.auth.db as auth_db
        import api.statistics.center as stats_center
        import api.statistics.visits as stats_visits

        with tempfile.TemporaryDirectory() as tmp:
            orig_path = auth_db.AUTH_DB_PATH
            orig_ready = auth_db._auth_storage_ready
            try:
                auth_db.AUTH_DB_PATH = Path(tmp) / "test_perf.db"
                auth_db._auth_storage_ready = False
                auth_db._bump_conn_generation()
                auth_db._drop_thread_conn()
                stats_center.invalidate_active_announcement_cache()

                now_iso = auth_db._iso(auth_db._utc_now())
                vr = {"ip": "1.2.3.4", "city": "ZZ", "latitude": 34.7, "longitude": 113.6, "visit_time": now_iso, "user_agent": "ut"}
                er = {
                    "username": "guest_u1", "role": "guest", "guest_uid": "gu1", "quota_subject": "gu1",
                    "ip": "1.2.3.4", "ip_city": "ZZ", "ip_region": "HN", "ip_country": "CN",
                    "latitude": 34.7, "longitude": 113.6, "coord_source": "ip", "geo_permission": "unknown",
                    "gps_accuracy": None, "gps_error": "", "gps_timestamp": now_iso, "encoded_pos": "abc",
                    "visit_time": now_iso, "user_agent": "ut", "created_at": now_iso,
                    "supabase_sync_status": "pending", "supabase_sync_error": "", "supabase_synced_at": None,
                }
                gr = {
                    "guest_uid": "gu1", "username": "guest_u1", "role": "guest", "guest_device_id": "d1",
                    "ip": "1.2.3.4", "coord_source": "ip", "geo_permission": "unknown", "encoded_pos": "abc",
                    "latitude": 34.7, "longitude": 113.6, "user_agent": "ut",
                }
                event_id = stats_visits._record_visit_bundle_sync("guest_u1", vr, er, gr)
                self.assertGreater(event_id, 0)

                with auth_db._db_connection() as conn:
                    self.assertEqual(conn.execute("SELECT COUNT(*) FROM user_visits").fetchone()[0], 1)
                    self.assertEqual(conn.execute("SELECT total_visit_count FROM user_metrics WHERE username='guest_u1'").fetchone()[0], 1)
                    self.assertEqual(conn.execute("SELECT COUNT(*) FROM visit_tracking_events WHERE id=?", (event_id,)).fetchone()[0], 1)
                    self.assertEqual(conn.execute("SELECT visit_count FROM guest_identity_records WHERE guest_uid='gu1'").fetchone()[0], 1)
                    # 验证新增热点索引存在
                    idx_names = {
                        r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()
                    }
                    for expected in (
                        "idx_sessions_active_window",
                        "idx_user_messages_visible_id",
                        "idx_guest_identity_records_last_seen",
                        "idx_announcements_active_updated",
                    ):
                        self.assertIn(expected, idx_names)

                # 无公告时首次读入缓存，二次读取不碰 DB
                self.assertIsNone(stats_center._get_active_announcement_sync("u1"))
                with patch.object(auth_db, "_db_connection", side_effect=AssertionError("should hit cache")):
                    self.assertIsNone(stats_center._get_active_announcement_sync("u1"))

                # 插入公告并失效缓存后应立即读到新公告
                with auth_db._db_connection() as conn:
                    conn.execute(
                        "INSERT INTO announcements (message, created_by, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
                        ("hello", "admin", now_iso, now_iso),
                    )
                    conn.commit()
                stats_center.invalidate_active_announcement_cache()
                ann = stats_center._get_active_announcement_sync("u1")
                self.assertIsNotNone(ann)
                self.assertEqual(ann["message"], "hello")
            finally:
                stats_center.invalidate_active_announcement_cache()
                auth_db._drop_thread_conn()
                auth_db.AUTH_DB_PATH = orig_path
                auth_db._auth_storage_ready = orig_ready
                auth_db._bump_conn_generation()

    def test_tile_download_offloads_gdal_and_closes_handle_on_error(self):
        from domains.tiles.download import tile_engine

        png = _make_png(256)
        calls = {"n": 0}

        async def _flaky_fetch(*_args, **_kwargs):
            calls["n"] += 1
            if calls["n"] == 2:
                raise asyncio.CancelledError("abort mid-batch")
            return png

        async def _run():
            with tempfile.TemporaryDirectory() as tmp:
                out_path = str(Path(tmp) / "cancel.tif")
                with patch.object(tile_engine, "_fetch_tile_bytes", side_effect=_flaky_fetch):
                    with self.assertRaises(asyncio.CancelledError):
                        await tile_engine.build_geotiff_from_tiles(
                            "https://example.invalid/{z}/{x}/{y}.png",
                            (114.0, 34.0, 114.5, 34.5),
                            resolution_m=100.0,
                            output_path=out_path,
                            zoom=10,
                        )
                # 若句柄已正确 close，Windows 下可顺利删除临时目录内的文件
                Path(out_path).unlink()

        asyncio.run(_run())

    def test_tracker_fast_path_detects_device_presence_suppression_change(self):
        import api.realtime_stats as rs

        t_val = [2000.0]

        class _Clock:
            @staticmethod
            def monotonic() -> float:
                return t_val[0]

        tracker = rs.OnlineUserTracker(window=60)
        broadcasts: list[int] = []
        with patch.object(rs, "_time", _Clock), patch.object(
            rs, "request_immediate_broadcast", side_effect=lambda: broadcasts.append(1)
        ):
            tracker.mark_heartbeat("g:dev1", client_id="tab_guest_1", session_sig="sg1", role="guest")
            tracker.mark_heartbeat("u:alice", client_id="tab_alice_1", session_sig="su1", role="registered")
            self.assertEqual(tracker.get_online_count(), 2)
            broadcasts.clear()

            # 已在线的 u:alice 后续携带 device_presence_id="g:dev1" 应突破快路径并触发抑制广播
            tracker.mark_heartbeat(
                "u:alice",
                client_id="tab_alice_1",
                session_sig="su1",
                device_presence_id="g:dev1",
                role="registered",
            )
            self.assertEqual(tracker.get_online_count(), 1)
            self.assertEqual(len(broadcasts), 1)


if __name__ == "__main__":
    unittest.main()
