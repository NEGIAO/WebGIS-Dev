"""R2-W3 behavior tests for download_helpers."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from domains.tiles.download import download_helpers as dh
from domains.tiles.download.download_task import DownloadTask


def test_normalize_bbox_3857_to_4326_and_tile_estimate():
    bbox_3857 = [12_690_000.0, 4_160_000.0, 12_695_000.0, 4_165_000.0]
    norm = dh._normalize_bbox(bbox_3857, "EPSG:3857")
    assert 113.0 < norm[0] < norm[2] < 115.0
    assert 34.0 < norm[1] < norm[3] < 36.0
    assert dh._estimate_tile_count(list(norm), None, zoom=12) >= 1
    with pytest.raises(ValueError):
        dh._estimate_tile_count(bbox_3857, None, zoom=12)


def test_validate_tile_template_checks_tokens_and_ssrf(monkeypatch):
    monkeypatch.setattr(dh, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(dh, "resolve_host_has_private_ip", lambda _h: (False, "ok"))
    dh._validate_tile_template("https://tile.example.com/{z}/{x}/{y}.png")
    for bad in ("", "https://tile.example.com/{z}/{x}.png", "https://{s}.example.com/{z}/{x}/{y}.png", "http://127.0.0.1/{z}/{x}/{y}.png"):
        with pytest.raises(HTTPException) as exc:
            dh._validate_tile_template(bad)
        assert exc.value.status_code == 400


def test_filename_size_and_expiration_helpers(monkeypatch):
    assert dh._format_file_size(512) == "512 B"
    assert dh._format_file_size(2048) == "2.00 KB"
    assert dh._extract_basemap_id("https://Tile.Example.COM/a/{z}/{x}/{y}.png") == "tile.example.com"
    ts = datetime(2026, 12, 25, 14, 0, tzinfo=timezone(timedelta(hours=8)))
    fname = dh._build_readable_filename("tile.example.com", ts, zoom=12, basemap_name="My Map:1/2")
    assert fname == "My_Map_1_2_z12_12_25_14.tif"
    assert dh._estimate_duration(100) == 31

    monkeypatch.setattr(dh, "_get_task_ttl_minutes", lambda: 10)
    old_task = DownloadTask(id="t1", status="success", created_at=ts - timedelta(hours=2), updated_at=datetime.now(timezone(timedelta(hours=8))) - timedelta(minutes=20))
    _exp, remaining, is_expired = dh._get_expiration(old_task)
    assert is_expired is True
    assert remaining == 0
