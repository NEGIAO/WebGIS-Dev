# 2026-12-05 天地图 MVT 底图扩展为主题族（5 种风格）

- 日期与时间：2026-12-05 10:20
- 任务等级：L2
- 目标版本：V3.7.23（本批归并；内部迭代号 V3.7.23–V3.7.25）

> **版本归并说明**：本日志所属改动与同批 HF OAuth 头像修复、登录页开发提示、管理页签滚动行为一并归并为唯一版本 **V3.7.23**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写。

## 问题分析

### 核心症状

底图目录的「矢量」分类下，天地图 MVT 仅一款「天地图MVT矢量」（科技深蓝）。服务端 `buildUnifiedStyle` 已能以**同一套 MVT 瓦片**产出多套主题样式表（`sources` 恒为单源 `base-tdt-vector-tile`），但前端只登记了一条定义，用户无法在目录中切换风格；同时该条定义命名未体现风格语义，与新增主题并列后无法区分。

### 根本原因

1. **定义层缺条目**：`common/basemap/definitions/category-vector.ts` 仅有 `vector_tianditu_mvt` 一条，`styleUrl` 固定为 `style-tech-blue.json`。
2. **Cesium 降级为单条硬编码**：`cesium/constants/basemapProviderFactory.ts` 的 `CESIUM_SOURCE_FALLBACK_MAP` 只登记了 `vector_tianditu_mvt` → `['vector_tianditu','label_tianditu']`。Cesium 不支持 MVT（`method === 'mvt'` 直接 `return null`），因此**任何新增的 MVT 主题 id 都不会命中该映射**，在 3D 引擎下会静默跳过，表现为「底图切换后 3D 端空白」。
3. **预设编号约束**：`basemapPresets.ts` 数组下标即 URL `l` 参数编号，中间插入会使既有分享链接指向错误底图，新增只能追加末尾。

### 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| 底图定义 · 矢量类 | `common/basemap/definitions/category-vector.ts` | 缺 4 条主题定义 |
| 底图预设 · URL 编号 | `common/basemap/basemapPresets.ts` | 缺 4 条预设，需追加末尾 |
| 底图精选清单 | `common/basemap/definitions/category-recommended.ts` | 精选区未覆盖新主题 |
| Cesium 适配器 | `cesium/constants/basemapProviderFactory.ts` | MVT 降级为单条硬编码，新增主题 3D 端不渲染 |

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 逐条登记降级映射 | 在 `CESIUM_SOURCE_FALLBACK_MAP` 里再写 4 条 | 改动最小 | 每新增一个主题都要同步改 Cesium 侧；漏改即 3D 空白，且映射表与主题族语义重复 | 否决 |
| B. 前缀规则判定 | 以 `vector_tianditu_mvt` 前缀识别主题族，统一降级为栅格天地图 | 新增主题零改动；降级决策单点可读 | 依赖 id 命名约定，需在注释中固化 | **采纳** |
| C. Cesium 端渲染 MVT | 引入矢量瓦片渲染链路 | 3D 端可显示矢量主题 | Cesium 原生不支持 PBF，需自建三角化/样式解释，超出本次范围 | 否决（记入遗留） |

## 模块关系图（变更前 / 后）

```mermaid
flowchart TB
    subgraph BEFORE["变更前"]
        D1["category-vector.ts<br/>仅 1 条 vector_tianditu_mvt"] --> P1["basemapPresets.ts<br/>1 条预设"]
        P1 --> OL1["OL 2D：VectorTileLayer + style"]
        P1 --> CE1{"Cesium：<br/>CESIUM_SOURCE_FALLBACK_MAP<br/>仅含 vector_tianditu_mvt"}
        CE1 -->|命中| R1["vector_tianditu + label_tianditu"]
        CE1 -->|新增主题未命中| N1["method==='mvt' → return null<br/>3D 端空白"]
    end

    subgraph AFTER["变更后"]
        D2["category-vector.ts<br/>5 条：mvt / _default / _google / _dark / _amap<br/>同一瓦片模板，仅 styleUrl 不同"] --> P2["basemapPresets.ts<br/>末尾追加 4 条（l=289..292）"]
        P2 --> OL2["OL 2D：同一 source + 5 套样式表"]
        P2 --> CE2{"Cesium：<br/>isTiandituMvtLayerId(id)<br/>前缀匹配"}
        CE2 -->|命中| R2["vector_tianditu + label_tianditu<br/>（所有主题统一降级）"]
    end
```

图说明：主题族共用同一瓦片模板，差异只在样式表；Cesium 侧由「逐条白名单」改为「id 前缀判定」，新增主题自动获得降级能力。

## 修改内容

1. `common/basemap/definitions/category-vector.ts`：新增 `vector_tianditu_mvt_amap`（order 304）、`_default`（305）、`_google`（306）、`_dark`（307）；5 条定义统一为「同一瓦片模板 `.../tdt-mvt/mvt/{z}/{x}/{y}` + 各自 `styleUrl`」，命名统一为「天地图矢量(MVT·风格名)」，`description` 补全风格语义。
2. `common/basemap/basemapPresets.ts`：末尾追加 4 条预设（`vector_tianditu_mvt_amap_preset` / `_default_` / `_google_` / `_dark_`），`l` 编号 289–292；原 `vector_tianditu_mvt_preset` 标签改为「天地图MVT(科技深蓝)」。
3. `common/basemap/definitions/category-recommended.ts`：精选清单补入「官方默认」「高德素雅」，精选区共 3 款 MVT 主题。
4. `cesium/constants/basemapProviderFactory.ts`：删除 `CESIUM_SOURCE_FALLBACK_MAP`，改为 `TIANDITU_MVT_ID_PREFIX` + `isTiandituMvtLayerId()` + `resolveCesiumFallbackSourceIds()`；单源创建与堆叠创建两条路径统一走前缀判定。

