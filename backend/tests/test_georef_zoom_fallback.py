# -*- coding: utf-8 -*-
"""georef_engine 的 max_zoom 封顶与无效/占位瓦片自动回退单测。"""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys

import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from domains.tiles.georef import georef_engine  # noqa: E402


def test_plan_export_respects_max_zoom_cap() -> None:
    """传入 max_zoom=18 时，即使极小范围 + 2048 档也不得超出 z18。"""
    tiny_bbox = (113.900, 34.800, 113.902, 34.802)
    uncapped = georef_engine.plan_export(tiny_bbox, max_edge=2048)
    assert uncapped["zoom"] > 18

    capped = georef_engine.plan_export(tiny_bbox, max_edge=2048, max_zoom=18)
    assert capped["zoom"] == 18


def test_resolve_valid_zoom_falls_back_on_identical_placeholder_tiles(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """高缩放级返回完全一致的占位瓦片或 404 时，应自动向下回退到首个有效层级。"""

    placeholder_bytes = b"PLACEHOLDER_NO_IMAGERY_PNG_BYTES"

    async def fake_fetch(client, url, semaphore, retries, timeout, stats=None):
        # 模拟 z=20 全 404，z=19 返回同一张占位图，z=18 按坐标返回不同真实瓦片
        if "/20/" in url:
            if stats is not None:
                stats.record_status(404)
            return None
        if "/19/" in url:
            return placeholder_bytes
        return f"REAL_TILE:{url}".encode("utf-8")

    monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)

    bbox = (113.900, 34.800, 113.905, 34.805)
    resolved = asyncio.run(
        georef_engine._resolve_valid_zoom(
            "https://tiles.example.com/{z}/{x}/{y}.png",
            bbox,
            planned_zoom=20,
            width_m=500.0,
            height_m=500.0,
        )
    )
    assert resolved == 18


def test_resolve_valid_zoom_raises_when_all_levels_invalid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """所有探测层级均返回占位图时，应明确报错而不是导出无效底图。"""

    async def fake_fetch(client, url, semaphore, retries, timeout, stats=None):
        return b"SAME_PLACEHOLDER"

    monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)

    bbox = (113.900, 34.800, 113.905, 34.805)
    with pytest.raises(georef_engine.GeorefTileUpstreamError, match="无有效影像") as exc_info:
        asyncio.run(
            georef_engine._resolve_valid_zoom(
                "https://tiles.example.com/{z}/{x}/{y}.png",
                bbox,
                planned_zoom=19,
                width_m=500.0,
                height_m=500.0,
                max_steps=2,
            )
        )
    assert exc_info.value.code == "GEOREF_NO_IMAGERY"


def test_resolve_valid_zoom_short_circuits_tianditu_block(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """天地图遇到 403/418/超时时应立即短路返回 GEOREF_TIANDITU_BACKEND_BLOCKED，不再回退多层。"""
    probed_zooms: set[str] = set()

    async def fake_fetch(client, url, semaphore, retries, timeout, stats=None):
        for z in ("18", "17", "16"):
            if f"TILEMATRIX={z}" in url:
                probed_zooms.add(z)
        if stats is not None:
            stats.record_status(403)
        return None

    monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)

    bbox = (112.304, 27.475, 112.315, 27.485)
    with pytest.raises(georef_engine.GeorefTileUpstreamError) as exc_info:
        asyncio.run(
            georef_engine._resolve_valid_zoom(
                "https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=demo",
                bbox,
                planned_zoom=18,
                width_m=1050.0,
                height_m=1050.0,
                max_steps=3,
            )
        )
    assert exc_info.value.code == "GEOREF_TIANDITU_BACKEND_BLOCKED"
    assert exc_info.value.upstream_status == 403
    assert probed_zooms == {"18"}


def test_classify_upstream_failure_distinguishes_non_tianditu_reasons() -> None:
    """非天地图底图应精确区分 403 拒绝、网络超时与无影像。"""
    blocked = georef_engine._classify_upstream_failure(
        "https://tiles.example.com/{z}/{x}/{y}.png", {403: 3}, 0
    )
    assert blocked.code == "GEOREF_UPSTREAM_BLOCKED"
    assert blocked.upstream_status == 403

    unreachable = georef_engine._classify_upstream_failure(
        "https://tiles.example.com/{z}/{x}/{y}.png", {}, 3
    )
    assert unreachable.code == "GEOREF_UPSTREAM_UNREACHABLE"
    assert unreachable.retryable is True

    tdt_timeout = georef_engine._classify_upstream_failure(
        "https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}", {}, 3
    )
    assert tdt_timeout.code == "GEOREF_TIANDITU_BACKEND_BLOCKED"

    empty = georef_engine._classify_upstream_failure(
        "https://tiles.example.com/{z}/{x}/{y}.png", {404: 3}, 0
    )
    assert empty.code == "GEOREF_NO_IMAGERY"
