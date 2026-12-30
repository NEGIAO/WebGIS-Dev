# -*- coding: utf-8 -*-
"""GeoJSON 建筑白模 -> 3D Tiles 1.1 四叉树切片与 GLB 批量网格引擎。

坐标约定（与 model3d_engine 保持一致）：
  WGS84 (lon, lat, 0) -> ECEF -> 瓦片局部 ENU(E, N, U, 米) -> glTF Y-up(E, U, -N)。
  该变换行列式为 +1，严格保持 CCW 绕序与外向法线；leaf.transform 为标准 ENU->ECEF 矩阵。
"""

from __future__ import annotations

import io
import json
import math
import re
import struct
import threading
import zipfile
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import shapely
from pyproj import Transformer
from shapely.errors import GEOSException
from shapely.geometry import Polygon

MAX_BAIMO_FEATURES = 200_000
MAX_TOTAL_VERTICES = 2_000_000
DEFAULT_MAX_LEAF_FEATURES = 500
DEFAULT_MAX_DEPTH = 8
MAX_EXTRUDE_METERS = 1500.0
DEFAULT_HEIGHT_KEYS = ("height_m", "height", "h", "elevation", "altitude")
GLB_MAGIC = b"glTF"
_JSON_CHUNK = 0x4E4F534A
_BIN_CHUNK = 0x004E4942
_EARTH_RADIUS_M = 6_378_137.0
_HEX_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
_Pt2 = Tuple[float, float]
_Pt3 = Tuple[float, float, float]
_TRANSFORMER_TLS = threading.local()


@dataclass(frozen=True)
class _BuildingPart:
    feature_idx: int
    outer: Tuple[_Pt2, ...]
    holes: Tuple[Tuple[_Pt2, ...], ...]
    height_m: float
    centroid_lon: float
    centroid_lat: float


class _MeshBuffer:
    __slots__ = ("positions", "normals", "indices")

    def __init__(self) -> None:
        self.positions: List[Tuple[float, float, float]] = []
        self.normals: List[Tuple[float, float, float]] = []
        self.indices: List[int] = []


def _is_real(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _thread_transformer(src_crs: str, dst_crs: str) -> Transformer:
    cache = getattr(_TRANSFORMER_TLS, "cache", None)
    if cache is None:
        cache = {}
        _TRANSFORMER_TLS.cache = cache
    key = (src_crs, dst_crs)
    transformer = cache.get(key)
    if transformer is None:
        transformer = Transformer.from_crs(src_crs, dst_crs, always_xy=True)
        cache[key] = transformer
    return transformer


def _wrap_lon_deg(lon: float) -> float:
    if -180.0 <= lon <= 180.0:
        return lon
    return ((lon + 180.0) % 360.0) - 180.0


def _unwrap_lon_deg(lon: float, ref_lon: float) -> float:
    return ref_lon + (((lon - ref_lon + 180.0) % 360.0) - 180.0)


def _wrap_rad_pi(angle: float) -> float:
    if -math.pi <= angle <= math.pi:
        return angle
    return ((angle + math.pi) % (2.0 * math.pi)) - math.pi


def _wrap_region_rad(region: Sequence[float]) -> List[float]:
    return [_wrap_rad_pi(region[0]), region[1], _wrap_rad_pi(region[2]), region[3], region[4], region[5]]


def _srgb_to_linear(channel: float) -> float:
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def _parse_hex_color(fill_color: str) -> List[float]:
    """将 #RGB 或 #RRGGBB 解析为 glTF 2.0 线性空间 [r, g, b, 1.0]。"""
    if not isinstance(fill_color, str) or not _HEX_COLOR_RE.match(raw := fill_color.strip()):
        raise ValueError("无效的 hex 颜色值（需要 #RGB 或 #RRGGBB）")
    body = raw[1:]
    if len(body) == 3:
        body = "".join(ch * 2 for ch in body)
    return [
        _srgb_to_linear(int(body[0:2], 16) / 255.0),
        _srgb_to_linear(int(body[2:4], 16) / 255.0),
        _srgb_to_linear(int(body[4:6], 16) / 255.0),
        1.0,
    ]


def _parse_valid_height(val: Any) -> Optional[float]:
    if isinstance(val, bool) or val is None:
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) and 0.0 < num <= MAX_EXTRUDE_METERS else None


