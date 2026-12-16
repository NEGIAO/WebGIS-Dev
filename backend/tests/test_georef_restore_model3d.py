"""局部 GLB → 3D Tiles 1.1 zip 回注单测（V3.7.38）。"""

import io
import json
import math
import struct
import sys
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pyproj import Transformer

from domains.tiles.georef.metadata import GeorefMetadata
from domains.tiles.georef.model3d_engine import restore_model3d_tileset

import numpy as np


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


def make_glb(min_xyz=(-1.0, 0.0, -1.0), max_xyz=(1.0, 2.0, 1.0)):
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "accessors": [{"min": list(min_xyz), "max": list(max_xyz)}],
    }
    body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    body += b" " * ((4 - len(body) % 4) % 4)
    header = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
    return header + struct.pack("<II", len(body), 0x4E4F534A) + body


class GeorefModel3DRestoreTest(unittest.TestCase):
    def test_metric_enu_scale_one_and_tileset_structure(self):
        glb = make_glb()
        result = restore_model3d_tileset(glb, META, "metric_enu")
        self.assertEqual(result["scale"], 1.0)

        archive = zipfile.ZipFile(io.BytesIO(result["zip_bytes"]))
        self.assertEqual(sorted(archive.namelist()), ["model.glb", "tileset.json"])
        self.assertEqual(archive.read("model.glb"), glb)
        tileset = json.loads(archive.read("tileset.json"))
        self.assertEqual(tileset["asset"]["version"], "1.1")
        self.assertEqual(tileset["root"]["content"]["uri"], "model.glb")
        self.assertEqual(tileset["root"]["refine"], "ADD")
        self.assertEqual(tileset["root"]["geometricError"], 0)
        self.assertEqual(len(tileset["root"]["transform"]), 16)
        region = tileset["root"]["boundingVolume"]["region"]
        self.assertEqual(len(region), 6)
        self.assertLess(region[0], region[2])
        self.assertLess(region[1], region[3])

        # 中心经纬度由投影中心计算，不采信 bbox_4326
        center = tileset["asset"]["extras"]["georef"]
        transformer = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True)
        lon, lat = transformer.transform(META.x0 + 0.5 * META.width_m, META.y0 - 0.5 * META.height_m)
        self.assertAlmostEqual(center["center_lon"], lon, delta=1e-9)
        self.assertAlmostEqual(center["center_lat"], lat, delta=1e-9)

    def test_canvas_fit_scale_matches_cos_latitude(self):
        result = restore_model3d_tileset(make_glb(), META, "canvas_fit")
        lat = Transformer.from_crs("EPSG:3857", "EPSG:4326", always_xy=True).transform(
            META.x0 + 0.5 * META.width_m, META.y0 - 0.5 * META.height_m
        )[1]
        true_width = META.width_m * math.cos(math.radians(lat))
        true_height = META.height_m * math.cos(math.radians(lat))
        self.assertAlmostEqual(result["true_width_m"], true_width, delta=1e-6)
        self.assertAlmostEqual(result["true_height_m"], true_height, delta=1e-6)
        expected = min(true_width / 2.0, true_height / 2.0)
        self.assertAlmostEqual(result["scale"], expected, delta=1e-6)

    def test_heading_and_rotation_orthogonality(self):
        result = restore_model3d_tileset(make_glb(), META, "metric_enu", heading_deg=30.0)
        tileset = json.loads(zipfile.ZipFile(io.BytesIO(result["zip_bytes"])).read("tileset.json"))
        transform = tileset["root"]["transform"]
        self.assertTrue(all(math.isfinite(v) for v in transform))
        # 列主序：旋转占前 9 个元素，平移在 12–14；旋转必须保持正交（heading 只是绕 Z 旋转）
        rotation = [
            [transform[0], transform[4], transform[8]],
            [transform[1], transform[5], transform[9]],
            [transform[2], transform[6], transform[10]],
        ]
        for i in range(3):
            for j in range(3):
                dot = sum(rotation[k][i] * rotation[k][j] for k in range(3))
                self.assertAlmostEqual(dot, 1.0 if i == j else 0.0, delta=1e-8)

    def test_region_covers_transformed_model_corners(self):
        """region 必须包住 heading 旋转后的真实占用范围，而不是未旋转的幅面四至。"""
        glb = make_glb(min_xyz=(-2.0, 0.0, -0.5), max_xyz=(2.0, 2.0, 1.5))
        rotated = restore_model3d_tileset(glb, META, "metric_enu", altitude_m=10.0, heading_deg=45.0)
        tileset = json.loads(zipfile.ZipFile(io.BytesIO(rotated["zip_bytes"])).read("tileset.json"))
        region = tileset["root"]["boundingVolume"]["region"]
        matrix = np.asarray(tileset["root"]["transform"], dtype=np.float64).reshape((4, 4), order="F")
        ecef_to_geo = Transformer.from_crs("EPSG:4978", "EPSG:4979", always_xy=True)
        # glTF AABB: E∈[-2,2]、U∈[0,2]、N=-z∈[-1.5,0.5]
        for east in (-2.0, 2.0):
            for north in (-1.5, 0.5):
                for up in (0.0, 2.0):
                    ecef = matrix @ np.array([east, north, up, 1.0], dtype=np.float64)
                    lon, lat, height = ecef_to_geo.transform(ecef[0], ecef[1], ecef[2])
                    self.assertGreaterEqual(math.radians(lon), region[0] - 1e-12)
                    self.assertLessEqual(math.radians(lon), region[2] + 1e-12)
                    self.assertGreaterEqual(math.radians(lat), region[1] - 1e-12)
                    self.assertLessEqual(math.radians(lat), region[3] + 1e-12)
                    self.assertGreaterEqual(height, region[4] - 1e-6)
                    self.assertLessEqual(height, region[5] + 1e-6)

        flat = restore_model3d_tileset(glb, META, "metric_enu", altitude_m=10.0)
        flat_region = json.loads(
            zipfile.ZipFile(io.BytesIO(flat["zip_bytes"])).read("tileset.json")
        )["root"]["boundingVolume"]["region"]
        self.assertGreater(region[2] - region[0], flat_region[2] - flat_region[0])

    def test_cyclic_node_graph_does_not_recurse_forever(self):
        gltf = {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0, "children": [1]}, {"children": [0]}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "accessors": [{"min": [-1.0, 0.0, -1.0], "max": [1.0, 2.0, 1.0]}],
        }
        body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        body += b" " * ((4 - len(body) % 4) % 4)
        glb = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body)) + struct.pack("<II", len(body), 0x4E4F534A) + body
        result = restore_model3d_tileset(glb, META, "metric_enu")
        self.assertEqual(result["scale"], 1.0)

    def test_unsupported_deforming_extensions_rejected_instead_of_undersized_region(self):
        """静态 accessor 包围盒覆盖不了蒙皮/morph/实例，必须明确拒绝而非静默生成错误 region。"""

        def build(extra_gltf: dict) -> bytes:
            gltf = {
                "asset": {"version": "2.0"},
                "scene": 0,
                "scenes": [{"nodes": [0]}],
                "nodes": [{"mesh": 0}],
                "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
                "accessors": [{"min": [-1.0, 0.0, -1.0], "max": [1.0, 2.0, 1.0]}],
            }
            gltf.update(extra_gltf)
            body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
            body += b" " * ((4 - len(body) % 4) % 4)
            return (
                struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
                + struct.pack("<II", len(body), 0x4E4F534A)
                + body
            )

        cases = [
            {"meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "targets": [{"POSITION": 1}]}]}]},
            {"nodes": [{"mesh": 0, "skin": 0}]},
            {"extensionsUsed": ["EXT_mesh_gpu_instancing"]},
        ]
        for extra in cases:
            with self.subTest(extra=extra):
                with self.assertRaises(ValueError):
                    restore_model3d_tileset(build(extra), META)

    def test_invalid_glb_rejected(self):
        with self.assertRaises(ValueError):
            restore_model3d_tileset(b"not-a-glb", META)
        bad = bytearray(make_glb())
        bad[0:4] = b"xxxx"
        with self.assertRaises(ValueError):
            restore_model3d_tileset(bytes(bad), META)

    def test_negative_position_accessor_index_rejected(self):
        """Python 负索引会回绕到最后一个 accessor；畸形 GLB 的 POSITION=-1 不得被静默接受。"""
        gltf = {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": -1}}]}],
            "accessors": [{"min": [-1.0, 0.0, -1.0], "max": [1.0, 2.0, 1.0]}],
        }
        body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        body += b" " * ((4 - len(body) % 4) % 4)
        glb = (
            struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
            + struct.pack("<II", len(body), 0x4E4F534A)
            + body
        )
        with self.assertRaises(ValueError):
            restore_model3d_tileset(glb, META, "metric_enu")

    def test_malformed_glb_shapes_raise_value_error_not_attribute_error(self):
        """畸形容器/字段必须抛 ValueError（路由映射 400），不得让 AttributeError/TypeError 变成 500。"""
        base = {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "accessors": [{"min": [-1.0, 0.0, -1.0], "max": [1.0, 2.0, 1.0]}],
        }

        def build(gltf: dict) -> bytes:
            body = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
            body += b" " * ((4 - len(body) % 4) % 4)
            return (
                struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(body))
                + struct.pack("<II", len(body), 0x4E4F534A)
                + body
            )

        def mutated(**changes) -> dict:
            gltf = json.loads(json.dumps(base))
            gltf.update(changes)
            return gltf

        cases = {
            "mesh_not_object": mutated(meshes=["bad"]),
            "scene_not_object": mutated(scenes=["bad"]),
            "node_not_object": mutated(nodes=["bad"]),
            "primitive_not_object": mutated(meshes=[{"primitives": ["bad"]}]),
            "nodes_not_array": mutated(nodes={"0": {}}),
            "meshes_not_array": mutated(meshes={"0": {"primitives": []}}),
            "attributes_not_object": mutated(meshes=[{"primitives": [{"attributes": ["POSITION"]}]}]),
            "scene_nodes_not_array": mutated(scenes=[{"nodes": 5}]),
            "matrix_bad_length": mutated(nodes=[{"matrix": [1, 2, 3], "mesh": 0}]),
            "translation_not_array": mutated(nodes=[{"translation": {"a": 1}, "mesh": 0}]),
            "rotation_bad_length": mutated(nodes=[{"rotation": "abcd", "mesh": 0}]),
        }
        for name, gltf in cases.items():
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    restore_model3d_tileset(build(gltf), META, "metric_enu")

    def test_invalid_sidecar_crs_rejected_as_value_error(self):
        """无效 CRS 属输入错误（400），不得以 pyproj CRSError 落成 500。"""
        bad_meta = META.model_copy(update={"crs": "EPSG:999999"})
        with self.assertRaises(ValueError):
            restore_model3d_tileset(make_glb(), bad_meta, "metric_enu")


if __name__ == "__main__":
    unittest.main()
