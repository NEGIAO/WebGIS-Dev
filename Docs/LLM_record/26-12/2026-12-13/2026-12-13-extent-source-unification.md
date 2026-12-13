# 范围来源统一：共享组件 ExtentPicker 扩展（V3.7.33）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [终审日志](2026-12-13-v3732-final-review-and-release-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 15:05
- **任务等级**：L3（跨模块契约扩展：共享组件 + ol→app→common 候选注入通道）
- **本次版本**：V3.7.32 → **V3.7.33**

---

## 一、问题分析

### 1.1 需求（用户原话归纳）

1. 影像数据右键菜单已有「显示/隐藏计算得到影像的边框」，希望**再增加扩展能力**：把边框作为**面数据加入 TOC 管理**，且该图层可导出；
2. 影像重建菜单除「按比例绘制」外，还要支持**上传边框文件（shp / geojson / kml）**——本质都是存范围信息；
3. 下载瓦片功能同理，目前只支持框选，缺「上传文件 / 从 TOC 取已有面数据」；
4. **架构诉求**：两个面板共性很大，`MapContainer` 的框选能力已具备，缺的是「拖拽导入 / 上传 / TOC 读取」；应把这些收敛到**共用的组件**，供后续功能复用。

### 1.2 现状核查

| 事实 | 位置 | 影响 |
|---|---|---|
| 两个面板已共用 `ExtentPicker` | `GeorefStudio.vue:71`、`MapDownloader.vue:175` | 能力缺口集中在**一个**组件，改一处即可双面板受益 |
| `ExtentPicker` 仅有两种来源 | `startPick()` / `getMapViewExtent()` | 无文件、无 TOC、无拖拽 |
| 组件位于 `common` 域 | `domains/common/components/` | **不能** import `ol` 域 store（门禁 `common->ol: 0`），TOC 候选必须由外部注入 |
| 已有解析器 | `parsers/shpParser.ts`（含 .prj 重投影）、OL `KML`/`GeoJSON` format | 无需重造解析，只需薄封装 |
| 已有 `ExtentPicker` 内部提交点 | `commitExtent3857(ext, showOverlay)` | 外部来源只需投影后复用它，交互/覆盖层逻辑全部复用 |

**结论**：用户的判断正确——这是「一个共享组件缺三种来源」的问题，而非两个面板各写一遍。

---

## 二、修改内容

1. **新增纯函数模块** `frontend/src/domains/common/data-import/utils/extentFromFile.ts`
   - `readExtentFromFile(files)`：GeoJSON / KML / KMZ / SHP（多选伴生文件）/ 含 shp 的 zip → 4326 包围盒；
   - `bboxFromGeoJSON(geojson)`：递归遍历坐标求并集包围盒，跳过 null 空洞；
   - `ExtentFileError` 带 `reason`（`unsupported` / `empty` / `parse` / `range` / `missing-parts`），供调用方分流提示；
   - 类型 `ExtentSourceKind` / `ExtentTocSource` 定义在此，供生产方与消费方共用，避免 ol 域反向 import 组件。
2. **`ExtentPicker.ts` 扩展**
   - 新增 props：`allowFile`、`allowToc`、`tocExtentSources`；
   - 新增 emit：`extent-source`（draw / view / file / toc）；
   - 新增方法：`applyExtent4326()`（程序化入口）、`openFilePicker()`、`onFileInputChange()`、`onDragOver/Leave/Drop`、`applyTocSource()`、私有 `consumeFiles()`；
   - `commitExtent3857()` 增加 `sourceLabel` 参数，提示区显示来源；
   - `inject('extentTocSources')` 作为 prop 的兜底来源。
3. **`ExtentPicker.vue` 模板与样式**：新增「上传边界」按钮 + 隐藏 file input（`multiple`）、TOC 下拉、拖拽高亮与提示；触屏命中区 ≥40px。
4. **新增 `useExtentTocSources.ts`（ol 域）**：按 `managedLayerId`（兼容 `id` / `name`）定位真实 OL 图层；**矢量优先并集要素几何 extent**，栅格回退四级 extent；投影采用量级自适应，零面积/非有限值/越界一律拒绝。
5. **app 层注入**：`useHomeEngineSwitch.ts` 中 `provide('extentTocSources', useExtentTocSources(() => mapContainerRef.value?.mapInstance ?? null))`，与既有 `provide('olMap')` 相邻（传惰性 getMap，因为 setup 期地图实例尚未就绪）。
6. **回归单测**：`tests/extent/extentFromFile.test.ts` 9 例 + `tests/extent/extentTocSources.test.ts` 8 例。