def _extract_height(properties: Any, default_height_m: float) -> Optional[float]:
    """按 DEFAULT_HEIGHT_KEYS 大小写不敏感优先级提取有效高度（0 < h <= MAX_EXTRUDE_METERS）。"""
    if isinstance(properties, dict):
        lower_map: Dict[str, List[Any]] = {}
        for k, v in properties.items():
            lk = str(k).lower()
            if lk in DEFAULT_HEIGHT_KEYS:
                lower_map.setdefault(lk, []).append(v)
        for key in DEFAULT_HEIGHT_KEYS:
            for val in lower_map.get(key, ()):
                if (num := _parse_valid_height(val)) is not None:
                    return num
    return default_height_m if default_height_m > 0.0 else None


def _clean_ring(
    raw_ring: Any, ref_lon_holder: Optional[List[Optional[float]]] = None, max_points: Optional[int] = None
) -> Optional[Tuple[_Pt2, ...]]:
    """校验线环经纬度、相对参考经度解卷绕并去除首尾重复闭合点；少于 3 点返回 None。"""
    if not isinstance(raw_ring, list) or len(raw_ring) < 3:
        return None
    pts: List[_Pt2] = []
    for coord in raw_ring:
        if not isinstance(coord, (list, tuple)) or len(coord) < 2:
            return None
        if not (_is_real(coord[0]) and _is_real(coord[1])):
            return None
        lon, lat = float(coord[0]), float(coord[1])
        if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
            return None
        if ref_lon_holder is not None:
            if ref_lon_holder[0] is None:
                ref_lon_holder[0] = lon
            lon = _unwrap_lon_deg(lon, ref_lon_holder[0])
        pts.append((lon, lat))
        if max_points is not None and len(pts) > max_points:
            raise ValueError(f"建筑顶点总数超过上限 {MAX_TOTAL_VERTICES}")
    while len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    return tuple(pts) if len(pts) >= 3 else None


def _extract_polygon_part(
    raw_rings: Any, feature_idx: int, height_m: float,
    ref_lon_holder: List[Optional[float]], vertex_counter: List[int],
) -> Optional[_BuildingPart]:
    if not isinstance(raw_rings, list) or not raw_rings:
        return None
    remaining = MAX_TOTAL_VERTICES - vertex_counter[0]
    outer = _clean_ring(raw_rings[0], ref_lon_holder, max_points=remaining)
    if outer is None:
        return None
    vertex_counter[0] += len(outer)
    holes: List[Tuple[_Pt2, ...]] = []
    for r in raw_rings[1:]:
        remaining = MAX_TOTAL_VERTICES - vertex_counter[0]
        if (hr := _clean_ring(r, ref_lon_holder, max_points=remaining)) is not None:
            vertex_counter[0] += len(hr)
            holes.append(hr)
    cx = sum(p[0] for p in outer) / len(outer)
    cy = sum(p[1] for p in outer) / len(outer)
    return _BuildingPart(feature_idx, outer, tuple(holes), height_m, cx, cy)


def _extract_buildings(features: List[Any], default_height_m: float) -> List[_BuildingPart]:
    parts: List[_BuildingPart] = []
    ref_lon_holder: List[Optional[float]] = [None]
    vertex_counter = [0]
    for idx, feat in enumerate(features):
        if not isinstance(feat, dict) or not isinstance(geom := feat.get("geometry"), dict):
            continue
        gtype = geom.get("type")
        if gtype not in ("Polygon", "MultiPolygon"):
            continue
        height_m = _extract_height(feat.get("properties"), default_height_m)
        if height_m is None:
            continue
        coords = geom.get("coordinates")
        candidates = [coords] if gtype == "Polygon" else (coords if isinstance(coords, list) else [])
        for poly_coords in candidates:
            part = _extract_polygon_part(poly_coords, idx, height_m, ref_lon_holder, vertex_counter)
            if part is not None:
                parts.append(part)
    if parts:
        all_lons = [p[0] for part in parts for p in part.outer]
        if max(all_lons) - min(all_lons) > 180.0:
            raise ValueError("要素经度跨度超过 180°，无法构建局部 3D Tiles 瓦片")
    return parts


def _orient_ring(coords: Sequence[_Pt2], *, ccw: bool) -> List[_Pt2]:
    pts = list(coords)
    while len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return []
    n = len(pts)
    area = 0.5 * sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    if abs(area) < 1e-10:
        return []
    if (ccw and area < 0.0) or (not ccw and area > 0.0):
        pts.reverse()
    return pts


