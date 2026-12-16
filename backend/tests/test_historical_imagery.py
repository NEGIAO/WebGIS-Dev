from scripts.fetch_wayback_layers import TILE_SCHEME, WMTS_CAPABILITIES_URL
from services.historical_imagery import _normalize_entries, build_wayback_catalog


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


def test_wayback_catalog_exposes_tile_semantics_and_official_wmts_url():
    rows = [{
        "layer_id": "18",
        "snapshot_date": "2025-02-20",
        "code": "WB_2025_R01",
        "name": "World Imagery (Wayback 2025-02-20)",
        "xyz_url": "https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/18/{z}/{y}/{x}",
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
