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

    async def fake_fetch(client, url, semaphore, retries, timeout):
        # 模拟 z=20 全 404，z=19 返回同一张占位图，z=18 按坐标返回不同真实瓦片
        if "/20/" in url:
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

    async def fake_fetch(client, url, semaphore, retries, timeout):
        return b"SAME_PLACEHOLDER"

    monkeypatch.setattr(georef_engine, "_fetch_tile_bytes", fake_fetch)

    bbox = (113.900, 34.800, 113.905, 34.805)
    with pytest.raises(RuntimeError, match="无有效影像"):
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
