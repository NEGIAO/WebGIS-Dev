# -*- coding: utf-8 -*-
"""大范围分幅上传智能匹配与双策略无缝融合拼接引擎（由 grid_engine.py 拆出）。"""

from __future__ import annotations

import io
import json
import logging
import os
import re
import zipfile
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageOps
from rasterio.io import MemoryFile
from rasterio.transform import Affine

from core.log_sanitizer import sanitize_log_text
from .georef_engine import (
    ALLOWED_PIL_FORMATS,
    MAX_IMAGE_EDGE,
    _inspect_png_truncation,
    _transparency_state,
    _validate_png_pixel_stream,
)
from .grid_engine import (
    MAX_GRID_DIM,
    MAX_GRID_MANIFEST_BYTES,
    MAX_GRID_TILES,
    MAX_GRID_UPLOAD_TOTAL_BYTES,
    MAX_GRID_ZIP_ENTRIES,
    MAX_MOSAIC_EDGE,
    GridManifest,
    GridTileSpec,
    _IMAGE_EXTS,
    _TILE_RC_RE,
    _safe_grid_stem,
    build_preview_data_url,
    resolve_blend_mode,
)
from .metadata import GeorefMetadata, compute_export_dimensions, parse_metadata

logger = logging.getLogger(__name__)

def _safe_zip_member_name(name: str) -> Optional[str]:
    norm = name.replace("\\", "/")
    if norm.startswith("/") or ".." in norm.split("/") or norm.endswith("/"):
        return None
    if norm.startswith("__MACOSX/"):
        return None
    return norm


def _read_zip_safely(zip_bytes: bytes, *, allowed_exts: Tuple[str, ...]) -> List[Tuple[str, bytes]]:
    results: List[Tuple[str, bytes]] = []
    total_bytes = 0
    try:
        with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_GRID_ZIP_ENTRIES * 2:
                raise ValueError(f"ZIP 条目数量超过上限（最多 {MAX_GRID_ZIP_ENTRIES} 个有效文件）")
            for info in infos:
                if info.is_dir():
                    continue
                safe_name = _safe_zip_member_name(info.filename)
                if safe_name is None:
                    raise ValueError("ZIP 包含非法路径条目，已拒绝")
                leaf = os.path.basename(safe_name)
                if not leaf.lower().endswith(allowed_exts):
                    continue
                if info.file_size < 0 or total_bytes + info.file_size > MAX_GRID_UPLOAD_TOTAL_BYTES:
                    raise ValueError("ZIP 解压总大小超过 128MB 上限")
                data = zf.read(info)
                total_bytes += len(data)
                if total_bytes > MAX_GRID_UPLOAD_TOTAL_BYTES:
                    raise ValueError("ZIP 解压总大小超过 128MB 上限")
                results.append((leaf, data))
                if len(results) > MAX_GRID_ZIP_ENTRIES:
                    raise ValueError(f"ZIP 内有效文件数超过 {MAX_GRID_ZIP_ENTRIES} 个上限")
    except zipfile.BadZipFile as exc:
        raise ValueError("ZIP 文件损坏或格式无效") from exc
    return results


def _try_parse_manifest(raw: bytes) -> GridManifest:
    if len(raw) > MAX_GRID_MANIFEST_BYTES:
        raise ValueError("分幅清单超过 2MB 上限")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("分幅清单不是合法的 UTF-8 JSON") from exc
    manifest = GridManifest.model_validate(data)
    manifest.parent_metadata.validate_bounds()
    for tile in manifest.tiles:
        tile.metadata.validate_bounds()
    if len(manifest.tiles) > MAX_GRID_TILES:
        raise ValueError(f"分幅清单子图数超过 {MAX_GRID_TILES} 幅上限")
    # 防止恶意清单声明超大画布触发内存放大（np.zeros / resize）
    if manifest.mosaic_w > MAX_MOSAIC_EDGE or manifest.mosaic_h > MAX_MOSAIC_EDGE:
        raise ValueError(f"分幅清单画布尺寸超过 {MAX_MOSAIC_EDGE}px 上限")
    return manifest