def _enu_to_ecef_matrix(lon_deg: float, lat_deg: float, altitude_m: float) -> np.ndarray:
    lon_w = _wrap_lon_deg(lon_deg)
    lon, lat = math.radians(lon_w), math.radians(lat_deg)
    ox, oy, oz = _thread_transformer("EPSG:4979", "EPSG:4978").transform(lon_w, lat_deg, altitude_m)
    east = np.array([-math.sin(lon), math.cos(lon), 0.0])
    north = np.array([-math.sin(lat) * math.cos(lon), -math.sin(lat) * math.sin(lon), math.cos(lat)])
    up = np.array([math.cos(lat) * math.cos(lon), math.cos(lat) * math.sin(lon), math.sin(lat)])
    mat = np.eye(4, dtype=np.float64)
    mat[:3, 0], mat[:3, 1], mat[:3, 2] = east, north, up
    mat[:3, 3] = [ox, oy, oz]
    if not np.all(np.isfinite(mat)):
        raise RuntimeError("ENU->ECEF 矩阵含非有限值")
    return mat


def _region_from_local_bounds(
    enu_min: np.ndarray, enu_max: np.ndarray, root_transform: np.ndarray, ref_lon_deg: float,
) -> List[float]:
    ecef_to_geo = _thread_transformer("EPSG:4978", "EPSG:4979")
    lons: List[float] = []
    lats: List[float] = []
    heights: List[float] = []
    for ex in (float(enu_min[0]), float(enu_max[0])):
        for ny in (float(enu_min[1]), float(enu_max[1])):
            for uz in (float(enu_min[2]), float(enu_max[2])):
                pt = root_transform @ np.array([ex, ny, uz, 1.0], dtype=np.float64)
                lon, lat, h = ecef_to_geo.transform(pt[0], pt[1], pt[2])
                if not all(math.isfinite(float(v)) for v in (lon, lat, h)):
                    raise ValueError("模型包围区域换算为 WGS84 时出现非有限值")
                lons.append(_unwrap_lon_deg(float(lon), ref_lon_deg))
                lats.append(float(lat))
                heights.append(float(h))
    west, east = min(lons), max(lons)
    south, north = min(lats), max(lats)
    eps = 1e-7
    if west == east:
        west -= eps
        east += eps
    if south == north:
        south -= eps
        north += eps
    if not (west < east and south < north):
        raise ValueError("模型包围区域退化，无法生成合法 region")
    if east - west > 180.0:
        raise ValueError("瓦片经度跨度超过 180°，无法生成合法 region")
    return [math.radians(west), math.radians(south), math.radians(east), math.radians(north), min(heights), max(heights)]


def _project_points_to_enu(
    lonlat_pts: Sequence[_Pt2], origin_ecef: np.ndarray, rot_enu_to_ecef: np.ndarray
) -> List[_Pt3]:
    if not lonlat_pts:
        return []
    lons = np.asarray([_wrap_lon_deg(p[0]) for p in lonlat_pts], dtype=np.float64)
    lats = np.asarray([p[1] for p in lonlat_pts], dtype=np.float64)
    xs, ys, zs = _thread_transformer("EPSG:4979", "EPSG:4978").transform(lons, lats, np.zeros(len(lons)))
    enu = (np.column_stack((xs, ys, zs)) - origin_ecef) @ rot_enu_to_ecef
    return [(float(p[0]), float(p[1]), float(p[2])) for p in enu]


