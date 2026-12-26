# -*- coding: utf-8 -*-
"""影像矢量化掩膜清洗、细长条带过滤与亚像素轮廓平滑纯几何模块。

设计要点：
- 零新增依赖：仅使用标准库 `math`/`re`、`numpy`、`rasterio.features.sieve` 与 `shapely 2`。
- 形态学去噪：采用可分离 Minkowski 分解实现半径 2 的 21 点 5×5 近似圆盘开运算，
  彻底清除 1–2 px 抗锯齿过渡包边；非线状类执行开运算与细长条带过滤，道路/线状类豁免。
- 单值互斥：所有类别按像素面积降序竞争写入同一张 `int32 label_map`，杜绝边界重叠双线。
- 亚像素平滑：在像素坐标系下执行「轻抽稀去台阶 → 倒角还原与锁角等弧长 Taubin 平滑 → 保拓扑终抽稀」。
"""

from __future__ import annotations

from functools import lru_cache
import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from pyproj import Transformer
from rasterio.features import rasterize, sieve, shapes
from rasterio.transform import Affine
from shapely import make_valid
from shapely.geometry import GeometryCollection, LinearRing, MultiPolygon, Polygon
from shapely.geometry.polygon import orient

_ROUNDTRIP_TOL = 1e-6
_ROUNDTRIP_REL = 1e-12
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
DEFAULT_PARCEL_MIN_SATURATION = 120
DEFAULT_PARCEL_FLAT_TOL = 12


def normalize_hex_color(value: str) -> str:
    """校验并归一 `#RRGGBB` 颜色值为小写。"""
    raw = str(value or "").strip()
    if not _HEX_COLOR_RE.fullmatch(raw):
        raise ValueError(f"颜色值格式无效，需为 #RRGGBB：{raw[:24]}")
    return raw.lower()


def parse_hex_rgb(hex_str: str) -> Tuple[int, int, int]:
    """把合法 `#RRGGBB` 转为 `(r, g, b)` 整数三元组。"""
    clean = normalize_hex_color(hex_str)
    return int(clean[1:3], 16), int(clean[3:5], 16), int(clean[5:7], 16)


def rgb_to_hex(rgb: Sequence[float]) -> str:
    """把 RGB 数值序列钳制并格式化为小写 `#rrggbb`。"""
    r, g, b = (max(0, min(255, int(round(float(rgb[i]))))) for i in range(3))
    return f"#{r:02x}{g:02x}{b:02x}"


def darken_hex(hex_color: str, factor: float = 0.72) -> str:
    """按比例压暗 `#rrggbb` 生成清晰描边色。"""
    r, g, b = parse_hex_rgb(hex_color)
    return (
        f"#{max(0, min(255, int(round(r * factor)))):02x}"
        f"{max(0, min(255, int(round(g * factor)))):02x}"
        f"{max(0, min(255, int(round(b * factor)))):02x}"
    )


