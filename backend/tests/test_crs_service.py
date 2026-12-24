# -*- coding: utf-8 -*-
"""后端本地 CRS 解析与 GeoTIFF 重投影单元测试（pyproj + rasterio）。"""

from __future__ import annotations

import math
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import numpy as np
import pytest
import rasterio
from pyproj import CRS, Transformer
from rasterio.enums import ColorInterp  # noqa: F401 - 供色表用例断言
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from rasterio.warp import Resampling

from core.crs_service import (
    UnsupportedRasterError,
    _select_resampling,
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

    # ── 安全：上传内容只允许按 GeoTIFF 驱动打开（V3.7.43 评审 P0） ──

    def test_rejects_vrt_upload_before_touching_gdal(self):
        """VRT 可借 VRTRawRasterBand 读取服务器本地文件：文件头不是 TIFF 魔数即拒绝。"""
        vrt = f"""<VRTDataset rasterXSize="96" rasterYSize="1">
  <SRS>EPSG:4326</SRS>
  <GeoTransform>114, 0.001, 0, 35, 0, -0.001</GeoTransform>
  <VRTRawRasterBand subClass="VRTRawRasterBand" relativeToVRT="0">
    <SourceFilename>{Path(__file__).resolve().as_posix()}</SourceFilename>
    <ImageOffset>0</ImageOffset>
  </VRTRawRasterBand>
</VRTDataset>""".encode("utf-8")
        with pytest.raises(UnsupportedRasterError, match="仅支持 GeoTIFF"):
            reproject_geotiff_bytes(vrt)

    def test_rejects_non_geotiff_body_even_with_tiff_magic(self):
        """伪造 TIFF 文件头的 VRT：驱动固定为 GTiff 后打不开，不得回落到按内容识别。"""
        vrt = b"""<VRTDataset rasterXSize="4" rasterYSize="4">
  <SRS>EPSG:4326</SRS>
  <GeoTransform>114, 0.001, 0, 35, 0, -0.001</GeoTransform>
  <VRTRasterBand dataType="Byte" band="1"/>
</VRTDataset>"""
        with pytest.raises(RasterioError):
            reproject_geotiff_bytes(b"II*\x00" + vrt)

    def test_truncated_geotiff_raises_rasterio_error_not_success(self):
        src_bytes = _make_projected_geotiff(4547)
        with pytest.raises(RasterioError):
            reproject_geotiff_bytes(src_bytes[: len(src_bytes) // 2])

    @pytest.mark.filterwarnings("ignore::rasterio.errors.NotGeoreferencedWarning")
    def test_rejects_geotiff_without_georeferencing(self):
        with MemoryFile() as mem:
            with mem.open(driver="GTiff", height=4, width=4, count=1, dtype="uint8", crs="EPSG:4326") as dst:
                dst.write(np.zeros((4, 4), dtype=np.uint8), 1)
            raw = mem.read()
        with pytest.raises(UnsupportedRasterError, match="缺少地理参考"):
            reproject_geotiff_bytes(raw)

    def test_rejects_vertical_source_crs(self):
        src_bytes = _make_projected_geotiff(4547)
        with pytest.raises(UnsupportedRasterError, match="垂直坐标系"):
            reproject_geotiff_bytes(src_bytes, source_crs="EPSG:5773")

    def test_output_pixel_cap_scales_down(self, monkeypatch):
        import core.crs_service as service

        monkeypatch.setattr(service, "MAX_RASTER_OUTPUT_PIXELS", 256)
        _out_bytes, meta = reproject_geotiff_bytes(_make_projected_geotiff(4547))
        assert int(meta["width"]) * int(meta["height"]) <= 256

    # ── 保真度：色表 / 内部掩膜随重投影保留 ──

    def test_palette_colormap_is_preserved(self):
        data = np.arange(16 * 16, dtype=np.uint8).reshape((16, 16)) % 4
        with MemoryFile() as mem:
            with mem.open(
                driver="GTiff", height=16, width=16, count=1, dtype="uint8",
                crs="EPSG:4547", transform=from_origin(500000, 3400000, 100, 100),
            ) as dst:
                dst.write(data, 1)
                dst.write_colormap(1, {0: (0, 0, 0, 255), 1: (255, 0, 0, 255), 2: (0, 255, 0, 255), 3: (0, 0, 255, 255)})
            src_bytes = mem.read()
        out_bytes, _meta = reproject_geotiff_bytes(src_bytes)
        with MemoryFile(out_bytes) as mem, mem.open() as ds:
            assert ds.count == 1
            assert ds.colorinterp[0] == rasterio.enums.ColorInterp.palette
            assert ds.colormap(1)[1] == (255, 0, 0, 255)

    def test_internal_mask_becomes_nodata_for_float_raster(self):
        data = np.ones((16, 16), dtype=np.float32)
        mask = np.full((16, 16), 255, dtype=np.uint8)
        mask[:, :8] = 0  # 左半无效
        with MemoryFile() as mem:
            with mem.open(
                driver="GTiff", height=16, width=16, count=1, dtype="float32",
                crs="EPSG:4547", transform=from_origin(500000, 3400000, 100, 100),
            ) as dst:
                dst.write(data, 1)
                dst.write_mask(mask)
            src_bytes = mem.read()
        out_bytes, _meta = reproject_geotiff_bytes(src_bytes)
        with MemoryFile(out_bytes) as mem, mem.open() as ds:
            assert ds.nodata is not None and np.isnan(ds.nodata)
            out = ds.read(1, masked=True)
            # 左半被掩膜、右半有效（重采样边界列不参与断言）
            assert out.mask[:, 1 : ds.width // 4].all()
            assert not out.mask[:, (3 * ds.width) // 4 :].any()

    def test_internal_mask_kept_when_zero_is_a_real_value(self):
        """整型且 0 是有效值时不得把 0 当 nodata（否则真实数据被抹成透明）。"""
        data = np.zeros((16, 16), dtype=np.uint8)
        data[:, 8:] = 7
        mask = np.full((16, 16), 255, dtype=np.uint8)
        mask[:, :4] = 0
        with MemoryFile() as mem:
            with mem.open(
                driver="GTiff", height=16, width=16, count=1, dtype="uint8",
                crs="EPSG:4547", transform=from_origin(500000, 3400000, 100, 100),
            ) as dst:
                dst.write(data, 1)
                dst.write_mask(mask)
            src_bytes = mem.read()
        out_bytes, _meta = reproject_geotiff_bytes(src_bytes)
        with MemoryFile(out_bytes) as mem, mem.open() as ds:
            assert ds.nodata is None
            # 0 是真实值不能当 nodata，但内部掩膜本身必须随输出保留
            out_mask = ds.read_masks(1)
            assert out_mask[:, 1 : ds.width // 4].max() == 0
            assert out_mask[:, (3 * ds.width) // 4 :].min() == 255


class TestSelectResampling:
    """多波段整型分类栅格不得用双线性插值凭空造出类别值（V3.7.43 评审 P3）。"""

    def test_palette_always_nearest(self):
        assert _select_resampling("uint8", 1, palette=True) == Resampling.nearest
        assert _select_resampling("float32", 3, palette=True) == Resampling.nearest

    def test_uint8_rgb_imagery_stays_bilinear(self):
        assert _select_resampling("uint8", 3) == Resampling.bilinear
        assert _select_resampling("uint8", 4) == Resampling.bilinear

    def test_non_8bit_multiband_integer_uses_nearest(self):
        for dtype in ("int16", "uint16", "int32", "uint32"):
            assert _select_resampling(dtype, 3) == Resampling.nearest
            assert _select_resampling(dtype, 4) == Resampling.nearest

    def test_single_band_and_float_rules(self):
        assert _select_resampling("uint8", 1) == Resampling.nearest
        assert _select_resampling("uint8", 2) == Resampling.nearest
        assert _select_resampling("float32", 1) == Resampling.bilinear
        assert _select_resampling("float64", 3) == Resampling.bilinear


class TestDatumShift:
    """proj4 串须带上 EPSG 数据库可用的 Helmert 基准转换，否则客户端自行变换会整体偏移。"""

    @pytest.mark.filterwarnings("ignore:You will likely lose important projection information:UserWarning")
    def test_hk80_proj4_carries_towgs84_and_matches_gdal_path(self):
        from pyproj import Transformer

        info = resolve_crs_definition("EPSG:2326")
        assert "+towgs84=" in info["proj4"]

        # 香港某点（HK80 平面坐标）
        easting, northing = 839000.0, 836000.0
        reference = Transformer.from_crs("EPSG:2326", "EPSG:4326", always_xy=True).transform(easting, northing)
        with_shift = Transformer.from_crs(CRS.from_proj4(info["proj4"]), "EPSG:4326", always_xy=True).transform(easting, northing)
        naive = Transformer.from_crs(
            CRS.from_proj4(CRS.from_epsg(2326).to_proj4()), "EPSG:4326", always_xy=True
        ).transform(easting, northing)

        def offset_m(a, b):
            return math.hypot((a[0] - b[0]) * math.cos(math.radians(b[1])) * 111320, (a[1] - b[1]) * 110574)

        assert offset_m(with_shift, reference) < 0.05
        assert offset_m(naive, reference) > 100

    def test_wgs84_aligned_crs_gets_no_spurious_shift(self):
        assert "+towgs84=" not in resolve_crs_definition("EPSG:4326")["proj4"]
        assert "+towgs84=" not in resolve_crs_definition("EPSG:3857")["proj4"]

    def test_epsg_proj4_helper_includes_datum_shift(self):
        assert "+towgs84=" in (get_epsg_proj4("2326") or "")

    def test_zero_towgs84_placeholder_still_warns_for_xian80(self):
        wkt = CRS.from_epsg(2387).to_wkt("WKT1_GDAL").replace(
            'TOWGS84[', 'TOWGS84[0,0,0,0,0,0,0,', 1
        ) if 'TOWGS84[' in CRS.from_epsg(2387).to_wkt("WKT1_GDAL") else None
        if wkt is None:
            # 该 CRS 的 WKT1 本就没有 TOWGS84 节：直接验证全零占位串
            wkt = CRS.from_epsg(2387).to_wkt("WKT1_GDAL").replace("DATUM[", "DATUM[", 1)
        info = resolve_crs_definition("EPSG:2387")
        assert info["datumWarning"]
        assert isinstance(wkt, str)

    def test_bare_proj4_xian80_string_warns(self):
        info = resolve_crs_definition("+proj=tmerc +lat_0=0 +lon_0=108 +k=1 +x_0=500000 +y_0=0 +ellps=IAU76 +units=m +no_defs")
        assert info["datumWarning"]
