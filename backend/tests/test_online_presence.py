"""在线人数统计加固回归（V3.7.28 P0/P1）。

覆盖六类断言：
1. SSE 写出路径接线 `touch_connection`（只刷新 last_write，不刷新 last_seen）；
2. 公开统计路由不再返回在线用户名名单（隐私）；
3. `/presence/ping` 按身份 1 次/5s 节流，超限不写 tracker；
4. SSE ticket 携带的设备 ID 落到 conn 记录（同浏览器去重前提）；
5. 在线 SQL 的 4 小时硬闸（旧 token 不得计入在线）；
6. DB 口径 `online_by_role` 按身份去重，与 `online_users` 口径一致。

注：全部使用 `unittest.TestCase` 而非裸函数——裸 `test_*` 函数不会被
`python -m unittest discover` 收集，本仓门禁以该命令为准。
"""

import asyncio
import sqlite3
import time as _time
import unittest
from datetime import timedelta
from types import SimpleNamespace

from api import realtime_stats, statistics


class _PatchedTestCase(unittest.TestCase):
    """提供轻量 monkeypatch：setattr 后登记回滚，tearDown 统一恢复。"""

    def setUp(self):
        self._undo = []

    def tearDown(self):
        for obj, name, old in reversed(self._undo):
            setattr(obj, name, old)
        self._undo.clear()

    def patch_attr(self, obj, name, value):
        old = getattr(obj, name)
        setattr(obj, name, value)
        self._undo.append((obj, name, old))
        return value

    def make_tracker(self, window=90):
        self.patch_attr(realtime_stats, "request_immediate_broadcast", lambda: None)
        tracker = realtime_stats.OnlineUserTracker(window=window)
        self.patch_attr(realtime_stats, "_online_tracker", tracker)
        return tracker


class SseWriteEvidenceTests(_PatchedTestCase):
    """P0-1：touch_connection 接线与证据分离。"""

    def test_sse_write_path_touches_connection_write_evidence(self):
        tracker = self.make_tracker()
        broadcaster = realtime_stats.StatsBroadcaster()
        self.patch_attr(realtime_stats, "get_broadcaster", lambda: broadcaster)
        self.patch_attr(realtime_stats, "SSE_KEEPALIVE_SECONDS", 0.02)

        async def _noop_broadcast():
            return None

        self.patch_attr(realtime_stats, "_compute_and_broadcast_once", _noop_broadcast)

        touched = []
        real_touch = tracker.touch_connection

        def _spy(presence_id, conn_id=""):
            touched.append(conn_id)
            real_touch(presence_id, conn_id)

        self.patch_attr(tracker, "touch_connection", _spy)

        checks = {"n": 0}

        async def _is_disconnected():
            checks["n"] += 1
            return checks["n"] >= 3

        fake_request = SimpleNamespace(is_disconnected=_is_disconnected)
        ticket = realtime_stats.create_stream_ticket(
            "alice", presence_id="u:alice", client_id="c_write_evidence_01"
        )

        async def _run():
            resp = await realtime_stats.statistics_stream(fake_request, ticket=ticket)
            return [chunk async for chunk in resp.body_iterator]

        chunks = asyncio.run(_run())

        self.assertEqual(chunks.count(": keep-alive\n\n"), 2)
        # 两次 keep-alive 各触发一次写出证据刷新
        self.assertEqual(len(touched), 2)
        self.assertTrue(all(cid.startswith("conn_") for cid in touched))

    def test_touch_connection_separates_write_from_client_liveness(self):
        tracker = self.make_tracker()
        cid = tracker.mark_connection("u:alice", client_id="c_write_sep_01")
        aged = _time.monotonic() - 9999
        with tracker._lock:
            tracker._connections[cid]["last_seen"] = aged
            tracker._connections[cid]["last_write"] = aged

        tracker.touch_connection("u:alice", cid)

        with tracker._lock:
            self.assertGreater(tracker._connections[cid]["last_write"], aged)
            # 写出动作不得刷新客户端存活证据
            self.assertEqual(tracker._connections[cid]["last_seen"], aged)
        # 客户端证据已过期：写出证据不能阻止 TTL 剔除（V3.7.11 防护不回退）
        self.assertEqual(tracker.prune_stale_connections_with_ids(ttl=60), [cid])
        snapshot = tracker.snapshot_debug()
        self.assertIn("sse_conn_age_seconds", snapshot)
        self.assertIn("sse_heartbeat_age_seconds", snapshot)


