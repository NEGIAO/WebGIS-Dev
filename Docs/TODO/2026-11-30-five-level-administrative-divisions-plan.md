# 五级行政区划扩展方案（省 / 市 / 县 / 乡镇 / 村）

> 状态：🔵 实施中（P1–P4、层级徽标、跨层级搜索与坐标落区入口均已落地；外部 Worker 访问与真机验收待完成）
> 任务等级：L3（跨模块：新增数据源 + Worker 路由 + 配置 key + 双引擎 UI）
> 落地版本：V3.7.21（用户 2026-11-30 明确批准后实施）
> 编写时间：2026-11-30 19:05

---

## 一、背景与目标

现有行政区划面板由 `public/adcode_tree.json` 静态树 + 阿里云 DataV `areas_v3/bound/<adcode>.json` 构成，只覆盖**省 / 市 / 县三级**。`DistrictManager.loadBoundary()` 与 `useHomeLayerAndMapRouting.handleControlsDistrictSelect()` 均以 `/^\d{6}$/` 校验 adcode。

目标：在现有三级基础上扩展为五级，新增**乡镇与村级矢量**（几何类型可能是点或面，必须按 feature 实际 geometry 自适应，禁止按层级推断），支持按年份检索、树状浏览、双引擎（OL / Cesium）加载与 TOC 管理。数据源为阿里云 DataV（前三级）+ 开源项目 `ruiduobao/china-divisions-map`（后两级及五级树）。

## 二、逆向事实基线（2026-11-30 实测）

### 2.1 可用接口

| 用途 | 端点 | 状态 |
|---|---|---|
| 五级树 | `GET /api/tree/{provinces,cities,counties,towns,villages}` | ✅ 五级全部 200，参数逐级累加 `year` → `province` → `city` → `county` → `town` |
| 年份列表 | `GET /get-years` | ✅ `2023 / 2021 / 2018 / 2017 / 2010` |
| 矢量导出 | `GET /getGsonDB?code=<code>` | ✅ 返回 `{filepath:"/vectordata/<code>.gson"}`；**按需生成**，首次直取可能 404，须按 filepath 二次请求 |
| 矢量文件 | `GET /vectordata/<code>.gson` | ✅ 标准 GeoJSON FeatureCollection |
| 坐标落区 | `GET /getGsonDB/point-query?lng&lat&year` | ✅ 返回省/市/县 code + filepath |
| 村级地址 | `GET /getCunAddress?code=<12位>` | ✅ 同上 |
| 名称搜索 | `GET /search?keyword=` | ✅ SSE：`provinceDone` / `result` / `done` |

### 2.2 数据与编码规律

- 省 / 市 / 县 = 6 位（如 `510104`）；乡镇 / 村 = 12 位（如 `510104022000`、`510104022011`）。
- 几何：省市县乡镇 = MultiPolygon；村 = Point，属性含 `hasPolygon:false`、`dataType:"point"`、`sheng/shi/xian/xiang/cun`。
- 阿里云 DataV 仅覆盖前三级：实测 `areas_v3/bound/510104022000.json` 返回 404，后两级必须走 ruiduobao。
- **坐标系按源分流（原稿写「两者均为 GCJ-02」为错误臆断，2026-11-30 修正）**：阿里云 DataV 为 GCJ-02，需 `gcj02ToWgs84` 转换；ruiduobao gson 本身已是 WGS-84（源站前端零坐标转换 + WKB `SRID 4326`），必须原样透传，二次转换会造成约 500m 偏移。

### 2.3 四个已知坑（方案必须处理）

1. **无 CORS**：上游未返回 `Access-Control-Allow-Origin`，浏览器直连必失败 → 必须经 CF Worker 代理；按 `Force_command.md` §11 红线，HF Space 禁止挂代理。
2. **导出时序**：`getGsonDB` 是「触发导出」而非直接给数据，客户端必须二次请求 filepath 并做有限重试。
3. **属性污染**：乡镇 / 县 feature 含巨大 WKB 十六进制 `geom` 字段（与 geometry 重复）；村级 `cuncode` 实测为占位值 `510104000000`，**查询与匹配以树返回的 code 为准**。
4. **许可**：源仓库标注「禁止用于商业目的」；本方案仅作技术集成，商用前需另行确认授权。

## 三、架构与数据流

```mermaid
flowchart LR
    P[行政区划面板] --> T[useTOCStore 五级树]
    T --> C[fiveLevelDistrictClient]
    C --> W[(api.negiao.cn Worker)]
    W --> R[map.ruiduobao.com]
    W --> A[阿里云 DataV]
    C --> D[DistrictManager / Cesium facade]
    D --> L[TOC + OL / Cesium 图层]
```

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as 前端 client
    participant W as Worker
    participant R as ruiduobao
    U->>F: 展开乡镇 / 点击村点
    F->>W: GET /api/district/geojson?code=12位
    W->>R: GET /getGsonDB?code
    R-->>W: filepath
    W->>R: GET filepath（有限重试）
    R-->>W: GeoJSON
    W->>W: 删 geom / 边缘缓存 / 统一信封
    W-->>F: 清洗后 GeoJSON
    F->>F: GCJ02→WGS84 / 建层 / 入 TOC
