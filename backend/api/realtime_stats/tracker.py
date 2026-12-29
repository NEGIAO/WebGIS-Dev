"""In-memory OnlineUserTracker core (connections, heartbeats, snapshots, dedup, cleanup)."""

import secrets
import sys
from collections import OrderedDict
from threading import Lock as _ThreadLock
from typing import Any, Dict, List, Optional, Tuple

from api.auth.constants import ROLE_ADMIN, ROLE_GUEST, ROLE_REGISTERED

from .constants import (
    HEARTBEAT_WINDOW_SECONDS,
    SSE_CONNECTION_TTL_SECONDS,
    _is_countable_presence,
    normalize_client_id,
    normalize_presence_role,
    presence_id_from_session,
)
from .tracker_challenges import OnlineUserTrackerChallengeMixin


def _pkg():
    return sys.modules["api.realtime_stats"]


class OnlineUserTracker(OnlineUserTrackerChallengeMixin):
    """内存中的实时在线用户追踪器（线程安全）。"""

    def __init__(self, window: int = HEARTBEAT_WINDOW_SECONDS):
        self._active_window = window
        self._users: OrderedDict[str, float] = OrderedDict()
        self._beat_clients: Dict[str, Dict[str, Dict[str, Any]]] = {}
        self._connections: Dict[str, Dict[str, Any]] = {}
        self._pid_conns: Dict[str, set[str]] = {}
        # 二级索引：O(1) 按 client_id 查找活跃连接与兜底心跳，消除全表扫描
        self._client_conns: Dict[str, set[str]] = {}
        self._client_beat_pids: Dict[str, set[str]] = {}
        self._conns: Dict[str, int] = {}
        self._conn_seen: Dict[str, float] = {}
        self._roles: Dict[str, str] = {}
        self._api_activity: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._client_activity: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self._challenges: Dict[str, Dict[str, Any]] = {}
        self._client_challenges: Dict[Tuple[str, str], str] = {}
        self._zombie_clients: Dict[Tuple[str, str], float] = {}
        self._lock = _ThreadLock()
        self._last_cleanup = _pkg()._time.monotonic()
        self._last_prune = self._last_cleanup

    def _index_conn_locked(self, conn_id: str, client_id: str) -> None:
        if client_id:
            self._client_conns.setdefault(client_id, set()).add(conn_id)

    def _unindex_conn_locked(self, conn_id: str, client_id: str) -> None:
        if not client_id:
            return
        bucket = self._client_conns.get(client_id)
        if bucket is not None:
            bucket.discard(conn_id)
            if not bucket:
                self._client_conns.pop(client_id, None)

    def _index_beat_locked(self, pid: str, client_id: str) -> None:
        if client_id:
            self._client_beat_pids.setdefault(client_id, set()).add(pid)

    def _unindex_beat_locked(self, pid: str, client_id: str) -> None:
        if not client_id:
            return
        bucket = self._client_beat_pids.get(client_id)
        if bucket is not None:
            bucket.discard(pid)
            if not bucket:
                self._client_beat_pids.pop(client_id, None)

    def _pop_beat_locked(self, pid: str, client_id: str) -> None:
        clients = self._beat_clients.get(pid)
        if clients is not None and client_id in clients:
            clients.pop(client_id, None)
        self._unindex_beat_locked(pid, client_id)

    def _can_skip_online_diff_locked(
        self,
        pid: str,
        client_id: str,
        now: float,
        device_presence_id: str = "",
    ) -> bool:
        """快速路径：已在线且无同 client_id 跨身份抑制变化时跳过双次全量集合构建。"""
        if not _is_countable_presence(pid):
            return False
        ts = self._users.get(pid)
        if ts is None or (now - ts) > self._active_window:
            return False
        if client_id:
            if pid.startswith("u:"):
                existing_beat = self._beat_clients.get(pid, {}).get(client_id)
                if (
                    existing_beat is None
                    or (existing_beat.get("device_presence_id") or "") != device_presence_id
                ):
                    return False
            if len(self._client_beat_pids.get(client_id, ())) > 1:
                return False
            if len(self._client_conns.get(client_id, ())) > 1:
                return False
            # 若存在单条连接但归属不同身份，仍走精确比对以反映游客抑制变化
            for cid in self._client_conns.get(client_id, ()):
                if self._connections.get(cid, {}).get("presence_id") != pid:
                    return False
        return True

    def _sync_pid_conn_summary_locked(self, pid: str) -> None:
        conn_ids = self._pid_conns.get(pid)
        if not conn_ids:
            self._pid_conns.pop(pid, None)
            self._conns.pop(pid, None)
            self._conn_seen.pop(pid, None)
            return
        live_seen = [
            float(self._connections[cid]["last_seen"])
            for cid in conn_ids
            if cid in self._connections
        ]
        if not live_seen:
            self._pid_conns.pop(pid, None)
            self._conns.pop(pid, None)
            self._conn_seen.pop(pid, None)
            return
        self._conns[pid] = len(live_seen)
        self._conn_seen[pid] = max(live_seen)

    def _sync_pid_beat_summary_locked(self, pid: str) -> None:
        clients = self._beat_clients.get(pid)
        self._users.pop(pid, None)
        if not clients:
            self._beat_clients.pop(pid, None)
            return
        latest_ts = max(float(meta["ts"]) for meta in clients.values())
        if not self._users or latest_ts >= next(reversed(self._users.values())):
            self._users[pid] = latest_ts
            self._users.move_to_end(pid)
        else:
            self._users[pid] = latest_ts
            self._users = OrderedDict(sorted(self._users.items(), key=lambda kv: kv[1]))

    def _remove_conn_locked(self, conn_id: str) -> Optional[str]:
        rec = self._connections.pop(conn_id, None)
        if rec is None:
            return None
        self._unindex_conn_locked(conn_id, str(rec.get("client_id") or ""))
        pid = rec["presence_id"]
        cids = self._pid_conns.get(pid)
        if cids is not None:
            cids.discard(conn_id)
        self._sync_pid_conn_summary_locked(pid)
        return pid

    def _drop_client_id_locked(self, client_id: str) -> Tuple[List[str], bool]:
        if not client_id:
            return [], False
        removed_conns = list(self._client_conns.get(client_id, ()))
        changed = False
        for cid in removed_conns:
            if self._remove_conn_locked(cid) is not None:
                changed = True
        for pid in list(self._client_beat_pids.get(client_id, ())):
            clients = self._beat_clients.get(pid)
            if clients is not None and client_id in clients:
                self._pop_beat_locked(pid, client_id)
                self._sync_pid_beat_summary_locked(pid)
                changed = True
        self._forget_client_id_state_locked(client_id)
        return removed_conns, changed

    def _drop_session_beats_locked(
        self,
        session_sig: str,
        *,
        only_default: bool = False,
        only_if_no_active_conns: bool = False,
    ) -> None:
        """清理指定 session_sig 对应的兜底心跳；须持锁调用。"""
        if not session_sig:
            return
        if only_if_no_active_conns and any(
            rec.get("session_sig") == session_sig for rec in self._connections.values()
        ):
            return
        for pid in list(self._beat_clients.keys()):
            clients = self._beat_clients[pid]
            removed = False
            for ck, meta in list(clients.items()):
                if only_default and ck != "_default":
                    continue
                if meta.get("session_sig") == session_sig:
                    self._pop_beat_locked(pid, ck)
                    removed = True
            if removed:
                self._sync_pid_beat_summary_locked(pid)

    def mark_connection(
        self,
        user_id: str,
        conn_id: str = "",
        client_id: str = "",
        session_sig: str = "",
        device_presence_id: str = "",
        role: str = "",
    ) -> str:
        """SSE 连接建立时调用：登记 conn_id；同 client_id 重连时原子接管旧连接。"""
        if not user_id:
            return ""
        pkg = _pkg()
        resolved_conn_id = conn_id or f"conn_{secrets.token_hex(8)}"
        resolved_client_id = normalize_client_id(client_id)
        resolved_device_pid = (
            device_presence_id if device_presence_id.startswith("g:") else ""
        )
        now = pkg._time.monotonic()
        superseded_conns: List[str] = []
        changed = False

        with self._lock:
            existing_superseded = (
                list(self._client_conns.get(resolved_client_id, ()))
                if resolved_client_id
                else []
            )
            migrated_beats = (
                [
                    pid
                    for pid in list(self._client_beat_pids.get(resolved_client_id, ()))
                    if pid != user_id
                ]
                if resolved_client_id
                else []
            )
            same_identity_rebind = (
                bool(resolved_client_id)
                and not migrated_beats
                and bool(existing_superseded)
                and all(
                    self._connections.get(cid, {}).get("presence_id") == user_id
                    and self._connections.get(cid, {}).get("device_presence_id", "") == resolved_device_pid
                    for cid in existing_superseded
                )
            )
            fast_skip = same_identity_rebind
            before_online = None if fast_skip else self._online_names_locked(now)
            if resolved_client_id:
                superseded_conns = existing_superseded
                for cid in superseded_conns:
                    self._remove_conn_locked(cid)
                for pid in migrated_beats:
                    self._pop_beat_locked(pid, resolved_client_id)
                    self._sync_pid_beat_summary_locked(pid)

            old_rec = self._connections.get(resolved_conn_id)
            if old_rec is not None:
                self._unindex_conn_locked(resolved_conn_id, str(old_rec.get("client_id") or ""))
            self._connections[resolved_conn_id] = {
                "presence_id": user_id,
                "client_id": resolved_client_id,
                "session_sig": session_sig,
                "device_presence_id": resolved_device_pid,
                "last_seen": now,
                "last_write": now,
            }
            self._index_conn_locked(resolved_conn_id, resolved_client_id)
            self._roles[user_id] = normalize_presence_role(role, user_id)
            self._pid_conns.setdefault(user_id, set()).add(resolved_conn_id)
            self._sync_pid_conn_summary_locked(user_id)
            if fast_skip:
                changed = False
            else:
                after_online = self._online_names_locked(now)
                changed = before_online != after_online

        if superseded_conns:
            pkg.request_evict_conn_ids(superseded_conns)
        if changed:
            pkg.request_immediate_broadcast()
        return resolved_conn_id

    def drop_connection(self, user_id: str, conn_id: str = "") -> None:
        """SSE 连接断开时调用：按 conn_id 精确移除（无 conn_id 时移除最早一条）。"""
        if not user_id and not conn_id:
            return
        pkg = _pkg()
        changed = False
        with self._lock:
            before_online = self._online_names_locked(pkg._time.monotonic())
            target_cid = conn_id
            if not target_cid:
                cids = self._pid_conns.get(user_id)
                if cids:
                    target_cid = min(
                        cids,
                        key=lambda cid: self._connections.get(cid, {}).get("last_seen", 0.0),
                    )
            if target_cid and target_cid in self._connections:
                self._remove_conn_locked(target_cid)
            after_online = self._online_names_locked(pkg._time.monotonic())
            changed = before_online != after_online
        if changed:
            pkg.request_immediate_broadcast()

    def drop_stream_connection(
        self,
        user_id: str,
        conn_id: str,
        client_id: str = "",
        session_sig: str = "",
    ) -> None:
        """SSE 生成器退出时的精准清理（V3.7.11 竞态修复）。"""
        pkg = _pkg()
        resolved_client_id = normalize_client_id(client_id)
        now = pkg._time.monotonic()
        changed = False
        with self._lock:
            before_online = self._online_names_locked(now)
            rec = self._connections.get(conn_id)
            if rec is None:
                return
            self._remove_conn_locked(conn_id)
            if resolved_client_id:
                has_live_client_conn = bool(self._client_conns.get(resolved_client_id))
                if not has_live_client_conn:
                    for pid in list(self._client_beat_pids.get(resolved_client_id, ())):
                        self._pop_beat_locked(pid, resolved_client_id)
                        self._sync_pid_beat_summary_locked(pid)
            elif session_sig:
                self._drop_session_beats_locked(session_sig)
            after_online = self._online_names_locked(now)
            changed = before_online != after_online
        if changed:
            pkg.request_immediate_broadcast()

    def touch_connection(self, user_id: str, conn_id: str = "") -> None:
        """刷新连接侧的「服务端写出」时刻（SSE keep-alive / 事件写出后调用）。"""
        if not user_id and not conn_id:
            return
        now = _pkg()._time.monotonic()
        with self._lock:
            if conn_id:
                rec = self._connections.get(conn_id)
                if rec is not None:
                    rec["last_write"] = now
                return
            cids = self._pid_conns.get(user_id)
            if not cids:
                return
            for cid in cids:
                rec = self._connections.get(cid)
                if rec is not None:
                    rec["last_write"] = now

    def prune_stale_connections_with_ids(self, ttl: int = SSE_CONNECTION_TTL_SECONDS) -> List[str]:
        """剔除超过 TTL 无活动的 SSE 连接，返回被剔除的 conn_id 列表。"""
        now = _pkg()._time.monotonic()
        stale_conns: List[str] = []
        with self._lock:
            for cid, rec in list(self._connections.items()):
                pid = rec["presence_id"]
                effective_seen = rec["last_seen"]
                ext_seen = self._conn_seen.get(pid)
                if ext_seen is not None and ext_seen < effective_seen:
                    effective_seen = ext_seen
                if now - effective_seen > ttl:
                    stale_conns.append(cid)
            for cid in stale_conns:
                self._remove_conn_locked(cid)
        return stale_conns

    def prune_stale_connections(self, ttl: int = SSE_CONNECTION_TTL_SECONDS) -> bool:
        """剔除超过 TTL 无活动的 SSE 连接；有剔除返回 True。"""
        return bool(self.prune_stale_connections_with_ids(ttl=ttl))

    def drop_session_signature(self, session_sig: str) -> List[str]:
        """按 session_sig 精准剔除已撤销/删除会话的所有连接与心跳。"""
        sig = str(session_sig or "").strip()
        if not sig:
            return []
        return self.drop_presence("", client_id="", session_sig=sig)

    def mark_authenticated_activity(
        self,
        user_id: str,
        client_id: str = "",
        session_sig: str = "",
        device_presence_id: str = "",
        role: str = "",
    ) -> None:
        """记录普通鉴权活跃（兜底信号）；对应标签页/身份已有存活 SSE 连接时不创建兜底心跳。"""
        if not user_id:
            return
        pkg = _pkg()
        now = pkg._time.monotonic()
        resolved_client_id = normalize_client_id(client_id)
        if not resolved_client_id:
            return
        resolved_device_pid = (
            device_presence_id if device_presence_id.startswith("g:") else ""
        )
        changed = False
        with self._lock:
            self._record_api_activity_locked(
                user_id,
                resolved_client_id,
                session_sig,
                resolved_device_pid,
                role,
                now,
            )
            cids = self._pid_conns.get(user_id)
            if cids:
                matched = False
                for cid in cids:
                    rec = self._connections.get(cid)
                    if rec is None:
                        continue
                    if rec.get("client_id") == resolved_client_id:
                        rec["last_seen"] = now
                        if resolved_device_pid and not rec.get("device_presence_id"):
                            rec["device_presence_id"] = resolved_device_pid
                        matched = True
                if matched:
                    self._roles[user_id] = normalize_presence_role(role, user_id)
                    self._sync_pid_conn_summary_locked(user_id)
                    return

            beat_key = resolved_client_id
            migrated_pids = [
                pid for pid in list(self._client_beat_pids.get(beat_key, ())) if pid != user_id
            ]
            fast_skip = not migrated_pids and self._can_skip_online_diff_locked(
                user_id, beat_key, now, resolved_device_pid
            )
            before_online = None if fast_skip else self._online_names_locked(now)
            for pid in migrated_pids:
                self._pop_beat_locked(pid, beat_key)
                self._sync_pid_beat_summary_locked(pid)

            existing_beat = self._beat_clients.get(user_id, {}).get(beat_key)
            self._beat_clients.setdefault(user_id, {})[beat_key] = {
                "ts": now,
                "created_at": float((existing_beat or {}).get("created_at", now)),
                "session_sig": session_sig,
                "device_presence_id": resolved_device_pid,
                "fallback": True,
            }
            self._index_beat_locked(user_id, beat_key)
            self._roles[user_id] = normalize_presence_role(role, user_id)
            self._sync_pid_beat_summary_locked(user_id)
            if now - self._last_cleanup > 60:
                self._cleanup(now)
            if fast_skip:
                changed = False
            else:
                after_online = self._online_names_locked(now)
                changed = before_online != after_online

        if changed:
            pkg.request_immediate_broadcast()

    def mark_heartbeat(
        self,
        user_id: str,
        client_id: str = "",
        session_sig: str = "",
        device_presence_id: str = "",
        role: str = "",
    ) -> None:
        """记录显式降级心跳（presence ping）；在线集合变更时触发即时广播。"""
        if not user_id:
            return
        pkg = _pkg()
        now = pkg._time.monotonic()
        resolved_client_id = normalize_client_id(client_id)
        if not resolved_client_id:
            return
        resolved_device_pid = (
            device_presence_id if device_presence_id.startswith("g:") else ""
        )
        changed = False
        with self._lock:
            if (user_id, resolved_client_id) in self._zombie_clients:
                return
            beat_key = resolved_client_id
            migrated_pids = [
                pid for pid in list(self._client_beat_pids.get(beat_key, ())) if pid != user_id
            ]
            fast_skip = not migrated_pids and self._can_skip_online_diff_locked(
                user_id, beat_key, now, resolved_device_pid
            )
            before_online = None if fast_skip else self._online_names_locked(now)
            for pid in migrated_pids:
                self._pop_beat_locked(pid, beat_key)
                self._sync_pid_beat_summary_locked(pid)

            existing_beat = self._beat_clients.get(user_id, {}).get(beat_key)
            self._beat_clients.setdefault(user_id, {})[beat_key] = {
                "ts": now,
                "created_at": float((existing_beat or {}).get("created_at", now)),
                "session_sig": session_sig,
                "device_presence_id": resolved_device_pid,
                "fallback": False,
            }
            self._index_beat_locked(user_id, beat_key)
            self._roles[user_id] = normalize_presence_role(role, user_id)
            self._sync_pid_beat_summary_locked(user_id)

            cids = self._pid_conns.get(user_id)
            if cids:
                for cid in cids:
                    rec = self._connections.get(cid)
                    if rec is None:
                        continue
                    if rec.get("client_id") == resolved_client_id:
                        rec["last_seen"] = now
                        if resolved_device_pid and not rec.get("device_presence_id"):
                            rec["device_presence_id"] = resolved_device_pid
                self._sync_pid_conn_summary_locked(user_id)

            if now - self._last_cleanup > 60:
                self._cleanup(now)
            if fast_skip:
                changed = False
            else:
                after_online = self._online_names_locked(now)
                changed = before_online != after_online

        if changed:
            pkg.request_immediate_broadcast()

    def drop_presence(
        self,
        user_id: str,
        client_id: str = "",
        session_sig: str = "",
    ) -> List[str]:
        """离线/注销信号。"""
        pkg = _pkg()
        resolved_client_id = normalize_client_id(client_id)
        if not user_id and not resolved_client_id and not session_sig:
            return []

        evicted_conns: List[str] = []
        changed = False
        now = pkg._time.monotonic()
        with self._lock:
            before_online = self._online_names_locked(now)
            if resolved_client_id:
                evicted_conns, _ = self._drop_client_id_locked(resolved_client_id)
            elif session_sig:
                for cid, rec in list(self._connections.items()):
                    if rec.get("session_sig") == session_sig and (
                        not user_id or rec["presence_id"] == user_id
                    ):
                        if self._remove_conn_locked(cid) is not None:
                            evicted_conns.append(cid)
                for pid in list(self._beat_clients.keys()):
                    if user_id and pid != user_id:
                        continue
                    clients = self._beat_clients[pid]
                    for ck, meta in list(clients.items()):
                        if meta.get("session_sig") == session_sig:
                            self._pop_beat_locked(pid, ck)
                    self._sync_pid_beat_summary_locked(pid)
                self._forget_session_state_locked(session_sig, user_id=user_id)
            elif user_id:
                for cid in list(self._pid_conns.get(user_id, set())):
                    if self._remove_conn_locked(cid) is not None:
                        evicted_conns.append(cid)
                for ck in list(self._beat_clients.get(user_id, ())):
                    self._unindex_beat_locked(user_id, ck)
                self._beat_clients.pop(user_id, None)
                self._users.pop(user_id, None)
                self._roles.pop(user_id, None)
                self._forget_pid_state_locked(user_id)

            after_online = self._online_names_locked(now)
            changed = before_online != after_online or bool(evicted_conns)

        if evicted_conns:
            pkg.request_evict_conn_ids(evicted_conns)
        if changed:
            pkg.request_immediate_broadcast()
        return evicted_conns

    def snapshot_debug(self) -> Dict[str, Any]:
        """管理员排查用：当前 tracker 内部状态快照。"""
        with self._lock:
            now = _pkg()._time.monotonic()
            self._cleanup(now)
            conns = {pid: cnt for pid, cnt in self._conns.items()}
            beats = {
                pid: round(now - ts, 1)
                for pid, ts in self._users.items()
                if now - ts <= self._active_window
            }
            conn_beat_age = {
                pid: round(now - ts, 1) for pid, ts in self._conn_seen.items()
            }
            conn_write_age: Dict[str, float] = {}
            for rec in self._connections.values():
                pid = rec["presence_id"]
                written = float(rec.get("last_write", rec.get("last_seen", now)))
                age = round(now - written, 1)
                if pid not in conn_write_age or age < conn_write_age[pid]:
                    conn_write_age[pid] = age
            fallback_only = sorted(
                pid
                for pid, clients in self._beat_clients.items()
                if clients and all(meta.get("fallback") for meta in clients.values())
            )
            online, suppressed = self._resolve_online_and_suppressed_locked(now)
            api_activity_age = {
                f"{pid}|{cid}": round(now - float(rec.get("last_api") or 0), 1)
                for (pid, cid), rec in self._api_activity.items()
                if now - float(rec.get("last_api") or 0) <= max(self._active_window * 8, 3600)
            }
            client_activity_age = {
                f"{pid}|{cid}": round(now - float(rec.get("last_active") or 0), 1)
                for (pid, cid), rec in self._client_activity.items()
                if now - float(rec.get("last_active") or 0) <= max(self._active_window * 8, 3600)
            }
            idle_challenges = {
                challenge_id: {
                    "presence_id": ch["presence_id"],
                    "client_id": ch["client_id"],
                    "source": str(ch.get("source") or "backend_idle"),
                    "delivered": ch.get("delivered_at") is not None,
                    "remaining_seconds": (
                        round(max(0.0, float(ch["deadline"]) - now), 1)
                        if ch.get("deadline") is not None
                        else None
                    ),
                }
                for challenge_id, ch in self._challenges.items()
            }
            zombie_clients = sorted(f"{pid}|{cid}" for pid, cid in self._zombie_clients)
            sse_device_presence_ids = {
                cid: rec.get("device_presence_id", "")
                for cid, rec in self._connections.items()
            }
            sse_client_ids = {
                cid: rec.get("client_id", "")
                for cid, rec in self._connections.items()
            }
        return {
            "online_count": len(online),
            "online_presence_ids": sorted(online),
            "suppressed_guest_ids": sorted(suppressed),
            "sse_connections": conns,
            "sse_conn_count_total": sum(conns.values()),
            "sse_conn_age_seconds": conn_write_age,
            "sse_heartbeat_age_seconds": conn_beat_age,
            "sse_device_presence_ids": sse_device_presence_ids,
            "sse_client_ids": sse_client_ids,
            "fallback_heartbeat_age_seconds": beats,
            "fallback_only_presence_ids": fallback_only,
            "api_activity_age_seconds": api_activity_age,
            "client_activity_age_seconds": client_activity_age,
            "idle_challenges": idle_challenges,
            "zombie_clients": zombie_clients,
            "window_seconds": self._active_window,
            "conn_ttl_seconds": SSE_CONNECTION_TTL_SECONDS,
        }

    def _resolve_online_and_suppressed_locked(self, now: float) -> Tuple[set, set]:
        """计算有效在线身份集合与被同浏览器已登录账号去重压制的游客 ID。须持锁调用。"""
        if now - self._last_cleanup >= 5.0:
            self._cleanup(now)
        raw = {u for u, ts in self._users.items() if now - ts <= self._active_window}

        suppressed_guests = set()
        logged_in_clients = set()
        for rec in self._connections.values():
            if not rec["presence_id"].startswith("u:"):
                continue
            if rec.get("device_presence_id"):
                suppressed_guests.add(rec["device_presence_id"])
            if rec.get("client_id"):
                logged_in_clients.add(rec["client_id"])
        for pid, clients in self._beat_clients.items():
            if not pid.startswith("u:"):
                continue
            for client_id, meta in clients.items():
                if now - float(meta["ts"]) > self._active_window:
                    continue
                if meta.get("device_presence_id"):
                    suppressed_guests.add(meta["device_presence_id"])
                if client_id and client_id != "_default":
                    logged_in_clients.add(client_id)

        if logged_in_clients:
            for pid in raw:
                if not pid.startswith("g:"):
                    continue
                guest_clients = {
                    rec.get("client_id")
                    for rec in self._connections.values()
                    if rec.get("presence_id") == pid and rec.get("client_id")
                }
                guest_clients.update(
                    cid for cid in self._beat_clients.get(pid, {}) if cid != "_default"
                )
                if guest_clients & logged_in_clients:
                    suppressed_guests.add(pid)

        countable = {
            pid for pid in raw if _is_countable_presence(pid) and pid not in suppressed_guests
        }
        return countable, suppressed_guests & raw

    def _online_names_locked(self, now: float) -> set:
        countable, _ = self._resolve_online_and_suppressed_locked(now)
        return countable

    def _online_names(self) -> set:
        """当前在线身份集合。须持锁调用。"""
        return self._online_names_locked(_pkg()._time.monotonic())

    def _prune_stale_connections_locked(self, now: float, ttl: int = SSE_CONNECTION_TTL_SECONDS) -> List[str]:
        stale_conns: List[str] = []
        for cid, rec in list(self._connections.items()):
            pid = rec["presence_id"]
            effective_seen = rec["last_seen"]
            ext_seen = self._conn_seen.get(pid)
            if ext_seen is not None and ext_seen < effective_seen:
                effective_seen = ext_seen
            if now - effective_seen > ttl:
                stale_conns.append(cid)
        for cid in stale_conns:
            self._remove_conn_locked(cid)
        self._last_prune = now
        return stale_conns

    def get_online_count(self) -> int:
        """返回当前在线独立用户数（单次持锁）。"""
        now = _pkg()._time.monotonic()
        with self._lock:
            self._prune_stale_connections_locked(now)
            return len(self._online_names_locked(now))

    def get_online_count_cached(self, max_prune_age: float = 5.0) -> int:
        """高频响应专用：单次持锁且按 >=max_prune_age 秒限频清理过期 SSE 连接。"""
        now = _pkg()._time.monotonic()
        with self._lock:
            if (now - self._last_prune) >= max_prune_age:
                self._prune_stale_connections_locked(now)
            return len(self._online_names_locked(now))

    def get_online_users(self) -> list:
        """返回当前在线用户名列表。"""
        with self._lock:
            return list(self._online_names())

    def snapshot_online(self) -> Tuple[int, list]:
        """一次加锁返回 (在线数, 在线名单)，避免 count/list 两次读取竞态。"""
        with self._lock:
            ids = sorted(self._online_names())
        return len(ids), ids

    def snapshot_online_with_roles(self) -> Tuple[int, list, Dict[str, int]]:
        """一次加锁返回 (在线数, 在线名单, 三类角色分布)。"""
        with self._lock:
            now = _pkg()._time.monotonic()
            countable, _ = self._resolve_online_and_suppressed_locked(now)
            ids = sorted(countable)
            by_role = {ROLE_ADMIN: 0, ROLE_REGISTERED: 0, ROLE_GUEST: 0}
            for pid in ids:
                by_role[normalize_presence_role(self._roles.get(pid), pid)] += 1
        return len(ids), ids, by_role

    def snapshot_details(self) -> List[Dict[str, Any]]:
        """一次加锁返回当前在线身份的明细。"""
        now = _pkg()._time.monotonic()
        details: List[Dict[str, Any]] = []
        with self._lock:
            countable, _ = self._resolve_online_and_suppressed_locked(now)
            for pid in sorted(countable):
                beat_clients = self._beat_clients.get(pid, {})
                conn_ids = [
                    cid
                    for cid, rec in self._connections.items()
                    if rec.get("presence_id") == pid
                ]
                timestamps = [float(meta["ts"]) for meta in beat_clients.values()]
                timestamps.extend(
                    float(self._connections[cid]["last_seen"]) for cid in conn_ids
                )
                last_seen = max(timestamps) if timestamps else now
                details.append(
                    {
                        "presence_id": pid,
                        "client_ids": sorted(
                            cid for cid in beat_clients if cid and cid != "_default"
                        ),
                        "session_count": len(beat_clients),
                        "sse_connections": len(conn_ids),
                        "session_sigs": sorted(
                            {
                                str(meta.get("session_sig") or "")
                                for meta in beat_clients.values()
                                if meta.get("session_sig")
                            }
                            | {
                                str(self._connections[cid].get("session_sig") or "")
                                for cid in conn_ids
                                if self._connections[cid].get("session_sig")
                            }
                        ),
                        "device_presence_ids": sorted(
                            {
                                rec.get("device_presence_id", "")
                                for cid in conn_ids
                                for rec in [self._connections[cid]]
                                if rec.get("device_presence_id")
                            }
                            | {
                                str(meta.get("device_presence_id") or "")
                                for meta in beat_clients.values()
                                if meta.get("device_presence_id")
                            }
                        ),
                        "last_seen_age_seconds": max(0.0, now - last_seen),
                    }
                )
        return details

    def prune_expired(self) -> bool:
        """剔除已过期的兜底心跳；有剔除动作返回 True。"""
        now = _pkg()._time.monotonic()
        cutoff = now - self._active_window
        removed_any = False
        with self._lock:
            for pid in list(self._beat_clients.keys()):
                clients = self._beat_clients[pid]
                expired_keys = [ck for ck, meta in clients.items() if float(meta["ts"]) < cutoff]
                if expired_keys:
                    for ck in expired_keys:
                        self._pop_beat_locked(pid, ck)
                    self._sync_pid_beat_summary_locked(pid)
                    removed_any = True
            while self._users and next(iter(self._users.values())) < cutoff:
                pid, _ = self._users.popitem(last=False)
                for ck in list(self._beat_clients.get(pid, ())):
                    self._unindex_beat_locked(pid, ck)
                self._beat_clients.pop(pid, None)
                removed_any = True
            self._last_cleanup = now
        return removed_any

    def _cleanup(self, now: float) -> None:
        """清理超过心跳窗口的过期条目。"""
        cutoff = now - self._active_window
        for pid in list(self._beat_clients.keys()):
            clients = self._beat_clients[pid]
            expired_keys = [ck for ck, meta in clients.items() if float(meta["ts"]) < cutoff]
            if expired_keys:
                for ck in expired_keys:
                    self._pop_beat_locked(pid, ck)
                self._sync_pid_beat_summary_locked(pid)
        if self._users:
            while self._users and next(iter(self._users.values())) < cutoff:
                pid, _ = self._users.popitem(last=False)
                for ck in list(self._beat_clients.get(pid, ())):
                    self._unindex_beat_locked(pid, ck)
                self._beat_clients.pop(pid, None)
        for pid in list(self._roles.keys()):
            if pid not in self._users and pid not in self._conns:
                self._roles.pop(pid, None)
        for challenge_id, ch in list(self._challenges.items()):
            key = (ch["presence_id"], ch["client_id"])
            clients = self._beat_clients.get(key[0])
            meta = clients.get(key[1]) if clients else None
            if meta is None or now - float(meta.get("ts") or 0) > self._active_window:
                self._challenges.pop(challenge_id, None)
                if self._client_challenges.get(key) == challenge_id:
                    self._client_challenges.pop(key, None)
        stale_cutoff = now - max(float(self._active_window) * 8, 3600.0)
        for key, rec in list(self._api_activity.items()):
            if float(rec.get("last_api") or 0) < stale_cutoff:
                self._api_activity.pop(key, None)
        for key, rec in list(self._client_activity.items()):
            if float(rec.get("last_active") or 0) < stale_cutoff:
                self._client_activity.pop(key, None)
        for key, ts in list(self._zombie_clients.items()):
            if float(ts) < stale_cutoff:
                self._zombie_clients.pop(key, None)
        self._last_cleanup = now


def get_online_tracker() -> OnlineUserTracker:
    """获取全局 OnlineUserTracker 实例。"""
    return _pkg()._online_tracker


def mark_user_active(username: str) -> None:
    """记录普通鉴权活跃（兼容旧签名）。"""
    _pkg()._online_tracker.mark_authenticated_activity(username)


def mark_presence_active(
    session: Dict[str, Any],
    *,
    client_id: str = "",
    session_sig: str = "",
    device_presence_id_val: str = "",
    guest_device_id: Optional[str] = None,
) -> None:
    """按会话字段计算 presence_id 并记录鉴权活跃。"""
    pid = presence_id_from_session(session, guest_device_id=guest_device_id)
    if pid:
        _pkg()._online_tracker.mark_authenticated_activity(
            pid,
            client_id=client_id or str(session.get("client_id") or ""),
            session_sig=session_sig or str(session.get("session_sig") or ""),
            device_presence_id=device_presence_id_val or str(session.get("device_presence_id") or ""),
            role=str(session.get("role") or ""),
        )
