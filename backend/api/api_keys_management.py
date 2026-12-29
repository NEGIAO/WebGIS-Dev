"""
API 密钥管理模块 - 仅管理员可访问

功能：
1. 获取/设置高德地图 API Key
2. 获取/设置 Agent 会话 API Token
3. 其他第三方 API 密钥配置
"""

import asyncio
import hashlib
import json
import logging
import sqlite3
import threading
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from api.auth import (
    auth_db_generation,
    get_auth_db_connection,
    require_admin,
    require_api_access_or_guest_noconsume,
)
from config import get_str
from core.time_utils import iso_now

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/admin/api-keys", tags=["API Keys Management"])
runtime_config_router = APIRouter(prefix="/api/runtime-config", tags=["Runtime Config"])

ALLOWED_API_KEYS = {
    "amap_key",
    "agent_api_key",
    "tianditu_tk",
    "cesium_ion_token",
    "ovital_tdtkey",
    "henu_arcgis_token",
}

FRONTEND_RUNTIME_KEYS = (
    "tianditu_tk",
    "cesium_ion_token",
    "amap_key",
    "ovital_tdtkey",
    "henu_arcgis_token",
)
RUNTIME_CONFIG_ALLOWED_ORIGINS_ENV = "RUNTIME_CONFIG_ALLOWED_ORIGINS"


class ApiKeyConfig(BaseModel):
    key_name: str = Field(..., description="密钥名称: amap_key, agent_api_key, tianditu_tk, cesium_ion_token, ovital_tdtkey, henu_arcgis_token")
    key_value: str = Field(..., min_length=1, max_length=5000, description="密钥值")


class ApiKeyBackupsConfig(BaseModel):
    backup_values: List[str] = Field(default_factory=list, description="备用密钥列表，按顺序依次兜底")


class ApiKeyBackupConfig(BaseModel):
    key_value: str = Field(..., min_length=1, max_length=5000, description="备用密钥值")


_candidates_cache_lock = threading.Lock()
_candidates_cache: Dict[str, List[str]] = {}
_candidates_cache_gen: int = -1
_api_key_cache_version: int = 0
_runtime_map_tokens_cache: Dict[str, Any] = {"gen": -1, "ver": -1, "payload": None, "etag": ""}


def api_key_cache_version() -> int:
    """单调递增的 API Key 缓存版本号，供 runtime map-tokens 与公开配置联动失效。"""
    with _candidates_cache_lock:
        return _api_key_cache_version


def _etag_matches(if_none_match: Optional[str], etag: str) -> bool:
    """RFC 9110 If-None-Match 弱比较（兼容逗号列表、* 与 W/ 前缀）。"""
    if not if_none_match or not etag:
        return False
    norm_target = etag.strip()
    if norm_target.startswith("W/"):
        norm_target = norm_target[2:].strip()
    for part in if_none_match.split(","):
        token = part.strip()
        if not token:
            continue
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == norm_target:
            return True
    return False


def invalidate_api_key_cache(key_name: Optional[str] = None) -> None:
    """清理 api_keys 候选缓存及衍生响应缓存（写删/备用更新/测试时调用）。"""
    global _api_key_cache_version
    with _candidates_cache_lock:
        _api_key_cache_version += 1
        _runtime_map_tokens_cache["gen"] = -1
        _runtime_map_tokens_cache["ver"] = -1
        _runtime_map_tokens_cache["payload"] = None
        _runtime_map_tokens_cache["etag"] = ""
        if key_name is None:
            _candidates_cache.clear()
        else:
            _candidates_cache.pop(str(key_name or "").strip().lower(), None)


def _db_connection() -> sqlite3.Connection:
    return get_auth_db_connection()


_ensure_api_keys_table_ready_gen = -1


