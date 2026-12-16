"""历史影像公开目录接口。"""

from fastapi import APIRouter

from services.historical_imagery import get_wayback_catalog

router = APIRouter(prefix="/api/historical-imagery", tags=["历史影像"])


@router.get(
    "/esri-wayback/layers",
    summary="ESRI Wayback 历史影像目录（SQLite 缓存）",
    description=(
        "返回后端缓存的 ESRI Wayback 快照目录，供本系统前端动态底图列表使用。"
        "本接口只缓存并适配 ESRI MapServer?f=json 元数据，不中转瓦片、不实现 WMTS；"
        "对外共享或 ArcGIS Pro / QGIS 加载请直接使用响应中的 wmts_capabilities_url（官方 WMTS 1.0.0 Capabilities）。"
        "每个图层同时返回 tile_url_template（占位符顺序 {z}/{y}/{x}，行/列顺序）与 tile_scheme='zyx'，"
        "xyz_url 为兼容旧消费方的同值别名。"
    ),
)
def list_esri_wayback_layers():
    """在线程池读取 SQLite 缓存，避免阻塞 FastAPI 事件循环。"""
    return {"code": 200, "message": "success", "data": get_wayback_catalog()}
