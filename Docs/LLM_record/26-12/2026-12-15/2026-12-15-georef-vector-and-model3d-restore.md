# 2026-12-15 Georef 扩展至 2D GeoJSON 与 3D Blender 模型坐标回注

- **日期与时间**：2026-12-15 21:35
- **任务等级**：L2（跨前后端与 Cesium 导入管线的功能扩展；沿用已批准的 AI 影像地理重建架构，不新增配置或依赖）
- **本次版本**：V3.7.38（过程编号 V3.7.39，按用户指令并入 V3.7.38；正式版本号以根 README 为准）

---

## 1. 问题分析

### 核心症状

现有「AI 影像地理重建」只闭环了栅格产物：导出 PNG + `.georef.json` → 外部编辑 → 回注 GeoTIFF。用户从同一张影像让外部 Agent/Blender 产出 2D 矢量或 3D 模型时，没有坐标上下文注入，也没有对应的回注端点，产物只能作为「无地理参考文件」另行导入，无法保证与原影像范围严格对齐。

### 根本原因

1. 后端仅有 `georef_engine.py` 的栅格仿射路径，无法处理非像素产物。
2. 前端提示词预设只面向像素编辑；步骤 3 的文件选择与回注编排只接受 PNG/JPEG/WebP。
3. 3D Tiles 本地导入虽已有 blob URL 重写，但尚无针对「回注产物 `.glb` + 原始材质保留」的契约测试；一旦误套白膜，Blender/AI 材质会被覆盖。

### 受影响模块

- 后端：`domains/tiles/georef/`（路由、元数据、限频）、`app.py` CORS 暴露头。
- 前端：`api/georef.ts`、`domains/common/data-import/components/GeorefStudio.vue/.ts`、`utils/georefPromptPresets.ts`、中英文语言包。
- Cesium：`domains/cesium/composables/dataImport/loaders/tilesetLoader.ts` 与 `tileset/tilesetPath.ts`。
- 文档：架构文档、前后端结构树、项目结构树、CHANGELOG、README。

### 候选方案对比

| 方案 | 结论 |
|---|---|
| 新增通用「任意产物坐标猜测」端点 | 否决：缺乏可验证契约，易把模型局部坐标/像素坐标混用 |
| 每条产物各建一套元数据格式 | 否决：破坏 `GeorefMetadata v1` 单一事实来源 |
| 复用 v1 幅面不变量，按产物类型分引擎 | **采用**：栅格、矢量、模型共享 `(x0,y0,width_m,height_m)`，各自只做类型专属数学与文件封装 |

---

## 2. 修改内容

### 后端

1. 新增 `vector_engine.py::restore_vector_geojson()`：
   - `pixel` / `normalized_1` / `normalized_1000` 三种左上原点坐标空间；
   - `FeatureCollection` / `Feature` / 单几何统一归一化；
   - Shapely `make_valid()` 修复、`orient(sign=1.0)` RFC 7946 环向；
   - `pyproj.Transformer(always_xy=True)` 投影到 EPSG:4326，保留 `properties` 与第三维 `z`；
   - 越界顶点计数（容差 `1e-6`）、中心与四角逆投影自检。
2. 新增 `model3d_engine.py::restore_model3d_tileset()`：
   - 纯 `struct` + `json` + `numpy` 解析 GLB 2.0 magic/version/JSON chunk；
   - accessor `min/max` + 节点 TRS/matrix 求 glTF AABB，映射 `(E,U,−N) → (E,N,U)`；
   - `true_width_m/height_m = width_m/height_m × cos(lat_c)`；
   - `metric_enu` 缩放恒 1；`canvas_fit` 等比缩放、水平居中、底面归零；
   - `root.transform = M_enu_to_ecef · M_heading · M_local_fit`；不额外绕 X 轴 90°；
   - 输出 3D Tiles 1.1 ZIP（`tileset.json` + `model.glb`），`asset.extras.georef` 记录中心/模式/真实尺寸/高度/偏航/缩放。
3. `router.py` 新增 `POST /restore-vector`、`POST /restore-3d`，sidecar 必填、16MB/64MB 限量、登录态与主体限频、无 traceback 泄漏；新增 6 个 `X-Georef-*` 响应头。
4. `app.py` 的 `expose_headers` 显式暴露新增头。

### 前端