## 修改原因

服务端已具备单瓦片源多主题能力，前端仅登记一款造成能力闲置；同时原降级映射为逐条白名单，与「主题族」形态冲突，新增主题必然漏配。改为前缀规则后，主题扩展退化为纯数据追加，降低后续维护成本。

## 影响范围

- 底图目录：矢量分类新增 4 条，`l` 参数编号新增 289–292（既有编号不变）。
- OL 2D：5 套样式表各自独立加载，瓦片请求共用同一模板。
- Cesium 3D：主题族任一成员降级为 `vector_tianditu + label_tianditu`，行为与改动前一致。
- 无配置 key 变更，无后端改动。

## 解决方案

采纳方案 B。实施步骤：

1. 定义层按 order 追加 4 条，保持 order 连续（门禁 `check-layer-definitions` 要求 1..N 无空洞）。
2. 预设层仅追加末尾，满足 `check-basemap-catalog` 的数量下界与首部锚点约束。
3. Cesium 侧以 `String(id).startsWith('vector_tianditu_mvt')` 判定，降级目标抽为 `TIANDITU_MVT_CESIUM_FALLBACK` 常量，后续其它不支持类型在同一函数内追加分支。
4. 复核 5 条定义的瓦片模板一致性（见「遗留与风险」第 1 条）。

## 性能指标

未实测。瓦片请求模板与请求量不变，仅样式表多加载 3 份（单次、可缓存），预期无可测量影响。

## 测试方案

**Agent 已执行**：
- `node scripts/check-layer-definitions.mjs` — `OK 307 definitions, orders 1..307, stacks resolve`
- `node scripts/check-basemap-catalog.mjs` — `OK 292 presets, 20 AMAP + 30 Google combos, 26 recommended`
- `npm run typecheck`（vue-tsc --noEmit）— 0 错误
- `npx eslint`（本批 11 个改动文件）— 0 error
- `npx vite build --outDir <临时目录>` — 构建通过（仓库内 `dist/` 因沙箱批量删除保护未能清空，改用临时输出目录验证）
- `python Scripts/CheckStructureTree.py` — 781/781
- `python Scripts/CheckConfigRegistry.py` — B1–B4 / F1–F3 全绿

**待用户实机验证**：
1. 2D 底图选择器 → 矢量分类，应出现 5 款天地图 MVT 主题；逐一切换，确认样式差异生效、瓦片正常渲染。
2. 切换到 3D，选择任一 MVT 主题，应显示天地图栅格矢量 + 注记（降级结果），不出现空白。
3. 用旧分享链接（`l` ≤ 288）打开，底图应与分享时一致（编号未漂移）。
4. 精选底图区应出现「天地图MVT(官方默认)」「天地图MVT(高德素雅)」。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/basemap/definitions/category-vector.ts` | 新增 4 条 MVT 主题定义，统一瓦片模板与命名 |
| `frontend/src/domains/common/basemap/basemapPresets.ts` | 末尾追加 4 条预设，原预设标签补风格语义 |
| `frontend/src/domains/common/basemap/definitions/category-recommended.ts` | 精选清单补入 2 款主题 |
| `frontend/src/domains/cesium/constants/basemapProviderFactory.ts` | MVT 降级由白名单改为 id 前缀规则 |
| `Docs/Architecture/basemap-source-system.md` | 补主题族说明，校正定义/预设数量口径 |
| `Docs/Guide/frontend-structure.md` | `category-vector.ts` 条数与精选清单条数注释更新 |
| `Docs/Guide/CHANGELOG.md` | V3.7.23 条目（本批归并） |
| `README.md` / `Docs/README_EN.md` | 版本号与底图预设数量口径更新 |
| `Docs/LLM_record/26-12/2026-12-05/2026-12-05-tianditu-mvt-theme-family.md` | 本文 |

## 遗留与风险

1. **瓦片模板一致性已在本批修正**：4 条新定义初稿使用无扩展名模板，而既有 `vector_tianditu_mvt` 与 `_amap` 一度被改为 `{z}/{x}/{y}.pbf`。历史 tilejson 契约与其余 3 条均为无扩展名，本次统一回 `{z}/{x}/{y}`，避免同源不同路径导致部分主题 404。**服务端是否同时兼容两种路径未实测**，若 VPS 侧只接受 `.pbf`，需 5 条一并改回。
2. **Cesium 端仍为降级而非原生渲染**：3D 下无法呈现 MVT 主题样式差异，属已知能力边界（方案 C 未采纳）。
3. **样式表可用性依赖外部服务**：`style-amap.json` / `style-google.json` / `style-dark.json` 由 `vpn.negiao.cn` 提供，本仓无法验证其存在性；缺失时 OL 端会打印样式加载失败并回退为空白矢量层，需实机确认。
