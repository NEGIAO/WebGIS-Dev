"""第三批后端加固回归：historical_imagery 代际守卫 / 实时统计线程化 / api_management 日期口径。"""

import ast
import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def test_historical_imagery_storage_guard_reruns_after_generation_change(monkeypatch):
    from services import historical_imagery as hi

    calls = []
    monkeypatch.setattr(hi, "_storage_ready_gen", -1)
    monkeypatch.setattr(hi, "auth_db_generation", lambda: 3)
    monkeypatch.setattr(hi, "init_historical_imagery_storage", lambda: calls.append("init"))

    hi._ensure_storage_once()
    hi._ensure_storage_once()
    assert calls == ["init"]

    # DB 恢复/重建后代际变化 → 自动重跑 DDL，而不是永久跳过
    monkeypatch.setattr(hi, "auth_db_generation", lambda: 4)
    hi._ensure_storage_once()
    assert calls == ["init", "init"]


def test_compute_and_broadcast_runs_merge_in_thread(monkeypatch):
    import api.realtime_stats as rs
    import api.statistics as st

    calls = []

    async def fake_to_thread(fn, *args, **kwargs):
        calls.append(getattr(fn, "__name__", ""))
        return fn(*args, **kwargs)

    def fake_stats():
        return {"online_users": 1}

    def fake_merge(stats, **kwargs):
        return {**stats, "realtime_online_users": 2}

    class _Broadcaster:
        async def broadcast(self, event, payload):
            calls.append(("broadcast", event, payload))

    monkeypatch.setattr(rs.asyncio, "to_thread", fake_to_thread)
    monkeypatch.setattr(st, "_get_realtime_global_stats_sync", fake_stats)
    monkeypatch.setattr(st, "_merge_online_tracker", fake_merge)
    monkeypatch.setattr(rs, "get_broadcaster", lambda: _Broadcaster())

    asyncio.run(rs._compute_and_broadcast_once())

    assert calls[0] == "fake_stats"
    assert calls[1] == "fake_merge"
    assert calls[2][0] == "broadcast"
    assert calls[2][2]["realtime_online_users"] == 2


def test_api_management_defines_utc_date_str_once():
    source = (
        Path(__file__).resolve().parents[1]
        .joinpath("api", "api_management.py")
        .read_text(encoding="utf-8")
    )
    tree = ast.parse(source)
    defs = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "_utc_date_str"
    ]
    assert len(defs) == 1