def _try_read_embedded_georef(raw: bytes) -> Optional[GeorefMetadata]:
    try:
        with Image.open(io.BytesIO(raw), formats=ALLOWED_PIL_FORMATS) as img:
            raw_meta = img.info.get("georef")
        return parse_metadata(raw_meta) if raw_meta else None
    except Exception:
        return None


def _extent_close(a: GeorefMetadata, b: GeorefMetadata) -> bool:
    tol_x = max(1e-3, b.width_m * 0.02)
    tol_y = max(1e-3, b.height_m * 0.02)
    return (
        abs(a.x0 - b.x0) <= tol_x and abs(a.y0 - b.y0) <= tol_y
        and abs(a.width_m - b.width_m) <= tol_x and abs(a.height_m - b.height_m) <= tol_y
    )


def _synthesize_manifest_from_metas(items: List[Tuple[str, bytes, GeorefMetadata]]) -> Tuple[GridManifest, Dict[str, bytes]]:
    """无 manifest 时根据多张带坐标子图自动推断网格并构造临时 manifest。"""
    if len(items) < 2:
        raise ValueError("未提供 manifest.georef-grid.json，且可识别坐标的子图不足 2 张")
    crs0 = items[0][2].crs.strip().upper()
    if any(m.crs.strip().upper() != crs0 for _, _, m in items):
        raise ValueError("无 manifest 拼接时所有子图必须具有相同坐标系")
    min_x = min(m.x0 for _, _, m in items)
    max_x = max(m.x0 + m.width_m for _, _, m in items)
    max_y = max(m.y0 for _, _, m in items)
    min_y = min(m.y0 - m.height_m for _, _, m in items)
    parent = GeorefMetadata(
        version=1, crs=items[0][2].crs, crs_wkt=items[0][2].crs_wkt,
        x0=min_x, y0=max_y, width_m=max_x - min_x, height_m=max_y - min_y,
        out_w=max(m.out_w for _, _, m in items), out_h=max(m.out_h for _, _, m in items),
        bbox_4326=[], basemap_name="auto_mosaic", exported_at="",
    )
    parent.validate_bounds()
    specs: List[GridTileSpec] = []
    matched: Dict[str, bytes] = {}
    for idx, (fname, data, meta) in enumerate(items, start=1):
        tid = f"t{idx:02d}"
        stem = _safe_grid_stem(re.sub(r"\.[^.]+$", "", fname), tid)
        specs.append(GridTileSpec(
            tile_id=tid, row=1, col=min(idx, MAX_GRID_DIM),
            stem=stem, image_filename=fname, metadata_filename=f"{stem}.georef.json",
            core_extent=list(meta.extent()), metadata=meta,
        ))
        matched[tid] = data
    # 临时 manifest 允许 row/col 在合成场景下超过 grid_cols*grid_rows
    manifest = GridManifest(
        grid_cols=min(MAX_GRID_DIM, len(items)), grid_rows=1,
        overlap_ratio=0.0, parent_metadata=parent,
        mosaic_w=parent.out_w, mosaic_h=parent.out_h, tiles=specs,
    )
    return manifest, matched


