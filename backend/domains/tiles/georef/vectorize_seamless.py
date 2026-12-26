# -*- coding: utf-8 -*-
"""无缝全图分类分区矢量化（共享拓扑弧简化 + 像素空间碎斑吞并）。

解决 AI 土地利用全图多类划分（如 6 类无背景）在矢量化时产生边界白缝的两个根因：
1. 碎斑在像素空间用 `sieve(mask=opaque_mask, connectivity=4)` 由邻接主类吞并，而非后置丢弃挖洞；
2. 相邻多边形共享的整数格点边界拆解为唯一规范化无向弧（含无节点闭环岛洞），
   每条弧仅平滑/抽稀一次并保证两侧反向复用完全一致的坐标序列；
   若任一多边形重组后失效，则同步回退其关联弧至原始格点弧，确保零缝隙、零重叠且几何合法。
"""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Sequence, Set, Tuple

import numpy as np
from rasterio.features import shapes, sieve
from rasterio.transform import Affine
from shapely.geometry import LineString, Polygon

from .vectorize_geometry import smooth_ring_taubin

GridPt = Tuple[int, int]
FloatPt = Tuple[float, float]
ArcKey = Tuple[object, ...]
ArcRef = Tuple[ArcKey, bool]

_OPEN_SMOOTH_MAX_STEP_PX = 0.65
_OPEN_SMOOTH_ROUNDS = 2


def is_seamless_partition_active(config: object) -> bool:
    """仅多类且无背景色时启用无缝全图分区（避免单类 Chroma-Key 把整图吸成一类）。"""
    return (
        bool(getattr(config, "seamless", False))
        and getattr(config, "mode", "") in ("rgb_direct", "color_classes")
        and len(getattr(config, "classes", ())) >= 2
        and not getattr(config, "background_colors", ())
    )


def assign_class_labels_chunked(
    rgb: np.ndarray,
    alpha: np.ndarray | None,
    proto_rgbs: Sequence[Tuple[int, int, int]],
    proto_cls: Sequence[int],
    *,
    color_tolerance: float,
    alpha_threshold: int,
    seamless: bool,
    chunk_rows: int = 256,
) -> np.ndarray:
    """分块计算像素到类别原型的欧氏距离并赋值；seamless=True 时不设容差置零。"""
    h, w = int(rgb.shape[0]), int(rgb.shape[1])
    protos = np.asarray(proto_rgbs, dtype=np.float32)
    cls_lut = np.asarray(proto_cls, dtype=np.int32)
    tol_sq = float(color_tolerance) ** 2
    label_map = np.zeros((h, w), dtype=np.int32)
    for y0 in range(0, h, chunk_rows):
        y1 = min(h, y0 + chunk_rows)
        diff = rgb[y0:y1].astype(np.float32)[:, :, None, :] - protos[None, None, :, :]
        dist_sq = np.sum(diff * diff, axis=-1)
        best_idx = np.argmin(dist_sq, axis=-1)
        if seamless:
            assigned = cls_lut[best_idx]
        else:
            min_dist_sq = np.take_along_axis(dist_sq, best_idx[..., None], axis=-1)[..., 0]
            assigned = np.where(min_dist_sq <= tol_sq, cls_lut[best_idx], 0)
        if alpha is not None:
            assigned = np.where(alpha[y0:y1] >= int(alpha_threshold), assigned, 0)
        label_map[y0:y1] = assigned
    return label_map


def sieve_seamless_label_map(
    label_map: np.ndarray,
    min_area_m2: float,
    pixel_size_m: Sequence[float],
) -> np.ndarray:
    """在无缝分区掩膜内用 4 邻域 sieve 让碎斑并入邻接主类，避免挖出白洞。"""
    opaque_mask = (label_map > 0).astype(np.uint8)
    if not bool(opaque_mask.any()):
        return label_map
    px_area = float(pixel_size_m[0]) * float(pixel_size_m[1]) if len(pixel_size_m) == 2 else 0.0
    if px_area <= 0.0 or min_area_m2 <= 0.0:
        return label_map
    sieve_px = min(256, max(1, int(round(float(min_area_m2) / px_area))))
    if sieve_px <= 1:
        return label_map
    return sieve(label_map, size=sieve_px, mask=opaque_mask, connectivity=4).astype(np.int32)


def _expand_ring_to_unit_pts(coords: Sequence[Sequence[float]]) -> List[GridPt]:
    """把 shapes 返回的水平/垂直整数格点环展开为步长 1 的闭合前顶点列表。"""
    raw = [(int(round(float(c[0]))), int(round(float(c[1])))) for c in coords]
    if len(raw) >= 2 and raw[0] == raw[-1]:
        raw = raw[:-1]
    if len(raw) < 3:
        return raw
    expanded: List[GridPt] = []
    count = len(raw)
    for i in range(count):
        x0, y0 = raw[i]
        x1, y1 = raw[(i + 1) % count]
        if x0 == x1 and y0 == y1:
            continue
        if x0 == x1:
            step = 1 if y1 > y0 else -1
            for y in range(y0, y1, step):
                expanded.append((x0, y))
        elif y0 == y1:
            step = 1 if x1 > x0 else -1
            for x in range(x0, x1, step):
                expanded.append((x, y0))
        else:
            expanded.append((x0, y0))
    return expanded


