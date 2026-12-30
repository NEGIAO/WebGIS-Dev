# -*- coding: utf-8 -*-
"""baimo_tiles_engine 与 POST /api/georef/baimo-tiles 契约回归测试。"""

from __future__ import annotations

import importlib
import io
import json
import struct
import sys
import uuid
import zipfile
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef import baimo_tiles_engine as baimo_mod  # noqa: E402
from domains.tiles.georef.baimo_tiles_engine import (  # noqa: E402
    GLB_MAGIC,
    _BIN_CHUNK,
    _JSON_CHUNK,
    _extract_height,
    _parse_hex_color,
    slice_geojson_to_3dtiles,
)


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

router_module = importlib.import_module("domains.tiles.georef.router")


def _rect_feature(lon: float, lat: float, size: float = 0.0002, height: float | None = 20.0, key: str = "height_m") -> dict:
    ring = [
        [lon, lat],
        [lon + size, lat],
        [lon + size, lat + size],
        [lon, lat + size],
        [lon, lat],
    ]
    props = {key: height} if height is not None else {}
    return {
        "type": "Feature",
        "properties": props,
        "geometry": {"type": "Polygon", "coordinates": [ring]},
    }


def _parse_glb(glb: bytes) -> tuple[dict, bytes]:
    assert len(glb) >= 28
    magic, version, total_len = struct.unpack_from("<4sII", glb, 0)
    assert magic == GLB_MAGIC
    assert version == 2
    assert total_len == len(glb)

    offset = 12
    json_len, json_type = struct.unpack_from("<II", glb, offset)
    assert json_type == _JSON_CHUNK
    assert json_len % 4 == 0
    json_bytes = glb[offset + 8: offset + 8 + json_len]
    gltf = json.loads(json_bytes.decode("utf-8"))

    offset += 8 + json_len
    bin_len, bin_type = struct.unpack_from("<II", glb, offset)
    assert bin_type == _BIN_CHUNK
    assert bin_len % 4 == 0
    bin_bytes = glb[offset + 8: offset + 8 + bin_len]
    assert offset + 8 + bin_len == len(glb)
    return gltf, bin_bytes


def _iter_leaf_nodes(node: dict):
    if "content" in node:
        yield node
    for child in node.get("children", []):
        yield from _iter_leaf_nodes(child)


def _iter_internal_nodes(node: dict):
    if "children" in node:
        yield node
        for child in node["children"]:
            yield from _iter_internal_nodes(child)


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(router_module.router)
    user = f"baimo-test-{uuid.uuid4().hex[:8]}"
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": user,
        "role": "registered",
    }
    return TestClient(app)


def test_quadtree_splits_and_preserves_all_features():
    features = []
    for row in range(4):
        for col in range(4):
            features.append(_rect_feature(114.30 + col * 0.002, 34.80 + row * 0.002, height=12.0 + row))
    fc = {"type": "FeatureCollection", "features": features}

    res = slice_geojson_to_3dtiles(fc, max_leaf_features=3, max_depth=8, dataset_name="grid16")
    assert res["feature_count"] == 16
    assert res["tile_count"] > 1

    with zipfile.ZipFile(io.BytesIO(res["zip_bytes"])) as zf:
        names = set(zf.namelist())
        assert "tileset.json" in names
        tileset = json.loads(zf.read("tileset.json").decode("utf-8"))
        assert tileset["asset"]["version"] == "1.1"
        assert "georef" not in tileset["asset"].get("extras", {})
        assert tileset["asset"]["extras"]["baimo_tiles"]["feature_count"] == 16
        assert tileset["asset"]["extras"]["baimo_tiles"]["tile_count"] == res["tile_count"]
        assert tileset["geometricError"] >= tileset["root"]["geometricError"]

        leaves = list(_iter_leaf_nodes(tileset["root"]))
        assert len(leaves) == res["tile_count"]
        for leaf in leaves:
            uri = leaf["content"]["uri"]
            assert uri in names
            assert leaf["geometricError"] == 0.0
            assert len(leaf["transform"]) == 16
            reg = leaf["boundingVolume"]["region"]
            assert len(reg) == 6 and reg[0] < reg[2] and reg[1] < reg[3]

        internals = list(_iter_internal_nodes(tileset["root"]))
        assert internals
        for node in internals:
            assert node["refine"] == "ADD"
            assert node["geometricError"] > 0.0
            for child in node["children"]:
                assert node["geometricError"] > child["geometricError"]