---

## 三、修改原因与影响范围

- **原因**：把「范围从哪来」从「只有地图框选」扩展为四种来源，复用用户已有的面数据，避免重复描边带来的范围误差；并把能力放在共享组件而非各面板，符合用户「后面别的功能很可能又要复用」的判断。
- **影响范围**：`ExtentPicker` 的所有使用方（`GeorefStudio`、`MapDownloader`、`BuildingFetchPanel` 走 2D 分支时）都会出现新的「上传边界」按钮；`tocExtentSources` 未注入时下拉自动隐藏，不影响既有调用方。
- **不改动**：框选交互、宽高比约束算法、覆盖层样式、导出/下载的模板解析、`CesiumExtentPicker`（三维镜像，见遗留 2）。

---

## 四、解决方案与数据流向

```mermaid
flowchart TB
    subgraph 来源层
        D["地图框选<br/>DragBox"]
        V["当前视图"]
        F["上传/拖拽文件<br/>GeoJSON/KML/KMZ/SHP"]
        T["图层树面图层"]
    end

    subgraph 共享组件["common/components/ExtentPicker"]
        A["applyExtent4326(bbox, source)"]
        C["commitExtent3857(ext, overlay, label)"]
        O["蓝色覆盖层 + 提示"]
    end

    subgraph 解析层["common/data-import/utils"]
        R["extentFromFile.ts<br/>readExtentFromFile / bboxFromGeoJSON"]
    end

    subgraph 跨域通道
        P["app 层 provide('extentTocSources')"]
        H["ol 域 useExtentTocSources<br/>useLayerStore → 面图层 bbox"]
    end

    D --> C
    V --> C
    F --> R
    R -->|"4326 bbox"| A
    T --> H
    H --> P
    P -->|"inject 兜底"| T
    T -->|"applyTocSource"| A
    A -->|"锁定比例则 preserve-area 重算"| C
    C --> O
    C -->|"extent-change (4326)"| PANEL["GeorefStudio / MapDownloader"]
```

**关键约束**：`ExtentPicker` 位于 common 域，只依赖纯类型与纯函数；ol 域只生产候选、不依赖组件，从而 `common->ol: 0` 与 `ol->cesium: 0` 均保持为 0（已实测）。

---

## 五、性能指标

未实测。新增开销仅在用户主动上传/选择时发生：一次文件读取 + 一次坐标遍历（O(坐标点数)）；TOC 候选为 computed，随图层变化重算，图层数量级为个位数～数十，无热路径影响。

---

## 六、测试方案

### 6.0 首版的两个实质缺陷与修正（用户复核后）

用户复核指出「方向对，内容不够」，定位到两处**功能性缺口**（非样式问题）：

| 缺陷 | 根因 | 修正 |
|---|---|---|
| **TOC 下拉经常为空** | 首版按 `userLayers[].features` 求包围盒。该字段对影像/瓦片图层恒为空，对矢量图层也不保证已回填（要素实体在 OL layer 的 source 里，不在 store 快照上） | 改为按 `managedLayerId`（兼容 `id` / `name`）定位真实 OL 图层，走「source extent → layer extent → tileGrid extent → metadata.extent」四级回退，再投影到 4326 |
| **上传入口不够用** | 首版是工具栏里一个小按钮 + 仅在拖拽时出现的整块高亮，用户不知道「能拖到哪」 | 改为**常驻可见的放置区**：同一块区域既点击开文件选择框、也可直接拖入；`dragenter` 用深度计数避免穿过子元素时高亮闪烁；触屏 ≥44px；支持 Enter/Space |
| **矢量图层取不到范围**（用户二次复核） | ① 范围仍优先取 `source.getExtent()`，而用户绘制的矩形/多边形在要素几何里，source extent 可能 stale 或返回全世界；② 投影换算只信 `source.getProjection()`，部分导入路径声明 4326 却存投影坐标 → 恒等变换 → 越界 → 被丢弃 → 图层静默消失 | ① **矢量优先并集要素几何 extent**（`readVectorExtent`），无要素才回退 source/layer/tileGrid/metadata；② 投影改**量级自适应**：已在经纬度域内不变换，数值是投影量级但声明为 4326 时改按地图投影换算 |
| **「当前视图」不绘制范围**（用户三次复核） | `getMapViewExtent()` 传的是 `Boolean(ratio) && showOverlay` —— **未锁定比例时传 false，压根不画覆盖层**；且直接取视图四至，得到一个与目标产物比例无关的矩形 | ① 改为**一律绘制**选区；② 新增 `currentViewAspectRatio`（默认 `1`），未锁定比例时按 1:1 居中内接（0.92 留边）取范围；瓦片下载面板显式传 `null` 保留「所见即所下」 |

