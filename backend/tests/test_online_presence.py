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


class PresenceZombieChallengeTests(_PatchedTestCase):
    """V3.7.39：空闲标签页真人验证挑战、超时回收会话与多标签安全。"""

    def test_idle_threshold_default_matches_catalog(self):
        """调用点默认值必须与 catalog 登记默认一致（300），防代码/目录漂移。

        deploy/.env 的 1800 是生产显式覆盖，不是默认值；catalog 是默认权威。
        """
        from config.catalog import CONFIG_CATALOG

        recorded = {}

        def _capture(key, default=0, **kwargs):
            recorded[key] = default
            return default

        self.patch_attr(realtime_stats, "get_int", _capture)
        self._install_broadcaster()
        asyncio.run(realtime_stats._process_presence_challenges())

        self.assertEqual(
            recorded.get("PRESENCE_IDLE_CHALLENGE_SECONDS"),
            CONFIG_CATALOG["PRESENCE_IDLE_CHALLENGE_SECONDS"]["default"],
        )
        self.assertEqual(
            recorded.get("PRESENCE_CHALLENGE_TIMEOUT_SECONDS"),
            CONFIG_CATALOG["PRESENCE_CHALLENGE_TIMEOUT_SECONDS"]["default"],
        )

    def setUp(self):
        super().setUp()
        self.clock = {"now": 1000.0}
        self.patch_attr(
            realtime_stats,
            "_time",
            SimpleNamespace(monotonic=lambda: self.clock["now"]),
        )
        self.patch_attr(
            realtime_stats,
            "get_int",
            lambda key, default=0, **kwargs: {
                "PRESENCE_IDLE_CHALLENGE_SECONDS": 300,
                "PRESENCE_CHALLENGE_TIMEOUT_SECONDS": 30,
            }.get(key, default),
        )
        self.revoked = []
        import api.auth.session as session_mod

        self._real_revoke = session_mod.revoke_sessions_by_signature_sync
        self.patch_attr(
            session_mod,
            "revoke_sessions_by_signature_sync",
            lambda sig: self.revoked.append(sig) or 1,
        )
        self.tracker = self.make_tracker()

    def _install_broadcaster(self):
        class _FakeBroadcaster:
            client_count = 1

            def __init__(self):
                self.sent = []
                self.evicted = []

            async def send_to_conn_ids(self, conn_ids, event, data):
                ids = list(conn_ids)
                self.sent.append((ids, event, dict(data)))
                return len(ids)

            async def evict_conn_ids(self, conn_ids):
                self.evicted.extend(list(conn_ids))

        broadcaster = _FakeBroadcaster()
        self.patch_attr(realtime_stats, "get_broadcaster", lambda: broadcaster)
        return broadcaster

    def _seed_idle_tab(self, client_id="c_tab_1", session_sig="sig_alice"):
        conn_id = self.tracker.mark_connection(
            "u:alice",
            client_id=client_id,
            session_sig=session_sig,
            device_presence_id="g:dev_01",
        )
        self.tracker.mark_heartbeat(
            "u:alice",
            client_id=client_id,
            session_sig=session_sig,
            device_presence_id="g:dev_01",
            role="registered",
        )
        self.tracker.mark_authenticated_activity(
            "u:alice",
            client_id=client_id,
            session_sig=session_sig,
            device_presence_id="g:dev_01",
            role="registered",
        )
        return conn_id

    def _keep_pinging(self, start, end, client_id="c_tab_1", session_sig="sig_alice"):
        """模拟标签页持续发送 25s 心跳但无任何业务 API 活动。"""
        t = start + 25
        while t <= end:
            self.clock["now"] = t
            self.tracker.mark_heartbeat(
                "u:alice",
                client_id=client_id,
                session_sig=session_sig,
                device_presence_id="g:dev_01",
                role="registered",
            )
            t += 25

    def test_idle_tab_gets_challenge_and_timeout_revokes_session(self):
        broadcaster = self._install_broadcaster()
        conn_id = self._seed_idle_tab()
        self._keep_pinging(1000, 1300)

        self.clock["now"] = 1301
        asyncio.run(realtime_stats._process_presence_challenges())

        self.assertEqual(len(broadcaster.sent), 1)
        conn_ids, event, payload = broadcaster.sent[0]
        self.assertIn(conn_id, conn_ids)
        self.assertEqual(event, "presence_verify")
        self.assertTrue(payload["challenge_id"].startswith("pv_"))
        self.assertEqual(payload["expires_in"], 30)

        # 30s 内继续 ping 保持心跳，但用户未点击验证
        self._keep_pinging(1301, 1331)
        self.clock["now"] = 1332
        asyncio.run(realtime_stats._process_presence_challenges())

        self.assertEqual(self.revoked, ["sig_alice"])
        self.assertIn(conn_id, broadcaster.evicted)
        self.assertEqual(self.tracker.get_online_count(), 0)
        # 被判定僵尸后的持续 ping 不得重新计入在线
        self.clock["now"] = 1340
        self.tracker.mark_heartbeat(
            "u:alice",
            client_id="c_tab_1",
            session_sig="sig_alice",
            role="registered",
        )
        self.assertEqual(self.tracker.get_online_count(), 0)

    def test_business_api_activity_cancels_pending_challenge(self):
        """挑战进行中产生业务 API 活动：视为真人操作，取消挑战且超时不回收令牌。"""
        broadcaster = self._install_broadcaster()
        self._seed_idle_tab(client_id="c_tab_cancel", session_sig="sig_cancel")
        self._keep_pinging(1000, 1300, client_id="c_tab_cancel", session_sig="sig_cancel")
        self.clock["now"] = 1301
        asyncio.run(realtime_stats._process_presence_challenges())
        self.assertEqual(len(broadcaster.sent), 1)
        self.assertEqual(len(self.tracker.snapshot_debug()["idle_challenges"]), 1)

        # 用户在倒计时窗口内调用业务 API：挑战应立即取消，不进入僵尸判定
        self.clock["now"] = 1310
        self.tracker.mark_authenticated_activity(
            "u:alice",
            client_id="c_tab_cancel",
            session_sig="sig_cancel",
            role="registered",
        )
        self.assertEqual(self.tracker.snapshot_debug()["idle_challenges"], {})
        self.clock["now"] = 1340
        asyncio.run(realtime_stats._process_presence_challenges())
        self.assertEqual(self.revoked, [])
        self.assertEqual(self.tracker.snapshot_debug()["zombie_clients"], [])
        self.assertEqual(self.tracker.get_online_count(), 1)

    def test_recent_business_api_prevents_challenge(self):
        self._install_broadcaster()
        self._seed_idle_tab()
        self._keep_pinging(1000, 1250)
        # 用户在 5 分钟窗口内产生业务 API 活动
        self.clock["now"] = 1260
        self.tracker.mark_authenticated_activity(
            "u:alice", client_id="c_tab_1", session_sig="sig_alice", role="registered"
        )
        self._keep_pinging(1260, 1300)
        self.clock["now"] = 1301
        asyncio.run(realtime_stats._process_presence_challenges())
        self.assertEqual(self.tracker.snapshot_debug()["idle_challenges"], {})

    def test_multi_tab_session_not_revoked_when_other_tab_active(self):
        broadcaster = self._install_broadcaster()
        self._seed_idle_tab(client_id="c_tab_idle", session_sig="sig_shared")
        self.tracker.mark_connection(
            "u:alice", client_id="c_tab_active", session_sig="sig_shared"
        )
        self.tracker.mark_heartbeat(
            "u:alice", client_id="c_tab_active", session_sig="sig_shared"
        )
        self._keep_pinging(1000, 1300, client_id="c_tab_idle", session_sig="sig_shared")
        # 另一标签页在近期有真实业务活动
        self.clock["now"] = 1290
        self.tracker.mark_authenticated_activity(
            "u:alice",
            client_id="c_tab_active",
            session_sig="sig_shared",
            role="registered",
        )
        self.clock["now"] = 1301
        asyncio.run(realtime_stats._process_presence_challenges())
        self.assertEqual(len(broadcaster.sent), 1)
        self._keep_pinging(1301, 1331, client_id="c_tab_idle", session_sig="sig_shared")
        self.clock["now"] = 1330
        # 活跃标签页同样持续心跳（正常前端每 25s 一次）
        self.tracker.mark_heartbeat(
            "u:alice", client_id="c_tab_active", session_sig="sig_shared"
        )
        self.clock["now"] = 1332
        asyncio.run(realtime_stats._process_presence_challenges())

        # 共享 token 不回收，仅撤销空闲标签页；活跃标签页仍在线
        self.assertEqual(self.revoked, [])
        self.assertEqual(self.tracker.get_online_count(), 1)
        self.assertEqual(
            self.tracker.snapshot_debug()["idle_challenges"],
            {},
        )
        self.assertIn("u:alice|c_tab_idle", self.tracker.snapshot_debug()["zombie_clients"])

    def test_ping_delivers_challenge_and_verify_resets_activity(self):
        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_verify", session_sig="sig_verify")
        self._keep_pinging(1000, 1300, client_id="c_tab_verify", session_sig="sig_verify")
        self.clock["now"] = 1301
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        self.assertEqual(len(created), 1)
        challenge_id = created[0]["challenge_id"]

        # 首次经 ping 响应下发即启动 30s 倒计时
        info = tracker.challenge_for_client(
            "u:alice", "c_tab_verify", self.clock["now"], 30.0
        )
        self.assertEqual(info["challenge_id"], challenge_id)
        self.assertEqual(info["expires_in"], 30)
        self.assertFalse(tracker.is_challenge_expired(challenge_id, self.clock["now"]))
        self.assertTrue(tracker.is_challenge_expired(challenge_id, self.clock["now"] + 31))

        # 真人验证成功：清除挑战、重置 API 活跃时间
        self.clock["now"] = 1320
        self.assertTrue(
            tracker.complete_challenge(
                challenge_id, "u:alice", "c_tab_verify", self.clock["now"]
            )
        )
        self.assertIsNone(
            tracker.challenge_for_client(
                "u:alice", "c_tab_verify", self.clock["now"], 30.0
            )
        )
        activity = tracker.snapshot_debug()["api_activity_age_seconds"]
        self.assertEqual(activity.get("u:alice|c_tab_verify"), 0.0)
        # 验证成功后不再处于僵尸抑制
        self.clock["now"] = 1330
        tracker.mark_heartbeat(
            "u:alice", client_id="c_tab_verify", session_sig="sig_verify"
        )
        self.assertEqual(tracker.get_online_count(), 1)

    def test_revoke_sessions_by_signature_only_expires_target_token(self):
        import hashlib
        from contextlib import contextmanager
        import api.auth.session as session_mod

        conn = sqlite3.connect(":memory:", check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE sessions (token TEXT, expires_at TEXT)")
        future = "2999-01-01T00:00:00+00:00"
        conn.executemany(
            "INSERT INTO sessions VALUES (?, ?)",
            [("token-a", future), ("token-b", future)],
        )
        conn.commit()

        @contextmanager
        def _fake_db():
            yield conn

        self.patch_attr(session_mod, "_db_connection", _fake_db)
        # 恢复真实实现（setUp 为端到端测试安装了桩）
        self.patch_attr(
            session_mod, "revoke_sessions_by_signature_sync", self._real_revoke
        )
        sig_a = hashlib.sha256(b"token-a").hexdigest()[:16]
        revoked = session_mod.revoke_sessions_by_signature_sync(sig_a)
        self.assertEqual(revoked, 1)
        rows = {
            row["token"]: row["expires_at"]
            for row in conn.execute("SELECT token, expires_at FROM sessions").fetchall()
        }
        self.assertNotEqual(rows["token-a"], future)
        self.assertEqual(rows["token-b"], future)
        self.assertEqual(session_mod.revoke_sessions_by_signature_sync("missing"), 0)
        conn.close()

    def test_ping_rejects_revoked_token_with_session_expired(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod

        self.make_tracker()
        self.patch_attr(session_mod, "_get_session_sync", lambda *a, **k: None)
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/ping",
                headers={
                    "Authorization": "Bearer revoked-token",
                    "X-Presence-Client-Id": "c_tab_revoked",
                },
            )
        self.assertEqual(resp.status_code, 401)
        detail = resp.json()["detail"]
        self.assertEqual(detail.get("code"), "SESSION_EXPIRED")

    def test_verify_endpoint_checks_turnstile_action_and_completes_challenge(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod
        import api.auth.turnstile as turnstile_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_ep", session_sig="sig_ep")
        self._keep_pinging(1000, 1300, client_id="c_tab_ep", session_sig="sig_ep")
        self.clock["now"] = 1301
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        challenge_id = created[0]["challenge_id"]
        tracker.mark_challenge_delivered(challenge_id, self.clock["now"], 30.0)
        self.clock["now"] = 1310

        fake_session = {"username": "alice", "role": "registered"}
        self.patch_attr(
            session_mod, "_get_session_sync", lambda *a, **k: fake_session
        )
        seen = []

        async def _fake_verify(token, action=""):
            seen.append((token, action))
            return True

        self.patch_attr(turnstile_mod, "verify_turnstile", _fake_verify)
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_ep",
                },
                json={
                    "challenge_id": challenge_id,
                    "turnstile_token": "verify-token-1",
                },
            )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json().get("ok"))
        self.assertEqual(seen, [("verify-token-1", "presence_verify")])
        self.assertIsNone(
            tracker.challenge_for_client(
                "u:alice", "c_tab_ep", self.clock["now"], 30.0
            )
        )

    def test_verify_submitted_before_deadline_succeeds_after_slow_siteverify(self):
        """提交时未过期即受理；Siteverify 耗时超过 deadline 时扫描不误回收。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod
        import api.auth.turnstile as turnstile_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_slow", session_sig="sig_slow")
        self._keep_pinging(1000, 1300, client_id="c_tab_slow", session_sig="sig_slow")
        self.clock["now"] = 1301
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        challenge_id = created[0]["challenge_id"]
        tracker.mark_challenge_delivered(challenge_id, self.clock["now"], 30.0)
        # deadline = 1331；在 1325 提交，未过期
        self.clock["now"] = 1325

        fake_session = {"username": "alice", "role": "registered"}
        self.patch_attr(
            session_mod, "_get_session_sync", lambda *a, **k: fake_session
        )
        verify_calls = []

        async def _slow_verify(token, action=""):
            verify_calls.append((token, action))
            # 模拟 Siteverify 8s 超时：真实时间已越过 deadline
            self.clock["now"] = 1335
            # 校验中挑战不得被超时扫描回收/判僵尸
            self.assertEqual(tracker.expire_challenges(self.clock["now"]), [])
            return True

        self.patch_attr(turnstile_mod, "verify_turnstile", _slow_verify)
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_slow",
                },
                json={
                    "challenge_id": challenge_id,
                    "turnstile_token": "slow-token",
                },
            )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json().get("ok"))
        self.assertEqual(verify_calls, [("slow-token", "presence_verify")])
        self.assertEqual(self.revoked, [])
        self.assertIsNone(
            tracker.challenge_for_client(
                "u:alice", "c_tab_slow", self.clock["now"], 30.0
            )
        )

    def test_verify_after_deadline_is_rejected_without_calling_turnstile(self):
        """超过 deadline 才提交：直接拒绝，不调用 Cloudflare，也不接受迟交令牌。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod
        import api.auth.turnstile as turnstile_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_late", session_sig="sig_late")
        self._keep_pinging(1000, 1300, client_id="c_tab_late", session_sig="sig_late")
        self.clock["now"] = 1301
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        challenge_id = created[0]["challenge_id"]
        tracker.mark_challenge_delivered(challenge_id, self.clock["now"], 30.0)
        # deadline = 1331；1332 已过期
        self.clock["now"] = 1332

        fake_session = {"username": "alice", "role": "registered"}
        self.patch_attr(
            session_mod, "_get_session_sync", lambda *a, **k: fake_session
        )
        verify_calls = []

        async def _must_not_verify(token, action=""):
            verify_calls.append((token, action))
            return True

        self.patch_attr(turnstile_mod, "verify_turnstile", _must_not_verify)
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_late",
                },
                json={
                    "challenge_id": challenge_id,
                    "turnstile_token": "late-token",
                },
            )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(verify_calls, [])

    def test_frontend_activity_prevents_challenge_and_auto_acks_backend_idle(self):
        """前端持续上报交互/URL 变化：后端不触发挑战；若已有 backend_idle 挑战则自动确认。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod
        import api.auth.turnstile as turnstile_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_ui", session_sig="sig_ui")
        self._keep_pinging(1000, 1250, client_id="c_tab_ui", session_sig="sig_ui")
        # 260s 时前端上报真实 URL 更新，即便没有业务 API 调用也不应触发挑战
        self.clock["now"] = 1260
        tracker.record_client_activity(
            "u:alice",
            "c_tab_ui",
            idle_seconds=5.0,
            reason="url",
            has_activity=True,
            now=self.clock["now"],
        )
        self.clock["now"] = 1301
        asyncio.run(realtime_stats._process_presence_challenges())
        self.assertEqual(tracker.snapshot_debug()["idle_challenges"], {})

        # 若后端已产生 backend_idle 挑战，frontend_activity 模式免 Turnstile 直接确认
        self._keep_pinging(1250, 1600, client_id="c_tab_ui", session_sig="sig_ui")
        self.clock["now"] = 1600
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        self.assertEqual(len(created), 1)
        challenge_id = created[0]["challenge_id"]
        self.assertEqual(created[0]["source"], "backend_idle")
        tracker.mark_challenge_delivered(challenge_id, self.clock["now"], 30.0)

        self.patch_attr(
            session_mod,
            "_get_session_sync",
            lambda *a, **k: {"username": "alice", "role": "registered"},
        )
        turnstile_called = []

        async def _must_not_call(token, action=""):
            turnstile_called.append((token, action))
            return True

        self.patch_attr(turnstile_mod, "verify_turnstile", _must_not_call)
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_ui",
                },
                json={
                    "challenge_id": challenge_id,
                    "mode": "frontend_activity",
                    "client_idle_seconds": 3,
                    "client_activity_reason": "click",
                },
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json().get("mode"), "frontend_activity")
        self.assertEqual(turnstile_called, [])
        self.assertEqual(tracker.snapshot_debug()["idle_challenges"], {})

    def test_frontend_idle_has_higher_priority_and_allows_user_dismiss_while_verifying(self):
        """前端空闲高优触发：不被业务 API 取消，不接受静默 auto-ack，但允许用户显式关闭（含 verifying 中）。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_tab_fe", session_sig="sig_fe")
        self.patch_attr(
            session_mod,
            "_get_session_sync",
            lambda *a, **k: {"username": "alice", "role": "registered"},
        )
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            # 尽管后端刚有 API 活动，前端主动上报 client_idle=true 仍立即创建 frontend_idle 挑战
            ping_resp = client.post(
                "/api/statistics/presence/ping",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_fe",
                },
                json={"client_id": "c_tab_fe", "client_idle": True},
            )
            self.assertEqual(ping_resp.status_code, 200)
            verification = ping_resp.json().get("verification")
            self.assertIsNotNone(verification)
            self.assertEqual(verification["source"], "frontend_idle")
            challenge_id = verification["challenge_id"]

            # 后续后台业务 API 活动不得取消 frontend_idle 挑战
            self.clock["now"] = 1005
            tracker.mark_authenticated_activity(
                "u:alice",
                client_id="c_tab_fe",
                session_sig="sig_fe",
                role="registered",
            )
            self.assertIn(challenge_id, tracker.snapshot_debug()["idle_challenges"])

            # frontend_activity 静默确认不得绕过 frontend_idle 挑战
            auto_resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_fe",
                },
                json={"challenge_id": challenge_id, "mode": "frontend_activity"},
            )
            self.assertEqual(auto_resp.status_code, 400)

            # 模拟 Turnstile 已处于 verifying 状态，用户点击关闭/「我仍在操作」仍必须立即解除
            self.assertTrue(
                tracker.begin_challenge_verification(
                    challenge_id, "u:alice", "c_tab_fe", self.clock["now"]
                )
            )
            dismiss_resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_tab_fe",
                },
                json={"challenge_id": challenge_id, "mode": "user_dismiss"},
            )
            self.assertEqual(dismiss_resp.status_code, 200)
            self.assertEqual(dismiss_resp.json().get("mode"), "user_dismiss")
            self.assertEqual(tracker.snapshot_debug()["idle_challenges"], {})

    def test_public_config_includes_presence_thresholds(self):
        from config import public

        result = public.build_public_config()
        presence = result.get("presence")
        self.assertIsInstance(presence, dict)
        self.assertIn("idle_challenge_seconds", presence)
        self.assertIn("challenge_timeout_seconds", presence)

    def test_frontend_activity_does_not_leak_other_users_challenge_source(self):
        """越权传入他人 challenge_id 时，get_challenge_source 与 verify 不得泄露来源类型。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_owner", session_sig="sig_owner")
        ch = tracker.create_client_idle_challenge(
            "u:alice",
            "c_owner",
            self.clock["now"],
            30.0,
            session_sig="sig_owner",
            role="registered",
        )
        challenge_id = ch["challenge_id"]
        self.assertEqual(
            tracker.get_challenge_source(challenge_id, "u:alice", "c_owner"),
            "frontend_idle",
        )
        self.assertEqual(
            tracker.get_challenge_source(challenge_id, "u:bob", "c_other"),
            "",
        )

        self.patch_attr(
            session_mod,
            "_get_session_sync",
            lambda *a, **k: {"username": "bob", "role": "registered"},
        )
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/verify",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_other",
                },
                json={"challenge_id": challenge_id, "mode": "frontend_activity"},
            )
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.json().get("detail"), "验证挑战已失效，请重新登录")

    def test_stale_client_has_activity_does_not_cancel_backend_idle_challenge(self):
        """client_idle_seconds >= 阈值时，即使携带 client_has_activity=true 也不得取消 backend_idle 挑战。"""
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        import api.auth.session as session_mod

        tracker = self.tracker
        self.clock["now"] = 1000
        self._seed_idle_tab(client_id="c_stale", session_sig="sig_stale")
        self._keep_pinging(1000, 1301, client_id="c_stale", session_sig="sig_stale")
        self.clock["now"] = 1301
        created = tracker.create_idle_challenges(self.clock["now"], 300.0)
        self.assertEqual(len(created), 1)
        challenge_id = created[0]["challenge_id"]

        self.patch_attr(
            session_mod,
            "_get_session_sync",
            lambda *a, **k: {"username": "alice", "role": "registered"},
        )
        app = FastAPI()
        app.include_router(realtime_stats.router)
        with TestClient(app) as client:
            resp = client.post(
                "/api/statistics/presence/ping",
                headers={
                    "Authorization": "Bearer valid-token",
                    "X-Presence-Client-Id": "c_stale",
                },
                json={
                    "client_id": "c_stale",
                    "client_has_activity": True,
                    "client_idle_seconds": 600,
                    "client_activity_reason": "click",
                },
            )
        self.assertEqual(resp.status_code, 200)
        self.assertIn(challenge_id, tracker.snapshot_debug()["idle_challenges"])