1. `api/georef.ts` 新增 `apiGeorefRestoreVector` / `apiGeorefRestoreModel3d`，沿用长超时、`responseType:'blob'`、`Content-Type:null` 与上传/下载字节进度。
2. `GeorefStudio.ts/.vue` 增加「栅格 / 2D 矢量 / 3D 模型」回注模式；矢量可配 `coord_space` 与源宽高，模型可配 `scale_mode`/`altitude_m`/`heading_deg`；sidecar 必填；按模式下载并展示要素数/修复数/越界数或地面尺寸/缩放比。
3. `georefPromptPresets.ts` 新增 `vectorGeojson`、`model3dBlender`；后者注入 `{tw}/{th}`（纬度修正后的米制参考平面），并约束 METERS、`+X` 东 / `+Y` 北 / `+Z` 上、Z=0、Apply All Transforms、默认 `+Y Up`。
4. 中英文语言包补齐模式、参数、提示词与摘要文案，无硬编码中文。
5. `tilesetLoader.ts` 识别 `asset.extras.georef`，记录 `materialMode='none'` 并跳过白膜覆盖；普通 tileset 仍为 `baimo`。`tilesetPath.ts` 的 `content.url` / `content.uri` 重写本就不按扩展名过滤，`.glb` 无需改动即可走 blob URL。

---

## 3. 修改原因

- 让同一份导出元数据成为三类产物的共同空间契约，避免「每个 AI 平台自己猜范围」。
- 3D 场景必须区分 EPSG:3857 平面米与真实地面米，否则 Blender 按米建模会在中高纬度产生系统性尺寸偏差。
- 3D Tiles 1.1 直接引用 `.glb` 是 Cesium 1.146 支持的标准形式，导入链路不应因历史白膜策略破坏原始材质。

## 4. 影响范围

| 层面 | 影响 |
|---|---|
| API | 新增两个端点；既有 `estimate/export/restore` 契约不变 |
| 数据 | `.georef.json` v1 格式不变，矢量/模型由可选 sidecar 变为必填 |
| 安全 | 端点不访问外网；登录 + 限频；上传上限 16MB/64MB；不扣配额 |
| 场景数据 | 回注 3D Tiles ZIP 走既有 `loadedDataSources` + TOC 注册，materialMode 入记录 |
| 文档 | 架构图、端点契约、坐标契约、结构树、版本与日志同步 |

## 5. 解决方案

```mermaid
flowchart LR
    subgraph OLD["V3.7.38 之前"]
        A1["GeorefMetadata v1"] --> B1["export PNG + tEXt"]
        B1 --> C1["restore GeoTIFF"]
    end
    subgraph NEW["本批扩展之后"]
        A2["GeorefMetadata v1"] --> B2["export PNG + tEXt"]
        A2 --> C2["vectorGeojson prompt"] --> D2["restore-vector → RFC 7946 GeoJSON"]
        A2 --> C3["model3dBlender prompt"] --> D3["restore-3d → 3D Tiles 1.1 ZIP"]
        B2 --> E2["restore GeoTIFF"]
        D3 --> F2["Cesium ZIP 导入<br/>content.uri → blob URL<br/>georef → 原始材质"]
    end
```

选用「共享元数据 + 分类型引擎」而非统一转换层，是因为三类产物的拓扑/几何语义不同，但范围契约一致；分引擎能让数学自检落在各自最合适的位置，同时不增加新的配置面或第三方依赖。

## 6. 性能指标

- 非性能任务：**未实测**。仅做功能正确性验证；后端单测总耗时约 4s，前端新增 10 例约 0.6s。
- 明确约束：GLB 只读 accessor 边界、不解析顶点流；ZIP 直接返回字节，不做二次压缩/重编码。

---

## 7. 测试方案

### Agent 已执行

| 检查 | 结果 |
|---|---|
| `backend/.venv/Scripts/python.exe -m pytest -q` | **388 passed, 7 warnings, 10 subtests passed**（含新增两组 13 例） |
| `python -m py_compile`（app.py / router / 两引擎 / 两测试） | 通过 |
| `python backend/scripts/check_app_import.py` | 通过；137 条路由，无 `/proxy/*` 与 `/tiles/*` |
| `npm run typecheck`（vue-tsc --noEmit） | 通过，0 错误 |
| ESLint（9 个改动前端文件） | 通过，0 error / 0 warning |
| 新增前端单测（`vitest run` 指定 3 文件） | **3 files / 10 tests passed** |
| 全量 `npm test -- --reporter=dot` | 93 files / 707 tests：706 passed，1 failed；唯一失败为 HEAD 存量 `cloudRenderBudget.layer0Coverage`（期望 0.28，代码 0.2），与本任务改动无关，V3.7.37 CHANGELOG 已记录 |
| `CheckDomainDeps.py` / `CheckVueParadigm.py` | 通过（跨层 0；86 个范式化组件全部通过） |
| `CheckStructureTree.py` / `CheckConfigRegistry.py` | 通过（结构树 901/901；配置登记全绿） |
| 平台红线扫描 | 仅命中已知假阳性 `maxRayDistance`（云 raymarch 参数，非 Xray）；`deploy/.env` 生产基线无破坏 |
| Git 写操作 | 未执行 commit / push / stash / reset / checkout |