def match_uploaded_grid_tiles(
    image_uploads: Sequence[Tuple[str, bytes]],
    manifest_bytes: Optional[bytes] = None,
    manifest_filename: str = "",
    sidecar_uploads: Optional[Sequence[Tuple[str, bytes]]] = None,
) -> Tuple[GridManifest, Dict[str, bytes]]:
    """将用户上传的多张图片/ZIP 与 manifest 或 sidecar 进行多策略智能匹配。"""
    images: List[Tuple[str, bytes]] = []
    extracted_manifest: Optional[bytes] = None
    sidecar_map: Dict[str, GeorefMetadata] = {}

    if manifest_bytes:
        if manifest_filename.lower().endswith(".zip") or manifest_bytes.startswith(b"PK\x03\x04"):
            found = _read_zip_safely(manifest_bytes, allowed_exts=(".json",))
            hit = next((d for n, d in found if "manifest" in n.lower() and n.lower().endswith(".json")), None)
            if hit is None:
                raise ValueError("清单 ZIP 中未找到 manifest.georef-grid.json")
            extracted_manifest = hit
        else:
            extracted_manifest = manifest_bytes

    for fname, raw in sidecar_uploads or ():
        try:
            key = re.sub(r"\.georef\.json$|\.json$", "", os.path.basename(fname), flags=re.IGNORECASE).lower()
            sidecar_map[key] = parse_metadata(raw)
        except Exception:
            continue

    total_img_bytes = 0
    for fname, raw in image_uploads:
        leaf = os.path.basename(fname or "tile.png")
        if leaf.lower().endswith(".zip") or raw.startswith(b"PK\x03\x04"):
            if extracted_manifest is None:
                try:
                    m_hits = _read_zip_safely(raw, allowed_exts=(".json",))
                    extracted_manifest = next((d for n, d in m_hits if "manifest" in n.lower()), None)
                except ValueError:
                    raise
            zipped_imgs = _read_zip_safely(raw, allowed_exts=_IMAGE_EXTS)
            for zn, zd in zipped_imgs:
                total_img_bytes += len(zd)
                if total_img_bytes > MAX_GRID_UPLOAD_TOTAL_BYTES:
                    raise ValueError("上传子图总大小超过 128MB 上限")
                images.append((zn, zd))
        else:
            total_img_bytes += len(raw)
            if total_img_bytes > MAX_GRID_UPLOAD_TOTAL_BYTES:
                raise ValueError("上传子图总大小超过 128MB 上限")
            images.append((leaf, raw))

    if not images:
        raise ValueError("未检测到有效子图文件（支持 PNG / JPEG / WebP 或含子图的 ZIP）")

    if extracted_manifest is None:
        meta_items: List[Tuple[str, bytes, GeorefMetadata]] = []
        for fname, raw in images:
            stem_key = re.sub(r"\.[^.]+$", "", fname).lower()
            meta = sidecar_map.get(stem_key) or _try_read_embedded_georef(raw)
            if meta is not None:
                meta_items.append((fname, raw, meta))
        return _synthesize_manifest_from_metas(meta_items)

    manifest = _try_parse_manifest(extracted_manifest)
    by_rc = {(t.row, t.col): t for t in manifest.tiles}
    matched: Dict[str, bytes] = {}
    used_indices: set[int] = set()

    # 策略 1：文件名正则 rXX_cYY
    for idx, (fname, raw) in enumerate(images):
        m = _TILE_RC_RE.search(fname)
        if m:
            key = (int(m.group(1)), int(m.group(2)))
            spec = by_rc.get(key)
            if spec and spec.tile_id not in matched:
                matched[spec.tile_id] = raw
                used_indices.add(idx)

    # 策略 2：与 manifest tile.stem 精确或前缀匹配
    for idx, (fname, raw) in enumerate(images):
        if idx in used_indices:
            continue
        base = re.sub(r"\.[^.]+$", "", fname).lower()
        for spec in manifest.tiles:
            if spec.tile_id in matched:
                continue
            s_low = spec.stem.lower()
            if base == s_low or base.startswith(s_low) or s_low in base:
                matched[spec.tile_id] = raw
                used_indices.add(idx)
                break

    # 策略 3 & 4：内嵌 georef tEXt 或 sidecar 地理范围匹配
    for idx, (fname, raw) in enumerate(images):
        if idx in used_indices:
            continue
        stem_key = re.sub(r"\.[^.]+$", "", fname).lower()
        meta = sidecar_map.get(stem_key) or _try_read_embedded_georef(raw)
        if meta is None:
            continue
        for spec in manifest.tiles:
            if spec.tile_id in matched:
                continue
            if _extent_close(meta, spec.metadata):
                matched[spec.tile_id] = raw
                used_indices.add(idx)
                break

    if not matched:
        raise ValueError("未能将任何上传图片匹配到分幅清单，请确认保留文件名中的 rXX_cYY 编号")
    return manifest, matched