def _ensure_api_keys_table_sync() -> None:
    """确保 API 密钥表存在（V3.7.7 批次 A：代际守卫，库重建后自动重跑 DDL）"""
    global _ensure_api_keys_table_ready_gen
    if _ensure_api_keys_table_ready_gen == auth_db_generation():
        return
    with _db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_keys (
                key_name TEXT PRIMARY KEY,
                key_value TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                updated_by TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_key_backups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key_name TEXT NOT NULL,
                key_value TEXT NOT NULL,
                priority INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL,
                updated_by TEXT,
                UNIQUE(key_name, priority)
            )
            """
        )
        conn.commit()
        _ensure_api_keys_table_ready_gen = auth_db_generation()


def _get_api_key_sync(key_name: str) -> Optional[str]:
    """获取 API 密钥值"""
    _ensure_api_keys_table_sync()
    
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT key_value FROM api_keys WHERE key_name = ?",
            (key_name,)
        ).fetchone()
    
    if row:
        return str(dict(row).get("key_value") or "")
    return None


def _get_api_keys_sync(key_names: tuple[str, ...]) -> Dict[str, str]:
    """批量获取 API 密钥值。"""
    _ensure_api_keys_table_sync()

    if not key_names:
        return {}

    placeholders = ",".join("?" for _ in key_names)
    with _db_connection() as conn:
        rows = conn.execute(
            f"SELECT key_name, key_value FROM api_keys WHERE key_name IN ({placeholders})",
            tuple(key_names),
        ).fetchall()

    result: Dict[str, str] = {}
    for row in rows:
        data = dict(row)
        result[str(data.get("key_name") or "")] = str(data.get("key_value") or "")
    return result


def _normalize_key_values(values: List[str]) -> List[str]:
    """清洗密钥列表，去空、去重并保留管理员配置顺序。"""
    normalized: List[str] = []
    seen: set[str] = set()
    for value in values or []:
        compact = str(value or "").strip()
        if not compact or compact in seen:
            continue
        normalized.append(compact)
        seen.add(compact)
    return normalized


def _get_api_key_backups_sync(key_name: str) -> List[Dict[str, Any]]:
    """读取指定密钥的备用 token 元数据和值。"""
    _ensure_api_keys_table_sync()
    safe_key_name = str(key_name or "").strip().lower()
    if not safe_key_name:
        return []

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, key_name, key_value, priority, enabled, updated_at, updated_by
            FROM api_key_backups
            WHERE key_name = ?
            ORDER BY priority ASC, id ASC
            """,
            (safe_key_name,),
        ).fetchall()

    backups: List[Dict[str, Any]] = []
    for row in rows:
        data = dict(row)
        value = str(data.get("key_value") or "").strip()
        if not value:
            continue
        backups.append({
            "id": int(data.get("id") or 0),
            "key_name": str(data.get("key_name") or safe_key_name),
            "key_value": value,
            "priority": int(data.get("priority") or 0),
            "enabled": bool(data.get("enabled", True)),
            "updated_at": str(data.get("updated_at") or ""),
            "updated_by": str(data.get("updated_by") or ""),
        })
    return backups


def _get_api_key_candidates_sync(key_name: str) -> List[str]:
    """按主 token、备用 token 顺序返回可用候选值（代际感知线程安全写穿缓存）。"""
    safe_key_name = str(key_name or "").strip().lower()
    gen = auth_db_generation()
    with _candidates_cache_lock:
        global _candidates_cache_gen
        if gen != _candidates_cache_gen:
            _candidates_cache.clear()
            _candidates_cache_gen = gen
        ver = _api_key_cache_version
        cached = _candidates_cache.get(safe_key_name)
        if cached is not None:
            return list(cached)

    primary = str(_get_api_key_sync(safe_key_name) or "").strip()
    backups = [
        str(item.get("key_value") or "").strip()
        for item in _get_api_key_backups_sync(safe_key_name)
        if bool(item.get("enabled", True))
    ]
    resolved = _normalize_key_values(([primary] if primary else []) + backups)
    with _candidates_cache_lock:
        if auth_db_generation() == gen and _api_key_cache_version == ver:
            _candidates_cache_gen = gen
            _candidates_cache[safe_key_name] = list(resolved)
    return list(resolved)


