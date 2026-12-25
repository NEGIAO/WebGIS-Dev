"""Visit records, guest identity records, admin visit events CRUD, and Supabase payload builder."""

import sys
from typing import Any, Dict, List, Optional, Tuple

from api.auth import _iso, _utc_now, normalize_role, resolve_quota_subject

from .codec import (
    _coerce_float,
    _is_valid_lng_lat,
    _normalize_coord_source,
    _normalize_geo_permission,
    encode_pos,
    get_current_shanghai_time,
)
from .models import AdminVisitEventCreateRequest, AdminVisitEventUpdateRequest


def _pkg():
    return sys.modules["api.statistics"]


def _record_visit_sync(username: str, visit_record: Dict[str, Any]) -> None:
    now_iso = _iso(_utc_now())

    with _pkg()._db_connection() as conn:
        conn.execute(
            """
            INSERT INTO user_visits (
                username,
                ip,
                city,
                latitude,
                longitude,
                visit_time,
                user_agent,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                username,
                str(visit_record.get("ip") or "unknown"),
                str(visit_record.get("city") or "Unknown"),
                visit_record.get("latitude"),
                visit_record.get("longitude"),
                str(visit_record.get("visit_time") or get_current_shanghai_time()),
                str(visit_record.get("user_agent") or "Unknown"),
                now_iso,
            ),
        )

        conn.execute(
            """
            INSERT INTO user_metrics (username, total_visit_count, updated_at)
            VALUES (?, 1, ?)
            ON CONFLICT(username)
            DO UPDATE SET
                total_visit_count = user_metrics.total_visit_count + 1,
                updated_at = excluded.updated_at
            """,
            (username, now_iso),
        )
        conn.commit()


def _insert_visit_tracking_event_sync(event_record: Dict[str, Any]) -> int:
    now_iso = _iso(_utc_now())

    with _pkg()._db_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO visit_tracking_events (
                username,
                role,
                guest_uid,
                quota_subject,
                ip,
                ip_city,
                ip_region,
                ip_country,
                latitude,
                longitude,
                coord_source,
                geo_permission,
                gps_accuracy,
                gps_error,
                gps_timestamp,
                encoded_pos,
                visit_time,
                user_agent,
                created_at,
                supabase_sync_status,
                supabase_sync_error,
                supabase_synced_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(event_record.get("username") or "unknown"),
                str(event_record.get("role") or "guest"),
                str(event_record.get("guest_uid") or ""),
                str(event_record.get("quota_subject") or str(event_record.get("username") or "unknown")),
                str(event_record.get("ip") or "unknown"),
                str(event_record.get("ip_city") or "Unknown"),
                str(event_record.get("ip_region") or "Unknown"),
                str(event_record.get("ip_country") or "Unknown"),
                event_record.get("latitude"),
                event_record.get("longitude"),
                _normalize_coord_source(event_record.get("coord_source")),
                _normalize_geo_permission(event_record.get("geo_permission")),
                event_record.get("gps_accuracy"),
                str(event_record.get("gps_error") or ""),
                str(event_record.get("gps_timestamp") or ""),
                str(event_record.get("encoded_pos") or "0"),
                str(event_record.get("visit_time") or get_current_shanghai_time()),
                str(event_record.get("user_agent") or "Unknown"),
                str(event_record.get("created_at") or now_iso),
                str(event_record.get("supabase_sync_status") or "pending"),
                str(event_record.get("supabase_sync_error") or ""),
                event_record.get("supabase_synced_at"),
            ),
        )
        conn.commit()
        return int(cursor.lastrowid or 0)


def _update_visit_tracking_sync_status_sync(
    event_id: int,
    status_text: str,
    error_text: str = "",
    synced_at: Optional[str] = None,
) -> None:
    normalized_status = str(status_text or "pending").strip().lower()
    if normalized_status not in {"pending", "success", "failed", "skipped"}:
        normalized_status = "failed"

    with _pkg()._db_connection() as conn:
        conn.execute(
            """
            UPDATE visit_tracking_events
            SET supabase_sync_status = ?,
                supabase_sync_error = ?,
                supabase_synced_at = ?
            WHERE id = ?
            """,
            (
                normalized_status,
                str(error_text or "")[:500],
                synced_at,
                int(event_id),
            ),
        )
        conn.commit()


def _upsert_guest_identity_record_sync(record: Dict[str, Any]) -> None:
    guest_uid = str(record.get("guest_uid") or "").strip()
    if not guest_uid:
        return

    now_iso = _iso(_utc_now())
    username = str(record.get("username") or "user")
    role = normalize_role(record.get("role"), username)
    guest_device_id = str(record.get("guest_device_id") or "").strip()
    ip = str(record.get("ip") or "unknown")
    coord_source = _normalize_coord_source(record.get("coord_source"))
    geo_permission = _normalize_geo_permission(record.get("geo_permission"))
    encoded_pos = str(record.get("encoded_pos") or "0")
    latitude = _coerce_float(record.get("latitude"))
    longitude = _coerce_float(record.get("longitude"))
    user_agent = str(record.get("user_agent") or "")

    from api.auth.user import _guest_username_from_uid

    derived_username = _guest_username_from_uid(guest_uid)
    stable_username = username if username and username != "user" else derived_username

    with _pkg()._db_connection() as conn:
        conn.execute(
            """
            INSERT INTO guest_identity_records (
                guest_uid,
                username,
                role,
                guest_device_id,
                ip,
                coord_source,
                geo_permission,
                encoded_pos,
                last_latitude,
                last_longitude,
                user_agent,
                visit_count,
                first_seen_at,
                last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(guest_uid) DO UPDATE SET
                role = excluded.role,
                guest_device_id = excluded.guest_device_id,
                ip = excluded.ip,
                coord_source = excluded.coord_source,
                geo_permission = excluded.geo_permission,
                encoded_pos = excluded.encoded_pos,
                last_latitude = excluded.last_latitude,
                last_longitude = excluded.last_longitude,
                user_agent = excluded.user_agent,
                visit_count = visit_count + 1,
                last_seen_at = excluded.last_seen_at
            """,
            (
                guest_uid,
                stable_username,
                role,
                guest_device_id,
                ip,
                coord_source,
                geo_permission,
                encoded_pos,
                latitude,
                longitude,
                user_agent,
                now_iso,
                now_iso,
            ),
        )
        conn.commit()


def _record_visit_bundle_sync(
    username: str,
    visit_record: Dict[str, Any],
    event_record: Dict[str, Any],
    guest_record: Optional[Dict[str, Any]] = None,
) -> int:
    """单事务合并写入 user_visits / user_metrics / visit_tracking_events / guest_identity_records。

    将原本 3 次独立 commit（synchronous=FULL 下 3 次 fsync）合并为 1 次，显著降低写入延迟与锁竞争。
    """
    now_iso = _iso(_utc_now())

    with _pkg()._db_connection() as conn:
        conn.execute(
            """
            INSERT INTO user_visits (
                username, ip, city, latitude, longitude, visit_time, user_agent, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                username,
                str(visit_record.get("ip") or "unknown"),
                str(visit_record.get("city") or "Unknown"),
                visit_record.get("latitude"),
                visit_record.get("longitude"),
                str(visit_record.get("visit_time") or get_current_shanghai_time()),
                str(visit_record.get("user_agent") or "Unknown"),
                now_iso,
            ),
        )
        conn.execute(
            """
            INSERT INTO user_metrics (username, total_visit_count, updated_at)
            VALUES (?, 1, ?)
            ON CONFLICT(username)
            DO UPDATE SET
                total_visit_count = user_metrics.total_visit_count + 1,
                updated_at = excluded.updated_at
            """,
            (username, now_iso),
        )
        cursor = conn.execute(
            """
            INSERT INTO visit_tracking_events (
                username, role, guest_uid, quota_subject, ip, ip_city, ip_region, ip_country,
                latitude, longitude, coord_source, geo_permission, gps_accuracy, gps_error,
                gps_timestamp, encoded_pos, visit_time, user_agent, created_at,
                supabase_sync_status, supabase_sync_error, supabase_synced_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(event_record.get("username") or "unknown"),
                str(event_record.get("role") or "guest"),
                str(event_record.get("guest_uid") or ""),
                str(event_record.get("quota_subject") or str(event_record.get("username") or "unknown")),
                str(event_record.get("ip") or "unknown"),
                str(event_record.get("ip_city") or "Unknown"),
                str(event_record.get("ip_region") or "Unknown"),
                str(event_record.get("ip_country") or "Unknown"),
                event_record.get("latitude"),
                event_record.get("longitude"),
                _normalize_coord_source(event_record.get("coord_source")),
                _normalize_geo_permission(event_record.get("geo_permission")),
                event_record.get("gps_accuracy"),
                str(event_record.get("gps_error") or ""),
                str(event_record.get("gps_timestamp") or ""),
                str(event_record.get("encoded_pos") or "0"),
                str(event_record.get("visit_time") or get_current_shanghai_time()),
                str(event_record.get("user_agent") or "Unknown"),
                str(event_record.get("created_at") or now_iso),
                str(event_record.get("supabase_sync_status") or "pending"),
                str(event_record.get("supabase_sync_error") or ""),
                event_record.get("supabase_synced_at"),
            ),
        )
        event_id = int(cursor.lastrowid or 0)

        if guest_record and str(guest_record.get("guest_uid") or "").strip():
            from api.auth.user import _guest_username_from_uid

            guest_uid = str(guest_record.get("guest_uid") or "").strip()
            g_username = str(guest_record.get("username") or "user")
            g_role = normalize_role(guest_record.get("role"), g_username)
            derived_username = _guest_username_from_uid(guest_uid)
            stable_username = g_username if g_username and g_username != "user" else derived_username
            conn.execute(
                """
                INSERT INTO guest_identity_records (
                    guest_uid, username, role, guest_device_id, ip, coord_source,
                    geo_permission, encoded_pos, last_latitude, last_longitude,
                    user_agent, visit_count, first_seen_at, last_seen_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(guest_uid) DO UPDATE SET
                    role = excluded.role,
                    guest_device_id = excluded.guest_device_id,
                    ip = excluded.ip,
                    coord_source = excluded.coord_source,
                    geo_permission = excluded.geo_permission,
                    encoded_pos = excluded.encoded_pos,
                    last_latitude = excluded.last_latitude,
                    last_longitude = excluded.last_longitude,
                    user_agent = excluded.user_agent,
                    visit_count = visit_count + 1,
                    last_seen_at = excluded.last_seen_at
                """,
                (
                    guest_uid,
                    stable_username,
                    g_role,
                    str(guest_record.get("guest_device_id") or "").strip(),
                    str(guest_record.get("ip") or "unknown"),
                    _normalize_coord_source(guest_record.get("coord_source")),
                    _normalize_geo_permission(guest_record.get("geo_permission")),
                    str(guest_record.get("encoded_pos") or "0"),
                    _coerce_float(guest_record.get("latitude")),
                    _coerce_float(guest_record.get("longitude")),
                    str(guest_record.get("user_agent") or ""),
                    now_iso,
                    now_iso,
                ),
            )

        conn.commit()
        return event_id


def _get_visit_tracking_event_sync(event_id: int) -> Optional[Dict[str, Any]]:
    with _pkg()._db_connection() as conn:
        row = conn.execute(
            "SELECT * FROM visit_tracking_events WHERE id = ?",
            (int(event_id),),
        ).fetchone()
    return dict(row) if row else None


def _build_visit_events_where(
    username: str = "",
    coord_source: str = "",
    geo_permission: str = "",
    sync_status: str = "",
) -> Tuple[str, List[Any]]:
    """构造 visit_tracking_events 列表查询与 COUNT 共用的 WHERE 条件。"""
    clauses = ["1=1"]
    values: List[Any] = []

    if str(username or "").strip():
        clauses.append("username = ?")
        values.append(str(username).strip())

    if str(coord_source or "").strip():
        clauses.append("coord_source = ?")
        values.append(_normalize_coord_source(coord_source))

    if str(geo_permission or "").strip():
        clauses.append("geo_permission = ?")
        values.append(_normalize_geo_permission(geo_permission))

    if str(sync_status or "").strip():
        clauses.append("supabase_sync_status = ?")
        values.append(str(sync_status).strip().lower())

    return " AND ".join(clauses), values


def _list_visit_tracking_events_sync(
    limit: int = 100,
    offset: int = 0,
    username: str = "",
    coord_source: str = "",
    geo_permission: str = "",
    sync_status: str = "",
) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 500))
    safe_offset = max(0, int(offset))

    where_sql, values = _build_visit_events_where(
        username, coord_source, geo_permission, sync_status
    )
    query = f"""
        SELECT *
        FROM visit_tracking_events
        WHERE {where_sql}
        ORDER BY id DESC
        LIMIT ? OFFSET ?
    """
    values.extend([safe_limit, safe_offset])

    with _pkg()._db_connection() as conn:
        rows = conn.execute(query, values).fetchall()

    return [dict(row) for row in rows]


def _create_visit_tracking_event_admin_sync(payload: AdminVisitEventCreateRequest) -> int:
    raw = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict()
    lng = raw.get("longitude")
    lat = raw.get("latitude")

    encoded_pos = str(raw.get("encoded_pos") or "").strip()
    if not encoded_pos:
        encoded_pos = encode_pos(lng, lat)

    normalized_username = str(raw.get("username") or "unknown")
    normalized_role = normalize_role(raw.get("role"), raw.get("username"))
    guest_uid = str(raw.get("guest_uid") or "").strip()
    quota_subject = str(raw.get("quota_subject") or "").strip()
    if not quota_subject:
        quota_subject = resolve_quota_subject(normalized_username, normalized_role, guest_uid)

    event_record = {
        "username": normalized_username,
        "role": normalized_role,
        "guest_uid": guest_uid,
        "quota_subject": quota_subject,
        "ip": raw.get("ip"),
        "ip_city": raw.get("ip_city"),
        "ip_region": raw.get("ip_region"),
        "ip_country": raw.get("ip_country"),
        "latitude": lat,
        "longitude": lng,
        "coord_source": _normalize_coord_source(raw.get("coord_source")),
        "geo_permission": _normalize_geo_permission(raw.get("geo_permission")),
        "gps_accuracy": raw.get("gps_accuracy"),
        "gps_error": raw.get("gps_error"),
        "gps_timestamp": raw.get("gps_timestamp"),
        "encoded_pos": encoded_pos,
        "visit_time": raw.get("visit_time") or get_current_shanghai_time(),
        "user_agent": raw.get("user_agent") or "admin-manual-entry",
        "created_at": _iso(_utc_now()),
        "supabase_sync_status": str(raw.get("supabase_sync_status") or "pending").strip().lower(),
        "supabase_sync_error": raw.get("supabase_sync_error") or "",
        "supabase_synced_at": None,
    }
    return _pkg()._insert_visit_tracking_event_sync(event_record)


def _update_visit_tracking_event_admin_sync(
    event_id: int,
    payload: AdminVisitEventUpdateRequest,
) -> int:
    current = _get_visit_tracking_event_sync(event_id)
    if current is None:
        return 0

    values: Dict[str, Any] = {}
    raw = (
        payload.model_dump(exclude_unset=True)
        if hasattr(payload, "model_dump")
        else payload.dict(exclude_unset=True)
    )

    for key, value in raw.items():
        if key in {"coord_source", "geo_permission"}:
            continue
        values[key] = value

    if "coord_source" in raw:
        values["coord_source"] = _normalize_coord_source(raw.get("coord_source"))
    if "geo_permission" in raw:
        values["geo_permission"] = _normalize_geo_permission(raw.get("geo_permission"))
    if "role" in raw and raw.get("role") is not None:
        values["role"] = normalize_role(raw.get("role"), str(values.get("username") or current.get("username") or ""))
    if "supabase_sync_status" in raw and raw.get("supabase_sync_status") is not None:
        sync_val = str(raw.get("supabase_sync_status") or "").strip().lower()
        values["supabase_sync_status"] = sync_val if sync_val in {"pending", "synced", "failed", "skipped"} else "pending"

    next_lng = values.get("longitude", current.get("longitude"))
    next_lat = values.get("latitude", current.get("latitude"))
    if "encoded_pos" not in values and _is_valid_lng_lat(next_lng, next_lat):
        values["encoded_pos"] = encode_pos(next_lng, next_lat)

    if not values:
        return 0

    set_clause = ", ".join([f"{column} = ?" for column in values.keys()])
    params = list(values.values()) + [int(event_id)]

    with _pkg()._db_connection() as conn:
        cursor = conn.execute(
            f"UPDATE visit_tracking_events SET {set_clause} WHERE id = ?",
            params,
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def _delete_visit_tracking_event_sync(event_id: int) -> int:
    with _pkg()._db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM visit_tracking_events WHERE id = ?",
            (int(event_id),),
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def _build_supabase_visit_payload(event_row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "event_id": int(event_row.get("id") or 0),
        "username": str(event_row.get("username") or "unknown"),
        "role": str(event_row.get("role") or "guest"),
        "guest_uid": str(event_row.get("guest_uid") or ""),
        "quota_subject": str(event_row.get("quota_subject") or str(event_row.get("username") or "unknown")),
        "ip": str(event_row.get("ip") or "unknown"),
        "ip_city": str(event_row.get("ip_city") or "Unknown"),
        "ip_region": str(event_row.get("ip_region") or "Unknown"),
        "ip_country": str(event_row.get("ip_country") or "Unknown"),
        "latitude": event_row.get("latitude"),
        "longitude": event_row.get("longitude"),
        "coord_source": str(event_row.get("coord_source") or "unknown"),
        "geo_permission": str(event_row.get("geo_permission") or "unknown"),
        "gps_accuracy": event_row.get("gps_accuracy"),
        "gps_error": str(event_row.get("gps_error") or ""),
        "gps_timestamp": str(event_row.get("gps_timestamp") or ""),
        "encoded_pos": str(event_row.get("encoded_pos") or "0"),
        "visit_time": str(event_row.get("visit_time") or ""),
        "user_agent": str(event_row.get("user_agent") or ""),
        "created_at": str(event_row.get("created_at") or _iso(_utc_now())),
    }