### 待用户实机验证

1. 导出某区域 PNG + sidecar → 复制 `2D 矢量化` 提示词给外部模型 → 用返回的 GeoJSON 在「2D 矢量」模式回注 → 下载后拖入 2D/3D 地图，检查角点与原始影像重合、属性保留。
2. 复制 `3D Blender` 提示词建立真实米制模型并导出 GLB → 在「3D 模型」模式选 `metric_enu` 回注 → 拖入 Cesium，检查位置、朝向、尺寸、原始材质，并切换地形验证贴地。
3. 用归一化/图生 3D 产物分别验证 `normalized_1000` 与 `canvas_fit`，确认摘要中的缩放比与地面尺寸符合预期。
4. 移动端触屏检查三模式切换与参数控件可点击区域（≥40px）、面板无横向溢出。

---

## 8. 变更文件清单

### 功能代码

- `backend/domains/tiles/georef/vector_engine.py`：新增矢量回注引擎。
- `backend/domains/tiles/georef/model3d_engine.py`：新增 GLB→3D Tiles 1.1 引擎。
- `backend/domains/tiles/georef/router.py`：新增两个端点、sidecar 必填与响应头。
- `backend/app.py`：CORS 暴露新增头。
- `frontend/src/api/georef.ts`：新增两个 API 封装。
- `frontend/src/domains/common/data-import/components/GeorefStudio.ts`：三模式状态、参数与回注编排。
- `frontend/src/domains/common/data-import/components/GeorefStudio.vue`：三模式 UI、动态提示与摘要。
- `frontend/src/domains/common/data-import/utils/georefPromptPresets.ts`：两类新预设。
- `frontend/src/locales/zh-CN/misc.ts` / `frontend/src/locales/en-US/misc.ts`：双语新增键。
- `frontend/src/domains/cesium/composables/dataImport/loaders/tilesetLoader.ts`：`materialMode='none'` 保留回注产物原始材质。

### 测试

- `backend/tests/test_georef_restore_vector.py`：矢量引擎回归。
- `backend/tests/test_georef_restore_model3d.py`：3D 引擎与 ZIP 结构回归。
- `frontend/tests/georef/georefPromptPresets.test.ts`：占位符与 `{tw}/{th}` 插值。
- `frontend/tests/georef/georefRestoreExtensions.test.ts`：新 API 参数/超时/进度。
- `frontend/tests/cesium/georefTilesetImport.test.ts`：ZIP 内 `.glb` 重写与材质分支。

### 文档与版本

- `Docs/Architecture/ai-image-georeference-reconstruction.md`：新增端点契约、坐标契约、时序与限制。
- `Docs/Guide/backend-structure.md` / `frontend-structure.md` / `project-structure.md`：登记新文件与日志。
- `Docs/Guide/CHANGELOG.md`：V3.7.38 条目（含本扩展）。
- `README.md`：三处版本号与版本表。
- 本日志。

---

## 9. 遗留与风险

1. `canvas_fit` / `metric_enu` 的 AABB 来自 accessor 边界而非顶点流；复杂 skin/morph 动画需以真机渲染复核。
2. `altitude_m` 为相对椭球面高度；回注产物导入后锁定 `root.transform`，不参与地形自动配准（V3.7.38 修复），需要调整时用高程滑杆手动微调，服务端不写死地形高程。
3. 全量前端套件仍有 HEAD 存量 `cloudRenderBudget.layer0Coverage` 断言失败，按 L2 范围未顺手修改，已在 CHANGELOG 与交接块显式标注。
4. 3D Tiles 1.1 + `.glb` 的 Cesium 1.146 真机渲染、原始材质与贴地效果尚未人工验收。
5. 未执行任何 Git 写操作；由用户自行决定提交时机与命令。