def compute_rgb_hsv_sat_val(rgb: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """纯 NumPy 计算 uint8 RGB 的 HSV 饱和度 S（0..255）与明度 V（0..255）。"""
    arr = rgb.astype(np.int32)
    v_ch = np.max(arr, axis=-1)
    min_ch = np.min(arr, axis=-1)
    s_ch = np.where(v_ch > 0, ((v_ch - min_ch) * 255) // np.maximum(v_ch, 1), 0)
    return s_ch.astype(np.int16), v_ch.astype(np.int16)


def compute_local_gradient_4(rgb: np.ndarray) -> np.ndarray:
    """4 邻域最大通道差梯度（内部纯色平涂值小，轮廓/色界处值大）。"""
    p = np.pad(rgb.astype(np.int16), ((1, 1), (1, 1), (0, 0)), mode="edge")
    center = p[1:-1, 1:-1]
    grad = np.max(np.abs(center - p[:-2, 1:-1]), axis=-1)
    np.maximum(grad, np.max(np.abs(center - p[2:, 1:-1]), axis=-1), out=grad)
    np.maximum(grad, np.max(np.abs(center - p[1:-1, :-2]), axis=-1), out=grad)
    np.maximum(grad, np.max(np.abs(center - p[1:-1, 2:]), axis=-1), out=grad)
    return grad


def compute_parcel_candidate_ratio(
    rgb: np.ndarray,
    alpha: Optional[np.ndarray],
    min_saturation: int = DEFAULT_PARCEL_MIN_SATURATION,
    flat_tol: int = DEFAULT_PARCEL_FLAT_TOL,
    border_max_v: int = 55,
) -> float:
    """估算影像中「高饱和 + 高色度且局部平涂」的潜在地块像元占比，辅助前端模式建议。"""
    h, w = int(rgb.shape[0]), int(rgb.shape[1])
    if h < 3 or w < 3:
        return 0.0
    step = max(1, int(math.sqrt(float(h * w) / 40_000.0)))
    sampled = rgb[::step, ::step]
    opaque = (alpha[::step, ::step] >= 128) if alpha is not None else np.ones(sampled.shape[:2], dtype=bool)
    opaque_count = int(opaque.sum())
    if opaque_count == 0:
        return 0.0
    s_ch, v_ch = compute_rgb_hsv_sat_val(sampled)
    chroma = v_ch - np.min(sampled, axis=-1).astype(np.int16)
    min_chroma = int(min_saturation * 0.55)
    grad = compute_local_gradient_4(sampled)
    is_dark_border = (v_ch <= border_max_v) & (s_ch <= 90)
    cand = opaque & (~is_dark_border) & (s_ch >= min_saturation) & (chroma >= min_chroma) & (grad <= flat_tol)
    return round(float(cand.sum()) / float(opaque_count), 4)


def _roundtrip_tolerance(x: float, y: float) -> float:
    """逆投影自检容差（CRS 单位）：绝对下限 + 按坐标量级的相对项。"""
    return max(_ROUNDTRIP_TOL, _ROUNDTRIP_REL * max(abs(float(x)), abs(float(y))))


@lru_cache(maxsize=64)
def _cached_transformer(src_crs: str, dst_crs: str) -> Transformer:
    return Transformer.from_crs(src_crs, dst_crs, always_xy=True)


def _orient_rfc7946(geom: Any) -> Any:
    """RFC 7946 环序规范化：外环逆时针（sign=1.0），内环顺时针；递归处理 GeometryCollection。"""
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return orient(geom, sign=1.0)
    if geom.geom_type == "GeometryCollection":
        return GeometryCollection([_orient_rfc7946(g) for g in geom.geoms])
    return geom

DEFAULT_SIMPLIFY_PX = 1.1
MIN_RIBBON_HALF_WIDTH_PX = 1.8
MIN_RIBBON_COMPACTNESS = 0.35
PRE_SIMPLIFY_PX = 0.75
CORNER_LOCK_ANGLE_DEG = 125.0
CORNER_LOCK_MIN_EDGE_PX = 3.0
CHAMFER_SNAP_MIN_ANGLE_DEG = 25.0
CHAMFER_SNAP_MAX_ANGLE_DEG = 115.0
CHAMFER_SNAP_MAX_LEN_PX = 3.6
TAUBIN_LAMBDA = 0.5
TAUBIN_MU = -0.53
TAUBIN_ROUNDS = 2
TAUBIN_MAX_STEP_PX = 2.5

_LINEAR_TOKEN_SPLIT_RE = re.compile(r"[^a-z0-9]+")
_LINEAR_EN_TOKENS = frozenset({
    "road", "roads", "roadway", "street", "streets", "highway", "path", "footpath",
    "lane", "lanes", "track", "tracks", "rail", "rails", "railway", "trail", "trails",
    "line", "lines", "linear", "corridor", "corridors", "bridge", "bridges",
    "sidewalk", "sidewalks", "pavement", "alley", "alleys",
})
_LINEAR_CN_KEYWORDS = (
    "道路", "路网", "街道", "公路", "小路", "步道", "铁路", "轨道", "线状", "管线", "巷道",
)


def is_linear_class(class_id: str, class_cn: str = "") -> bool:
    """判定类别是否为显式道路/线状要素（豁免 5×5 开运算与细长条带过滤）。"""
    tokens = _LINEAR_TOKEN_SPLIT_RE.split(f"{class_id or ''} {class_cn or ''}".lower())
    if any(tok in _LINEAR_EN_TOKENS for tok in tokens if tok):
        return True
    cn_text = str(class_cn or "")
    return any(keyword in cn_text for keyword in _LINEAR_CN_KEYWORDS)


def _erode_h3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, ((0, 0), (1, 1)), mode="edge")
    return p[:, 0:w] & p[:, 1:1 + w] & p[:, 2:2 + w]


def _erode_v3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, ((1, 1), (0, 0)), mode="edge")
    return p[0:h, :] & p[1:1 + h, :] & p[2:2 + h, :]