def test_concave_polygon_with_courtyard_hole_and_yup_orientation():
    # L 形/凹槽外环 + 内部天井孔洞
    outer = [
        [114.3000, 34.8000],
        [114.3010, 34.8000],
        [114.3010, 34.8008],
        [114.3006, 34.8008],
        [114.3006, 34.8005],
        [114.3004, 34.8005],
        [114.3004, 34.8008],
        [114.3000, 34.8008],
        [114.3000, 34.8000],
    ]
    hole = [
        [114.3002, 34.80015],
        [114.3008, 34.80015],
        [114.3008, 34.80035],
        [114.3002, 34.80035],
        [114.3002, 34.80015],
    ]
    height_m = 36.5
    fc = {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "properties": {"HEIGHT": height_m},
            "geometry": {"type": "Polygon", "coordinates": [outer, hole]},
        }],
    }
    res = slice_geojson_to_3dtiles(fc, fill_color="#369")
    assert res["feature_count"] == 1
    assert res["tile_count"] == 1

    with zipfile.ZipFile(io.BytesIO(res["zip_bytes"])) as zf:
        tileset = json.loads(zf.read("tileset.json").decode("utf-8"))
        uri = tileset["root"]["content"]["uri"]
        gltf, bin_bytes = _parse_glb(zf.read(uri))

    pos_acc = gltf["accessors"][0]
    nrm_acc = gltf["accessors"][1]
    idx_acc = gltf["accessors"][2]
    assert pos_acc["min"][1] == pytest.approx(0.0, abs=1e-3)
    assert pos_acc["max"][1] == pytest.approx(height_m, abs=1e-3)

    pos_view = gltf["bufferViews"][0]
    nrm_view = gltf["bufferViews"][1]
    idx_view = gltf["bufferViews"][2]
    pos = np.frombuffer(bin_bytes, dtype=np.float32, count=pos_acc["count"] * 3, offset=pos_view["byteOffset"]).reshape((-1, 3))
    nrm = np.frombuffer(bin_bytes, dtype=np.float32, count=nrm_acc["count"] * 3, offset=nrm_view["byteOffset"]).reshape((-1, 3))
    idx_dtype = np.uint16 if idx_acc["componentType"] == 5123 else np.uint32
    idx = np.frombuffer(bin_bytes, dtype=idx_dtype, count=idx_acc["count"], offset=idx_view["byteOffset"])

    assert np.all(np.isfinite(pos))
    assert np.all(np.isfinite(nrm))
    assert idx.size % 3 == 0 and idx.size > 0
    assert int(idx.max()) < pos_acc["count"]
    np.testing.assert_allclose(pos.min(axis=0), pos_acc["min"], atol=1e-6)
    np.testing.assert_allclose(pos.max(axis=0), pos_acc["max"], atol=1e-6)

    # 屋顶顶点法线必须朝 +Y（glTF Y-up）
    roof_mask = np.isclose(nrm[:, 1], 1.0, atol=1e-5)
    assert roof_mask.any()
    np.testing.assert_allclose(nrm[roof_mask], np.tile([0.0, 1.0, 0.0], (roof_mask.sum(), 1)), atol=1e-5)
    # 天井孔洞必须产生了水平法线墙面
    assert np.any(np.isclose(nrm[:, 1], 0.0, atol=1e-5))
    assert gltf["materials"][0]["doubleSided"] is False
    color = gltf["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"]
    assert color == pytest.approx([
        _srgb_to_linear(0x33 / 255.0),
        _srgb_to_linear(0x66 / 255.0),
        _srgb_to_linear(0x99 / 255.0),
        1.0,
    ])