def _canonical_open_arc(arc: List[GridPt]) -> Tuple[ArcKey, List[GridPt], bool]:
    fwd = (arc[0], arc[1])
    rev = (arc[-1], arc[-2])
    if fwd <= rev:
        return ("open", fwd, rev, len(arc)), arc, False
    return ("open", rev, fwd, len(arc)), list(reversed(arc)), True


def _canonical_loop_arc(ring: List[GridPt]) -> Tuple[ArcKey, List[GridPt], bool]:
    min_idx = min(range(len(ring)), key=ring.__getitem__)
    rotated = ring[min_idx:] + ring[:min_idx]
    if rotated[1] <= rotated[-1]:
        return ("loop", rotated[0], rotated[1], len(rotated)), rotated, False
    rev = [rotated[0]] + list(reversed(rotated[1:]))
    return ("loop", rev[0], rev[1], len(rev)), rev, True


def _simplify_open_arc(
    pts: List[GridPt],
    *,
    smooth_contour: bool,
    simplify_px: float,
) -> List[FloatPt]:
    """平滑与抽稀单条开弧，严格固定首尾拓扑节点不移动。"""
    n = len(pts)
    if n <= 2:
        return [(float(p[0]), float(p[1])) for p in pts]
    arr = np.asarray(pts, dtype=np.float64)
    if smooth_contour and n >= 3:
        cur = arr.copy()
        for _ in range(_OPEN_SMOOTH_ROUNDS):
            for factor in (0.5, -0.52):
                mid = 0.5 * (cur[:-2] + cur[2:])
                delta = factor * (mid - cur[1:-1])
                norm = np.linalg.norm(delta, axis=1)
                scale = np.minimum(1.0, _OPEN_SMOOTH_MAX_STEP_PX / np.maximum(norm, 1e-9))
                cur[1:-1] = cur[1:-1] + delta * scale[:, None]
        cur[0] = arr[0]
        cur[-1] = arr[-1]
        arr = cur
    if simplify_px > 0.0 and len(arr) >= 3:
        simplified = LineString(arr).simplify(float(simplify_px), preserve_topology=False)
        out = [(float(x), float(y)) for x, y in simplified.coords]
        if len(out) >= 2:
            out[0] = (float(pts[0][0]), float(pts[0][1]))
            out[-1] = (float(pts[-1][0]), float(pts[-1][1]))
            return out
    return [(float(x), float(y)) for x, y in arr]


def _simplify_loop_arc(
    pts: List[GridPt],
    *,
    smooth_contour: bool,
    simplify_px: float,
) -> List[FloatPt]:
    """平滑与抽稀闭环岛洞弧（输出闭合前顶点序列，保证内外两侧反向完全一致）。"""
    if len(pts) < 4:
        return [(float(p[0]), float(p[1])) for p in pts]
    closed: Sequence[Sequence[float]] = [*pts, pts[0]]
    if smooth_contour:
        smoothed = smooth_ring_taubin(closed, rounds=1, max_step_px=_OPEN_SMOOTH_MAX_STEP_PX)
        if len(smoothed) >= 4:
            closed = [(float(x), float(y)) for x, y in smoothed]
    if simplify_px > 0.0 and len(closed) >= 4:
        try:
            poly = Polygon(closed)
            if poly.is_valid and poly.area > 0.0:
                simp = poly.simplify(float(simplify_px), preserve_topology=True)
                if simp.geom_type == "Polygon" and not simp.is_empty and simp.area > 0.0:
                    coords = list(simp.exterior.coords)
                    if len(coords) >= 4:
                        closed = coords
        except Exception:
            pass
    ring_out = [(float(c[0]), float(c[1])) for c in closed]
    if len(ring_out) >= 2 and ring_out[0] == ring_out[-1]:
        ring_out = ring_out[:-1]
    return ring_out if len(ring_out) >= 3 else [(float(p[0]), float(p[1])) for p in pts]


def _assemble_ring(arc_refs: List[ArcRef], arc_coords: Dict[ArcKey, List[FloatPt]]) -> List[FloatPt]:
    if not arc_refs:
        return []
    first_key, first_rev = arc_refs[0]
    if isinstance(first_key[0], str) and first_key[0] == "loop":
        pts = list(arc_coords[first_key])
        if first_rev:
            pts.reverse()
        return [*pts, pts[0]] if len(pts) >= 3 else []
    coords: List[FloatPt] = []
    for key, is_rev in arc_refs:
        seg = arc_coords[key]
        ordered = list(reversed(seg)) if is_rev else seg
        if coords:
            coords.extend(ordered[1:])
        else:
            coords.extend(ordered)
    if coords and coords[0] != coords[-1]:
        coords.append(coords[0])
    return coords