def _decode_tile_image(raw: bytes) -> Tuple[np.ndarray, bool]:
    truncated, repaired, detail = _inspect_png_truncation(raw)
    if truncated and repaired is None:
        logger.warning("分幅子图被截断：%s", sanitize_log_text(detail))
        raise ValueError("某幅子图不完整，请重新生成或上传")
    if repaired is not None:
        raw = repaired
    with Image.open(io.BytesIO(raw), formats=ALLOWED_PIL_FORMATS) as opened:
        if opened.width <= 0 or opened.height <= 0 or opened.width > MAX_IMAGE_EDGE or opened.height > MAX_IMAGE_EDGE:
            raise ValueError(f"子图尺寸超出 {MAX_IMAGE_EDGE}px 上限")
        _validate_png_pixel_stream(raw)
        img = ImageOps.exif_transpose(opened)
        has_alpha, unverified = _transparency_state(opened, img)
        if has_alpha:
            arr = np.asarray(img.convert("RGBA"), dtype=np.uint8)
            if unverified or bool((arr[..., 3] < 255).any()):
                return arr, True
            return arr[..., :3].copy(), False
        return np.asarray(img.convert("RGB"), dtype=np.uint8), False


def _apply_narrow_ramp(arr: np.ndarray, center: int, half: int, *, rising: bool) -> None:
    """围绕核心缝 center ± half 执行居中窄带余弦过渡；超出外侧置 0 消除 AI 位移重影。"""
    n = len(arr)
    start = max(0, center - half)
    end = min(n, center + half)
    if rising:
        if start > 0:
            arr[:start] = 0.0
        if end > start:
            t = (np.arange(end - start, dtype=np.float32) + 0.5) / float(end - start)
            arr[start:end] = np.minimum(arr[start:end], 0.5 * (1.0 - np.cos(np.pi * t)))
    else:
        if end < n:
            arr[end:] = 0.0
        if end > start:
            t = (np.arange(end - start, dtype=np.float32) + 0.5) / float(end - start)
            arr[start:end] = np.minimum(arr[start:end], 0.5 * (1.0 + np.cos(np.pi * t)))