def _set_api_key_backups_sync(
    key_name: str,
    backup_values: List[str],
    updated_by: str = "admin",
) -> List[Dict[str, Any]]:
    """替换指定密钥的备用 token 列表。"""
    _ensure_api_keys_table_sync()
    safe_key_name = str(key_name or "").strip().lower()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise ValueError(f"不支持的密钥类型: {safe_key_name}")

    values = _normalize_key_values(backup_values)[:100]
    now = iso_now()

    with _db_connection() as conn:
        conn.execute("DELETE FROM api_key_backups WHERE key_name = ?", (safe_key_name,))
        for priority, value in enumerate(values):
            conn.execute(
                """
                INSERT INTO api_key_backups (key_name, key_value, priority, enabled, updated_at, updated_by)
                VALUES (?, ?, ?, 1, ?, ?)
                """,
                (safe_key_name, value, priority, now, updated_by),
            )
        conn.commit()

    invalidate_api_key_cache(safe_key_name)
    logger.info("API 备用密钥已更新: %s backups=%s (by %s)", safe_key_name, len(values), updated_by)
    return _get_api_key_backups_sync(safe_key_name)


def _get_api_key_pools_batch_sync(key_names: List[str]) -> Tuple[Dict[str, str], Dict[str, List[str]]]:
    """单事务批量读取主 token 与备用候选池，避免 N+1 事务开销。"""
    _ensure_api_keys_table_sync()
    safe_names = [str(k or "").strip().lower() for k in key_names if str(k or "").strip()]
    if not safe_names:
        return {}, {}
    placeholders = ",".join(["?"] * len(safe_names))
    token_map: Dict[str, str] = {name: "" for name in safe_names}
    backup_map: Dict[str, List[str]] = {name: [] for name in safe_names}
    with _db_connection() as conn:
        for row in conn.execute(
            f"SELECT key_name, key_value FROM api_keys WHERE key_name IN ({placeholders})",
            safe_names,
        ).fetchall():
            name = str(row["key_name"] or "").strip().lower()
            token_map[name] = str(row["key_value"] or "").strip()
        for row in conn.execute(
            f"""
            SELECT key_name, key_value, enabled
            FROM api_key_backups
            WHERE key_name IN ({placeholders})
            ORDER BY priority ASC, id ASC
            """,
            safe_names,
        ).fetchall():
            if not bool(row["enabled"]):
                continue
            name = str(row["key_name"] or "").strip().lower()
            val = str(row["key_value"] or "").strip()
            if val:
                backup_map.setdefault(name, []).append(val)
    pools: Dict[str, List[str]] = {}
    for name in safe_names:
        primary = token_map.get(name, "")
        pools[name] = _normalize_key_values(([primary] if primary else []) + backup_map.get(name, []))
    return token_map, pools


def _append_api_key_backup_sync(
    key_name: str,
    key_value: str,
    updated_by: str = "admin",
) -> List[Dict[str, Any]]:
    """单事务原子追加一个备用 token，保留既有备用项的 id / updated_by / updated_at / enabled。"""
    _ensure_api_keys_table_sync()
    safe_key_name = str(key_name or "").strip().lower()
    value = str(key_value or "").strip()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise ValueError(f"不支持的密钥类型: {safe_key_name}")
    if not value:
        raise ValueError("备用密钥值不能为空")

    now = iso_now()
    with _db_connection() as conn:
        existing_rows = conn.execute(
            "SELECT key_value, priority FROM api_key_backups WHERE key_name = ? ORDER BY priority ASC, id ASC",
            (safe_key_name,),
        ).fetchall()
        existing_vals = {str(r["key_value"] or "").strip() for r in existing_rows}
        if value not in existing_vals and len(existing_rows) < 100:
            max_prio = max((int(r["priority"] or 0) for r in existing_rows), default=-1)
            conn.execute(
                """
                INSERT INTO api_key_backups (key_name, key_value, priority, enabled, updated_at, updated_by)
                VALUES (?, ?, ?, 1, ?, ?)
                """,
                (safe_key_name, value, max_prio + 1, now, updated_by),
            )
            conn.commit()

    invalidate_api_key_cache(safe_key_name)
    logger.info("API 备用密钥已追加: %s (by %s)", safe_key_name, updated_by)
    return _get_api_key_backups_sync(safe_key_name)


