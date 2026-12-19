# -*- coding: utf-8 -*-
"""后端本地 CRS 解析与 GeoTIFF 重投影单元测试（pyproj + rasterio）。"""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import numpy as np
import pytest
import rasterio
from pyproj import CRS, Transformer
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

from core.crs_service import (
    get_epsg_proj4,
    reproject_geotiff_bytes,
    resolve_crs_definition,
)


def _make_projected_geotiff(epsg: int = 4547) -> bytes:
    """合成一幅 32×32 的 CGCS2000 3 度带 CM 114E 单波段 GeoTIFF。"""
    width, height = 32, 32
    # 武汉附近（约 114.3°E, 30.5°N）在 EPSG:4547 下的平面坐标
    t = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg}", always_xy=True)
    x0, y0 = t.transform(114.25, 30.60)
    transform = from_origin(x0, y0, 100.0, 100.0)
    data = np.arange(width * height, dtype=np.float32).reshape((height, width))
    with MemoryFile() as mem:
        with mem.open(
            driver="GTiff",
            height=height,
            width=width,
            count=1,
            dtype=data.dtype,
            crs=f"EPSG:{epsg}",
            transform=transform,
            nodata=-9999.0,
        ) as dst:
            dst.write(data, 1)
        return mem.read()


class TestCrsResolution:
    @pytest.mark.parametrize(
        ("code", "expected_substr"),
        [
            ("2387", "CM 126E"),
            ("2388", "CM 129E"),
            ("2389", "CM 132E"),
            ("2390", "CM 135E"),
            ("4547", "114E"),
            ("4527", "zone 39"),
            ("4490", "2000"),
            ("2326", "Hong Kong 1980"),
            ("3826", "TWD97"),
            ("2154", "Lambert-93"),
        ],
    )
    def test_resolve_epsg_offline(self, code: str, expected_substr: str):
        info = resolve_crs_definition(code)
        assert info["code"] == f"EPSG:{code}"
        assert expected_substr in info["name"]
        assert info["proj4"]
        assert info["wkt2"]

    def test_xian80_and_beijing54_emit_datum_warning(self):
        xian = resolve_crs_definition("EPSG:2387")
        bj = resolve_crs_definition("EPSG:2435")
        cgcs = resolve_crs_definition("EPSG:4547")
        assert xian["datumWarning"]
        assert bj["datumWarning"]
        assert cgcs["datumWarning"] == ""

    def test_resolve_wkt_and_esri_prj(self):
        wkt = CRS.from_epsg(4547).to_wkt("WKT1_ESRI")
        info = resolve_crs_definition(wkt)
        assert info["isProjected"] is True
        assert "+proj=tmerc" in info["proj4"]
        assert "+lon_0=114" in info["proj4"]

    def test_resolve_urn_and_proj4_string(self):
        urn_info = resolve_crs_definition("urn:ogc:def:crs:EPSG::32650")
        assert urn_info["code"] == "EPSG:32650"
        esri_info = resolve_crs_definition("ESRI:102003")
        assert esri_info["code"] == "ESRI:102003"
        assert esri_info["isProjected"] is True
        assert esri_info["proj4"]
        compound_info = resolve_crs_definition("EPSG:4326+5773")
        assert compound_info["proj4"]
        compound_urn = resolve_crs_definition("urn:ogc:def:crs:EPSG::4326+5773")
        assert "EGM96" in compound_urn["name"] or compound_urn["code"] == "EPSG:9707"
        proj_info = resolve_crs_definition("+proj=utm +zone=50 +datum=WGS84 +units=m +no_defs")
        assert proj_info["isProjected"] is True
        assert proj_info["proj4"]

    def test_get_epsg_proj4_helper(self):
        assert "+proj=tmerc" in (get_epsg_proj4("4547") or "")
        assert get_epsg_proj4("not_a_code") is None

    def test_invalid_query_raises(self):
        with pytest.raises(Exception):
            resolve_crs_definition("NOT_A_VALID_CRS_XYZ")


class TestRasterReproject:
    @pytest.mark.parametrize("target", ["EPSG:4326", "EPSG:3857"])
    def test_reproject_cgcs2000_geotiff(self, target: str):
        src_bytes = _make_projected_geotiff(4547)
        out_bytes, meta = reproject_geotiff_bytes(src_bytes, target_crs=target)
        assert len(out_bytes) > 0
        assert meta["targetCrs"] == target
        assert "4547" in meta["sourceCrs"]

        with MemoryFile(out_bytes) as mem:
            with mem.open() as ds:
                assert ds.crs is not None
                assert ds.crs.to_string() == target
                assert ds.width > 0 and ds.height > 0
                assert ds.nodata == -9999.0
                if target == "EPSG:4326":
                    assert 114.0 < ds.bounds.left < 114.5
                    assert 30.3 < ds.bounds.bottom < 30.8

    def test_override_source_crs_when_reprojecting(self):
        src_bytes = _make_projected_geotiff(4547)
        out_bytes, meta = reproject_geotiff_bytes(
            src_bytes,
            target_crs="EPSG:4326",
            source_crs="EPSG:4547",
        )
        assert out_bytes
        assert meta["sourceCrs"] == "EPSG:4547"

    def test_reject_unsupported_target(self):
        src_bytes = _make_projected_geotiff(4547)
        with pytest.raises(ValueError):
            reproject_geotiff_bytes(src_bytes, target_crs="EPSG:2154")
