# AI 影像地理重建应用案例：天地图 18 级影像 AI 超分、耕地地块提取与 GeoJSON 矢量化

> **返回首页**：[项目 README](../../README.md) · [English README](../README_EN.md) · [架构详解：AI 影像地理重建与影像矢量化](../Architecture/ai-image-georeference-reconstruction.md)
>
> **数据位置**：[`frontend/public/demo/`](../../frontend/public/demo/)（含全部原始导出包、AI 加工影像、矢量化 GeoJSON 与四阶段对比图）
>
> **视频教程**：[点击观看完整操作演示视频（腾讯会议录制）](https://meeting.tencent.com/crm/NQ8R4yyp1a)
>
> **线上直达**：[点击一键打开「AI 影像地理重建」面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG)

本案例完整演示如何利用 **NEGIAO's WebGIS** 的「AI 影像地理重建」四步工作流，把普通 **18 级天地图卫星影像（1K）** 经由外部 AI 模型完成 **超分重建（2K）** 与 **耕地地块识别提取**，再无损锚定回原地理坐标并自动矢量化为带符号属性的 **RFC 7946 WGS-84 GeoJSON**，直接回流至 2D / 3D 地图与图层树参与量测和样式编辑。

---

## 一、四阶段效果总览

![四阶段效果对比：天地图 18 级 → AI 超分重建 → AI 地块提取 → GeoJSON 矢量化](../../frontend/public/demo/demo.png)

> 查看原图：[`demo.png`](../../frontend/public/demo/demo.png)（1029 × 954 RGBA PNG，2.46 MB）

四阶段链路依次为：

1. **(a) 天地图 18 级**：从平台框选导出 `1:1`、`1024×1024` 坐标包（内含 PNG 与 `.georef.json`）；
2. **(b) AI 超分重建**：基于 `(a)` 通过 `superResolution` 提示词放大至 `2048×2048`（约 `0.29 m/px`），增强梯田田埂与房屋边缘；
3. **(c) AI 地块提取**：基于 `(b)` 通过 `croplandParcel` 提示词保留非耕地背景作空间锚点，对每块独立梯田/农田做高饱和异色纯平涂与纯黑细轮廓闭合描绘；
4. **(d) GeoJSON 矢量化处理**：结合 `.georef.json` 回注地理坐标并执行 `parcel_instances` 纯色地块提取，产出 **217 个独立闭合耕地地块**（总面积 **38,389.00 m²**）。

---

## 二、案例数据与产物索引

所有中间产物与最终结果均已随仓库提供，可直接点击查看或下载复现（GeoJSON 文件在 GitHub 上点击即可交互渲染地图）：

| 阶段 | 文件 | 格式与分辨率 | 体积 | 核心说明 |
|:---:|---|---|---:|---|
| 01 | [`01_Tianditu_Z18_1024.zip`](../../frontend/public/demo/01_Tianditu_Z18_1024.zip) | ZIP（`1024×1024` RGB PNG + `.georef.json`） | 1.58 MB | 天地图 18 级影像导出包，含内嵌 `tEXt` 与 sidecar 元数据 |
| 02 | [`02_Gemini_Super_Resolution.jpeg`](../../frontend/public/demo/02_Gemini_Super_Resolution.jpeg) | JPEG（`2048×2048` RGB） | 3.29 MB | 在 01 基础上经 AI 2× 超分重建，细节显著锐化 |
| 03 | [`03_Gemini_Parcel_Extraction.jpeg`](../../frontend/public/demo/03_Gemini_Parcel_Extraction.jpeg) | JPEG（`2048×2048` RGB） | 2.96 MB | 在 02 基础上经 AI 按 `croplandParcel` 约束提取的闭合异色地块图 |
| 04 | [`04_Vectorization.geojson`](../../frontend/public/demo/04_Vectorization.geojson) | RFC 7946 GeoJSON（WGS-84，217 Polygon） | 242 KB | 坐标回注 + `parcel_instances` 矢量化结果，含面积/周长与 `simplestyle` 属性 |
| 对比 | [`demo.png`](../../frontend/public/demo/demo.png) | PNG（`1029×954` RGBA） | 2.46 MB | `(a)–(d)` 四个阶段同区域效果拼图对比 |

---

## 三、分阶段详解

### 01 · 天地图 18 级 `1:1` 坐标包导出

- **产物文件**：[`01_Tianditu_Z18_1024.zip`](../../frontend/public/demo/01_Tianditu_Z18_1024.zip)
- **压缩包内部结构**：
  - `georef_3_1024.png`（1,650,974 B，`1024×1024` RGB PNG，已内嵌 `georef` `tEXt` 元数据块）
  - `georef_3_1024.georef.json`（1,151 B，平台 v1 坐标契约文件）
- **真实地理参考参数**（摘自包内 `georef_3_1024.georef.json`）：

| 参数 | 值 | 说明 |
|---|---|---|
| 底图来源 | `3 天地图影像` | 瓦片层级 Z18 |
| 坐标系 | `EPSG:3857` | WGS 84 / Pseudo-Mercator（`PixelIsArea`） |
| 左上角投影坐标 `(x0, y0)` | `(12502052.8868, 3184638.3081)` | 单位：米 |
| 投影幅面 `(width_m × height_m)` | `661.06 m × 661.06 m` | 1:1 正方形框选 |
| 纬度校正真实地面幅面 | 约 `586.4 m × 586.4 m` | 乘以 `cos(27.4859°)` |
| 原始像素与分辨率 | `1024 × 1024`（约 `0.57 m/px`） | 标准 `1:1` 画幅，避免 AI 改比例失真 |
| 经纬度四至 `bbox_4326` | `[112.307852, 27.483245, 112.313785, 27.488508]` | 约 `112.3079°E–112.3138°E, 27.4832°N–27.4885°N` |
| 导出时间 | `2026-12-26T12:03:17+08:00` | 打包 ZIP 防止刷新或 AI 平台清 `tEXt` 丢坐标 |

---

### 02 · AI 超分重建（`1024×1024` → `2048×2048`）

- **产物文件**：[`02_Gemini_Super_Resolution.jpeg`](../../frontend/public/demo/02_Gemini_Super_Resolution.jpeg)（`2048×2048` RGB JPEG，3.29 MB）
- **操作方式**：解压 `01_Tianditu_Z18_1024.zip` 取出 `georef_3_1024.png`，搭配平台第 2 步「**超分重建**」（`superResolution`）预设提示词交由外部多模态 AI 模型（本例为 Gemini）生成。
- **关键效果**：严格锁定 `1:1` 画幅与地理覆盖范围，不旋转、不裁切、不补边；像素等比提升 **2×**（地面等效分辨率由约 `0.57 m/px` 细化至约 **`0.29 m/px`**），丘陵区层层梯田田埂、乡村道路及建筑屋顶轮廓显著更清晰，为下一步地块提取提供高质量底图。

![AI 超分重建影像（2048×2048）](../../frontend/public/demo/02_Gemini_Super_Resolution.jpeg)

---

### 03 · AI 耕地地块提取（基于 `02` 超分影像）

- **产物文件**：[`03_Gemini_Parcel_Extraction.jpeg`](../../frontend/public/demo/03_Gemini_Parcel_Extraction.jpeg)（`2048×2048` RGB JPEG，2.96 MB）
- **操作方式**：将 `02_Gemini_Super_Resolution.jpeg` 搭配平台第 2 步「**耕地地块提取**」（`croplandParcel`）预设提示词交由 Gemini 处理。
- **提示词工程要点**（对应第 4 步 `parcel_instances` 纯色地块提取）：
  - **原位空间锚点**：保留林地、建筑、道路与水体等非耕地原始影像不变，杜绝透明底或黑白二值图引起的边缘飘移；
  - **完全闭合异色平涂**：每个独立耕地/梯田地块采用不同的高饱和纯平涂色填充，相邻地块禁止同色或合并；
  - **纯黑细轮廓分隔**：地块边界使用 `RGB(0, 0, 0)` 细黑线闭合分隔，严禁添加任何文字、编号、面积标签或图例。

![AI 耕地地块提取结果（2048×2048）](../../frontend/public/demo/03_Gemini_Parcel_Extraction.jpeg)

---

### 04 · 坐标重建与 GeoJSON 矢量化（`parcel_instances`）

- **产物文件**：[`04_Vectorization.geojson`](../../frontend/public/demo/04_Vectorization.geojson)（RFC 7946 WGS-84 GeoJSON，242 KB）
- **操作方式**：
  1. 在平台第 3 步「坐标重建 → 栅格 GeoTIFF」上传 `03_Gemini_Parcel_Extraction.jpeg`（与 `01_Tianditu_Z18_1024.zip` 自动或手动关联的 `.georef.json`），后端按「原始幅面 ÷ 实际像素数 `2048×2048`」现算六参数仿射并**暂存 GeoTIFF**（20 分钟内免重传）；
  2. 进入第 4 步「矢量化」，自动衔接第 3 步暂存 GeoTIFF，选择 **纯色地块提取**（`parcel_instances`），按 HSV 饱和度/色度/局部平坦梯度切分独立连通分量并互斥外扩吸收黑色轮廓边（零重叠、保留狭长弯曲梯田），一次性投影为 WGS-84 并输出 RFC 7946 规范环序、测地线面积周长与 `simplestyle` 属性。
- **实测统计结果**：

| 指标 | 实测值 |
|---|---|
| 要素数量与几何类型 | **217** 个 `Polygon`（独立闭合地块） |
| 唯一颜色数量 | **216** 种（逐块保留原始专题色） |
| 分类字段 `class` / `class_cn` | `cropland` / `耕地地块` |
| 总测地线面积 | **38,389.00 m²**（约 **3.84 公顷** / **57.58 亩**） |
| 单块面积范围 | `6.40 m²` ~ `1,279.42 m²` |
| 总周长 | **13,609.90 m** |
| 坐标参考系与环序 | WGS-84（经纬度），RFC 7946 外环逆时针（CCW） |

- **要素属性结构示例**（真实取自 `04_Vectorization.geojson` 首条要素 `parcel_001`）：

```json
{
  "id": "parcel_001",
  "parcel_id": 1,
  "class": "cropland",
  "class_cn": "耕地地块",
  "source_color": "#b43430",
  "fill": "#b43430",
  "fill-opacity": 0.78,
  "stroke": "#111827",
  "stroke-opacity": 1.0,
  "stroke-width": 1.5,
  "area_m2": 37.48,
  "perimeter_m": 30.5,
  "pixel_area": 459
}
```

> 所有要素自带标准 `simplestyle` 字段（`fill` / `fill-opacity` / `stroke` / `stroke-opacity` / `stroke-width`），既可在 GitHub / geojson.io 直接着色预览，也可在平台内通过 `geojsonStyleExchange.ts` 无损往返导入/导出并交由统一符号系统（TOC 样式页签）二次编辑（如 `demo.png` `(d)` 面板中统一切换为耕地橙黄专题填充与深色描边）。

---

## 四、快速复现指南

> 📺 **视频演示**：不方便对照图文操作时，可直接观看 [腾讯会议录制教程视频](https://meeting.tencent.com/crm/NQ8R4yyp1a)。

1. 点击 [一键打开「AI 影像地理重建」面板（线上直达）](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG)（或本地启动后的 `http://localhost:5173`）。
2. **直接看成品**：下载 [`04_Vectorization.geojson`](../../frontend/public/demo/04_Vectorization.geojson) 并直接拖入 2D 或 3D 地图窗口，即可查看 217 个耕地地块落位、逐块分色、属性表与面积统计。
3. **重走第 3–4 步重建与矢量化流程**：
   - 从顶部菜单打开「AI 影像地理重建」，直接切到 **第 3 步「重建」**；
   - 上传 [`03_Gemini_Parcel_Extraction.jpeg`](../../frontend/public/demo/03_Gemini_Parcel_Extraction.jpeg)，并把 [`01_Tianditu_Z18_1024.zip`](../../frontend/public/demo/01_Tianditu_Z18_1024.zip) 直接拖入坐标文件区（自动解包提取 `.georef.json`）；
   - 点击「重建 GeoTIFF（后端暂存）」，完成后点击「进入第 4 步矢量化（复用缓存）」（或底部「下一步」自动带入）；
   - 保持「**纯色地块提取**」模式，点击「提取矢量并加载到地图」，即可实时复现并下载带符号属性的 GeoJSON。

---

## 五、相关文档

| 文档 | 说明 |
|---|---|
| [AI 影像地理重建与影像矢量化架构](../Architecture/ai-image-georeference-reconstruction.md) | 数学不变量、后端暂存缓存、四模式矢量化引擎与全链路架构图 |
| [开发记录：全链路重构与 `parcel_instances`](../LLM_record/26-12/2026-12-26/2026-12-26-georef-vectorize-symbology-overhaul.md) | `rgb_direct` / `parcel_instances` / GeoJSON 符号读写闭环实施记录 |
| [开发记录：Chroma-Key 提示词工程规范](../LLM_record/26-12/2026-12-26/2026-12-26-georef-extraction-prompt-polish.md) | 为何弃用透明底/黑白二值图并改用原位锚点高反差纯平涂色 |
| [线上直达 AI 影像地理重建面板](https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG) | 一键切换至二维视图、天地图影像并展开重建面板 |
| [腾讯会议录制教程视频](https://meeting.tencent.com/crm/NQ8R4yyp1a) | 本案例完整操作流程视频演示（在线观看） |
| [Docs/Demo 演示归档](../Demo/README.md) | 三维特效与空间分析 HTML 离线演示归档 |