class PublicPayloadPrivacyTests(_PatchedTestCase):
    """P0-2 + P1-1：公开路由无名单，登录/游客拆分只增不改。"""

    def test_public_realtime_route_hides_online_userlist(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from api.auth.dependencies import require_api_access_or_guest_readonly

        tracker = self.make_tracker()
        self.patch_attr(statistics, "get_online_tracker", lambda: tracker)
        tracker.mark_heartbeat("u:alice", client_id="c_privacy_01", role="registered")

        def _boom():
            raise RuntimeError("测试不访问真实库")

        self.patch_attr(statistics, "_db_connection", _boom)
        self.patch_attr(
            statistics,
            "_get_realtime_global_stats_sync",
            lambda: {
                "online_users": 0,
                "online_guests": 0,
                "online_sessions": 0,
                "online_by_role": {},
                "total_registered_users": 0,
                "total_visit_count": 0,
                "total_api_calls": 0,
                "total_messages": 0,
            },
        )

        app = FastAPI()
        app.include_router(statistics.router)
        app.dependency_overrides[require_api_access_or_guest_readonly] = lambda: {
            "username": "guest_abc",
            "role": "guest",
        }
        with TestClient(app) as client:
            resp = client.get("/api/statistics/realtime")

        self.assertEqual(resp.status_code, 200)
        payload = resp.json()["data"]
        self.assertNotIn("realtime_online_userlist", payload)
        self.assertEqual(payload["online_users"], 1)
        self.assertEqual(payload["online_login"], 1)
        self.assertEqual(payload["online_guest"], 0)

        # 管理员调试路径显式开启时才返回名单
        merged = statistics._merge_online_tracker(
            {"online_users": 0, "online_guests": 0, "online_by_role": {}},
            include_userlist=True,
        )
        self.assertEqual(merged["realtime_online_userlist"], ["u:alice"])


class PresencePingThrottleTests(_PatchedTestCase):
    """P0-3：ping 入口节流（按身份 + 标签页，含标签页上限）。"""

    def setUp(self):
        super().setUp()
        self.patch_attr(realtime_stats, "_presence_ping_last", {})
        self.patch_attr(realtime_stats, "_presence_ping_tabs", {})

    def test_presence_ping_throttled_per_identity_and_tab(self):
        """同一标签页 5s 内只放行一次；不同标签页/不同身份互不影响。"""
        self.assertTrue(realtime_stats.allow_presence_ping("u:alice", "c_tab_a"))
        self.assertFalse(realtime_stats.allow_presence_ping("u:alice", "c_tab_a"))
        # 同账号第二个标签页必须能独立续期，否则关掉一个页签会让整人掉线
        self.assertTrue(realtime_stats.allow_presence_ping("u:alice", "c_tab_b"))
        self.assertTrue(realtime_stats.allow_presence_ping("u:bob", "c_tab_a"))
        self.assertFalse(realtime_stats.allow_presence_ping("", "c_tab_a"))

    def test_presence_ping_caps_tabs_per_identity(self):
        """轮换 client_id 绕过节流时，被标签页上限硬性截断。"""
        cap = realtime_stats.PRESENCE_PING_MAX_TABS_PER_IDENTITY
        for i in range(cap):
            self.assertTrue(realtime_stats.allow_presence_ping("u:alice", f"c_rot_{i:04d}"))
        self.assertFalse(realtime_stats.allow_presence_ping("u:alice", "c_rot_overflow"))
        # 已在窗口内的标签页不受上限影响
        self.assertFalse(realtime_stats.allow_presence_ping("u:alice", "c_rot_0000"))

    def test_throttle_state_is_bounded(self):
        """高基数身份不得让节流表无界增长（写入远超过上限后仍被清回有界）。"""
        for i in range(realtime_stats._PRESENCE_PING_STATE_MAX + 2000):
            realtime_stats.allow_presence_ping(f"u:flood_{i}", f"c_flood_{i}")

        self.assertLessEqual(
            len(realtime_stats._presence_ping_last), realtime_stats._PRESENCE_PING_STATE_MAX
        )
        self.assertLessEqual(
            len(realtime_stats._presence_ping_tabs), realtime_stats._PRESENCE_PING_STATE_MAX
        )

    def test_presence_ping_second_call_within_window_skips_tracker(self):
        """节流命中的 ping 不得写 tracker（不刷新心跳、不触发广播）。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        import api.auth.guest_token as guest_token_mod

        tracker = self.make_tracker()
        self.patch_attr(
            guest_token_mod,
            "verify_guest_token_active",
            lambda token: "guest_throttle_01" if token == "gt1_throttle" else None,
        )

        beats = []
        real_beat = tracker.mark_heartbeat

        def _spy(*args, **kwargs):
            beats.append(args[0] if args else kwargs.get("user_id"))
            real_beat(*args, **kwargs)

        self.patch_attr(tracker, "mark_heartbeat", _spy)

        app = FastAPI()
        app.include_router(realtime_stats.router)
        headers = {
            "X-Guest-Token": "gt1_throttle",
            "X-Guest-Device-Id": "gd_throttle_device_01",
            "X-Presence-Client-Id": "c_throttle_tab_01",
        }
        with TestClient(app) as client:
            first = client.post("/api/statistics/presence/ping", headers=headers).json()
            second = client.post("/api/statistics/presence/ping", headers=headers).json()

        self.assertFalse(first["throttled"])
        self.assertTrue(second["throttled"])
        self.assertEqual(len(beats), 1)
        self.assertEqual(tracker.get_online_count(), 1)

    def test_two_tabs_of_same_identity_survive_closing_one(self):
        """同账号两标签页各自有心跳；关掉一个，另一个仍在线（不得整人掉线）。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        import api.auth.guest_token as guest_token_mod

        tracker = self.make_tracker()
        self.patch_attr(
            guest_token_mod,
            "verify_guest_token_active",
            lambda token: "guest_two_tabs_01" if token == "gt1_two_tabs" else None,
        )

        app = FastAPI()
        app.include_router(realtime_stats.router)
        base = {
            "X-Guest-Token": "gt1_two_tabs",
            "X-Guest-Device-Id": "gd_two_tabs_device_01",
        }
        pid = ""
        with TestClient(app) as client:
            for tab in ("c_tab_one_0001", "c_tab_two_0002"):
                resp = client.post(
                    "/api/statistics/presence/ping",
                    headers={**base, "X-Presence-Client-Id": tab},
                ).json()
                pid = resp["presence_id"]
                # 两个标签页都必须真正写入心跳（不能被另一标签页的窗口吃掉）
                self.assertFalse(resp["throttled"])
        self.assertTrue(pid.startswith("g:"))
        self.assertEqual(tracker.get_online_count(), 1)

        # 关掉第一个标签页，第二个仍在窗口内 → 身份仍然在线
        tracker.drop_presence(pid, client_id="c_tab_one_0001")
        self.assertEqual(tracker.get_online_count(), 1)


class ConnectionDeviceIdentityTests(_PatchedTestCase):
    """P0-4：设备 ID 落到 conn 记录。"""

    def test_connection_and_ticket_carry_device_presence_id(self):
        tracker = self.make_tracker()
        device = realtime_stats.device_presence_id("gd_conn_device_01")
        self.assertTrue(device.startswith("g:"))

        cid_user = tracker.mark_connection(
            "u:alice", client_id="c_dev_user_01", device_presence_id=device
        )
        cid_guest = tracker.mark_connection(
            "g:guest_dev", client_id="c_dev_guest_01", device_presence_id=device
        )
        conns = tracker.snapshot_debug()["sse_device_presence_ids"]
        self.assertEqual(conns[cid_user], device)
        self.assertEqual(conns[cid_guest], device)

        # ticket 载荷同样携带设备 ID（建连时由 mark_connection 写入）
        ticket = realtime_stats.create_stream_ticket(
            "alice",
            presence_id="u:alice",
            client_id="c_dev_user_01",
            device_presence_id_val=device,
        )
        consumed = realtime_stats.consume_stream_ticket_with_meta(ticket)
        self.assertIsNotNone(consumed)
        self.assertEqual(consumed[1]["device_presence_id"], device)

        # 非设备派生形态的键一律丢弃，避免脏值污染去重键
        cid_dirty = tracker.mark_connection(
            "u:alice", client_id="c_dev_dirty_01", device_presence_id="u:alice"
        )
        self.assertEqual(tracker.snapshot_debug()["sse_device_presence_ids"][cid_dirty], "")


class DbOnlineCaliberTests(_PatchedTestCase):
    """P0-5 + P1-2 + P1-3：DB 口径的 4h 硬闸与身份去重。"""

    def _patch_stats_db(self, conn):
        self.patch_attr(statistics, "_db_connection", lambda: conn)
        # 清空 10s 快照缓存，避免命中其他用例写入的旧值
        self.patch_attr(statistics, "_stats_db_cache", {"data": None, "ts": 0.0})

    @staticmethod
    def _sessions_db():
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.executescript(
            """
            CREATE TABLE sessions (
                token TEXT, username TEXT, role TEXT, guest_uid TEXT, guest_device_id TEXT,
                ip TEXT, user_agent TEXT, created_at TEXT, last_seen_at TEXT,
                expires_at TEXT, ip_city TEXT, ip_region TEXT, ip_country TEXT
            );
            CREATE TABLE users (username TEXT);
            CREATE TABLE user_visits (id INTEGER);
            CREATE TABLE user_metrics (total_api_calls INTEGER);
            CREATE TABLE user_messages (is_visible INTEGER);
            """
        )
        return conn

    @staticmethod
    def _seed_session(conn, token, username, role, created_at, last_seen_at, expires_at):
        conn.execute(
            "INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                token,
                username,
                role,
                "" if role != "guest" else username,
                "",
                "9.9.9.9",
                "UA",
                created_at,
                last_seen_at,
                expires_at,
                "",
                "",
                "",
            ),
        )

    def test_online_sql_enforces_session_created_hard_gate(self):
        from api.auth.db import _iso, _utc_now

        conn = self._sessions_db()
        now = _utc_now()
        # 旧版 72h token：创建于 5 小时前、expires 仍在未来、last_seen 是刚刚
        self._seed_session(
            conn,
            "tok-legacy",
            "legacy_user",
            "registered",
            _iso(now - timedelta(hours=5)),
            _iso(now),
            _iso(now + timedelta(hours=72)),
        )
        # 正常会话：10 分钟前创建
        self._seed_session(
            conn,
            "tok-fresh",
            "fresh_user",
            "registered",
            _iso(now - timedelta(minutes=10)),
            _iso(now),
            _iso(now + timedelta(hours=2)),
        )
        conn.commit()
        self._patch_stats_db(conn)

        snapshot = statistics._get_realtime_global_stats_sync()

        self.assertEqual(snapshot["online_users"], 1)
        self.assertEqual(snapshot["online_sessions"], 1)
        self.assertEqual(snapshot["online_by_role"], {"registered": 1})

    def test_stats_cache_is_not_mutated_by_tracker_merge(self):
        """缓存命中后 `*_db` 仍须是 DB 口径：merge 不得污染 10s 快照缓存。"""
        from api.auth.db import _iso, _utc_now

        conn = self._sessions_db()
        now = _utc_now()
        created = _iso(now - timedelta(minutes=10))
        last_seen = _iso(now)
        expires = _iso(now + timedelta(hours=2))
        self._seed_session(conn, "tok-a1", "alice", "registered", created, last_seen, expires)
        self._seed_session(conn, "tok-b1", "bob", "registered", created, last_seen, expires)
        conn.commit()
        self._patch_stats_db(conn)

        tracker = self.make_tracker()
        self.patch_attr(statistics, "get_online_tracker", lambda: tracker)
        # tracker 侧只有 1 人，与 DB 侧 2 人不同：任何口径串味都会立刻暴露
        tracker.mark_heartbeat("u:alice", client_id="c_cache_merge_01", role="registered")

        first = statistics._merge_online_tracker(statistics._get_realtime_global_stats_sync())
        self.assertEqual(first["online_users_db"], 2)
        self.assertEqual(first["online_users"], 1)

        # 第二次走缓存命中：DB 口径必须原样保留，不能被上一次 merge 的 tracker 值覆盖
        second = statistics._merge_online_tracker(statistics._get_realtime_global_stats_sync())
        self.assertEqual(second["online_users_db"], 2)
        self.assertEqual(second["online_by_role_db"], {"registered": 2})
        self.assertEqual(second["online_users"], 1)

    def test_online_by_role_deduplicates_identities_and_excludes_guests(self):
        from api.auth.db import _iso, _utc_now

        conn = self._sessions_db()
        now = _utc_now()
        created = _iso(now - timedelta(minutes=10))
        last_seen = _iso(now)
        expires = _iso(now + timedelta(hours=2))

        # 同一账号两个标签页 = 两条会话行
        self._seed_session(conn, "tok-a1", "alice", "registered", created, last_seen, expires)
        self._seed_session(conn, "tok-a2", "alice", "registered", created, last_seen, expires)
        self._seed_session(conn, "tok-admin", "admin", "admin", created, last_seen, expires)
        # 游客：username 形如 guest_*，且同一身份两条会话
        self._seed_session(
            conn, "tok-g1", "guest_0123456789ab", "guest", created, last_seen, expires
        )
        self._seed_session(
            conn, "tok-g2", "guest_0123456789ab", "guest", created, last_seen, expires
        )
        # 遗留游客：role='guest' 但 username 不带 guest_ 前缀（旧版随机用户名）。
        # 必须仍归入游客档，否则「admin+registered == online_users」在生产上会破。
        self._seed_session(conn, "tok-g3", "user_1988", "guest", created, last_seen, expires)
        conn.commit()
        self._patch_stats_db(conn)

        snapshot = statistics._get_realtime_global_stats_sync()

        # 会话数按行计
        self.assertEqual(snapshot["online_sessions"], 6)
        # 用户数按身份去重且排除游客：alice + admin = 2
        self.assertEqual(snapshot["online_users"], 2)
        self.assertEqual(snapshot["online_guests"], 2)
        by_role = snapshot["online_by_role"]
        self.assertEqual(by_role, {"registered": 1, "admin": 1, "guest": 2})
        # 口径一致性：三个字段由同一身份映射派生，恒等关系不可破
        self.assertEqual(
            by_role["admin"] + by_role["registered"], snapshot["online_users"]
        )
        self.assertEqual(by_role["guest"], snapshot["online_guests"])


if __name__ == "__main__":
    unittest.main()
