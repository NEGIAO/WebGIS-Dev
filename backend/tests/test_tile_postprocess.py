"""R2-W3 behavior tests for tile_postprocess (clip & resample)."""

from __future__ import annotations

import numpy as np
import pytest
import rasterio
from rasterio.transform import Affine

from domains.tiles.download.tile_postprocess import (
    clip_geotiff_to_bbox,
    normalize_bbox_4326,
    resample_geotiff_to_resolution,
)


def _write_sample_tif(path, width=64, height=64, res=100.0):
    # Centered near (114E, 35N) in EPSG:3857
    left = 12_690_000.0
    top = 4_164_000.0
    transform = Affine(res, 0.0, left, 0.0, -res, top)
    data = np.arange(width * height, dtype=np.uint8).reshape((1, height, width))
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        height=height,
        width=width,
        count=1,
        dtype="uint8",
        crs="EPSG:3857",
        transform=transform,
    ) as dst:
        dst.write(data)


def test_normalize_bbox_orders_coordinates_and_rejects_bad_length():
    assert normalize_bbox_4326((115.0, 36.0, 114.0, 34.0)) == (114.0, 34.0, 115.0, 36.0)
    with pytest.raises(ValueError):
        normalize_bbox_4326((1.0, 2.0, 3.0))  # type: ignore[arg-type]


def test_clip_geotiff_to_bbox_clips_subwindow_and_skips_empty(tmp_path):
    src_tif = tmp_path / "src.tif"
    out_tif = tmp_path / "out.tif"
    _write_sample_tif(src_tif)

    # Sub-window inside the 6.4km × 6.4km raster
    result = clip_geotiff_to_bbox(str(src_tif), (114.01, 34.98, 114.04, 34.995), str(out_tif))
    assert result == str(out_tif)
    with rasterio.open(out_tif) as ds:
        assert 0 < ds.width < 64
        assert 0 < ds.height < 64
        assert ds.transform.a == pytest.approx(100.0)

    # Non-overlapping bbox returns input_path unchanged
    assert clip_geotiff_to_bbox(str(src_tif), (10.0, 10.0, 10.1, 10.1), str(tmp_path / "empty.tif")) == str(src_tif)


def test_resample_geotiff_downsamples_and_skips_finer_target(tmp_path):
    src_tif = tmp_path / "res.tif"
    _write_sample_tif(src_tif, width=64, height=64, res=100.0)

    assert resample_geotiff_to_resolution(str(src_tif), 50.0) is False
    assert resample_geotiff_to_resolution(str(src_tif), 100.0) is False
    with pytest.raises(ValueError):
        resample_geotiff_to_resolution(str(src_tif), 0.0)

    assert resample_geotiff_to_resolution(str(src_tif), 200.0) is True
    with rasterio.open(src_tif) as ds:
        assert ds.width == 32
        assert ds.height == 32
        assert ds.transform.a == pytest.approx(200.0)
