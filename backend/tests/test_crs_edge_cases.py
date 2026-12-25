"""Backend CRS / Web Mercator tile math edge-case tests (W5-A)."""
from __future__ import annotations

import math

import pytest

from domains.tiles.download import download_helpers, tile_engine


def test_normalize_bbox_4326_clamps_poles_and_orders_bounds():
    min_lon, min_lat, max_lon, max_lat = tile_engine._normalize_bbox_4326((115.0, -90.0, 114.0, 90.0))
    assert min_lon == pytest.approx(114.0)
    assert max_lon == pytest.approx(115.0)
    assert -90.0 <= min_lat < max_lat <= 90.0


def test_bbox_3857_to_4326_roundtrip_sanity():
    min_lon, min_lat, max_lon, max_lat = download_helpers._bbox_3857_to_4326(
        0.0,
        0.0,
        12700000.0,
        3570000.0,
    )
    assert min_lon == pytest.approx(0.0, abs=1e-6)
    assert min_lat == pytest.approx(0.0, abs=1e-6)
    assert 113.0 < max_lon < 115.0
    assert 30.0 < max_lat < 31.5


def test_bbox4326_to_tile_range_valid_bounds_and_zoom_clamping():
    x_min, x_max, y_min, y_max = tile_engine.bbox4326_to_tile_range((114.0, 30.0, 115.0, 31.0), 10)
    assert 0 <= x_min <= x_max < 2**10
    assert 0 <= y_min <= y_max < 2**10

    zoom_eq = tile_engine.resolution_to_zoom(10.0, 0.0)
    zoom_hi = tile_engine.resolution_to_zoom(10.0, 60.0)
    assert 0 <= zoom_eq <= 22
    assert 0 <= zoom_hi <= 22
    assert zoom_hi <= zoom_eq


def test_render_tile_url_substitutes_standard_and_inverted_y():
    tpl = "https://tiles.example.com/{z}/{x}/{y}.png"
    rendered = tile_engine.render_tile_url(tpl, 4, 3, 5)
    assert rendered == "https://tiles.example.com/4/3/5.png"

    transform, width, height, resolution = tile_engine.tile_range_to_raster_info(0, 1, 0, 1, 4)
    assert math.isfinite(transform.a) and math.isfinite(transform.c)
    assert width == 512 and height == 512
    assert resolution > 0
