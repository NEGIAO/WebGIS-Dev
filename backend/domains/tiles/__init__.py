# -*- coding: utf-8 -*-
"""瓦片域（domains.tiles）：本地瓦片下载 + 坐标往返 + 出站基础设施。

⚠️ 本包**只含本地计算子域**，不含纠偏/直通代理路由（`/proxy/*`、`/tiles/*`）。
瓦片纠偏与直通代理已迁出本仓库（开源仓 `tile-proxy`，线上入口 `vpn.negiao.cn/proxy/*`），
HF Space 禁止任何第三方内容中转，故本包不得新增任何代理型路由。

## 目录

```
domains/tiles/
  __init__.py                  包出口 + 本说明（不导出路由，避免宿主误挂代理栈）
  infra/                       出站基础设施（无路由）
    __init__.py
    http_headers.py            浏览器兼容出站头 + 防盗链 Referer 白名单
    net_guard.py               SSRF 护栏 shim（转接 core.net_guard 单点实现）
  download/                    底图下载管线（httpx 直连瓦片 + rasterio 合成 GeoTIFF）
    __init__.py
    download.py                /api/download/* 路由：双模式任务、配额预扣/退还、进度/取消
    download_task.py           SQLite 任务表（SQLModel）+ 列迁移
    tile_engine.py             瓦片拉取 / 合并 / 可选重采样 / 可选裁剪
    task_scheduler.py          APScheduler 过期任务清理
  georef/                      坐标往返（PNG 导出 → 外部编辑 → 回注 GeoTIFF，不扣配额）
    __init__.py
    router.py                  /api/georef/{estimate,export,restore} 路由与上传校验
    georef_engine.py           自动选 z / PNG + tEXt 导出 / 现算分辨率回注与四角自检
    metadata.py                .georef.json v1 契约（Pydantic 解析/校验）
    throttle.py                export/restore 的按主体频率闸（不扣配额，只拦频率）
```

宿主接入（`backend/app.py`）：

```python
from domains.tiles.download.download import router as download_router
from domains.tiles.georef.router import router as georef_router
app.include_router(download_router)
app.include_router(georef_router)
```

⚠️ 部署面事实：`backend/app.py` **无条件挂载**上述两个路由，本地与 HF 部署共用同一份入口，
因此 HF 上 `/api/download/*` 与 `/api/georef/*` 是可达的。两组路由都是本地计算
（抓瓦片→本地合成 / 回注），不含 `/proxy/*`、`/tiles/*` 内容中转；是否在 HF 侧开放
属部署方的平台政策决策，当前无环境开关，需要关闭必须改 `app.py` 加闸。

外部依赖：`fastapi` / `httpx` / `pillow` / `numpy` / `rasterio` / `sqlmodel` / `apscheduler`
+ 宿主 `config`（`get_int` / `get_str` / `get_bool`）。

配置键：`DOWNLOAD_*`（`DOWNLOAD_OUTPUT_DIR`、`DOWNLOAD_TASK_DB_PATH`、
`DOWNLOAD_TASK_TTL_MINUTES`、`DOWNLOAD_ALLOW_PRIVATE_HOSTS`），
登记见 `deploy/.env.example` 与 `backend/config/catalog.py`。
"""

__all__: list[str] = []
