# 技术栈与常见问题

> 📌 本文件由根 [README](../../README.md) 的「技术栈与支持」「参考资源」「常见问题」「TODO」章节拆分而来。返回 [README 首页](../../README.md)。

---

## 📞 技术栈与支持

### 前端技术栈（据 `frontend/package.json` 核对，2026-12-01）
- **框架**：Vue 3.5.44（Composition API，全量 TypeScript 严格模式）
- **构建**：Vite 8.3.5
- **状态 / 路由**：Pinia 4.1 · Vue Router 5.4
- **地图**：OpenLayers 10.11 · Cesium 1.146 · Three.js 0.186（特效辅助）
- **物理**：Rapier 3D 0.21（人物漫游）
- **图表 / 工具**：ECharts 6 · Axios · Marked · DOMPurify · JSZip · Turf.js

### 后端技术栈（据 `backend/pyproject.toml` 核对，2026-12-01）
- **框架**：FastAPI ≥0.100 · Uvicorn ≥0.23（Python ≥3.11，容器固定 3.12）
- **数据 / 几何**：Pandas ≥2.0 · NumPy ≥1.26 · Shapely ≥2.0 · PyProj ≥3.6 · Rasterio ≥1.3.9
- **存储 / 异步**：SQLModel + SQLite 缓存 · httpx · APScheduler · SSE
- **包管理**：uv（锁文件 `uv.lock`）

## 📚 参考资源

- [Vue 3 官方文档](https://vuejs.org/)
- [Vite 官方文档](https://vitejs.dev/)
- [OpenLayers 官方文档](https://openlayers.org/)
- [FastAPI 官方文档](https://fastapi.tiangolo.com/)
- [Hugging Face Spaces 文档](https://huggingface.co/docs/hub/spaces)

## ⚠️ 常见问题

### Q: 前后端如何本地联调？
**A**：Windows 直接双击根目录 `LocalDev.bat`（自动拉起前端 + Docker 后端）；手动则前端 `localhost:5173`、后端 `localhost:7860/docs`。详见根 README「快速开始」。

### Q: 如何修改后端技术栈？
**A**：依赖声明在 `backend/pyproject.toml`，新增配置项须先登记 `deploy/.env.example` 与 `backend/config/catalog.py` 再写读取代码，并跑 `Scripts/CheckConfigRegistry.py`。后端 README 见 [`backend/README.md`](../../backend/README.md)。

### Q: 如何部署到自己的服务器？
**A**：前端构建后上传到静态托管（GitHub Pages / Cloudflare / Nginx）；后端**不支持裸 Uvicorn**，须用 `deploy/docker-compose.yml` 或 `deploy/Dockerfile` 以容器运行（nginx + FastAPI 同容器，单端口 7860）。

### Q: 数据导入支持哪些格式？
**A**：GeoJSON / JSON / KML / KMZ / SHP / CZML / GLB / GLTF / 3D Tiles / GeoTIFF / CSV / TXT / WKT，支持 2D/3D 双管线与 ZIP 批量。详见 [多格式数据导入](../Architecture/multi-format-data-import.md)。

## TODO
参考高德api的md文档，将现有的低级api切换为高级api并解析出数据进行查看
