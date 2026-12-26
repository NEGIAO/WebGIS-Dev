# -*- coding: utf-8 -*-
"""georef 在线底图导出探测与上游瓦片失败分类工具。

将天地图后端受限（海外出口 IP / 地域 / 防盗链）、鉴权/风控拦截、网络超时、
上游 5xx 与真正空瓦片/占位图拆分为结构化异常，避免路由层一律返回笼统 502。
"""

from __future__ import annotations

from typing import List, Mapping, Optional, Tuple
from urllib.parse import urlsplit

# 上游鉴权/风控拦截状态码：探测首层即命中时直接短路，不再向下回退浪费请求
HARD_BLOCK_STATUS_CODES = frozenset({401, 403, 418, 429})


class GeorefTileUpstreamError(RuntimeError):
    """导出探测或拉取瓦片失败时抛出的结构化异常（供路由层映射错误码与 HTTP 状态）。"""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        upstream_status: Optional[int] = None,
        retryable: bool = False,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.upstream_status = upstream_status
        self.retryable = retryable


def is_tianditu_template(tile_url_template: str) -> bool:
    """判断瓦片模板是否指向天地图域名（海外后端常因出口 IP/地域限制无法代理）。"""
    try:
        host = (urlsplit(str(tile_url_template or "")).hostname or "").lower()
    except ValueError:
        return False
    return host.endswith("tianditu.gov.cn") or host.endswith("tianditu.com")


def classify_upstream_failure(
    tile_url_template: str,
    status_counts: Mapping[int, int],
    network_errors: int,
) -> GeorefTileUpstreamError:
    """按上游状态码与网络错误汇总结构化异常，避免把封禁/超时笼统归为无影像。"""
    non_404 = {
        int(code): int(cnt)
        for code, cnt in status_counts.items()
        if int(code) != 404 and int(cnt) > 0
    }
    dominant = max(non_404.items(), key=lambda item: item[1])[0] if non_404 else None
    is_tianditu = is_tianditu_template(tile_url_template)

    if dominant in HARD_BLOCK_STATUS_CODES:
        if is_tianditu:
            return GeorefTileUpstreamError(
                "GEOREF_TIANDITU_BACKEND_BLOCKED",
                "当前后端环境无法代理访问天地图瓦片（可能受出口 IP、地域或防盗链限制），请切换其他底图（如 Google 影像）或在本地部署后使用。",
                upstream_status=dominant,
                retryable=False,
            )
        return GeorefTileUpstreamError(
            "GEOREF_UPSTREAM_BLOCKED",
            f"上游瓦片服务拒绝了后端请求（HTTP {dominant}），请检查 Key/Token、防盗链限制或切换其他底图。",
            upstream_status=dominant,
            retryable=(dominant == 429),
        )

    if dominant is not None and 500 <= dominant <= 599:
        return GeorefTileUpstreamError(
            "GEOREF_UPSTREAM_ERROR",
            f"上游瓦片服务异常（HTTP {dominant}），请稍后重试或切换其他底图。",
            upstream_status=dominant,
            retryable=True,
        )

    if dominant is not None:
        return GeorefTileUpstreamError(
            "GEOREF_UPSTREAM_ERROR",
            f"上游瓦片服务返回异常状态码（HTTP {dominant}），请稍后重试或切换其他底图。",
            upstream_status=dominant,
            retryable=False,
        )

    if network_errors > 0:
        if is_tianditu:
            return GeorefTileUpstreamError(
                "GEOREF_TIANDITU_BACKEND_BLOCKED",
                "当前后端环境无法连接天地图瓦片服务（可能受海外网络/出口限制导致超时），请切换其他底图（如 Google 影像）或在本地部署后使用。",
                retryable=False,
            )
        return GeorefTileUpstreamError(
            "GEOREF_UPSTREAM_UNREACHABLE",
            "后端无法连接上游瓦片服务（请求超时或网络异常），请稍后重试或切换其他底图。",
            retryable=True,
        )

    return GeorefTileUpstreamError(
        "GEOREF_NO_IMAGERY",
        "当前范围在可用缩放层级内均无有效影像（瓦片为空或仅返回「无影像」占位图），请更换范围或切换底图",
        retryable=False,
    )


def sample_probe_coords(
    min_x: int,
    max_x: int,
    min_y: int,
    max_y: int,
    zoom: int,
) -> List[Tuple[int, int]]:
    """从瓦片范围中抽取最多 3 个代表坐标用于探测层级有效性（含单瓦片时的邻接对比）。"""
    mid_x = (min_x + max_x) // 2
    mid_y = (min_y + max_y) // 2
    coords: List[Tuple[int, int]] = []
    for coord in ((min_x, min_y), (max_x, max_y), (mid_x, mid_y)):
        if coord not in coords:
            coords.append(coord)

    # 仅命中 1 片瓦片时，额外探测 1 片相邻瓦片，以便比对是否为统一占位图
    if len(coords) == 1:
        max_index = (2 ** zoom) - 1
        neighbor_x = min_x + 1 if min_x < max_index else max(0, min_x - 1)
        if neighbor_x != min_x:
            coords.append((neighbor_x, min_y))
    return coords