def _delete_api_key_backup_sync(key_name: str, backup_id: int) -> bool:
    """单事务原子删除指定备用 token，保留其余备用项的 id / updated_by / updated_at / enabled。"""
    _ensure_api_keys_table_sync()
    safe_key_name = str(key_name or "").strip().lower()
    safe_backup_id = int(backup_id or 0)
    if not safe_key_name or safe_backup_id <= 0:
        return False

    with _db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM api_key_backups WHERE key_name = ? AND id = ?",
            (safe_key_name, safe_backup_id),
        )
        conn.commit()
    deleted = int(cursor.rowcount or 0) > 0
    if deleted:
        invalidate_api_key_cache(safe_key_name)
    return deleted


def _backup_public_item(item: Dict[str, Any]) -> Dict[str, Any]:
    """备份条目的公开形态。

    安全约束：不携带 key_value 明文——历史备份明文随列表全量下发会显著扩大暴露面，
    明文仅允许出现在当前密钥条目上（供管理员查看/复制）。
    """
    return {
        "id": int(item.get("id") or 0),
        "priority": int(item.get("priority") or 0),
        "enabled": bool(item.get("enabled", True)),
        "is_set": bool(str(item.get("key_value") or "").strip()),
        "updated_at": str(item.get("updated_at") or ""),
        "updated_by": str(item.get("updated_by") or ""),
    }


def _set_api_key_sync(key_name: str, key_value: str, updated_by: str = "admin") -> bool:
    """设置 API 密钥值"""
    _ensure_api_keys_table_sync()
    
    with _db_connection() as conn:
        conn.execute(
            """
            INSERT INTO api_keys (key_name, key_value, updated_at, updated_by)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(key_name)
            DO UPDATE SET
                key_value = excluded.key_value,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by
            """,
            (key_name, key_value, iso_now(), updated_by)
        )
        conn.commit()

    invalidate_api_key_cache(key_name)
    logger.info(f"API 密钥已更新: {key_name} (by {updated_by})")
    return True


def _delete_api_key_sync(key_name: str) -> bool:
    """删除 API 密钥（含备用池；任一表有删除即返回 True）。"""
    _ensure_api_keys_table_sync()

    with _db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM api_keys WHERE key_name = ?",
            (key_name,)
        )
        backup_cursor = conn.execute(
            "DELETE FROM api_key_backups WHERE key_name = ?",
            (key_name,),
        )
        conn.commit()

    invalidate_api_key_cache(key_name)
    affected = int(cursor.rowcount or 0) + int(backup_cursor.rowcount or 0)
    if affected > 0:
        logger.info(f"API 密钥已删除: {key_name}")
    return affected > 0


