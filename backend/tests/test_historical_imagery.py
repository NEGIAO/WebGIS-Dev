import asyncio
import json
import sqlite3
import sys
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.historical_imagery import router as historical_imagery_router
from scripts.fetch_wayback_layers import (
    TILE_SCHEME,
    WMTS_CAPABILITIES_URL,
    normalize_wayback_url,
    parse_wayback_config_entries,
)
from services.historical_imagery import (
    _normalize_entries,
    _normalize_wayback_config,
    build_wayback_catalog,
)
from services.wayback_probe import (
    build_aoi_tilemap_blocks,
    clear_probe_caches,
    parse_esri_capture_date,
    parse_wayback_metadata_payload,
    query_tile_changes,
    query_viewport_changes,
    resolve_tile_info,
    validate_wayback_metadata_url,
    validate_wayback_tilemap_url,
)


def _sample_releases(count: int = 12) -> list[dict]:
    """生成按日期倒序的模拟 Wayback 发布列表（index 0 最新）。"""
    releases = []
    for i in range(count):
        rel_num = 1000 - i * 10
        month = max(1, 12 - (i % 12))
        year = 2026 - (i // 12)
        releases.append({
            "release_num": rel_num,
            "layer_id": str(rel_num),
            "date": f"{year:04d}-{month:02d}-15",
            "code": f"WB_{year}_R{month:02d}",
            "name": f"World Imagery (Wayback {year:04d}-{month:02d}-15)",
            "tile_url_template": f"https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{rel_num}/{{z}}/{{y}}/{{x}}",
            "metadata_layer_url": f"https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_{year}_r{month:02d}/MapServer",
        })
    return releases


def test_normalize_wayback_entries_sorts_and_builds_xyz_urls():
    entries = _normalize_entries([
        {"Name": "World Imagery (Wayback 2024-01-10)", "M": 12, "ID": "WB_2024_R01"},
        {"Name": "World Imagery (Wayback 2025-02-20)", "M": 18, "ID": "WB_2025_R01"},
    ])
    assert [entry["date"] for entry in entries] == ["2025-02-20", "2024-01-10"]
    assert entries[0]["layer_id"] == "18"
    assert entries[0]["xyz_url"].endswith("/tile/18/{z}/{y}/{x}")


def test_normalize_wayback_entries_ignores_invalid_and_duplicate_layers():
    entries = _normalize_entries([
        {"Name": "World Imagery (Wayback invalid)", "M": 1, "ID": "bad"},
        {"Name": "World Imagery (Wayback 2025-01-01)", "M": 2, "ID": "ok"},
        {"Name": "World Imagery (Wayback 2024-01-01)", "M": 2, "ID": "dup"},
    ])
    assert len(entries) == 1
    assert entries[0]["date"] == "2025-01-01"


def test_wayback_config_parser_normalizes_https_and_metadata_url():
    raw = {
        "64776": {
            "itemTitle": "World Imagery (Wayback 2023-08-31)",
            "itemURL": "http://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/64776/{level}/{row}/{col}",
            "metadataLayerUrl": "http://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2023_r08/MapServer/",
            "layerIdentifier": "WB_2023_R08",
        },
        "7110": {
            "itemTitle": "World Imagery (Wayback 2025-05-01)",
            "itemURL": "https://wayback.maptiles.arcgis.com/tile/7110/{level}/{row}/{col}",
            "metadataLayerUrl": "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2025_r05/MapServer",
            "layerIdentifier": "WB_2025_R05",
        },
        "bad": {"itemTitle": "invalid"},
    }
    parsed = parse_wayback_config_entries(raw)
    assert [e["layer_id"] for e in parsed] == ["7110", "64776"]
    assert parsed[1]["metadata_layer_url"].startswith("https://metadata.maptiles.arcgis.com/")
    assert not parsed[1]["metadata_layer_url"].endswith("/")
    assert normalize_wayback_url("http://127.0.0.1:8080/test").startswith("http://")

    norm = _normalize_wayback_config(raw)
    assert norm[0]["code"] == "WB_2025_R05"
    assert norm[1]["metadata_layer_url"].startswith("https://")


def test_wayback_catalog_exposes_tile_semantics_and_official_wmts_url():
    rows = [{
        "layer_id": "18",
        "snapshot_date": "2025-02-20",
        "code": "WB_2025_R01",
        "name": "World Imagery (Wayback 2025-02-20)",
        "xyz_url": "https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/18/{z}/{y}/{x}",
        "metadata_layer_url": "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2025_r01/MapServer",
    }]
    state = {
        "last_attempt_at": "2026-12-15T03:15:00+08:00",
        "last_success_at": "2026-12-15T03:15:02+08:00",
        "status": "success",
        "error": "",
    }
    catalog = build_wayback_catalog(rows, state)

    assert catalog["wmts_capabilities_url"] == WMTS_CAPABILITIES_URL
    assert catalog["wmts_capabilities_url"].endswith("/WMTS/1.0.0/WMTSCapabilities.xml")
    assert catalog["total"] == 1
    layer = catalog["layers"][0]
    assert layer["id"] == "esri-wayback-18"
    assert layer["tile_url_template"] == layer["xyz_url"]
    assert layer["tile_url_template"].endswith("/tile/18/{z}/{y}/{x}")
    assert layer["tile_scheme"] == TILE_SCHEME == "zyx"
    assert layer["has_metadata"] is True
    assert catalog["sync"]["status"] == "success"


def test_wayback_catalog_sanitizes_failed_sync_error():
    catalog = build_wayback_catalog([], {
        "last_attempt_at": "2026-12-15T03:15:00+08:00",
        "last_success_at": None,
        "status": "failed",
        "error": "upstream traceback details",
    })
    assert catalog["layers"] == []
    assert catalog["sync"]["error"] == "同步失败，请稍后重试"


def test_sqlite_migration_adds_metadata_layer_url_column(monkeypatch):
    from contextlib import contextmanager
    from services import historical_imagery as hi

    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE historical_imagery_layers (
            provider TEXT NOT NULL, layer_id TEXT NOT NULL,
            snapshot_date TEXT NOT NULL, code TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL, xyz_url TEXT NOT NULL,
            source_url TEXT NOT NULL, fetched_at TEXT NOT NULL,
            PRIMARY KEY (provider, layer_id)
        )
    """)
    conn.commit()

    @contextmanager
    def fake_conn():
        yield conn

    monkeypatch.setattr(hi, "get_auth_db_connection", fake_conn)
    hi.init_historical_imagery_storage()
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(historical_imagery_layers)").fetchall()}
    assert "metadata_layer_url" in cols
    conn.close()


def test_allowlist_accepts_official_and_blocks_ssrf():
    ok_tm = "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/64776/10/393/850"
    ok_blk = f"{ok_tm}/4/4"
    ok_meta = "https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2023_r08/MapServer/13/query?geometry=1,2&f=json"
    assert validate_wayback_tilemap_url(ok_tm) == ok_tm
    assert validate_wayback_tilemap_url(ok_blk) == ok_blk
    assert validate_wayback_metadata_url(ok_meta) == ok_meta

    for bad in [
        "http://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1",
        "https://evil.example/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1",
        "https://wayback.maptiles.arcgis.com:8443/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1",
        "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1?x=1",
        "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/../tilemap/10/1/1/1",
        "https://user@wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1",
        "https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/10/1/1/1/100/100",
    ]:
        with pytest.raises(ValueError):
            validate_wayback_tilemap_url(bad)

    with pytest.raises(ValueError):
        validate_wayback_metadata_url("https://metadata.maptiles.arcgis.com/arcgis/rest/services/Other/MapServer/0/query")


def test_parse_metadata_payload_supports_src_date_and_src_date2():
    assert parse_esri_capture_date({"SRC_DATE": 20240719}) == "2024-07-19"
    assert parse_esri_capture_date({"SRC_DATE": "2024-07-20"}) == "2024-07-20"
    assert parse_esri_capture_date({"SRC_DATE2": 1704067200000}) == "2024-01-01"

    parsed = parse_wayback_metadata_payload({
        "features": [{
            "attributes": {
                "SRC_DATE": 20240719,
                "NICE_DESC": "Maxar",
                "NICE_NAME": "WV03",
                "SRC_DESC": "Vivid",
                "SRC_RES": 0.3,
                "SRC_ACC": 4.2,
            }
        }]
    })
    assert parsed == {
        "capture_date": "2024-07-19",
        "provider": "Maxar / WV03 (Vivid)",
        "resolution_m": 0.3,
        "accuracy_m": 4.2,
    }
    assert parse_wayback_metadata_payload({"features": []}) is None


def test_resolve_tile_info_and_parallel_skip_chain():
    clear_probe_caches()
    releases = _sample_releases(12)  # release_nums: 1000, 990, 980, ..., 890
    rel_map = {r["release_num"]: r for r in releases}
    # 模拟真实变更只发生在 970 与 910
    hit_calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        hit_calls.append(path)
        if "/tilemap/" in path:
            rel_num = int(path.split("/tilemap/")[1].split("/")[0])
            if rel_num >= 970:
                return httpx.Response(200, json={"data": [1], "select": [970]})
            if rel_num >= 910:
                return httpx.Response(200, json={"data": [1], "select": [910]})
            return httpx.Response(200, json={"data": [0], "select": []})
        if "/query" in path:
            return httpx.Response(200, json={
                "features": [{
                    "attributes": {
                        "SRC_DATE": 20250901,
                        "NICE_DESC": "Vantor",
                        "SRC_RES": 0.5,
                        "SRC_ACC": 5.0,
                    }
                }]
            })
        return httpx.Response(404)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            info = await resolve_tile_info(client, rel_map, 1000, 10, 850, 393)
            assert info["canonical_release"] == "970"
            assert info["changed_in_release"] is False
            assert info["metadata"]["capture_date"] == "2025-09-01"
            assert info["metadata"]["resolution_m"] == 0.5

            clear_probe_caches()
            hit_calls.clear()
            chg = await query_tile_changes(client, releases, 10, 850, 393)
            assert [c["release_num"] for c in chg["changes"]] == [970, 910]
            assert chg["changed_count"] == 2
            assert chg["probe_requests"] < len(releases)

            # 第二次命中缓存
            chg_cached = await query_tile_changes(client, releases, 10, 850, 393)
            assert chg_cached["cached"] is True
            assert chg_cached["probe_requests"] == 0

    asyncio.run(run())


def test_resolve_tile_info_degrades_gracefully_when_metadata_fails():
    clear_probe_caches()
    releases = _sample_releases(2)
    rel_map = {r["release_num"]: r for r in releases}

    def handler(request: httpx.Request) -> httpx.Response:
        if "/tilemap/" in request.url.path:
            return httpx.Response(200, json={"data": [1], "select": [1000]})
        return httpx.Response(500)

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            info = await resolve_tile_info(client, rel_map, 1000, 10, 850, 393)
            assert info["exists"] is True
            assert info["canonical_release"] == "1000"
            assert info["changed_in_release"] is True
            assert info["metadata"] is None

    asyncio.run(run())


def test_query_viewport_changes_block_mode_and_bundle_split():
    clear_probe_caches()
    # 跨 128 bundle 边界切分验证
    cross_tiles = [(127, 10), (128, 10)]
    blocks = build_aoi_tilemap_blocks(10, cross_tiles)
    assert blocks == [(10, 127, 1, 1), (10, 128, 1, 1)]

    releases = _sample_releases(4)  # 1000, 990, 980, 970

    def handler(request: httpx.Request) -> httpx.Response:
        parts = request.url.path.split("/tilemap/")[1].split("/")
        rel_num = int(parts[0])
        top, left, w, h = int(parts[2]), int(parts[3]), int(parts[4]), int(parts[5])
        total = w * h
        if rel_num >= 990:
            # 两个瓦片都在 990 更新
            return httpx.Response(200, json={
                "location": {"left": left, "top": top, "width": w, "height": h},
                "data": [1] * total,
                "select": [990] * total,
            })
        return httpx.Response(200, json={
            "location": {"left": left, "top": top, "width": w, "height": h},
            "data": [1] + [0] * (total - 1),
            "select": [970] + [0] * (total - 1),
        })

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            res = await query_viewport_changes(client, releases, 116.38, 39.90, 116.42, 39.93, 12)
            assert res["mode"] == "block"
            assert [c["release_num"] for c in res["changes"]] == [990, 970]
            assert res["changes"][0]["coverage_ratio"] == 1.0
            assert 0 < res["changes"][1]["coverage_ratio"] <= 1.0

    asyncio.run(run())


def test_historical_imagery_endpoints_validation_and_happy_path(monkeypatch):
    clear_probe_caches()
    from api import historical_imagery as api_hi

    releases = _sample_releases(3)
    rel_map = {r["release_num"]: r for r in releases}
    monkeypatch.setattr(api_hi, "get_wayback_release_list", lambda: releases)
    monkeypatch.setattr(api_hi, "get_wayback_release_map", lambda: rel_map)

    def handler(request: httpx.Request) -> httpx.Response:
        if "/tilemap/" in request.url.path:
            parts = request.url.path.split("/tilemap/")[1].split("/")
            if len(parts) == 6:
                top, left, w, h = int(parts[2]), int(parts[3]), int(parts[4]), int(parts[5])
                return httpx.Response(200, json={
                    "location": {"left": left, "top": top, "width": w, "height": h},
                    "data": [1] * (w * h),
                    "select": [1000] * (w * h),
                })
            return httpx.Response(200, json={"data": [1], "select": [1000]})
        return httpx.Response(200, json={
            "features": [{"attributes": {"SRC_DATE": 20260110, "NICE_DESC": "Maxar"}}]
        })

    app = FastAPI()
    app.include_router(historical_imagery_router)
    app.state.http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

    with TestClient(app) as client:
        # 越界瓦片坐标返回 400
        assert client.get("/api/historical-imagery/esri-wayback/tile-info?release=1000&z=2&x=9&y=0").status_code == 400
        assert client.get("/api/historical-imagery/esri-wayback/changes?z=10").status_code == 400
        assert client.get("/api/historical-imagery/esri-wayback/viewport-changes?bbox=120,30,110,40&z=10").status_code == 400

        r_info = client.get("/api/historical-imagery/esri-wayback/tile-info?release=1000&z=10&x=850&y=393")
        assert r_info.status_code == 200
        payload = json.loads(r_info.text)["data"]
        assert payload["canonical_release"] == "1000"
        assert payload["metadata"]["capture_date"] == "2026-01-10"

        r_chg = client.get("/api/historical-imagery/esri-wayback/changes?lon=116.39&lat=39.91&z=12")
        assert r_chg.status_code == 200
        assert r_chg.json()["data"]["changed_count"] == 1

        r_vp = client.get("/api/historical-imagery/esri-wayback/viewport-changes?bbox=116.38,39.90,116.42,39.93&z=12")
        assert r_vp.status_code == 200
        assert r_vp.json()["data"]["mode"] == "block"


def test_tile_info_rejects_unknown_release(monkeypatch):
    clear_probe_caches()
    from api import historical_imagery as api_hi

    releases = _sample_releases(2)
    rel_map = {r["release_num"]: r for r in releases}
    monkeypatch.setattr(api_hi, "get_wayback_release_map", lambda: rel_map)

    called = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        called["count"] += 1
        return httpx.Response(200, json={"data": [1], "select": [1000]})

    app = FastAPI()
    app.include_router(historical_imagery_router)
    app.state.http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

    with TestClient(app) as client:
        resp = client.get("/api/historical-imagery/esri-wayback/tile-info?release=99999999&z=10&x=850&y=393")
        assert resp.status_code == 400
        assert called["count"] == 0


def test_eval_tilemap_block_step_skips_zero_no_tile_sentinel():
    from services.wayback_helpers import eval_tilemap_block_step

    resp = {
        "location": {"left": 0, "top": 0, "width": 2, "height": 1},
        "data": [1, 0],
        "select": [950, 0],
    }
    discovered, next_idx = eval_tilemap_block_step(
        resp=resp,
        idx=0,
        index_by_num={1000: 0, 990: 1, 950: 5},
        aoi_tiles={(0, 0), (1, 0)},
    )
    assert discovered == [(5, (0, 0))]
    assert next_idx == 6


def test_singleflight_follower_cancel_does_not_cancel_siblings():
    from services.wayback_probe import _singleflight

    clear_probe_caches()

    async def run():
        gate = asyncio.Event()

        async def work():
            await gate.wait()
            return "ok"

        t1 = asyncio.create_task(_singleflight("sf:test", work))
        t2 = asyncio.create_task(_singleflight("sf:test", work))
        t3 = asyncio.create_task(_singleflight("sf:test", work))
        await asyncio.sleep(0)
        t2.cancel()
        try:
            await t2
        except asyncio.CancelledError:
            pass
        gate.set()
        assert await t1 == "ok"
        assert await t3 == "ok"

    asyncio.run(run())