def _build_feather_weights(
    w: int, h: int,
    core_l: int, core_r: int, core_t: int, core_b: int,
    ov_l: int, ov_r: int, ov_t: int, ov_b: int,
) -> np.ndarray:
    """生成居中于 core 边界的窄带余弦羽化权重图（总过渡带 12–32 px，保留重叠区仅作色彩均衡）。"""
    wx = np.ones(w, dtype=np.float32)
    if ov_l > 0:
        _apply_narrow_ramp(wx, core_l, min(ov_l, max(6, min(16, ov_l // 4))), rising=True)
    if ov_r > 0:
        _apply_narrow_ramp(wx, core_r, min(ov_r, max(6, min(16, ov_r // 4))), rising=False)
    wy = np.ones(h, dtype=np.float32)
    if ov_t > 0:
        _apply_narrow_ramp(wy, core_t, min(ov_t, max(6, min(16, ov_t // 4))), rising=True)
    if ov_b > 0:
        _apply_narrow_ramp(wy, core_b, min(ov_b, max(6, min(16, ov_b // 4))), rising=False)
    return np.outer(wy, wx)


def _harmonize_tile_offsets(
    placed: Dict[str, Dict[str, Any]],
    *,
    canvas_w: int = 0,
    canvas_h: int = 0,
    max_shift: float = 12.0,
    iterations: int = 3,
) -> Dict[str, np.ndarray]:
    """基于相邻重叠区 RGB 均值差执行 Jacobi 平滑（限定于父画布有效交集，避开外侧 Halo 伪影）。"""
    ids = list(placed.keys())
    offsets = {tid: np.zeros(3, dtype=np.float32) for tid in ids}
    if len(ids) < 2:
        return offsets
    diffs: Dict[Tuple[str, str], np.ndarray] = {}
    for i in range(len(ids)):
        ti = ids[i]
        pi = placed[ti]
        ax0, ay0, ax1, ay1 = pi["rect"]
        ai = pi["rgb"]
        for j in range(i + 1, len(ids)):
            tj = ids[j]
            pj = placed[tj]
            bx0, by0, bx1, by1 = pj["rect"]
            ox0, oy0 = max(ax0, bx0), max(ay0, by0)
            ox1, oy1 = min(ax1, bx1), min(ay1, by1)
            if canvas_w > 0 and canvas_h > 0:
                ox0, oy0 = max(ox0, 0), max(oy0, 0)
                ox1, oy1 = min(ox1, canvas_w), min(oy1, canvas_h)
            if ox1 - ox0 < 4 or oy1 - oy0 < 4:
                continue
            ov_a = ai[oy0 - ay0:oy1 - ay0, ox0 - ax0:ox1 - ax0].astype(np.float32)
            ov_b = pj["rgb"][oy0 - by0:oy1 - by0, ox0 - bx0:ox1 - bx0].astype(np.float32)
            # 均值差 = B - A：让 A 向 B 靠拢需加 +diff/2，B 向 A 靠拢需加 -diff/2
            d = (ov_b.mean(axis=(0, 1)) - ov_a.mean(axis=(0, 1)))
            diffs[(ti, tj)] = d
            diffs[(tj, ti)] = -d
    if not diffs:
        return offsets
    for _ in range(iterations):
        next_offsets: Dict[str, np.ndarray] = {}
        for tid in ids:
            acc = np.zeros(3, dtype=np.float32)
            deg = 0
            for other in ids:
                if (tid, other) in diffs:
                    acc += offsets[other] + diffs[(tid, other)]
                    deg += 1
            raw_shift = (acc / float(deg)) if deg > 0 else np.zeros(3, dtype=np.float32)
            next_offsets[tid] = np.clip(raw_shift, -max_shift, max_shift)
        # 零均值化，保持整景整体亮度不发生漂移
        mean_shift = np.mean(np.stack(list(next_offsets.values()), axis=0), axis=0)
        for tid in ids:
            offsets[tid] = np.clip(next_offsets[tid] - mean_shift, -max_shift, max_shift)
    return offsets


def _snap_axis_edges(
    coords: Sequence[float],
    origin: float,
    span: float,
    size_px: int,
    *,
    invert: bool = False,
    clamp: bool = True,
) -> List[Tuple[float, int]]:
    """对共享格网线坐标一次性取整；外扩 Halo 矩形传 `clamp=False` 保留负/超界像素坐标避免比例畸变。"""
    tol = max(1e-6, abs(span) * 1e-6)
    unique: List[float] = []
    for val in sorted(coords):
        if not unique or abs(val - unique[-1]) > tol:
            unique.append(val)
    mapped: List[Tuple[float, int]] = []
    for val in unique:
        frac = (origin - val) / span if invert else (val - origin) / span
        if clamp:
            if frac <= 1e-6:
                px = 0
            elif frac >= 1.0 - 1e-6:
                px = size_px
            else:
                px = max(0, min(size_px, int(round(frac * size_px))))
        else:
            px = int(round(frac * size_px))
        mapped.append((val, px))
    return mapped


def _lookup_edge_px(table: Sequence[Tuple[float, int]], value: float) -> int:
    return min(table, key=lambda item: abs(item[0] - value))[1]


def _build_shared_core_pixel_rects(
    manifest: GridManifest,
    cw: int,
    ch: int,
) -> Dict[str, Tuple[int, int, int, int]]:
    """为所有子图构造共享整数边界的核心像素矩形 `[cx0, cy0, cx1, cy1]`。"""
    p = manifest.parent_metadata
    xs: List[float] = [p.x0, p.x0 + p.width_m]
    ys: List[float] = [p.y0 - p.height_m, p.y0]
    for spec in manifest.tiles:
        cl, cb, cr, ct = spec.core_extent
        xs.extend((cl, cr))
        ys.extend((cb, ct))
    x_table = _snap_axis_edges(xs, p.x0, p.width_m, cw, invert=False)
    y_table = _snap_axis_edges(ys, p.y0, p.height_m, ch, invert=True)
    rects: Dict[str, Tuple[int, int, int, int]] = {}
    for spec in manifest.tiles:
        cl, cb, cr, ct = spec.core_extent
        cx0 = _lookup_edge_px(x_table, cl)
        cx1 = max(cx0 + 1, min(cw, _lookup_edge_px(x_table, cr)))
        cy0 = _lookup_edge_px(y_table, ct)
        cy1 = max(cy0 + 1, min(ch, _lookup_edge_px(y_table, cb)))
        rects[spec.tile_id] = (cx0, cy0, cx1, cy1)
    return rects


def _compute_exact_mosaic_size(
    manifest: GridManifest,
    decoded: Dict[str, Tuple[np.ndarray, bool]],
    spec_map: Dict[str, GridTileSpec],
    densities_x: Sequence[float],
    densities_y: Sequence[float],
) -> Tuple[int, int]:
    """计算唯一精确拼接画布 `(cw, ch)`（单次取整、严守标准画幅比例、无重缩放时原样对齐 manifest）。"""
    parent = manifest.parent_metadata
    all_match_ref = all(
        arr.shape[1] == spec_map[tid].metadata.out_w and arr.shape[0] == spec_map[tid].metadata.out_h
        for tid, (arr, _) in decoded.items()
    )
    if all_match_ref and manifest.mosaic_w > 0 and manifest.mosaic_h > 0:
        return int(manifest.mosaic_w), int(manifest.mosaic_h)
    px_per_m = max(max(densities_x), max(densities_y))
    native_long_px = max(parent.width_m, parent.height_m) * px_per_m
    return compute_export_dimensions(
        parent.width_m, parent.height_m, MAX_MOSAIC_EDGE, native_long_px, manifest.aspect_ratio
    )


def stitch_grid_to_geotiff(
    matched_tiles: Dict[str, bytes],
    manifest: GridManifest,
    blend_mode: str = "auto",
    task_preset: str = "",
) -> Dict[str, Any]:
    """将已匹配子图按坐标精确拼接并回注为一张无损 GeoTIFF。"""
    if not matched_tiles:
        raise ValueError("没有可拼接的子图数据")
    mode_used = resolve_blend_mode(blend_mode, task_preset)
    parent = manifest.parent_metadata
    parent.validate_bounds()

    decoded: Dict[str, Tuple[np.ndarray, bool]] = {}
    any_alpha = False
    densities_x: List[float] = []
    densities_y: List[float] = []
    spec_map = {t.tile_id: t for t in manifest.tiles}
    for tid, raw in matched_tiles.items():
        spec = spec_map.get(tid)
        if spec is None:
            continue
        arr, has_alpha = _decode_tile_image(raw)
        decoded[tid] = (arr, has_alpha)
        any_alpha = any_alpha or has_alpha
        densities_x.append(arr.shape[1] / spec.metadata.width_m)
        densities_y.append(arr.shape[0] / spec.metadata.height_m)

    if not decoded:
        raise ValueError("没有与清单匹配的有效子图")

    cw, ch = _compute_exact_mosaic_size(manifest, decoded, spec_map, densities_x, densities_y)
    if cw <= 0 or ch <= 0 or cw > MAX_MOSAIC_EDGE or ch > MAX_MOSAIC_EDGE:
        raise ValueError(f"拼接画布尺寸 {cw}×{ch} 超出 {MAX_MOSAIC_EDGE}px 上限")
    core_rects = _build_shared_core_pixel_rects(manifest, cw, ch)
    missing_tiles = [t.tile_id for t in manifest.tiles if t.tile_id not in decoded]
    output_rgba = any_alpha or bool(missing_tiles)

    # 共享外边界表（clamp=False）：保留对称 Halo 负坐标/超界像素坐标，先等比落位再裁回父画布 [0, cw)×[0, ch)
    ext_xs: List[float] = [parent.x0, parent.x0 + parent.width_m]
    ext_ys: List[float] = [parent.y0 - parent.height_m, parent.y0]
    for tid in decoded:
        ml, mb, mr, mt = spec_map[tid].metadata.extent()
        ext_xs.extend((ml, mr))
        ext_ys.extend((mb, mt))
    ext_x_table = _snap_axis_edges(ext_xs, parent.x0, parent.width_m, cw, invert=False, clamp=False)
    ext_y_table = _snap_axis_edges(ext_ys, parent.y0, parent.height_m, ch, invert=True, clamp=False)

    placed: Dict[str, Dict[str, Any]] = {}
    resamp = Image.Resampling.NEAREST if mode_used == "center_crop" else Image.Resampling.LANCZOS
    for tid, (arr, has_alpha) in decoded.items():
        spec = spec_map[tid]
        ml, mb, mr, mt = spec.metadata.extent()
        x0 = _lookup_edge_px(ext_x_table, ml)
        x1 = max(x0 + 1, _lookup_edge_px(ext_x_table, mr))
        y0 = _lookup_edge_px(ext_y_table, mt)
        y1 = max(y0 + 1, _lookup_edge_px(ext_y_table, mb))
        tw, th = x1 - x0, y1 - y0
        if tw > 2 * MAX_MOSAIC_EDGE or th > 2 * MAX_MOSAIC_EDGE:
            raise ValueError(f"子图 {tid} 的坐标范围与父画布不一致，拒绝拼接")
        if arr.shape[1] != tw or arr.shape[0] != th:
            img_mode = "RGBA" if has_alpha else "RGB"
            resized = np.asarray(Image.fromarray(arr, mode=img_mode).resize((tw, th), resamp), dtype=np.uint8)
        else:
            resized = arr
        rgb = resized[..., :3]
        alpha = resized[..., 3] if has_alpha else np.full((th, tw), 255, dtype=np.uint8)
        placed[tid] = {"spec": spec, "rect": (x0, y0, x1, y1), "rgb": rgb, "alpha": alpha}

    if mode_used == "center_crop":
        canvas_rgb = np.zeros((ch, cw, 3), dtype=np.uint8)
        canvas_a = np.zeros((ch, cw), dtype=np.uint8)
        for tid, item in placed.items():
            x0, y0, x1, y1 = item["rect"]
            scx0, scy0, scx1, scy1 = core_rects[tid]
            cx0 = max(0, x0, min(x1 - 1, scx0))
            cx1 = min(cw, max(cx0 + 1, min(x1, scx1)))
            cy0 = max(0, y0, min(y1 - 1, scy0))
            cy1 = min(ch, max(cy0 + 1, min(y1, scy1)))
            if cx1 <= cx0 or cy1 <= cy0:
                continue
            canvas_rgb[cy0:cy1, cx0:cx1] = item["rgb"][cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0]
            canvas_a[cy0:cy1, cx0:cx1] = item["alpha"][cy0 - y0:cy1 - y0, cx0 - x0:cx1 - x0]
        final_arr = np.dstack((canvas_rgb, canvas_a)) if output_rgba else canvas_rgb
    else:
        offsets = _harmonize_tile_offsets(placed, canvas_w=cw, canvas_h=ch, max_shift=12.0, iterations=8)
        acc_rgb = np.zeros((ch, cw, 3), dtype=np.float32)
        acc_a = np.zeros((ch, cw), dtype=np.float32)
        acc_w = np.zeros((ch, cw), dtype=np.float32)
        acc_w_geom = np.zeros((ch, cw), dtype=np.float32)
        present_rc = {(item["spec"].row, item["spec"].col) for item in placed.values()}
        for tid, item in placed.items():
            spec = item["spec"]
            x0, y0, x1, y1 = item["rect"]
            tw, th = x1 - x0, y1 - y0
            ix0, iy0 = max(0, x0), max(0, y0)
            ix1, iy1 = min(cw, x1), min(ch, y1)
            if ix1 <= ix0 or iy1 <= iy0:
                continue
            cx0, cy0, cx1, cy1 = core_rects[tid]
            ov_l = max(0, cx0 - x0) if (spec.row, spec.col - 1) in present_rc else 0
            ov_r = max(0, x1 - cx1) if (spec.row, spec.col + 1) in present_rc else 0
            ov_t = max(0, cy0 - y0) if (spec.row - 1, spec.col) in present_rc else 0
            ov_b = max(0, y1 - cy1) if (spec.row + 1, spec.col) in present_rc else 0
            w_map = _build_feather_weights(
                tw, th, cx0 - x0, cx1 - x0, cy0 - y0, cy1 - y0, ov_l, ov_r, ov_t, ov_b,
            )
            sx0, sy0, sx1, sy1 = ix0 - x0, iy0 - y0, ix1 - x0, iy1 - y0
            w_sl = w_map[sy0:sy1, sx0:sx1]
            a_sl = item["alpha"][sy0:sy1, sx0:sx1].astype(np.float32)
            # 尊重子图自身透明像素权重（透明区不污染相邻实心区）
            eff_w = w_sl * (a_sl / 255.0)
            rgb_adj = np.clip(item["rgb"][sy0:sy1, sx0:sx1].astype(np.float32) + offsets[tid], 0.0, 255.0)
            acc_rgb[iy0:iy1, ix0:ix1] += rgb_adj * eff_w[..., None]
            acc_a[iy0:iy1, ix0:ix1] += a_sl * w_sl
            acc_w[iy0:iy1, ix0:ix1] += eff_w
            acc_w_geom[iy0:iy1, ix0:ix1] += w_sl
        valid = acc_w > 1e-6
        canvas_rgb = np.zeros((ch, cw, 3), dtype=np.uint8)
        canvas_rgb[valid] = np.clip(np.rint(acc_rgb[valid] / acc_w[valid, None]), 0, 255).astype(np.uint8)
        if output_rgba:
            geom_valid = acc_w_geom > 1e-6
            canvas_a = np.zeros((ch, cw), dtype=np.uint8)
            canvas_a[geom_valid] = np.clip(np.rint(acc_a[geom_valid] / acc_w_geom[geom_valid]), 0, 255).astype(np.uint8)
            final_arr = np.dstack((canvas_rgb, canvas_a))
        else:
            final_arr = canvas_rgb

    band_count = 4 if output_rgba else 3
    sx = parent.width_m / float(cw)
    sy = parent.height_m / float(ch)
    transform = Affine(sx, 0.0, parent.x0, 0.0, -sy, parent.y0)
    profile: Dict[str, Any] = {
        "driver": "GTiff", "width": cw, "height": ch, "count": band_count, "dtype": "uint8",
        "crs": parent.crs_wkt or parent.crs, "transform": transform,
        "compress": "LZW", "predictor": 2, "photometric": "RGB",
    }
    if output_rgba:
        profile["alpha"] = "yes"
    if cw >= 256 and ch >= 256:
        profile.update(tiled=True, blockxsize=256, blockysize=256)
    if cw * ch > 20_000_000:
        profile["BIGTIFF"] = "IF_SAFER"

    with MemoryFile() as mem:
        with mem.open(**profile) as dst:
            dst.write(np.transpose(final_arr, (2, 0, 1)))
        tif_bytes = mem.read()

    with MemoryFile(tif_bytes) as chk, chk.open() as ds:
        actual = (ds.bounds.left, ds.bounds.bottom, ds.bounds.right, ds.bounds.top)
        drift = max(abs(a - b) for a, b in zip(actual, parent.extent()))
        if drift > 1e-6:
            raise RuntimeError(f"拼接后 GeoTIFF 范围校验失败，最大偏差 {drift:.9f}")

    preview_url, preview_png = build_preview_data_url(final_arr)
    return {
        "tif_bytes": tif_bytes, "width": cw, "height": ch, "band_count": band_count,
        "alpha_preserved": output_rgba, "blend_mode_used": mode_used,
        "matched_tiles": len(decoded), "total_tiles": len(manifest.tiles),
        "missing_tiles": missing_tiles, "extent_drift": drift,
        "preview_data_url": preview_url, "preview_png_bytes": preview_png,
    }