对应新增 `tests/extent/extentTocSources.test.ts` 14 例，锁住要素并集、要素优先于 stale source extent、无效几何跳过、四级回退顺序、零面积/非有限值拒绝、3857→4326 投影、声明 4326 但数值为投影的自适应、越界拒绝——这些失效时下拉只会静默变空或给出错范围，界面上极难发现。

### 6.1 检查结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 前端类型 | `cd frontend; npx vue-tsc --noEmit` | 0 错误（exit 0） |
| 改动文件 ESLint | `npx eslint <5 文件 + 测试> --max-warnings=0` | exit 0 |
| 文件解析单测 | `npx vitest run tests/extent/extentFromFile.test.ts` | 9 passed |
| TOC 判定单测 | `npx vitest run tests/extent/extentTocSources.test.ts` | 14 passed |
| 前端全量单测 | `npx vitest run` | **28 files / 228 passed** |
| 生产构建 | `npm run build` | 成功（18.09s） |
| 域依赖门禁 | `python Scripts/CheckDomainDeps.py` | `common->ol: 0` / `common->cesium: 0` / TOTAL 0 |
| UI 约定门禁 | `python Scripts/CheckUiConventions.py` | 原生 `<select>` 0、hex 761 = 基线 |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 825 / 825，漏登记 0 |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | V3.7.33 一致，版本表 3 行 |

> 过程记录 1：`useExtentTocSources` 初版在 setup 期直接调用 `useLayerStore()`，导致 `tests/url-state/homeEngineSwitch.test.ts` 5 例因「无 active Pinia」失败；改为在 `computed` 内惰性解析 + `try/catch` 兜底空数组后恢复全绿。
> 过程记录 2：TOC 下拉初版用原生 `<select>`，被 `CheckUiConventions` 拦截（仓库已清零原生 select），改用 `ThemedSelect`；新增的 6 个 hex 色值让基线 761→769，全部换为主题令牌后回到 761。

### 待用户实机验证

1. 坐标往返面板：点「上传边界」选一个 `.geojson` 面文件 → 地图出现蓝色覆盖层、提示显示「文件名（N 个要素）· 坐标」；导出 PNG 的范围与该文件一致（1:1 锁定下会按 preserve-area 微调，以覆盖层为准）。
2. 把 `.kml` / `.kmz` / `.shp`（连同 `.dbf`、`.prj` 多选）分别拖到面板的「导出范围」区域 → 应显示拖拽高亮并在松手后读取成功。
2b. 点「当前视图」→ **地图上必须出现蓝色选区**；坐标往返面板在「自由比例」下应按 1:1 居中内接，而不是取视图四至；瓦片下载面板应取完整视图四至（保留「所见即所下」）。
3. 在 TOC 导入一个面图层后回到两个面板 → 「从图层树选择面图层…」下拉应出现该图层，选中后范围随之更新。
4. 上传一个投影坐标（如 Web 墨卡托）的 GeoJSON → 应提示「坐标超出经纬度范围……请先转换为 WGS84」，而不是给出一个错误范围。
5. 触屏设备：新增按钮与下拉命中区 ≥40px。

---

## 七、变更文件清单

