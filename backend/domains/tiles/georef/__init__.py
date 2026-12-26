# -*- coding: utf-8 -*-
"""坐标回注子域：底图裁片导出 PNG，外部编辑后回注 GeoTIFF / 3D Tiles 并支持影像矢量化。

只暴露路由；算法实现见 `georef_engine.py`（栅格）、`geotiff_import.py`（自有 GeoTIFF 提取/导出）、
`model3d_engine.py`（3D 模型）、`vectorize_engine.py`（影像矢量化），暂存缓存见 `raster_cache.py`，元数据契约见 `metadata.py`。
本子域不扣下载配额、不读写任务库、不挂载任何代理路由。
"""
