"""
空间分析 API 路由
统一端点 /api/v1/spatial/analysis，按 operation 字段分发到具体分析函数。
输入/输出均为 EPSG:4326 GeoJSON，内部统一在 EPSG:3857 下执行。
"""

import logging
import math

from fastapi import APIRouter, Depends, HTTPException

from api.auth import require_api_access_or_guest_noconsume

from .models import MAX_SPATIAL_FEATURES, SpatialAnalysisRequest

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/spatial", tags=["空间分析"])


@router.post("/analysis")
def spatial_analysis(
    request: SpatialAnalysisRequest,
    _session: dict = Depends(require_api_access_or_guest_noconsume),
):
    """
    空间分析接口
    输入/输出均为 GeoJSON FeatureCollection（EPSG:4326）
    内部统一在 EPSG:3857 平面坐标系下执行，所有距离/大小参数单位为米

    鉴权：要求有效登录或游客 token（不消耗配额）。该接口执行 Shapely/pyproj
    重计算，不能匿名开放，否则可被用于 CPU 消耗。
    """
    operation = request.operation.lower().strip()

    if len(request.features_a.features) > MAX_SPATIAL_FEATURES:
        raise HTTPException(
            status_code=400,
            detail=f"图层 A 要素数量超过上限（最多 {MAX_SPATIAL_FEATURES}）",
        )
    if request.features_b and len(request.features_b.features) > MAX_SPATIAL_FEATURES:
        raise HTTPException(
            status_code=400,
            detail=f"图层 B 要素数量超过上限（最多 {MAX_SPATIAL_FEATURES}）",
        )

    # 按需懒导入 shapely / pyproj / numpy 算子，避免拖慢后端冷启动
    from .operations import (
        do_buffer,
        do_convex_hull,
        do_difference,
        do_fishnet,
        do_intersection,
        do_multi_ring_buffer,
        do_simplify,
        do_spatial_aggregation,
        do_union,
        do_voronoi,
    )
    from .utils import (
        _get_transformer,
        geojson_features_to_shapely,
        reproject_geoms_to_3857,
        reproject_result_to_4326,
    )

    # 解析图层 A 几何（4326），转换到 3857
    geoms_a_4326 = geojson_features_to_shapely(request.features_a.features)
    geoms_a = reproject_geoms_to_3857(geoms_a_4326)
    if not geoms_a and operation != "fishnet":
        raise HTTPException(status_code=400, detail="图层 A 无有效几何要素")

    # 解析图层 B 几何（叠加分析需要）
    geoms_b = []
    if request.features_b:
        geoms_b_4326 = geojson_features_to_shapely(request.features_b.features)
        geoms_b = reproject_geoms_to_3857(geoms_b_4326)

    # bbox 转换到 3857（如果提供），校验有限值并钳制 Web Mercator 纬度上限
    bbox_3857 = None
    if request.bbox:
        if len(request.bbox) != 4:
            raise HTTPException(status_code=400, detail="bbox 必须为 [minLon, minLat, maxLon, maxLat]")
        if not all(math.isfinite(float(v)) for v in request.bbox):
            raise HTTPException(status_code=400, detail="bbox 含非有限数值")
        min_lon = max(-180.0, min(180.0, float(request.bbox[0])))
        min_lat = max(-85.05112878, min(85.05112878, float(request.bbox[1])))
        max_lon = max(-180.0, min(180.0, float(request.bbox[2])))
        max_lat = max(-85.05112878, min(85.05112878, float(request.bbox[3])))
        t = _get_transformer("EPSG:4326", "EPSG:3857")
        x1, y1 = t.transform(min_lon, min_lat)
        x2, y2 = t.transform(max_lon, max_lat)
        bbox_3857 = [min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)]

    try:
        if operation == "buffer":
            result = do_buffer(geoms_a, request.radius or 1000.0)
        elif operation == "intersection":
            if not geoms_b:
                raise ValueError("交集分析需要图层 B")
            result = do_intersection(geoms_a, geoms_b)
        elif operation == "union":
            if not geoms_b:
                raise ValueError("并集分析需要图层 B")
            result = do_union(geoms_a, geoms_b)
        elif operation == "difference":
            if not geoms_b:
                raise ValueError("差集分析需要图层 B")
            result = do_difference(geoms_a, geoms_b)
        elif operation == "convexhull":
            result = do_convex_hull(geoms_a)
        elif operation == "voronoi":
            result = do_voronoi(geoms_a)
        elif operation == "aggregation":
            if not bbox_3857:
                raise ValueError("空间聚合分析需要 bbox 参数 [minLon, minLat, maxLon, maxLat]")
            result = do_spatial_aggregation(
                geoms_a,
                bbox_3857,
                request.grid_type if request.grid_type is not None else "grid",
                request.grid_size if request.grid_size is not None else 500.0,
            )
        elif operation == "multiringbuffer":
            if not request.distances:
                raise ValueError("多环缓冲区需要 distances 参数（距离数组，单位：米）")
            result = do_multi_ring_buffer(geoms_a, request.distances)
        elif operation == "simplify":
            if not request.tolerance:
                raise ValueError("几何简化需要 tolerance 参数（容差，单位：米）")
            result = do_simplify(geoms_a, request.tolerance)
        elif operation == "fishnet":
            if not bbox_3857:
                raise ValueError("渔网分析需要 bbox 参数 [minLon, minLat, maxLon, maxLat]")
            if not request.grid_size or request.grid_size <= 0:
                raise ValueError("渔网分析需要 grid_size 参数（网格大小，单位：米）")
            result = do_fishnet(
                bbox_3857,
                request.grid_size,
                request.geometry_type or "polygon",
                request.create_center_points or False,
            )
        else:
            raise HTTPException(
                status_code=400,
                detail=f"不支持的分析类型: {operation}，支持: buffer/intersection/union/difference/convexHull/voronoi/aggregation/multiRingBuffer/simplify/fishnet",
            )
    except HTTPException:
        # 已是明确的 HTTP 错误（如上面「不支持的分析类型」的 400）——原样抛出，
        # 否则会被下面的 `except Exception` 兜底重写成 500 并打一条误导性的 ERROR 堆栈。
        raise
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"空间分析异常: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="空间分析处理失败，请检查输入数据或稍后重试")

    # 结果从 3857 转回 4326
    result = reproject_result_to_4326(result)

    return {"code": 200, "data": result, "message": "success"}