def extract_seamless_geometries(
    label_map: np.ndarray,
    *,
    smooth_contour: bool,
    simplify_px: float,
    keep_holes: bool = True,
) -> List[Tuple[int, Polygon]]:
    """从单值整数 `label_map` 提取共享拓扑弧简化后的无缝合法多边形列表。"""
    fg_mask = label_map > 0
    if not bool(fg_mask.any()):
        return []
    height, width = int(label_map.shape[0]), int(label_map.shape[1])
    raw_polys: List[Tuple[int, List[GridPt], List[List[GridPt]]]] = []
    adj: Dict[GridPt, Set[GridPt]] = defaultdict(set)

    for geom_dict, raw_val in shapes(
        label_map, mask=fg_mask, connectivity=4, transform=Affine.identity(),
    ):
        cid = int(raw_val)
        coords_list = geom_dict.get("coordinates") or []
        if not coords_list:
            continue
        ext_pts = _expand_ring_to_unit_pts(coords_list[0])
        if len(ext_pts) < 4:
            continue
        holes_pts: List[List[GridPt]] = []
        if keep_holes:
            for raw_hole in coords_list[1:]:
                h_pts = _expand_ring_to_unit_pts(raw_hole)
                if len(h_pts) >= 4:
                    holes_pts.append(h_pts)
        for ring in (ext_pts, *holes_pts):
            count = len(ring)
            for i in range(count):
                a = ring[i]
                b = ring[(i + 1) % count]
                adj[a].add(b)
                adj[b].add(a)
        raw_polys.append((cid, ext_pts, holes_pts))

    if not raw_polys:
        return []

    image_corners: Set[GridPt] = {(0, 0), (width, 0), (width, height), (0, height)}
    pinned: Set[GridPt] = {pt for pt, nbrs in adj.items() if len(nbrs) != 2} | (image_corners & adj.keys())

    raw_arcs: Dict[ArcKey, List[GridPt]] = {}

    def _decompose_ring(ring: List[GridPt]) -> List[ArcRef]:
        pin_indices = [i for i, pt in enumerate(ring) if pt in pinned]
        if not pin_indices:
            key, canon_pts, is_rev = _canonical_loop_arc(ring)
            raw_arcs.setdefault(key, canon_pts)
            return [(key, is_rev)]
        start = pin_indices[0]
        rotated = ring[start:] + ring[:start]
        rot_pins = [i for i, pt in enumerate(rotated) if pt in pinned]
        refs: List[ArcRef] = []
        for idx, p0 in enumerate(rot_pins):
            if idx + 1 < len(rot_pins):
                p1 = rot_pins[idx + 1]
                segment = rotated[p0 : p1 + 1]
            else:
                segment = rotated[p0:] + [rotated[0]]
            key, canon_pts, is_rev = _canonical_open_arc(segment)
            raw_arcs.setdefault(key, canon_pts)
            refs.append((key, is_rev))
        return refs

    poly_defs: List[Tuple[int, List[ArcRef], List[List[ArcRef]]]] = []
    for cid, ext_pts, holes_pts in raw_polys:
        poly_defs.append((cid, _decompose_ring(ext_pts), [_decompose_ring(h) for h in holes_pts]))

    # 每条唯一弧仅简化一次，确保相邻面共享完全一致的浮点坐标序列
    do_simplify = smooth_contour or simplify_px > 0.0
    raw_float_arcs: Dict[ArcKey, List[FloatPt]] = {
        key: [(float(p[0]), float(p[1])) for p in pts] for key, pts in raw_arcs.items()
    }
    if not do_simplify:
        active_arcs = raw_float_arcs
    else:
        active_arcs = {}
        for key, pts in raw_arcs.items():
            if key[0] == "loop":
                active_arcs[key] = _simplify_loop_arc(
                    pts, smooth_contour=smooth_contour, simplify_px=simplify_px,
                )
            else:
                active_arcs[key] = _simplify_open_arc(
                    pts, smooth_contour=smooth_contour, simplify_px=simplify_px,
                )

    # 拓扑安全校验：任何重组后失效的多边形，同步回退其全部关联弧到原始格点弧
    for _ in range(4):
        invalid_keys: Set[ArcKey] = set()
        results: List[Tuple[int, Polygon]] = []
        for cid, ext_refs, holes_refs in poly_defs:
            ext_coords = _assemble_ring(ext_refs, active_arcs)
            hole_coords_list = [_assemble_ring(h_refs, active_arcs) for h_refs in holes_refs]
            hole_coords_list = [h for h in hole_coords_list if len(h) >= 4]
            if len(ext_coords) < 4:
                continue
            poly = Polygon(ext_coords, hole_coords_list)
            if not poly.is_valid or poly.area <= 0.0:
                changed = False
                for key, _ in ext_refs:
                    if active_arcs[key] is not raw_float_arcs[key]:
                        invalid_keys.add(key)
                        changed = True
                for h_refs in holes_refs:
                    for key, _ in h_refs:
                        if active_arcs[key] is not raw_float_arcs[key]:
                            invalid_keys.add(key)
                            changed = True
                if not changed and poly.area > 0.0:
                    results.append((cid, poly))
                continue
            results.append((cid, poly))
        if not invalid_keys:
            return results
        for key in invalid_keys:
            active_arcs[key] = raw_float_arcs[key]

    return results