```

## 四、实施方案

### 4.1 Worker 层（外部仓库 `NEGIAO.github.io/workers/github-stats`，独立 `wrangler deploy`）

新增 4 条路由，统一返回 `{ ok, source, fetchedAt, cacheTtl, data }`：

- `/api/district/tree?level=...&year=...&province=...&city=...&county=...&town=...`
- `/api/district/geojson?code=<6|12位>&year=...`：触发导出 → 取 filepath → 最多 3 次有限重试 → 剥离 `geom` 属性 → 边缘缓存（省市县 6h / 乡镇村 24h）
- `/api/district/search?keyword=...`：把 SSE 汇聚为普通 JSON 数组
- `/api/district/point?lng=...&lat=...&year=...`

不写任何密钥；不触碰 `.github/workflows/` 与 HF 部署面。

### 4.2 前端分层（依赖方向 `app/` → `domains/`，新增逻辑一律 `.ts`）

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/common/district/fiveLevelDistrictTypes.ts` | 新增：树节点 / 信封 / 查询参数类型 |
| `frontend/src/domains/common/district/fiveLevelDistrictClient.ts` | 新增：只调 Worker 基址，含树 / 矢量 / 搜索 / 落区四个方法 |
| `frontend/src/config/publicRuntime.ts` | 新增 `DISTRICT_FIVE_LEVEL_BASE_URL` 常量（唯一环境入口） |
| `frontend/src/domains/common/layer-tree/stores/useTOCStore.ts` | 静态树保留为三级骨架，展开时按需挂载乡镇 / 村子节点，标记 `level` 与 `hasChildren` |
| `frontend/src/domains/ol/services/DistrictManager.ts` | `loadBoundary` 接受 6/12 位；6 位走阿里云、12 位走 Worker；按实际 geometry 类型选点/面样式；补查询源注册 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | 同步支持 12 位与点/面混合要素，保证双引擎一致 |
| `frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue` / `AdministrativeDivisionTreeNode.vue` | 年份选择器 + 懒加载展开 + 加载中 / 加载失败态；`@media (pointer: coarse)` 触达区 ≥40px。**V3.7.30 已实施**：层级徽标、名称搜索与坐标落区入口（T6） |
| `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` | adcode 校验从 6 位放宽到 6/12 位，透传 level |

### 4.3 配置 key 登记（顺序强制：先登记 → 再读取 → 再跑门禁）

- `deploy/.env.example` 新增 `VITE_DISTRICT_FIVE_LEVEL_BASE_URL=https://api.negiao.cn/api/district`
- `backend/config/catalog.py` 同步登记该项
- `publicRuntime.ts` 读取该项，默认回退同上
- 运行 `python Scripts/CheckConfigRegistry.py`

## 五、分阶段任务

- **P0 方案批准**：本文获用户明确批准（当前阶段）。
- **P1 Worker**：外部仓库新增 4 路由并部署；用 curl 验证五级树与 12 位 gson。
- **P2 数据层**：新增两个 `.ts` 文件 + 配置登记 + 门禁通过。
- **P3 双引擎加载**：`DistrictManager` 与 Cesium facade 支持 12 位 / 点图层 / TOC 注册。
- **P4 UI 与文档**：面板年份与层级、触屏基线、CHANGELOG / README / 结构树 / 日志，版本号 V3.7.21。

## 六、验收标准

- [ ] 五级树可逐级展开到村，年份切换生效：**年份已贯通树与矢量（V3.7.21）**；端到端待 Worker 部署后验证。
- [x] 跨层级搜索与坐标落区已接线（V3.7.30）：两字符起服务端搜索、防抖、取消过期请求、年份透传、结果复用原选择链路。公开 Worker 实测返回 Cloudflare 403/1010，端到端验收仍受外部访问限制。
- [ ] 点击乡镇显示面、点击村显示点；OL 与 Cesium 均可加载且进入 TOC：代码已实现，待实机。
- [ ] 12 位 adcode 不再被「必须是 6 位」拦截；点/面要素按实际 geometry 自适应样式：代码已实现，待实机。
- [x] 代理不落在 HF Space；无新增密钥；上游无 CORS 问题。
- [x] `CheckStructureTree.py` / `CheckConfigRegistry.py` / `CheckVueParadigm.py` / `CheckDomainDeps.py` 全绿；`tsc --noEmit` 0 错误；ESLint 0 问题（V3.7.21 批次复跑通过）。
- [ ] 实机验证由用户执行，Agent 不声称浏览器验证通过。

## 七、风险与缓解

| 风险 | 缓解 |
|---|---|
| 上游导出限流（网站提示 20 次后要密码、100 次后封 30 分钟） | Worker 边缘缓存 + 最小必要调用；只做浏览不碰下载接口 |
| 村级 `cuncode` 占位值 | 以树 code 为唯一匹配键，忽略 feature 里的 `cuncode` |
| 属性中 WKB `geom` 导致载荷膨胀 | Worker 侧剥离后再返回 |
| Worker 在外部仓库，需单独部署 | P1 单独验证；未部署前前端使用 .env 中默认基址，不阻塞本地开发 |
| 许可非商用 | 交接块显式提示，商用前需授权确认 |

## 八、范围外

- 不改后端业务代码与数据库结构；不在 HF Space 放任何代理。
- 不做 SHP / KML / GeoPackage 下载（仅浏览与加载）。
- 不重写现有三级静态树；只在其上懒挂载后两级。