def _erode_cross3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, 1, mode="edge")
    return (
        p[1:1 + h, 1:1 + w]
        & p[0:h, 1:1 + w]
        & p[2:2 + h, 1:1 + w]
        & p[1:1 + h, 0:w]
        & p[1:1 + h, 2:2 + w]
    )


def _dilate_h3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, ((0, 0), (1, 1)), mode="constant", constant_values=False)
    return p[:, 0:w] | p[:, 1:1 + w] | p[:, 2:2 + w]


def _dilate_v3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, ((1, 1), (0, 0)), mode="constant", constant_values=False)
    return p[0:h, :] | p[1:1 + h, :] | p[2:2 + h, :]


def _dilate_cross3(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    p = np.pad(mask, 1, mode="constant", constant_values=False)
    return (
        p[1:1 + h, 1:1 + w]
        | p[0:h, 1:1 + w]
        | p[2:2 + h, 1:1 + w]
        | p[1:1 + h, 0:w]
        | p[1:1 + h, 2:2 + w]
    )


def _binary_close_3x3(mask: np.ndarray) -> np.ndarray:
    return _erode_v3(_erode_h3(_dilate_v3(_dilate_h3(mask))))


def _binary_open_disk5(mask: np.ndarray) -> np.ndarray:
    """半径 2 近似圆盘（21 点，dx^2+dy^2<=5）开运算：Minkowski 分解 H3 ⊕ V3 ⊕ Cross3。"""
    eroded = _erode_cross3(_erode_v3(_erode_h3(mask)))
    return _dilate_cross3(_dilate_v3(_dilate_h3(eroded)))


def apply_exclusive_morph_clean(
    label_map: np.ndarray,
    class_meta: Dict[int, Dict[str, str]],
    connectivity: int,
    min_area_m2: float,
    pixel_size_m: Sequence[float],
    keep_holes: bool,
) -> np.ndarray:
    """单值 `label_map` 互斥形态学清洗：sieve → 主类优先 5×5 圆盘开运算 → 非侵占 3×3 闭运算。"""
    px_area = float(pixel_size_m[0]) * float(pixel_size_m[1]) if len(pixel_size_m) == 2 else 0.0
    sieve_px = min(16, max(4, int(min_area_m2 / px_area * 0.25))) if (px_area > 0.0 and min_area_m2 > 0.0) else 4
    sieve_mask = (label_map > 0).astype(np.uint8) if keep_holes else None
    sieved = sieve(label_map, size=sieve_px, mask=sieve_mask, connectivity=connectivity).astype(np.int32)

    max_cid = max(class_meta.keys(), default=0)
    if max_cid <= 0:
        return np.zeros_like(sieved)
    counts = np.bincount(sieved.ravel(), minlength=max_cid + 1)
    ordered_cids = sorted(
        (cid for cid in class_meta if cid > 0 and counts[cid] > 0),
        key=lambda cid: int(counts[cid]),
        reverse=True,
    )

    cleaned = np.zeros_like(sieved)
    # Pass 1：按面积降序将各类开运算核心互斥写入全零画布（杜绝重叠与包边丝带）
    for cid in ordered_cids:
        mask = sieved == cid
        meta = class_meta[cid]
        if is_linear_class(meta.get("class", ""), meta.get("class_cn", "")):
            core = mask
        else:
            core = _binary_open_disk5(mask)
        if core.any():
            cleaned[(cleaned == 0) & core] = cid

    # Pass 2：按主类优先做非侵占 3×3 闭运算，仅填补背景 0 的 1 px 细缝
    for cid in ordered_cids:
        core = cleaned == cid
        if core.any():
            fill_target = (cleaned == 0) & _binary_close_3x3(core)
            if fill_target.any():
                cleaned[fill_target] = cid
    return cleaned


def apply_light_sieve_clean(
    label_map: np.ndarray,
    connectivity: int,
    min_area_m2: float,
    pixel_size_m: Sequence[float],
    keep_holes: bool,
) -> np.ndarray:
    """轻量碎斑过滤（仅 sieve，不做 5×5 开运算，保护 rgb_direct 模式的细窄地物与锐角边界）。"""
    px_area = float(pixel_size_m[0]) * float(pixel_size_m[1]) if len(pixel_size_m) == 2 else 0.0
    sieve_px = min(16, max(4, int(min_area_m2 / px_area * 0.25))) if (px_area > 0.0 and min_area_m2 > 0.0) else 4
    sieve_mask = (label_map > 0).astype(np.uint8) if keep_holes else None
    return sieve(label_map, size=sieve_px, mask=sieve_mask, connectivity=connectivity).astype(np.int32)


def extract_polygonal(geom: Any) -> Optional[Any]:
    """从任意 Shapely 几何中提取合并后的 Polygon / MultiPolygon。"""
    if geom is None or geom.is_empty:
        return None
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom
    polys: List[Polygon] = []
    stack = list(getattr(geom, "geoms", ()))
    while stack:
        part = stack.pop()
        if part.is_empty:
            continue
        if part.geom_type == "Polygon":
            polys.append(part)
        elif part.geom_type in ("MultiPolygon", "GeometryCollection"):
            stack.extend(part.geoms)
    return None if not polys else (polys[0] if len(polys) == 1 else MultiPolygon(polys))


def strip_holes(geom: Any) -> Any:
    """移除面几何的全部内环空洞。"""
    if geom.geom_type == "Polygon":
        return Polygon(geom.exterior)
    if geom.geom_type == "MultiPolygon":
        return MultiPolygon([Polygon(p.exterior) for p in geom.geoms if not p.is_empty])
    return geom


def filter_small_holes(geom_px: Any, min_hole_px_area: float) -> Any:
    """剔除像素面积小于 `min_hole_px_area` 的细碎噪点内环，保留真实天井与空地。"""
    if geom_px is None or geom_px.is_empty or min_hole_px_area <= 0.0:
        return geom_px
    threshold = float(min_hole_px_area)
    if geom_px.geom_type == "Polygon":
        if not geom_px.interiors:
            return geom_px
        kept = [ring for ring in geom_px.interiors if Polygon(ring).area >= threshold]
        return geom_px if len(kept) == len(geom_px.interiors) else Polygon(geom_px.exterior, kept)
    if geom_px.geom_type == "MultiPolygon":
        changed = False
        rebuilt: List[Polygon] = []
        for poly in geom_px.geoms:
            if poly.is_empty:
                continue
            if not poly.interiors:
                rebuilt.append(poly)
                continue
            kept = [ring for ring in poly.interiors if Polygon(ring).area >= threshold]
            if len(kept) != len(poly.interiors):
                changed = True
                rebuilt.append(Polygon(poly.exterior, kept))
            else:
                rebuilt.append(poly)
        return MultiPolygon(rebuilt) if changed else geom_px
    return geom_px


def filter_thin_ribbons(
    geom_px: Any,
    min_half_width: float = MIN_RIBBON_HALF_WIDTH_PX,
) -> Tuple[Optional[Any], int]:
    """剔除像素坐标系下低半宽且低紧致度的细长包边条带与环形鬼影，保留紧凑小实体。"""
    if geom_px is None or geom_px.is_empty:
        return None, 0
    parts = [geom_px] if geom_px.geom_type == "Polygon" else (
        list(geom_px.geoms) if geom_px.geom_type == "MultiPolygon" else []
    )
    if not parts:
        return None, 0
    kept: List[Polygon] = []
    dropped = 0
    threshold = float(min_half_width)
    for part in parts:
        perim = float(part.length)
        if perim <= 0.0:
            dropped += 1
            continue
        area = float(part.area)
        compactness = (4.0 * math.pi * area) / (perim * perim)
        if (area / perim) < threshold and compactness < MIN_RIBBON_COMPACTNESS:
            dropped += 1
        else:
            kept.append(part)
    if not kept:
        return None, dropped
    return (kept[0] if len(kept) == 1 else MultiPolygon(kept)), dropped


def _detect_locked_corners(
    pts: np.ndarray,
    angle_deg: float = CORNER_LOCK_ANGLE_DEG,
    min_edge_px: float = CORNER_LOCK_MIN_EDGE_PX,
) -> np.ndarray:
    """识别相邻边夹角 < 125° 且两侧边长均 > 3 px 的尖锐建筑拐点。"""
    u = np.roll(pts, 1, axis=0) - pts
    v = np.roll(pts, -1, axis=0) - pts
    lu = np.linalg.norm(u, axis=1)
    lv = np.linalg.norm(v, axis=1)
    cos_a = np.clip(np.sum(u * v, axis=1) / np.maximum(lu * lv, 1e-12), -1.0, 1.0)
    angles = np.degrees(np.arccos(cos_a))
    return (angles < angle_deg) & (lu > min_edge_px) & (lv > min_edge_px)


def _snap_chamfered_corners(pts: np.ndarray) -> np.ndarray:
    """还原 5×5 圆盘开运算在 90° 建筑拐角处产生的短倒角边（正确处理首尾环绕对）。"""
    n = len(pts)
    if n < 5:
        return pts
    prev_pts = np.roll(pts, 1, axis=0)
    next_pts = np.roll(pts, -1, axis=0)
    next2_pts = np.roll(pts, -2, axis=0)
    e_prev_all = pts - prev_pts
    e_mid_all = next_pts - pts
    e_next_all = next2_pts - next_pts
    l_prev_all = np.linalg.norm(e_prev_all, axis=1)
    l_mid_all = np.linalg.norm(e_mid_all, axis=1)
    l_next_all = np.linalg.norm(e_next_all, axis=1)
    cand = (
        (l_mid_all <= CHAMFER_SNAP_MAX_LEN_PX)
        & (l_prev_all > CORNER_LOCK_MIN_EDGE_PX)
        & (l_next_all > CORNER_LOCK_MIN_EDGE_PX)
    )
    if not bool(cand.any()):
        return pts

    out: List[np.ndarray] = []
    consumed = set()
    replaced_zero = False
    for i in range(n):
        if i in consumed:
            continue
        p1 = pts[i]
        nxt_idx = (i + 1) % n
        if cand[i] and nxt_idx not in consumed and not (nxt_idx == 0 and replaced_zero):
            e_prev = e_prev_all[i]
            e_next = e_next_all[i]
            lp, ln = float(l_prev_all[i]), float(l_next_all[i])
            u = -e_prev / lp
            v = e_next / ln
            ang = math.degrees(math.acos(max(-1.0, min(1.0, float(np.dot(u, v))))))
            if CHAMFER_SNAP_MIN_ANGLE_DEG < ang < CHAMFER_SNAP_MAX_ANGLE_DEG:
                d1, d2 = e_prev, -e_next
                cross = float(d1[0] * d2[1] - d1[1] * d2[0])
                if abs(cross) > 1e-6:
                    p2 = pts[nxt_idx]
                    rhs = p2 - p1
                    t = float(rhs[0] * d2[1] - rhs[1] * d2[0]) / cross
                    inter = p1 + t * d1
                    if (
                        float(np.linalg.norm(inter - p1)) <= CHAMFER_SNAP_MAX_LEN_PX
                        and float(np.linalg.norm(inter - p2)) <= CHAMFER_SNAP_MAX_LEN_PX
                    ):
                        if nxt_idx == 0 and out:
                            out[0] = inter
                            replaced_zero = True
                        else:
                            out.append(inter)
                            consumed.add(nxt_idx)
                            if i == 0:
                                replaced_zero = True
                        continue
        out.append(p1)
    return np.asarray(out, dtype=np.float64) if len(out) >= 3 else pts


def smooth_ring_taubin(
    coords: Sequence[Sequence[float]],
    rounds: int = TAUBIN_ROUNDS,
    lam: float = TAUBIN_LAMBDA,
    mu: float = TAUBIN_MU,
    max_step_px: float = TAUBIN_MAX_STEP_PX,
) -> np.ndarray:
    """对单条闭合环执行短倒角还原与锁角等弧长截断 Taubin 保体积平滑。"""
    arr = np.asarray(coords, dtype=np.float64)
    if len(arr) >= 2 and np.allclose(arr[0], arr[-1]):
        pts = arr[:-1]
    else:
        pts = arr
    if len(pts) < 4:
        return arr if len(arr) < 3 else np.vstack([pts, pts[0:1]])

    pts = _snap_chamfered_corners(pts)
    if len(pts) < 4:
        return np.vstack([pts, pts[0:1]])

    locked = _detect_locked_corners(pts)
    cur = pts.copy()
    for _ in range(rounds):
        for factor in (lam, mu):
            u = np.roll(cur, 1, axis=0) - cur
            v = np.roll(cur, -1, axis=0) - cur
            lu = np.linalg.norm(u, axis=1)
            lv = np.linalg.norm(v, axis=1)
            step = np.minimum(np.minimum(lu, lv), max_step_px)
            p_eq = cur + u * (step / np.maximum(lu, 1e-9))[:, None]
            n_eq = cur + v * (step / np.maximum(lv, 1e-9))[:, None]
            nxt = cur + factor * (0.5 * (p_eq + n_eq) - cur)
            nxt[locked] = cur[locked]
            cur = nxt
    return np.vstack([cur, cur[0:1]])


def _smooth_polygon_rings(poly: Polygon) -> Tuple[Optional[Any], int]:
    ext = smooth_ring_taubin(poly.exterior.coords)
    if len(ext) < 4:
        return None, 0
    holes: List[np.ndarray] = []
    for interior in poly.interiors:
        ring_coords = smooth_ring_taubin(interior.coords)
        added = False
        if len(ring_coords) >= 4:
            ring = LinearRing(ring_coords)
            if ring.is_valid and not ring.is_empty and Polygon(ring).area > 0.0:
                holes.append(ring_coords)
                added = True
        if not added:
            orig_coords = np.asarray(interior.coords, dtype=np.float64)
            if len(orig_coords) >= 4:
                orig_ring = LinearRing(orig_coords)
                if orig_ring.is_valid and not orig_ring.is_empty and Polygon(orig_ring).area > 0.0:
                    holes.append(orig_coords)
    rebuilt: Optional[Any] = Polygon(ext, holes)
    repaired = 0
    if not rebuilt.is_valid:
        rebuilt = extract_polygonal(make_valid(rebuilt))
        repaired = 1
    return rebuilt, repaired


def smooth_and_simplify_pixel_geometry(
    geom_px: Any,
    *,
    smooth_contour: bool,
    simplify_px: float,
) -> Tuple[Optional[Any], int]:
    """像素坐标系三阶段保特征平滑管线：轻抽稀去台阶 → 锁角 Taubin 平滑 → 保拓扑终抽稀。"""
    if geom_px is None or geom_px.is_empty:
        return None, 0
    repaired = 0
    cur: Optional[Any] = geom_px

    if smooth_contour:
        pre: Optional[Any] = geom_px.simplify(PRE_SIMPLIFY_PX, preserve_topology=True)
        if pre is not None and not pre.is_empty and not pre.is_valid:
            pre = extract_polygonal(make_valid(pre))
            repaired += 1
        if pre is None or pre.is_empty:
            return None, repaired

        src_parts = [pre] if pre.geom_type == "Polygon" else (
            list(pre.geoms) if pre.geom_type == "MultiPolygon" else []
        )
        smoothed_parts: List[Polygon] = []
        for part in src_parts:
            poly_s, poly_rep = _smooth_polygon_rings(part)
            repaired += poly_rep
            if poly_s is None or poly_s.is_empty:
                continue
            if poly_s.geom_type == "Polygon":
                smoothed_parts.append(poly_s)
            elif poly_s.geom_type == "MultiPolygon":
                smoothed_parts.extend(p for p in poly_s.geoms if not p.is_empty)

        smoothed: Optional[Any] = None
        if smoothed_parts:
            smoothed = smoothed_parts[0] if len(smoothed_parts) == 1 else MultiPolygon(smoothed_parts)
        pre_area = float(pre.area)
        if smoothed is None or smoothed.is_empty or (pre_area > 0.0 and float(smoothed.area) < 0.25 * pre_area):
            cur = pre
        else:
            cur = smoothed
        if cur is not None and not cur.is_empty and not cur.is_valid:
            cur = extract_polygonal(make_valid(cur))
            repaired += 1

    if cur is None or cur.is_empty:
        return None, repaired
    if simplify_px > 0.0:
        cur = cur.simplify(float(simplify_px), preserve_topology=True)
    if cur is not None and not cur.is_empty and not cur.is_valid:
        cur = extract_polygonal(make_valid(cur))
        repaired += 1
    return (cur if (cur is not None and not cur.is_empty) else None), repaired


def build_parcel_instances(
    rgb: np.ndarray,
    alpha: Optional[np.ndarray],
    pixel_size_m: Sequence[float],
    config: Any,
    *,
    max_features: int,
    chunk_rows: int = 256,
) -> Tuple[np.ndarray, Dict[int, Dict[str, str]]]:
    """纯色闭合地块实例提取：4 邻域梯度 + HSV 饱和度 + 深色轮廓排除 → 互斥外扩吸收轮廓边。"""
    h, w = int(rgb.shape[0]), int(rgb.shape[1])
    s_ch, v_ch = compute_rgb_hsv_sat_val(rgb)
    chroma = v_ch - np.min(rgb, axis=-1).astype(np.int16)
    min_chroma = int(config.parcel_min_saturation * 0.55)
    grad = compute_local_gradient_4(rgb)
    opaque = (alpha >= int(config.alpha_threshold)) if alpha is not None else np.ones((h, w), dtype=bool)
    is_dark_border = (v_ch <= int(config.parcel_border_max_v)) & (s_ch <= 90)

    is_bg = np.zeros((h, w), dtype=bool)
    if config.background_colors:
        bg_protos = np.asarray([parse_hex_rgb(c) for c in config.background_colors], dtype=np.float32)
        tol_sq = float(config.color_tolerance) ** 2
        for y0 in range(0, h, chunk_rows):
            y1 = min(h, y0 + chunk_rows)
            diff = rgb[y0:y1].astype(np.float32)[:, :, None, :] - bg_protos[None, None, :, :]
            is_bg[y0:y1] = np.min(np.sum(diff * diff, axis=-1), axis=-1) <= tol_sq

    core_mask = (
        opaque
        & (~is_dark_border)
        & (~is_bg)
        & (s_ch >= int(config.parcel_min_saturation))
        & (chroma >= min_chroma)
        & (grad <= int(config.parcel_flat_tol))
    )
    if not bool(core_mask.any()):
        return np.zeros((h, w), dtype=np.int32), {}

    px_area_m2 = float(pixel_size_m[0]) * float(pixel_size_m[1]) if len(pixel_size_m) == 2 else 0.0
    min_core_px = (
        max(12, min(128, int((float(config.min_area_m2) / px_area_m2) * 0.7)))
        if (config.min_area_m2 > 0.0 and px_area_m2 > 0.0)
        else 12
    )
    sieved_core = sieve(core_mask.astype(np.int32), size=min_core_px, connectivity=4)
    if not bool((sieved_core > 0).any()):
        return np.zeros((h, w), dtype=np.int32), {}

    geom_items: List[Tuple[Dict[str, Any], int]] = []
    pid = 0
    for geom_dict, raw_val in shapes(
        sieved_core.astype(np.uint8),
        mask=(sieved_core > 0),
        connectivity=4,
        transform=Affine.identity(),
    ):
        if int(raw_val) <= 0:
            continue
        pid += 1
        if pid > max_features:
            raise ValueError(f"识别地块实例超过 {max_features} 个上限，请提高饱和度或最小面积阈值")
        geom_items.append((geom_dict, pid))

    if not geom_items:
        return np.zeros((h, w), dtype=np.int32), {}

    instance_map = rasterize(
        geom_items,
        out_shape=(h, w),
        fill=0,
        dtype=np.int32,
        all_touched=False,
    )
    max_pid = pid
    flat_ids = instance_map.ravel()
    counts = np.bincount(flat_ids, minlength=max_pid + 1).astype(np.float64)
    mean_rgb = np.zeros((max_pid + 1, 3), dtype=np.float32)
    valid_pids = counts > 0
    valid_pids[0] = False
    for ch in range(3):
        sums = np.bincount(flat_ids, weights=rgb[..., ch].ravel().astype(np.float64), minlength=max_pid + 1)
        mean_rgb[valid_pids, ch] = (sums[valid_pids] / counts[valid_pids]).astype(np.float32)

    expand_rounds = int(config.parcel_border_expand_px)
    if expand_rounds > 0:
        expand_sat_floor = max(20, int(config.parcel_min_saturation * 0.45))
        expand_chroma_floor = int(config.parcel_min_saturation * 0.25)
        can_absorb = opaque & (~is_bg) & (is_dark_border | ((s_ch >= expand_sat_floor) & (chroma >= expand_chroma_floor)))
        for _ in range(expand_rounds):
            padded = np.pad(instance_map, 1, mode="constant", constant_values=0)
            up = padded[0:h, 1:w + 1]
            down = padded[2:h + 2, 1:w + 1]
            left = padded[1:h + 1, 0:w]
            right = padded[1:h + 1, 2:w + 2]
            frontier = (instance_map == 0) & can_absorb & ((up > 0) | (down > 0) | (left > 0) | (right > 0))
            ys, xs = np.nonzero(frontier)
            if ys.size == 0:
                break
            px_rgb = rgb[ys, xs].astype(np.float32)
            best_pid = np.zeros(ys.size, dtype=np.int32)
            best_dist = np.full(ys.size, np.inf, dtype=np.float32)
            for nb in (up[ys, xs], down[ys, xs], left[ys, xs], right[ys, xs]):
                nz = nb > 0
                if not bool(nz.any()):
                    continue
                diff = px_rgb[nz] - mean_rgb[nb[nz]]
                dist = np.sum(diff * diff, axis=-1)
                cur_d = best_dist[nz]
                cur_p = best_pid[nz]
                take = (dist < cur_d) | ((dist == cur_d) & (nb[nz] < cur_p))
                if bool(take.any()):
                    nz_idx = np.nonzero(nz)[0][take]
                    best_dist[nz_idx] = dist[take]
                    best_pid[nz_idx] = nb[nz][take]
            instance_map[ys, xs] = best_pid

    class_meta: Dict[int, Dict[str, str]] = {}
    for cid in range(1, max_pid + 1):
        if counts[cid] <= 0:
            continue
        class_meta[cid] = {
            "class": config.parcel_class_id,
            "class_cn": config.parcel_class_cn or config.parcel_class_id,
            "source_color": rgb_to_hex(mean_rgb[cid]),
        }
    return instance_map, class_meta
