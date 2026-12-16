"""局部坐标 GeoJSON → RFC 7946 回注单测（V3.7.38）。"""

import asyncio
import json
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pyproj import Transformer

from domains.tiles.georef.metadata import GeorefMetadata
from domains.tiles.georef.router import _require_metadata_upload
from domains.tiles.georef.vector_engine import _roundtrip_tolerance, restore_vector_geojson


META = GeorefMetadata(
    version=1,
    crs="EPSG:3857",
    crs_wkt="",
    x0=-9215263.8773,
    y0=3238443.8633,
    width_m=256.0,
    height_m=192.0,
    out_w=1024,
    out_h=768,
    bbox_4326=[0.0, 0.0, 0.0, 0.0],
    basemap_name="test",
    exported_at="2026-12-15T20:00:00+08:00",
)


def _polygon(coords):
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [coords]},
         "properties": {"height": 12.5, "name": "A"}},
    ]}


class GeorefVectorRestoreTest(unittest.TestCase):
    def test_pixel_mode_corners_and_properties(self):
        ring = [[0, 0], [1024, 0], [1024, 768], [0, 768], [0, 0]]
        raw, stats = restore_vector_geojson(json.dumps(_polygon(ring)).encode(), META, "pixel")
        feature = json.loads(raw)["features"][0]
        coords = feature["geometry"]["coordinates"][0]
        self.assertEqual(stats["feature_count"], 1)
        self.assertEqual(feature["properties"], {"height": 12.5, "name": "A"})

        inverse = Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)
        # orient() 会按 RFC 7946 重排外环顺序，因此按集合比较四角而不是下标
        projected = set()
        for u, v in ((0, 0), (1024, 0), (1024, 768), (0, 768)):
            x = META.x0 + (u / 1024.0) * META.width_m
            y = META.y0 - (v / 768.0) * META.height_m
            projected.add((round(x, 6), round(y, 6)))
        actual = set()
        for lon, lat in coords[:-1]:
            x, y = inverse.transform(lon, lat)
            actual.add((round(x, 6), round(y, 6)))
        self.assertEqual(actual, projected)

    def test_normalized_modes_and_z_preserved(self):
        ring3d = [[0, 0, 7], [1, 0, 7], [1, 1, 8], [0, 1, 8], [0, 0, 7]]
        raw, stats = restore_vector_geojson(
            json.dumps(_polygon(ring3d)).encode(), META, "normalized_1"
        )
        feature = json.loads(raw)["features"][0]
        self.assertEqual(feature["geometry"]["coordinates"][0][2][2], 8)
        self.assertEqual(stats["out_of_bounds_count"], 0)

        ring1000 = [[c[0] * 1000, c[1] * 1000, c[2]] for c in ring3d]
        raw2, stats2 = restore_vector_geojson(
            json.dumps(_polygon(ring1000)).encode(), META, "normalized_1000"
        )
        self.assertEqual(json.loads(raw2)["features"][0]["geometry"]["coordinates"][0][:2],
                         json.loads(raw)["features"][0]["geometry"]["coordinates"][0][:2])
        self.assertEqual(stats2["feature_count"], 1)

    def test_self_intersection_repaired_and_out_of_bounds_counted(self):
        bowtie = [[0, 0], [1024, 768], [0, 768], [1024, 0], [0, 0]]
        _, stats = restore_vector_geojson(
            json.dumps(_polygon(bowtie)).encode(), META, "pixel"
        )
        self.assertGreaterEqual(stats["repaired_count"], 1)

        outside = [[-10, 0], [1024 + 10, 0], [1024, 768], [0, 768], [-10, 0]]
        _, stats2 = restore_vector_geojson(
            json.dumps(_polygon(outside)).encode(), META, "pixel"
        )
        self.assertGreaterEqual(stats2["out_of_bounds_count"], 1)

    def test_roundtrip_tolerance_scales_with_large_coordinates(self):
        # 小坐标仍用 1e-6 绝对下限；Web Mercator 量级允许按 1e-12 相对放大，
        # 否则 pyproj 浮点往返会把合法数据误判成 500（V3.7.38 审查修复）。
        self.assertEqual(_roundtrip_tolerance(100.0, 200.0), 1e-6)
        self.assertAlmostEqual(_roundtrip_tolerance(9_215_263.0, 3_238_443.0), 9.215263e-6)

    def test_invalid_space_and_missing_sidecar(self):
        with self.assertRaises(ValueError):
            restore_vector_geojson(
                json.dumps(_polygon([[0, 0], [1, 0], [1, 1], [0, 0]])).encode(),
                META, "normalized_2",
            )
        with self.assertRaises(ValueError):
            asyncio.run(_require_metadata_upload(None))

    def test_non_finite_coordinates_rejected(self):
        # NaN / Infinity 不是合法 JSON 常量；超大数值投影溢出也必须拒绝，不能输出非法 GeoJSON
        nan_payload = json.dumps(_polygon([[0, 0], [1, 0], [1, 1], [0, 0]])).replace("[1, 1]", "[NaN, 1]")
        with self.assertRaises(ValueError):
            restore_vector_geojson(nan_payload.encode(), META, "normalized_1")
        huge_payload = json.dumps(_polygon([[0, 0], [1e308, 0], [1, 1], [0, 0]]))
        with self.assertRaises(ValueError):
            restore_vector_geojson(huge_payload.encode(), META, "normalized_1")

    def test_non_object_properties_rejected_and_null_properties_normalized(self):
        # properties 必须是 JSON 对象或 null；列表等非法形态不得原样写进输出 GeoJSON
        bad = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [0, 0]},
            "properties": [1, 2],
        }
        with self.assertRaises(ValueError):
            restore_vector_geojson(json.dumps(bad).encode(), META, "normalized_1")
        null_props = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [0, 0]},
            "properties": None,
        }
        raw, stats = restore_vector_geojson(json.dumps(null_props).encode(), META, "normalized_1")
        self.assertEqual(stats["feature_count"], 1)
        self.assertEqual(json.loads(raw)["features"][0]["properties"], {})


if __name__ == "__main__":
    unittest.main()