def _list_api_keys_sync() -> Dict[str, Any]:
    """列出所有 API 密钥（不显示值）"""
    _ensure_api_keys_table_sync()
    
    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT key_name,
                   CASE WHEN length(key_value) > 0 THEN 1 ELSE 0 END as is_set,
                   key_value,
                   updated_at
            FROM api_keys
            ORDER BY key_name ASC
            """
        ).fetchall()
        all_backup_rows = conn.execute(
            """
            SELECT id, key_name, key_value, priority, enabled, updated_at, updated_by
            FROM api_key_backups
            ORDER BY priority ASC, id ASC
            """
        ).fetchall()

    backups_by_key: Dict[str, List[Dict[str, Any]]] = {}
    for brow in all_backup_rows:
        bdata = dict(brow)
        val = str(bdata.get("key_value") or "").strip()
        if not val:
            continue
        bname = str(bdata.get("key_name") or "").strip().lower()
        backups_by_key.setdefault(bname, []).append({
            "id": int(bdata.get("id") or 0),
            "key_name": bname,
            "key_value": val,
            "priority": int(bdata.get("priority") or 0),
            "enabled": bool(bdata.get("enabled", True)),
            "updated_at": str(bdata.get("updated_at") or ""),
            "updated_by": str(bdata.get("updated_by") or ""),
        })

    result: Dict[str, Any] = {}
    for row in rows:
        data = dict(row)
        key_name = str(data.get("key_name") or "")
        backups = backups_by_key.get(key_name.strip().lower(), [])
        public_backups = [_backup_public_item(item) for item in backups]
        result[key_name] = {
            "is_set": bool(data.get("is_set", False)),
            "key_value": str(data.get("key_value") or ""),
            "updated_at": str(data.get("updated_at") or ""),
            "backup_count": len(public_backups),
            "backups": public_backups,
        }

    for key_name in sorted(ALLOWED_API_KEYS):
        if key_name in result:
            continue
        backups = backups_by_key.get(key_name.strip().lower(), [])
        public_backups = [_backup_public_item(item) for item in backups]
        result[key_name] = {
            "is_set": False,
            "key_value": "",
            "updated_at": "",
            "backup_count": len(public_backups),
            "backups": public_backups,
        }
    
    return result


def _normalize_origin(value: str) -> str:
    compact = str(value or "").strip().rstrip("/")
    if not compact:
        return ""

    parsed = urlparse(compact)
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}".rstrip("/")

    return compact


def _allowed_runtime_config_origins() -> set[str]:
    raw = get_str(RUNTIME_CONFIG_ALLOWED_ORIGINS_ENV, "")
    return {
        normalized
        for normalized in (_normalize_origin(item) for item in raw.split(","))
        if normalized
    }


def _assert_runtime_config_origin_allowed(request: Request) -> None:
    allowed_origins = _allowed_runtime_config_origins()
    if not allowed_origins:
        return

    origin = _normalize_origin(request.headers.get("Origin", ""))
    referer = _normalize_origin(request.headers.get("Referer", ""))
    request_origin = origin or referer

    if request_origin in allowed_origins:
        return

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="当前来源不允许读取前端运行时地图配置",
    )


# ==================== 管理员 API 端点 ====================


@router.get("/status")
async def get_api_keys_status(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取所有 API 密钥配置状态及当前配置值（V3.7.11 起仅管理员直接返回明文）。"""
    keys_info = await asyncio.to_thread(_list_api_keys_sync)

    return {
        "status": "success",
        "data": keys_info,
        "note": "仅管理员可访问；key_value 返回当前配置值，备用池仅返回脱敏状态",
    }


@router.post("/set")
async def set_api_key(
    payload: ApiKeyConfig,
    session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """设置 API 密钥（仅管理员）"""
    key_name = str(payload.key_name or "").strip().lower()
    key_value = str(payload.key_value or "").strip()
    
    if key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {key_name}。允许的类型: {', '.join(sorted(ALLOWED_API_KEYS))}"
        )
    
    if not key_value:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="密钥值不能为空"
        )
    
    username = str(session.get("username") or "admin")
    await asyncio.to_thread(_set_api_key_sync, key_name, key_value, username)
    
    return {
        "status": "success",
        "message": f"密钥 {key_name} 已更新",
        "data": {
            "key_name": key_name,
            "is_set": True,
            "updated_at": iso_now(),
            "updated_by": username
        }
    }


@router.delete("/{key_name}")
async def delete_api_key(
    key_name: str,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """删除 API 密钥（谨慎操作）"""
    safe_key_name = str(key_name or "").strip().lower()
    
    if not safe_key_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="密钥名称不能为空"
        )

    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )
    
    deleted = await asyncio.to_thread(_delete_api_key_sync, safe_key_name)
    
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"密钥不存在: {safe_key_name}"
        )
    
    return {
        "status": "success",
        "message": f"密钥 {safe_key_name} 已删除"
    }


@router.get("/{key_name}/backups")
async def list_api_key_backups(
    key_name: str,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """列出指定 API 密钥的备用 token 元数据（不返回明文值）。"""
    safe_key_name = str(key_name or "").strip().lower()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )

    backups = await asyncio.to_thread(_get_api_key_backups_sync, safe_key_name)
    public_backups = [_backup_public_item(item) for item in backups]
    return {
        "status": "success",
        "data": {
            "key_name": safe_key_name,
            "backup_count": len(public_backups),
            "backups": public_backups,
        },
    }