def _append_wall_ring(mesh: _MeshBuffer, ring: Sequence[_Pt2], base_u: float, height_m: float) -> None:
    top_u = base_u + height_m
    n = len(ring)
    for i in range(n):
        (ax, ay), (bx, by) = ring[i], ring[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        length = math.hypot(dx, dy)
        if length <= 1e-6:
            continue
        # 外环 CCW / 内环 CW：d x (0,0,1) = (dy, -dx, 0) 严格指向实体外侧
        nx, ny = dy / length, -dx / length
        base = len(mesh.positions)
        mesh.positions.extend([(ax, ay, base_u), (bx, by, base_u), (bx, by, top_u), (ax, ay, top_u)])
        mesh.normals.extend([(nx, ny, 0.0)] * 4)
        mesh.indices.extend([base, base + 1, base + 2, base, base + 2, base + 3])


def _iter_polygons(geom: Any) -> List[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    out: List[Polygon] = []
    for sub in getattr(geom, "geoms", ()):
        out.extend(_iter_polygons(sub))
    return out


def _append_building_mesh(
    mesh: _MeshBuffer, outer_enu: Sequence[_Pt3], holes_enu: Sequence[Sequence[_Pt3]], height_m: float
) -> bool:
    """用 Shapely CDT 对带孔凹多边形三角化屋顶，并从局部 base_u 挤出硬边立面墙。"""
    if len(outer_enu) < 3:
        return False
    base_u = min(p[2] for p in outer_enu)
    top_u = base_u + height_m
    outer_2d = [(p[0], p[1]) for p in outer_enu]
    holes_2d = [[(p[0], p[1]) for p in h] for h in holes_enu if len(h) >= 3]
    try:
        poly = Polygon(outer_2d, holes_2d)
        if not poly.is_valid:
            poly = poly.buffer(0)
    except GEOSException:
        return False
    emitted_any = False
    for part in _iter_polygons(poly):
        ext = _orient_ring([(float(x), float(y)) for x, y in part.exterior.coords], ccw=True)
        if len(ext) < 3:
            continue
        holes = [hr for intr in part.interiors if len(hr := _orient_ring([(float(x), float(y)) for x, y in intr.coords], ccw=False)) >= 3]
        try:
            clean_part = Polygon(ext, holes)
            if clean_part.is_empty or clean_part.area <= 1e-8:
                continue
            shapely.prepare(clean_part)
            cdt = shapely.constrained_delaunay_triangles(clean_part)
        except GEOSException:
            continue
        part_tris = 0
        for tri in _iter_polygons(cdt):
            coords = list(tri.exterior.coords)
            if len(coords) < 4 or not clean_part.covers(tri.representative_point()):
                continue
            p0, p1, p2 = ((float(coords[i][0]), float(coords[i][1])) for i in range(3))
            cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])
            if abs(cross) <= 1e-12:
                continue
            if cross < 0.0:
                p1, p2 = p2, p1
            base = len(mesh.positions)
            mesh.positions.extend([(p0[0], p0[1], top_u), (p1[0], p1[1], top_u), (p2[0], p2[1], top_u)])
            mesh.normals.extend([(0.0, 0.0, 1.0)] * 3)
            mesh.indices.extend([base, base + 1, base + 2])
            part_tris += 1
        if part_tris == 0:
            continue
        _append_wall_ring(mesh, ext, base_u, height_m)
        for hr in holes:
            _append_wall_ring(mesh, hr, base_u, height_m)
        emitted_any = True
    return emitted_any


def _pack_glb(mesh: _MeshBuffer, rgba: List[float]) -> bytes:
    """将 ENU 网格转为 glTF Y-up (E, U, -N) 并打包标准 glTF 2.0 二进制 GLB。"""
    pos_enu = np.asarray(mesh.positions, dtype=np.float64)
    nrm_enu = np.asarray(mesh.normals, dtype=np.float64)
    pos_gltf = np.column_stack((pos_enu[:, 0], pos_enu[:, 2], -pos_enu[:, 1])).astype(np.float32)
    nrm_gltf = np.column_stack((nrm_enu[:, 0], nrm_enu[:, 2], -nrm_enu[:, 1])).astype(np.float32)
    if not (np.all(np.isfinite(pos_gltf)) and np.all(np.isfinite(nrm_gltf))):
        raise ValueError("生成的网格顶点或法线含非有限值")

    vcount = int(pos_gltf.shape[0])
    idx_dtype, idx_comp = (np.uint16, 5123) if vcount <= 65535 else (np.uint32, 5125)
    idx_arr = np.asarray(mesh.indices, dtype=idx_dtype)
    pos_b, nrm_b, idx_b = pos_gltf.tobytes("C"), nrm_gltf.tobytes("C"), idx_arr.tobytes("C")
    bin_raw = pos_b + nrm_b + idx_b
    bin_chunk = bin_raw + b"\x00" * ((4 - len(bin_raw) % 4) % 4)
    gltf = {
        "asset": {"version": "2.0", "generator": "WebGIS-BaimoTiles"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": rgba, "roughnessFactor": 0.85, "metallicFactor": 0.0}, "doubleSided": False}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "material": 0, "mode": 4}]}],
        "buffers": [{"byteLength": len(bin_chunk)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_b), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_b), "byteLength": len(nrm_b), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_b) + len(nrm_b), "byteLength": len(idx_b), "target": 34963},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": vcount, "type": "VEC3",
             "min": [float(v) for v in pos_gltf.min(axis=0)], "max": [float(v) for v in pos_gltf.max(axis=0)]},
            {"bufferView": 1, "componentType": 5126, "count": vcount, "type": "VEC3"},
            {"bufferView": 2, "componentType": idx_comp, "count": int(idx_arr.shape[0]), "type": "SCALAR"},
        ],
    }
    json_raw = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    json_chunk = json_raw + b" " * ((4 - len(json_raw) % 4) % 4)
    total = 12 + 8 + len(json_chunk) + 8 + len(bin_chunk)
    glb = (
        struct.pack("<4sII", GLB_MAGIC, 2, total)
        + struct.pack("<II", len(json_chunk), _JSON_CHUNK) + json_chunk
        + struct.pack("<II", len(bin_chunk), _BIN_CHUNK) + bin_chunk
    )
    if len(glb) != total or len(json_chunk) % 4 or len(bin_chunk) % 4:
        raise RuntimeError("GLB 二进制对齐或长度校验失败")
    return glb


