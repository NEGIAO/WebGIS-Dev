"""OnlineUserTracker mixin for idle zombie detection and human-verification challenges."""

import secrets
import sys
from typing import Any, Dict, List, Optional, Tuple

from .constants import _is_countable_presence, normalize_client_id


def _pkg():
    return sys.modules["api.realtime_stats"]


class OnlineUserTrackerChallengeMixin:
    """僵尸用户检测与真人验证挑战状态机（由 OnlineUserTracker 继承复用）。"""

    def _record_api_activity_locked(
        self,
        user_id: str,
        client_id: str,
        session_sig: str,
        device_presence_id: str,
        role: str,
        now: float,
    ) -> None:
        """记录标签页最近一次业务 API 活动（须持锁调用）。"""
        if not user_id or not client_id:
            return
        key = (user_id, client_id)
        existing = self._api_activity.get(key) or {}
        self._api_activity[key] = {
            "last_api": now,
            "session_sig": str(session_sig or existing.get("session_sig") or ""),
            "device_presence_id": str(
                device_presence_id or existing.get("device_presence_id") or ""
            ),
            "role": str(role or existing.get("role") or ""),
        }
        self._zombie_clients.pop(key, None)
        challenge_id = self._client_challenges.get(key)
        if challenge_id:
            ch = self._challenges.get(challenge_id)
            if ch is None or str(ch.get("source") or "backend_idle") != "frontend_idle":
                self._client_challenges.pop(key, None)
                self._challenges.pop(challenge_id, None)

    def _record_client_activity_locked(
        self,
        user_id: str,
        client_id: str,
        *,
        idle_seconds: float = 0.0,
        reason: str = "",
        has_activity: bool = False,
        now: float,
    ) -> None:
        """记录前端真实交互活跃度（点击/按键/滚轮/URL 更新等；须持锁调用）。"""
        if not user_id or not client_id:
            return
        key = (user_id, client_id)
        bounded_idle = min(max(0.0, float(idle_seconds)), 86400.0)
        reported_at = max(0.0, now - bounded_idle)
        existing = self._client_activity.get(key) or {}
        prev_active = float(existing.get("last_active") or 0.0)
        last_active = max(prev_active, reported_at)
        self._client_activity[key] = {
            "last_active": last_active,
            "reason": str(reason or existing.get("reason") or "")[:32],
            "idle_seconds": round(bounded_idle, 1),
        }
        if has_activity:
            self._zombie_clients.pop(key, None)
            challenge_id = self._client_challenges.get(key)
            if challenge_id:
                ch = self._challenges.get(challenge_id)
                if ch is None or str(ch.get("source") or "backend_idle") != "frontend_idle":
                    self._client_challenges.pop(key, None)
                    self._challenges.pop(challenge_id, None)

    def record_client_activity(
        self,
        user_id: str,
        client_id: str,
        *,
        idle_seconds: float = 0.0,
        reason: str = "",
        has_activity: bool = False,
        now: Optional[float] = None,
    ) -> None:
        """记录前端上报的用户交互活跃时间戳（协同判定，防止 WebGIS 浏览被误判僵尸）。"""
        resolved_client_id = normalize_client_id(client_id)
        if not user_id or not resolved_client_id:
            return
        current = _pkg()._time.monotonic() if now is None else now
        with self._lock:
            self._record_client_activity_locked(
                user_id,
                resolved_client_id,
                idle_seconds=idle_seconds,
                reason=reason,
                has_activity=has_activity,
                now=current,
            )

    def _forget_client_state_locked(self, pid: str, client_id: str) -> None:
        """清理单个标签页的活跃/僵尸/挑战状态（须持锁调用）。"""
        key = (pid, client_id)
        self._api_activity.pop(key, None)
        self._client_activity.pop(key, None)
        self._zombie_clients.pop(key, None)
        challenge_id = self._client_challenges.pop(key, None)
        if challenge_id:
            self._challenges.pop(challenge_id, None)

    def _forget_client_id_state_locked(self, client_id: str) -> None:
        """按 client_id 跨身份清理标签页状态（须持锁调用）。"""
        for key in [k for k in self._api_activity if k[1] == client_id]:
            self._api_activity.pop(key, None)
        for key in [k for k in self._client_activity if k[1] == client_id]:
            self._client_activity.pop(key, None)
        for key in [k for k in self._zombie_clients if k[1] == client_id]:
            self._zombie_clients.pop(key, None)
        for key, challenge_id in list(self._client_challenges.items()):
            if key[1] == client_id:
                self._client_challenges.pop(key, None)
                self._challenges.pop(challenge_id, None)

    def _forget_pid_state_locked(self, pid: str) -> None:
        """按 presence_id 清理全部标签页状态（须持锁调用）。"""
        for key in [k for k in self._api_activity if k[0] == pid]:
            self._api_activity.pop(key, None)
        for key in [k for k in self._client_activity if k[0] == pid]:
            self._client_activity.pop(key, None)
        for key in [k for k in self._zombie_clients if k[0] == pid]:
            self._zombie_clients.pop(key, None)
        for key, challenge_id in list(self._client_challenges.items()):
            if key[0] == pid:
                self._client_challenges.pop(key, None)
                self._challenges.pop(challenge_id, None)

    def _forget_session_state_locked(self, session_sig: str, user_id: str = "") -> None:
        """按会话指纹清理活跃/僵尸/挑战状态（须持锁调用）。"""
        if not session_sig:
            return
        for key, rec in list(self._api_activity.items()):
            if user_id and key[0] != user_id:
                continue
            if str(rec.get("session_sig") or "") == session_sig:
                self._api_activity.pop(key, None)
                self._client_activity.pop(key, None)
        for key, challenge_id in list(self._client_challenges.items()):
            if user_id and key[0] != user_id:
                continue
            ch = self._challenges.get(challenge_id)
            if ch and str(ch.get("session_sig") or "") == session_sig:
                self._client_challenges.pop(key, None)
                self._challenges.pop(challenge_id, None)

    def conn_ids_for_client(self, user_id: str, client_id: str) -> List[str]:
        """返回指定身份 + 标签页当前存活的 SSE conn_id 列表（用于定向下发挑战）。"""
        resolved_client_id = normalize_client_id(client_id)
        if not user_id or not resolved_client_id:
            return []
        with self._lock:
            return [
                cid
                for cid, rec in self._connections.items()
                if rec.get("presence_id") == user_id
                and rec.get("client_id") == resolved_client_id
            ]

    def create_idle_challenges(
        self, now: float, idle_seconds: float
    ) -> List[Dict[str, Any]]:
        """扫描活跃心跳客户端：长时间无业务 API 活动者生成真人验证挑战。"""
        created: List[Dict[str, Any]] = []
        with self._lock:
            self._cleanup(now)
            for pid, clients in self._beat_clients.items():
                if not _is_countable_presence(pid):
                    continue
                for cid, meta in clients.items():
                    if not cid or cid == "_default":
                        continue
                    if now - float(meta.get("ts") or 0) > self._active_window:
                        continue
                    key = (pid, cid)
                    if key in self._zombie_clients or key in self._client_challenges:
                        continue
                    api = self._api_activity.get(key) or {}
                    client_act = self._client_activity.get(key) or {}
                    last_api = float(api.get("last_api") or 0.0)
                    last_client = float(client_act.get("last_active") or 0.0)
                    created_at = float(meta.get("created_at") or meta.get("ts") or now)
                    baseline = max(last_api, last_client, created_at)
                    if now - baseline < idle_seconds:
                        continue
                    challenge_id = f"pv_{secrets.token_hex(12)}"
                    rec = {
                        "challenge_id": challenge_id,
                        "presence_id": pid,
                        "client_id": cid,
                        "session_sig": str(
                            meta.get("session_sig") or api.get("session_sig") or ""
                        ),
                        "device_presence_id": str(
                            meta.get("device_presence_id")
                            or api.get("device_presence_id")
                            or ""
                        ),
                        "role": str(api.get("role") or self._roles.get(pid) or ""),
                        "source": "backend_idle",
                        "created_at": now,
                        "delivered_at": None,
                        "deadline": None,
                        "idle_baseline": baseline,
                    }
                    self._challenges[challenge_id] = rec
                    self._client_challenges[key] = challenge_id
                    created.append(dict(rec))
        return created

    def create_client_idle_challenge(
        self,
        user_id: str,
        client_id: str,
        now: float,
        timeout_seconds: float,
        *,
        session_sig: str = "",
        device_presence_id: str = "",
        role: str = "",
    ) -> Optional[Dict[str, Any]]:
        """前端空闲主动触发挑战（高优先级：不受后台业务 API 活跃阻断）。"""
        resolved_client_id = normalize_client_id(client_id)
        if not user_id or not resolved_client_id or not _is_countable_presence(user_id):
            return None
        key = (user_id, resolved_client_id)
        with self._lock:
            if key in self._zombie_clients:
                return None
            existing_id = self._client_challenges.get(key)
            if existing_id and existing_id in self._challenges:
                ch = self._challenges[existing_id]
                ch["source"] = "frontend_idle"
                if ch.get("delivered_at") is None:
                    ch["delivered_at"] = now
                    ch["deadline"] = now + float(timeout_seconds)
                deadline = ch.get("deadline")
                remaining = int(max(0.0, float(deadline) - now)) if deadline is not None else int(timeout_seconds)
                return {
                    "challenge_id": ch["challenge_id"],
                    "expires_in": remaining,
                    "source": "frontend_idle",
                }
            meta = (self._beat_clients.get(user_id) or {}).get(resolved_client_id) or {}
            api = self._api_activity.get(key) or {}
            challenge_id = f"pv_{secrets.token_hex(12)}"
            rec = {
                "challenge_id": challenge_id,
                "presence_id": user_id,
                "client_id": resolved_client_id,
                "session_sig": str(
                    session_sig or meta.get("session_sig") or api.get("session_sig") or ""
                ),
                "device_presence_id": str(
                    device_presence_id
                    or meta.get("device_presence_id")
                    or api.get("device_presence_id")
                    or ""
                ),
                "role": str(role or api.get("role") or self._roles.get(user_id) or ""),
                "source": "frontend_idle",
                "created_at": now,
                "delivered_at": now,
                "deadline": now + float(timeout_seconds),
                "idle_baseline": now,
            }
            self._challenges[challenge_id] = rec
            self._client_challenges[key] = challenge_id
            return {
                "challenge_id": challenge_id,
                "expires_in": int(timeout_seconds),
                "source": "frontend_idle",
            }

    def mark_challenge_delivered(
        self, challenge_id: str, now: float, timeout_seconds: float
    ) -> bool:
        """标记挑战已下发并开始超时计时（仅首次下发生效）。"""
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if ch is None:
                return False
            if ch.get("delivered_at") is None:
                ch["delivered_at"] = now
                ch["deadline"] = now + float(timeout_seconds)
            return True

    def challenge_for_client(
        self, user_id: str, client_id: str, now: float, timeout_seconds: float
    ) -> Optional[Dict[str, Any]]:
        """取标签页当前挑战供 ping 响应下发；首次下发即开始超时计时。"""
        resolved_client_id = normalize_client_id(client_id)
        if not user_id or not resolved_client_id:
            return None
        with self._lock:
            challenge_id = self._client_challenges.get((user_id, resolved_client_id))
            if not challenge_id:
                return None
            ch = self._challenges.get(challenge_id)
            if ch is None:
                return None
            if ch.get("delivered_at") is None:
                ch["delivered_at"] = now
                ch["deadline"] = now + float(timeout_seconds)
            deadline = ch.get("deadline")
            if deadline is None:
                return None
            remaining = int(max(0.0, float(deadline) - now))
            return {
                "challenge_id": ch["challenge_id"],
                "expires_in": remaining,
                "source": str(ch.get("source") or "backend_idle"),
            }

    def expire_challenges(self, now: float) -> List[Dict[str, Any]]:
        """回收已超时未完成的挑战，并把对应客户端标记为僵尸抑制。"""
        expired: List[Dict[str, Any]] = []
        with self._lock:
            for challenge_id, ch in list(self._challenges.items()):
                if ch.get("verifying"):
                    continue
                deadline = ch.get("deadline")
                if deadline is None or now <= float(deadline):
                    continue
                key = (ch["presence_id"], ch["client_id"])
                self._challenges.pop(challenge_id, None)
                if self._client_challenges.get(key) == challenge_id:
                    self._client_challenges.pop(key, None)
                clients = self._beat_clients.get(key[0])
                meta = clients.get(key[1]) if clients else None
                if meta is None or now - float(meta.get("ts") or 0) > self._active_window:
                    continue
                self._zombie_clients[key] = now
                expired.append(dict(ch))
        return expired

    def challenge_belongs_to(
        self, challenge_id: str, user_id: str, client_id: str
    ) -> bool:
        """校验挑战是否属于当前身份 + 标签页。"""
        resolved_client_id = normalize_client_id(client_id)
        with self._lock:
            ch = self._challenges.get(challenge_id)
            return bool(
                ch
                and ch.get("presence_id") == user_id
                and ch.get("client_id") == resolved_client_id
            )

    def is_challenge_expired(self, challenge_id: str, now: Optional[float] = None) -> bool:
        """挑战是否已超时或不存在（未下发挑战不视为过期）。"""
        current = _pkg()._time.monotonic() if now is None else now
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if ch is None:
                return True
            deadline = ch.get("deadline")
            return deadline is not None and current > float(deadline)

    def begin_challenge_verification(
        self,
        challenge_id: str,
        user_id: str,
        client_id: str,
        now: Optional[float] = None,
    ) -> bool:
        """进入 Turnstile 校验：提交时刻未过期才受理，并置 verifying 暂停超时回收。"""
        resolved_client_id = normalize_client_id(client_id)
        current = _pkg()._time.monotonic() if now is None else now
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if (
                ch is None
                or ch.get("presence_id") != user_id
                or ch.get("client_id") != resolved_client_id
            ):
                return False
            deadline = ch.get("deadline")
            if deadline is not None and current > float(deadline):
                return False
            ch["verifying"] = True
            return True

    def cancel_challenge_verification(self, challenge_id: str) -> None:
        """校验失败/异常时释放 verifying 标记，让后续扫描按原 deadline 正常回收。"""
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if ch is not None:
                ch["verifying"] = False

    def get_challenge_source(
        self,
        challenge_id: str,
        user_id: Optional[str] = None,
        client_id: Optional[str] = None,
    ) -> str:
        """返回挑战来源（backend_idle | frontend_idle）；不存在或归属不匹配时返回空串。"""
        resolved_client_id = normalize_client_id(client_id) if client_id is not None else None
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if ch is None:
                return ""
            if user_id is not None and ch.get("presence_id") != user_id:
                return ""
            if resolved_client_id is not None and ch.get("client_id") != resolved_client_id:
                return ""
            return str(ch.get("source") or "backend_idle")

    def complete_challenge(
        self,
        challenge_id: str,
        user_id: str,
        client_id: str,
        now: Optional[float] = None,
        submitted_at: Optional[float] = None,
        source: str = "turnstile",
    ) -> bool:
        """验证成功：清除挑战、重置 API/前端活跃时间并解除僵尸抑制。"""
        resolved_client_id = normalize_client_id(client_id)
        current = _pkg()._time.monotonic() if now is None else now
        deadline_check_at = current if submitted_at is None else submitted_at
        with self._lock:
            ch = self._challenges.get(challenge_id)
            if (
                ch is None
                or ch.get("presence_id") != user_id
                or ch.get("client_id") != resolved_client_id
            ):
                return False
            deadline = ch.get("deadline")
            if deadline is not None and deadline_check_at > float(deadline):
                return False
            self._challenges.pop(challenge_id, None)
            key = (user_id, resolved_client_id)
            if self._client_challenges.get(key) == challenge_id:
                self._client_challenges.pop(key, None)
            self._record_api_activity_locked(
                user_id,
                resolved_client_id,
                str(ch.get("session_sig") or ""),
                str(ch.get("device_presence_id") or ""),
                str(ch.get("role") or ""),
                current,
            )
            self._record_client_activity_locked(
                user_id,
                resolved_client_id,
                idle_seconds=0.0,
                reason=source,
                has_activity=True,
                now=current,
            )
            clients = self._beat_clients.get(user_id)
            if clients and resolved_client_id in clients:
                meta = clients[resolved_client_id]
                meta["ts"] = current
                if ch.get("session_sig"):
                    meta["session_sig"] = ch.get("session_sig")
                self._sync_pid_beat_summary_locked(user_id)
            return True

    def has_other_recent_client_for_session(
        self,
        session_sig: str,
        exclude_pid: str,
        exclude_client_id: str,
        idle_seconds: float,
        now: float,
    ) -> bool:
        """同一 session_sig 是否存在其他近期活跃标签页。"""
        if not session_sig:
            return False
        exclude_cid = normalize_client_id(exclude_client_id)
        with self._lock:
            for pid, clients in self._beat_clients.items():
                if not _is_countable_presence(pid):
                    continue
                for cid, meta in clients.items():
                    if pid == exclude_pid and cid == exclude_cid:
                        continue
                    if now - float(meta.get("ts") or 0) > self._active_window:
                        continue
                    if str(meta.get("session_sig") or "") != session_sig:
                        continue
                    key = (pid, cid)
                    if key in self._zombie_clients:
                        continue
                    api = self._api_activity.get(key) or {}
                    client_act = self._client_activity.get(key) or {}
                    last_api = float(api.get("last_api") or 0.0)
                    last_client = float(client_act.get("last_active") or 0.0)
                    created_at = float(meta.get("created_at") or meta.get("ts") or now)
                    if max(last_api, last_client, created_at) >= now - idle_seconds:
                        return True
        return False

    def mark_client_zombie(self, user_id: str, client_id: str) -> None:
        """标记标签页为僵尸并抑制后续 ping（须在 drop_presence 清状态之后调用）。"""
        resolved_client_id = normalize_client_id(client_id)
        if not user_id or not resolved_client_id:
            return
        with self._lock:
            self._zombie_clients[(user_id, resolved_client_id)] = _pkg()._time.monotonic()