@router.put("/{key_name}/backups")
async def replace_api_key_backups(
    key_name: str,
    payload: ApiKeyBackupsConfig,
    session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """替换指定 API 密钥的备用 token 列表。"""
    safe_key_name = str(key_name or "").strip().lower()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )

    username = str(session.get("username") or "admin")
    backups = await asyncio.to_thread(
        _set_api_key_backups_sync,
        safe_key_name,
        payload.backup_values,
        username,
    )
    public_backups = [_backup_public_item(item) for item in backups]
    return {
        "status": "success",
        "message": f"密钥 {safe_key_name} 的备用 token 已更新",
        "data": {
            "key_name": safe_key_name,
            "backup_count": len(public_backups),
            "backups": public_backups,
        },
    }


@router.post("/{key_name}/backups")
async def append_api_key_backup(
    key_name: str,
    payload: ApiKeyBackupConfig,
    session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """为指定 API 密钥追加一个备用 token。"""
    safe_key_name = str(key_name or "").strip().lower()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )

    username = str(session.get("username") or "admin")
    try:
        backups = await asyncio.to_thread(
            _append_api_key_backup_sync,
            safe_key_name,
            payload.key_value,
            username,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    public_backups = [_backup_public_item(item) for item in backups]
    return {
        "status": "success",
        "message": f"密钥 {safe_key_name} 的备用 token 已新增",
        "data": {
            "key_name": safe_key_name,
            "backup_count": len(public_backups),
            "backups": public_backups,
        },
    }


@router.delete("/{key_name}/backups/{backup_id}")
async def delete_api_key_backup(
    key_name: str,
    backup_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """删除指定 API 密钥的一个备用 token。"""
    safe_key_name = str(key_name or "").strip().lower()
    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )

    deleted = await asyncio.to_thread(_delete_api_key_backup_sync, safe_key_name, int(backup_id))
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"备用 token 不存在: {backup_id}",
        )

    backups = await asyncio.to_thread(_get_api_key_backups_sync, safe_key_name)
    public_backups = [_backup_public_item(item) for item in backups]
    return {
        "status": "success",
        "message": f"备用 token {backup_id} 已删除",
        "data": {
            "key_name": safe_key_name,
            "backup_count": len(public_backups),
            "backups": public_backups,
        },
    }