def _build_leaf_tile(
    items: List[_BuildingPart], tile_id: int, rgba: List[float], emitted_ids: set[int]
) -> Optional[Tuple[Dict[str, Any], List[float], str, bytes]]:
    cx = 0.5 * (min(p.centroid_lon for p in items) + max(p.centroid_lon for p in items))
    cy = 0.5 * (min(p.centroid_lat for p in items) + max(p.centroid_lat for p in items))
    m_enu = _enu_to_ecef_matrix(cx, cy, 0.0)
    origin, rot = m_enu[:3, 3], m_enu[:3, :3]
    mesh = _MeshBuffer()
    for part in items:
        outer_enu = _project_points_to_enu(part.outer, origin, rot)
        holes_enu = [_project_points_to_enu(h, origin, rot) for h in part.holes]
        if _append_building_mesh(mesh, outer_enu, holes_enu, part.height_m):
            emitted_ids.add(part.feature_idx)
    if not mesh.positions or not mesh.indices:
        return None
    pos_arr = np.asarray(mesh.positions, dtype=np.float64)
    unwrapped_region = _region_from_local_bounds(pos_arr.min(axis=0), pos_arr.max(axis=0), m_enu, cx)
    uri = f"tiles/t_{tile_id}.glb"
    node = {
        "boundingVolume": {"region": _wrap_region_rad(unwrapped_region)},
        "geometricError": 0.0,
        "transform": [float(v) for v in m_enu.flatten(order="F")],
        "content": {"uri": uri},
    }
    return node, unwrapped_region, uri, _pack_glb(mesh, rgba)


def _region_span_m(region: Sequence[float]) -> float:
    mid_lat = 0.5 * (region[1] + region[3])
    return math.hypot(
        (region[2] - region[0]) * _EARTH_RADIUS_M * max(math.cos(mid_lat), 1e-4),
        (region[3] - region[1]) * _EARTH_RADIUS_M,
    )