def test_coincident_centroids_terminate_without_infinite_recursion():
    features = [_rect_feature(114.30, 34.80, size=0.0001, height=10.0) for _ in range(10)]
    res = slice_geojson_to_3dtiles({"type": "FeatureCollection", "features": features}, max_leaf_features=2, max_depth=8)
    assert res["feature_count"] == 10
    assert res["tile_count"] == 1


def test_invalid_inputs_raise_value_error():
    with pytest.raises(ValueError):
        slice_geojson_to_3dtiles({"type": "Feature", "geometry": None, "properties": {}})
    with pytest.raises(ValueError):
        slice_geojson_to_3dtiles({"type": "FeatureCollection", "features": []})
    with pytest.raises(ValueError):
        slice_geojson_to_3dtiles(
            {"type": "FeatureCollection", "features": [_rect_feature(114.3, 34.8, height=None)]}
        )
    with pytest.raises(ValueError):
        slice_geojson_to_3dtiles(
            {"type": "FeatureCollection", "features": [_rect_feature(114.3, 34.8, height=15.0)]},
            fill_color="not-a-hex",
        )


def test_baimo_tiles_endpoint_contract():
    fc = {
        "type": "FeatureCollection",
        "features": [
            _rect_feature(114.30, 34.80, height=None),
            _rect_feature(114.301, 34.801, height=25.0, key="h"),
        ],
    }
    payload = json.dumps(fc).encode("utf-8")
    with _make_client() as client:
        ok = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("campus.geojson", payload, "application/geo+json")},
            data={"max_leaf_features": "100", "default_height_m": "12", "fill_color": "#557799"},
        )
        assert ok.status_code == 200, ok.text
        assert ok.headers["content-type"].startswith("application/zip")
        assert ok.headers["x-baimo-feature-count"] == "2"
        assert int(ok.headers["x-baimo-tile-count"]) >= 1
        assert "campus_baimo_3dtiles.zip" in ok.headers["content-disposition"]
        with zipfile.ZipFile(io.BytesIO(ok.content)) as zf:
            assert "tileset.json" in zf.namelist()

        bad_json = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("bad.geojson", b"{not-json", "application/json")},
        )
        assert bad_json.status_code == 400

        bad_type = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("single.geojson", json.dumps({"type": "Feature"}).encode("utf-8"), "application/json")},
        )
        assert bad_type.status_code == 400

        bad_leaf = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("campus.geojson", payload, "application/json")},
            data={"max_leaf_features": "10"},
        )
        assert bad_leaf.status_code == 400


def test_baimo_tiles_endpoint_bom_and_deep_nesting():
    fc = {"type": "FeatureCollection", "features": [_rect_feature(114.30, 34.80, height=15.0)]}
    bom_payload = b"\xef\xbb\xbf" + json.dumps(fc).encode("utf-8")
    deep_payload = b"[" * 2000 + b"]" * 2000
    with _make_client() as client:
        ok = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("bom.geojson", bom_payload, "application/geo+json")},
        )
        assert ok.status_code == 200, ok.text
        assert ok.headers["x-baimo-feature-count"] == "1"

        deep = client.post(
            "/api/georef/baimo-tiles",
            files={"file": ("deep.geojson", deep_payload, "application/json")},
        )
        assert deep.status_code == 400


def test_max_total_vertices_guard(monkeypatch):
    monkeypatch.setattr(baimo_mod, "MAX_TOTAL_VERTICES", 10)
    fc = {
        "type": "FeatureCollection",
        "features": [_rect_feature(114.30 + i * 0.001, 34.80, height=10.0) for i in range(3)],
    }
    with pytest.raises(ValueError, match="顶点总数"):
        slice_geojson_to_3dtiles(fc)