@router.get("/{key_name}")
async def get_api_key(
    key_name: str,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取指定 API 密钥（仅管理员，返回完整值）"""
    safe_key_name = str(key_name or "").strip().lower()
    
    if not safe_key_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="密钥名称不能为空"
        )

    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}",
        )
    
    key_value = await asyncio.to_thread(_get_api_key_sync, safe_key_name)
    
    if key_value is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"密钥不存在: {safe_key_name}"
        )
    
    return {
        "status": "success",
        "data": {
            "key_name": safe_key_name,
            "key_value": key_value,
            "is_set": len(key_value) > 0
        }
    }


@router.get("/{key_name}/reveal")
async def reveal_api_key(
    key_name: str,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """拉取密钥明文（仅管理员）。

    V3.7.11：按用户明确指令，/status 与 GET /{key_name} 也直接返回真实值；
    本端点保留作为兼容别名，便于管理面板既有「查看/复制」按钮继续工作。
    """
    safe_key_name = str(key_name or "").strip().lower()

    if not safe_key_name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="密钥名称不能为空"
        )

    if safe_key_name not in ALLOWED_API_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的密钥类型: {safe_key_name}"
        )

    key_value = await asyncio.to_thread(_get_api_key_sync, safe_key_name)

    if key_value is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"密钥不存在: {safe_key_name}"
        )

    return {
        "status": "success",
        "data": {
            "key_name": safe_key_name,
            "key_value": key_value,
            "is_set": len(key_value) > 0
        }
    }


# ==================== 导出函数供外部模块调用 ====================


_DEFAULT_GET_API_KEYS_SYNC = _get_api_keys_sync
_DEFAULT_GET_API_KEY_CANDIDATES_SYNC = _get_api_key_candidates_sync


@runtime_config_router.get("/map-tokens")
async def get_runtime_map_tokens(
    request: Request,
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
    response: Response = None,
) -> Any:
    """返回前端直连地图服务所需的运行时 token。

    V3.7.27：本端点是前端启动期的本地配置读取（不调上游、不计费），
    改为免配额依赖。此前每次进站都扣 1 次额度，与「额度只计上游调用」冲突。
    """
    _assert_runtime_config_origin_allowed(request)
    cache_control = "private, max-age=300"
    use_cache = (
        _get_api_keys_sync is _DEFAULT_GET_API_KEYS_SYNC
        and _get_api_key_candidates_sync is _DEFAULT_GET_API_KEY_CANDIDATES_SYNC
    )
    if use_cache:
        gen = auth_db_generation()
        with _candidates_cache_lock:
            ver = _api_key_cache_version
            if (
                _runtime_map_tokens_cache["gen"] == gen
                and _runtime_map_tokens_cache["ver"] == ver
                and _runtime_map_tokens_cache["payload"] is not None
            ):
                cached_payload = _runtime_map_tokens_cache["payload"]
                cached_etag = str(_runtime_map_tokens_cache["etag"])
                if _etag_matches(request.headers.get("if-none-match"), cached_etag):
                    return Response(
                        status_code=status.HTTP_304_NOT_MODIFIED,
                        headers={"ETag": cached_etag, "Cache-Control": cache_control},
                    )
                if response is not None:
                    response.headers["ETag"] = cached_etag
                    response.headers["Cache-Control"] = cache_control
                return cached_payload

        token_map, token_pools = await asyncio.to_thread(
            _get_api_key_pools_batch_sync, FRONTEND_RUNTIME_KEYS
        )
    else:
        token_map = await asyncio.to_thread(_get_api_keys_sync, FRONTEND_RUNTIME_KEYS)
        token_pools = {
            key_name: await asyncio.to_thread(_get_api_key_candidates_sync, key_name)
            for key_name in FRONTEND_RUNTIME_KEYS
        }

    payload = {
        "status": "success",
        "data": {
            "tianditu_tk": token_map.get("tianditu_tk", ""),
            "cesium_ion_token": token_map.get("cesium_ion_token", ""),
            "amap_key": token_map.get("amap_key", ""),
            "ovital_tdtkey": token_map.get("ovital_tdtkey", ""),
            "henu_arcgis_token": token_map.get("henu_arcgis_token", ""),
            "token_pools": token_pools,
            "is_set": {
                "tianditu_tk": bool(token_pools.get("tianditu_tk")),
                "cesium_ion_token": bool(token_pools.get("cesium_ion_token")),
                "amap_key": bool(token_pools.get("amap_key")),
                "ovital_tdtkey": bool(token_pools.get("ovital_tdtkey")),
                "henu_arcgis_token": bool(token_pools.get("henu_arcgis_token")),
            },
            "note": "These browser runtime tokens are returned once so the frontend can call Tianditu, Cesium, Amap, Ovital, and HENU ArcGIS directly.",
        },
    }
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    etag = f'"{hashlib.sha256(raw).hexdigest()[:16]}"'
    if use_cache:
        with _candidates_cache_lock:
            if auth_db_generation() == gen and _api_key_cache_version == ver:
                _runtime_map_tokens_cache["gen"] = gen
                _runtime_map_tokens_cache["ver"] = ver
                _runtime_map_tokens_cache["payload"] = payload
                _runtime_map_tokens_cache["etag"] = etag
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(
            status_code=status.HTTP_304_NOT_MODIFIED,
            headers={"ETag": etag, "Cache-Control": cache_control},
        )
    if response is not None:
        response.headers["ETag"] = etag
        response.headers["Cache-Control"] = cache_control
    return payload


@runtime_config_router.get("/defaults")
async def get_runtime_defaults(
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """返回管理员配置的全局默认值（当前仅 default_basemap_index）。

    V3.7.27：同为启动期本地配置读取，不消耗配额。
    """
    from api.auth.system_config import _get_default_basemap_index_sync

    index = await asyncio.to_thread(_get_default_basemap_index_sync)
    return {
        "status": "success",
        "data": {
            "default_basemap_index": index,
        },
    }


async def get_api_key(key_name: str) -> Optional[str]:
    """获取 API 密钥（供外部模块使用）"""
    return await asyncio.to_thread(_get_api_key_sync, key_name)


async def get_api_key_candidates(key_name: str) -> List[str]:
    """获取主 token + 备用 token 候选列表（供外部模块自动兜底使用）。"""
    return await asyncio.to_thread(_get_api_key_candidates_sync, key_name)