def _split_quadtree(
    items: List[_BuildingPart], depth: int, max_leaf: int, max_depth: int,
    rgba: List[float], archive: zipfile.ZipFile, tile_counter: List[int], emitted_ids: set[int],
) -> Optional[Tuple[Dict[str, Any], List[float]]]:
    if not items:
        return None
    if len(items) > max_leaf and depth < max_depth:
        mid_lon = 0.5 * (min(p.centroid_lon for p in items) + max(p.centroid_lon for p in items))
        mid_lat = 0.5 * (min(p.centroid_lat for p in items) + max(p.centroid_lat for p in items))
        buckets: List[List[_BuildingPart]] = [[], [], [], []]
        for p in items:
            buckets[(1 if p.centroid_lon >= mid_lon else 0) + (2 if p.centroid_lat >= mid_lat else 0)].append(p)
        non_empty = [b for b in buckets if b]
        if len(non_empty) > 1:
            built_children = [
                c for b in non_empty
                if (c := _split_quadtree(b, depth + 1, max_leaf, max_depth, rgba, archive, tile_counter, emitted_ids)) is not None
            ]
            if not built_children:
                return None
            if len(built_children) == 1:
                return built_children[0]
            children = [c[0] for c in built_children]
            regs = [c[1] for c in built_children]
            merged = [min(r[0] for r in regs), min(r[1] for r in regs), max(r[2] for r in regs),
                      max(r[3] for r in regs), min(r[4] for r in regs), max(r[5] for r in regs)]
            if merged[2] - merged[0] > math.pi:
                raise ValueError("要素经度跨度超过 180°，无法生成合法 3D Tiles region")
            geom_err = max(_region_span_m(merged), max(float(c["geometricError"]) for c in children) * 1.15, 1.0)
            node = {"boundingVolume": {"region": _wrap_region_rad(merged)}, "geometricError": float(geom_err), "refine": "ADD", "children": children}
            return node, merged
    built = _build_leaf_tile(items, tile_counter[0], rgba, emitted_ids)
    if built is None:
        return None
    node, unwrapped_region, uri, glb_bytes = built
    archive.writestr(uri, glb_bytes, compress_type=zipfile.ZIP_STORED)
    del glb_bytes
    tile_counter[0] += 1
    return node, unwrapped_region


def slice_geojson_to_3dtiles(
    geojson_data: dict,
    *,
    max_leaf_features: int = DEFAULT_MAX_LEAF_FEATURES,
    max_depth: int = DEFAULT_MAX_DEPTH,
    default_height_m: float = 0.0,
    fill_color: str = "#6E8296",
    dataset_name: str = "baimo",
) -> Dict[str, Any]:
    """将 WGS84 GeoJSON 建筑面切片为 3D Tiles 1.1 四叉树 ZIP 包。"""
    if not isinstance(geojson_data, dict) or geojson_data.get("type") != "FeatureCollection":
        raise ValueError("输入必须是 GeoJSON FeatureCollection 对象")
    features = geojson_data.get("features")
    if not isinstance(features, list):
        raise ValueError("FeatureCollection 缺少合法的 features 数组")
    if len(features) > MAX_BAIMO_FEATURES:
        raise ValueError(f"要素数量超过上限 {MAX_BAIMO_FEATURES}")
    if not isinstance(max_leaf_features, int) or isinstance(max_leaf_features, bool) or not (1 <= max_leaf_features <= 10_000):
        raise ValueError("max_leaf_features 必须是 1..10000 之间的整数")
    if not isinstance(max_depth, int) or isinstance(max_depth, bool) or not (0 <= max_depth <= 12):
        raise ValueError("max_depth 必须是 0..12 之间的整数")
    if not _is_real(default_height_m) or not (0.0 <= float(default_height_m) <= MAX_EXTRUDE_METERS):
        raise ValueError(f"default_height_m 必须在 0..{MAX_EXTRUDE_METERS} 范围内")

    rgba = _parse_hex_color(fill_color)
    clean_name = str(dataset_name or "baimo").strip()[:64] or "baimo"
    parts = _extract_buildings(features, float(default_height_m))
    if not parts:
        raise ValueError("未找到包含有效高度属性且几何合法的建筑面要素")

    tile_counter = [0]
    emitted_ids: set[int] = set()
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        built_root = _split_quadtree(parts, 0, max_leaf_features, max_depth, rgba, archive, tile_counter, emitted_ids)
        if built_root is None or tile_counter[0] == 0:
            raise ValueError("未找到包含有效高度属性且几何合法的建筑面要素")
        root_node, unwrapped_root_region = built_root
        root_node.setdefault("refine", "ADD")
        feature_count = len(emitted_ids)
        tileset = {
            "asset": {
                "version": "1.1",
                "extras": {"baimo_tiles": {
                    "feature_count": feature_count, "tile_count": tile_counter[0],
                    "max_depth": max_depth, "dataset_name": clean_name,
                }},
            },
            "geometricError": float(max(float(root_node["geometricError"]), _region_span_m(unwrapped_root_region), 1.0)),
            "root": root_node,
        }
        archive.writestr(
            "tileset.json",
            json.dumps(tileset, ensure_ascii=False, separators=(",", ":")),
            compress_type=zipfile.ZIP_DEFLATED,
        )
    return {
        "zip_bytes": buffer.getvalue(),
        "feature_count": feature_count,
        "tile_count": tile_counter[0],
        "region": list(root_node["boundingVolume"]["region"]),
    }