def test_wide_tile_curvature_base_u_no_floating():
    # 相距约 1.0° 经度（半宽约 45 km），地球曲率下沉约 -160 m
    fc = {
        "type": "FeatureCollection",
        "features": [
            _rect_feature(113.80, 34.80, size=0.0005, height=20.0),
            _rect_feature(114.80, 34.80, size=0.0005, height=20.0),
        ],
    }
    res = slice_geojson_to_3dtiles(fc, max_leaf_features=10)
    assert res["tile_count"] == 1
    with zipfile.ZipFile(io.BytesIO(res["zip_bytes"])) as zf:
        tileset = json.loads(zf.read("tileset.json").decode("utf-8"))
        gltf, _ = _parse_glb(zf.read(tileset["root"]["content"]["uri"]))
    pos_acc = gltf["accessors"][0]
    # 局部 GLB Y-up 底部应随地球曲率下沉（远低于 0），避免在宽瓦片边缘悬浮约 167 m
    assert pos_acc["min"][1] < -100.0
    # 椭球高 region 仍应贴合地面 ~0..20 m（无百米级漂浮）
    region = tileset["root"]["boundingVolume"]["region"]
    assert region[4] == pytest.approx(0.0, abs=1.0)
    assert region[5] == pytest.approx(20.0, abs=1.0)


def test_srgb_to_linear_color_and_static_error():
    assert _parse_hex_color("#0A0A0A") == pytest.approx(
        [(10 / 255.0) / 12.92] * 3 + [1.0], abs=1e-7
    )
    assert _parse_hex_color("#808080") == pytest.approx(
        [_srgb_to_linear(128 / 255.0)] * 3 + [1.0], abs=1e-7
    )
    sentinel = "BAD_SECRET_COLOR"
    with pytest.raises(ValueError) as exc_info:
        _parse_hex_color(sentinel)
    assert sentinel not in str(exc_info.value)
    assert str(exc_info.value) == "无效的 hex 颜色值（需要 #RGB 或 #RRGGBB）"


def test_zip_compression_methods():
    fc = {
        "type": "FeatureCollection",
        "features": [_rect_feature(114.30 + i * 0.002, 34.80, height=15.0) for i in range(6)],
    }
    res = slice_geojson_to_3dtiles(fc, max_leaf_features=2)
    with zipfile.ZipFile(io.BytesIO(res["zip_bytes"])) as zf:
        infos = {info.filename: info for info in zf.infolist()}
        assert infos["tileset.json"].compress_type == zipfile.ZIP_DEFLATED
        glb_infos = [info for name, info in infos.items() if name.startswith("tiles/") and name.endswith(".glb")]
        assert len(glb_infos) == res["tile_count"]
        assert all(info.compress_type == zipfile.ZIP_STORED for info in glb_infos)


def test_extract_height_case_variant_not_shadowed():
    assert _extract_height({"HEIGHT": None, "height": 22.5}, 0.0) == pytest.approx(22.5)
    assert _extract_height({"HEIGHT": "bad", "Height": 18.0}, 0.0) == pytest.approx(18.0)


def test_antimeridian_unwrapping_and_region_bounds():
    fc = {
        "type": "FeatureCollection",
        "features": [
            _rect_feature(179.95, 10.0, size=0.01, height=12.0),
            _rect_feature(-179.95, 10.0, size=0.01, height=18.0),
        ],
    }
    res = slice_geojson_to_3dtiles(fc, max_leaf_features=1)
    assert res["feature_count"] == 2
    assert res["tile_count"] == 2
    import math
    assert -math.pi <= res["region"][0] <= math.pi
    assert -math.pi <= res["region"][2] <= math.pi

    wide_fc = {
        "type": "FeatureCollection",
        "features": [
            _rect_feature(0.0, 10.0, height=10.0),
            _rect_feature(120.0, 10.0, height=10.0),
            _rect_feature(-120.0, 10.0, height=10.0),
        ],
    }
    with pytest.raises(ValueError, match="180"):
        slice_geojson_to_3dtiles(wide_fc)
