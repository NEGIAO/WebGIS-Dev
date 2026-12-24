"""空间聚合分析（在 EPSG:3857 下执行，网格大小单位：米）"""

import logging
import math

import numpy as np
from shapely.geometry import box, Polygon, mapping
from shapely import STRtree

from ..utils import MAX_GRID_CELLS

logger = logging.getLogger(__name__)


def _box_geojson(x0: float, y0: float, x1: float, y1: float) -> dict:
    """直接构造与 shapely.geometry.mapping(box(x0, y0, x1, y1)) 完全一致的 Polygon dict。"""
    return {
        "type": "Polygon",
        "coordinates": (((x1, y0), (x1, y1), (x0, y1), (x0, y0), (x1, y0)),),
    }


def do_spatial_aggregation(
    geoms_a: list,
    bbox: list,
    grid_type: str = "grid",
    grid_size: float = 500.0,
) -> dict:
    """空间聚合分析（网格化/蜂窝化）
    输入几何和 bbox 均已在 EPSG:3857 下，grid_size 单位为米。
    在指定 bbox 范围内生成方格网或六边形网格，统计每个网格内包含的点数。
    """
    if len(bbox) != 4:
        raise ValueError("bbox 必须为 [minX, minY, maxX, maxY]")

    min_x, min_y, max_x, max_y = bbox
    if min_x >= max_x or min_y >= max_y:
        raise ValueError("bbox 范围无效")
    if not math.isfinite(grid_size) or grid_size <= 0:
        raise ValueError("grid_size 必须大于 0")

    # 提取所有点坐标
    points = []
    for geom in geoms_a:
        if geom is None or geom.is_empty:
            continue
        if geom.geom_type == "Point":
            points.append(geom)
        elif geom.geom_type == "MultiPoint":
            points.extend(list(geom.geoms))
        else:
            points.append(geom.centroid)

    if not points:
        raise ValueError("无有效点要素可聚合")

    if grid_type != "hexbin":
        n_cols = max(1, math.ceil((max_x - min_x) / grid_size))
        n_rows = max(1, math.ceil((max_y - min_y) / grid_size))
        if n_cols * n_rows > MAX_GRID_CELLS:
            raise ValueError(
                f"网格数量 {n_cols * n_rows} 超过上限 {MAX_GRID_CELLS}，请增大 grid_size"
            )

        px = np.fromiter((p.x for p in points), dtype=np.float64, count=len(points))
        py = np.fromiter((p.y for p in points), dtype=np.float64, count=len(points))
        col = np.floor((px - min_x) / grid_size).astype(np.int64)
        row = np.floor((py - min_y) / grid_size).astype(np.int64)

        in_range = (col >= 0) & (col < n_cols) & (row >= 0) & (row < n_rows)
        px = px[in_range]
        py = py[in_range]
        col = col[in_range]
        row = row[in_range]

        # 与 Shapely box.contains(Point) 严格一致：仅统计严格落在网格内部（不含边界）的点，
        # 并对称修正极少见的 1-ULP floor 越界舍入（下界与上界）。
        x0 = min_x + col * grid_size
        under_x = (px < x0) & (col > 0)
        if np.any(under_x):
            col = np.where(under_x, col - 1, col)
            x0 = min_x + col * grid_size
        over_x = (px >= x0 + grid_size) & (col + 1 < n_cols)
        if np.any(over_x):
            col = np.where(over_x, col + 1, col)
            x0 = min_x + col * grid_size
        x1 = np.minimum(x0 + grid_size, max_x)

        y0 = min_y + row * grid_size
        under_y = (py < y0) & (row > 0)
        if np.any(under_y):
            row = np.where(under_y, row - 1, row)
            y0 = min_y + row * grid_size
        over_y = (py >= y0 + grid_size) & (row + 1 < n_rows)
        if np.any(over_y):
            row = np.where(over_y, row + 1, row)
            y0 = min_y + row * grid_size
        y1 = np.minimum(y0 + grid_size, max_y)

        strictly_inside = (px > x0) & (px < x1) & (py > y0) & (py < y1)
        col = col[strictly_inside]
        row = row[strictly_inside]

        if col.size == 0:
            raise ValueError("聚合分析未产生包含要素的网格（所有网格均为空）")

        cell_ids = col * n_rows + row
        unique_ids, counts = np.unique(cell_ids, return_counts=True)
        result_features = []
        for cid, count in zip(unique_ids.tolist(), counts.tolist()):
            c_idx, r_idx = divmod(cid, n_rows)
            cx0 = min_x + c_idx * grid_size
            cy0 = min_y + r_idx * grid_size
            cx1 = min(cx0 + grid_size, max_x)
            cy1 = min(cy0 + grid_size, max_y)
            result_features.append({
                "type": "Feature",
                "properties": {
                    "_analysisType": "aggregation",
                    "count": count,
                    "grid_type": grid_type,
                },
                "geometry": _box_geojson(cx0, cy0, cx1, cy1),
            })

        return {
            "type": "FeatureCollection",
            "features": result_features,
            "analysis_type": "aggregation",
            "feature_count": len(result_features),
        }

    bbox_poly = box(min_x, min_y, max_x, max_y)
    grid_cells = []

    hex_width = grid_size
    hex_radius = hex_width / 2.0
    hex_height = grid_size * math.sqrt(3) / 2.0
    half_hex_height = hex_height / 2.0
    x_step = hex_width * 3 / 4

    est_cols = max(1, math.ceil((max_x - min_x) / x_step)) if hex_width > 0 else 0
    est_rows = max(1, math.ceil((max_y - min_y) / hex_height)) if hex_height > 0 else 0
    if est_cols * est_rows > MAX_GRID_CELLS:
        raise ValueError(
            f"预估网格数量 {est_cols * est_rows} 超过上限 {MAX_GRID_CELLS}，请增大 grid_size"
        )

    hex_offsets = tuple(
        (hex_radius * math.cos(math.radians(angle_deg)), hex_radius * math.sin(math.radians(angle_deg)))
        for angle_deg in range(0, 360, 60)
    )

    # 平顶正六边形密铺：相邻列水平间距 x_step = 1.5R，奇数列垂直错位 +hex_height/2，
    # 确保相邻六边形零重叠且完整覆盖 [min_x, max_x] × [min_y, max_y]。
    col = 0
    x = min_x
    while x < max_x + hex_radius:
        y_offset = half_hex_height if col % 2 == 1 else 0.0
        y = min_y - half_hex_height + y_offset
        while y < max_y + hex_height:
            cx = x
            cy = y
            hex_coords = [(cx + ox, cy + oy) for ox, oy in hex_offsets]
            hex_coords.append(hex_coords[0])
            # 严格位于 bbox 内部的规则正六边形恒合法且无需裁剪，跳过 is_valid/intersection 开销
            if (
                cx - hex_radius > min_x
                and cx + hex_radius < max_x
                and cy - half_hex_height > min_y
                and cy + half_hex_height < max_y
            ):
                grid_cells.append(Polygon(hex_coords))
            else:
                try:
                    hex_poly = Polygon(hex_coords)
                    if hex_poly.is_valid and hex_poly.intersects(bbox_poly):
                        clipped = hex_poly.intersection(bbox_poly)
                        if not clipped.is_empty:
                            grid_cells.append(clipped)
                except Exception as e:
                    logger.debug(f"跳过退化六边形: {e}")
            y += hex_height
        x += x_step
        col += 1

    if not grid_cells:
        raise ValueError("未生成有效网格")

    tree = STRtree(points)
    cell_indices, _ = tree.query(grid_cells, predicate="contains")
    counts = np.bincount(cell_indices, minlength=len(grid_cells)).tolist()
    result_features = []
    for cell, count in zip(grid_cells, counts):
        if count > 0:
            result_features.append({
                "type": "Feature",
                "properties": {
                    "_analysisType": "aggregation",
                    "count": count,
                    "grid_type": grid_type,
                },
                "geometry": mapping(cell),
            })

    if not result_features:
        raise ValueError("聚合分析未产生包含要素的网格（所有网格均为空）")

    return {
        "type": "FeatureCollection",
        "features": result_features,
        "analysis_type": "aggregation",
        "feature_count": len(result_features),
    }