- `frontend/src/domains/common/data-import/utils/extentFromFile.ts`：**新增**，文件→4326 包围盒纯函数与共享类型。
- `frontend/src/domains/common/components/ExtentPicker.ts`：四种来源、`applyExtent4326`、拖拽、TOC 入口、`extent-source` 事件、inject 兜底。
- `frontend/src/domains/common/components/ExtentPicker.vue`：上传按钮/隐藏 input/TOC 下拉/拖拽高亮/触屏基线。
- `frontend/src/domains/ol/layer/composables/useExtentTocSources.ts`：**新增**，图层树→面图层候选。
- `frontend/src/app/composables/useHomeEngineSwitch.ts`：`provide('extentTocSources', ...)`。
- `frontend/src/locales/zh-CN/misc.ts`、`en-US/misc.ts`：`extent.*` 新增 7 键（中英各 7）。
- `frontend/tests/extent/extentFromFile.test.ts`：**新增** 9 例（解析分支与错误原因）。
- `frontend/tests/extent/extentTocSources.test.ts`：**新增** 8 例（四级回退、有效性校验、投影）。
- `Docs/Guide/frontend-structure.md`、`CHANGELOG.md`、`README.md`、本日志：登记与版本收口。

---

## 八、遗留与风险

1. **TOC 候选只取面/有 extent 的图层**：点/线图层的包围盒对「按面取范围」是噪音，但栅格与矢量均已支持；若后续要按几何类型过滤，需加类型开关。
2. **锁定宽高比下的范围语义**：上传的面边界与锁定比例不一致时按 `preserve-area` 居中重算——面积守恒但不保证完整包住原边界；覆盖层展示的是最终导出区，用户可据此判断是否改比例。
3. **两个 picker 的样式重复**：`ExtentPicker.vue` 与 `CesiumExtentPicker.vue` 各自持有一份 scoped 样式（历史上即如此）。本轮新增规则同样复制了两份，后续可抽 `extent-picker.css` 统一（需改全局作用域，风险中等，故未在本轮顺带做）。
4. **三维比例用度空间近似**：`CesiumExtentPicker.fitRatio()` 在经纬度空间直接按比例裁剪，未做 `cos(lat)` 修正。高纬度下屏幕上的实际宽高比会与 1:1 有偏差；因后续处理直接用该 bbox，行为自洽，但若要求「屏幕上看起来是正方形」需补纬度修正。
5. **并发写入提示**：本次实施期间，另一个并行会话将 V3.7.32–V3.7.38 统一归并为 V3.7.32（见 `2026-12-13-v3732-staged-review-and-consolidation.md`），README/CHANGELOG 被重写。本日志的版本号按归并后的现状递增（V3.7.33 → V3.7.34）；若后续再发生归并，以根 README 为准。

---

## 九、本轮补充（V3.7.34）：三项缺口全部落地

用户复核指出「边框落层未实现完毕、Cesium 未同步、缺图层取范围的 UI」，本轮补齐：

| # | 需求 | 落地 |
|---|---|---|
| 1 | 右键「边框加入图层树」 | 新增菜单命令与完整链路：`computeLayerExtent()` 抽出共用 → `resolveUserLayerExtent4326`（只读，不改显隐/不动视野）→ facade → `MapContainer` → `useMapBootstrap` → `handleExportLayerExtent` → `HomeView`；用 `addUserDataLayer` 以 GeoJSON 入 TOC |
| 2 | `CesiumExtentPicker` 同步 | 补齐当前视图、上传/拖拽、图层取范围、`extent-source` 事件；**任何来源都绘制选区**；矩形限制 ±85° |
| 3 | 图层取范围的 UI | 常驻按钮（带候选数徽标）→ 点击展开列表 → 每项显示图层名与范围概要 → 点击即应用并收起；空态提示；遮罩点击收起 |

| 4 | 「当前视图」不贴死四至 | 新增纯函数 `insetExtent(bbox, keep=0.92)`：自由比例下保留视图自身比例、四边内缩一圈（选区贴边会被侧栏/控件压住）；锁定/兜底比例仍走内接。二维与三维同口径，补 4 例单测 |
| 5 | 范围度量预览下沉 | 把下载面板的「跨度 + 约多少 km + 比例缩略框」抽成纯函数 `extentMetrics.ts`，二三维选择器选定范围后实时展示；补 7 例单测 |

**验证**：`vue-tsc` 0 错误；改动文件 `eslint` 0 告警；`vitest` 30 files / 243 passed；`npm run build` 成功（21.52s）；七项门禁全绿（含 z-index 魔数回落到 0、结构树 826/826）。
