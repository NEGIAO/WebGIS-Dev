# 2026-11-30 五级行政区划扩展（V3.7.21）

- **日期与时间**：2026-11-30 19:20
- **任务等级**：L3（方案已获用户明确批准后实施）
- **任务来源**：用户要求逆向 `https://map.ruiduobao.com/` 的接口规律，并在现有三级行政区划基础上扩展为省市县乡村五级。
- **规范依据**：`Docs/Force_command.md` §1（L3 方案先行 + 批准）、§2.1（禁 Git 写）、§2.8（禁静默降级）、§4（SSOT）、§5（版本号）、§6（日志）、§11（HF 平台红线）。
- **方案**：[2026-11-30-five-level-administrative-divisions-plan.md](../../TODO/2026-11-30-five-level-administrative-divisions-plan.md)

---

## 一、问题分析

### 1. 核心症状

1. 现有行政区划面板只有省 / 市 / 县三级：`useTOCStore.loadDistrictTree()` 读静态 `public/adcode_tree.json`，`DistrictManager.loadBoundary()` 硬编码阿里云 DataV 端点并以 `/^\d{6}$/` 校验 adcode。
2. 目标网站具备五级能力但源码接口未在项目中登记；其源站无 CORS，浏览器直连不可用，且矢量数据是「按需导出」而非即刻可取。
3. 阿里云 DataV 对乡镇 / 村级无对应文件，实测 `areas_v3/bound/510104022000.json` 返回 404。

### 2. 根本原因

- 数据源能力边界不同：DataV 只到县级；后两级数据掌握在 ruiduobao 的 PostGIS 服务里。
- 接口契约不统一：上游 tree 返回 `{status,data}`，gson 返回 filepath，搜索返回 SSE，落区返回 `{code,filepath}`；直接散落在业务层会造成重复解析。
- 编码位数从 6 位扩展到 6/12 位，所有校验、匹配、图层样式、TOC 元数据都需同步。

### 3. 受影响模块

| 模块 | 影响 |
|---|---|
| CF Worker `negiao-api`（外部仓库） | 新增 4 条代理路由与缓存策略 |
| `domains/common/district/` | 新增数据契约与唯一客户端 |
| `config/publicRuntime.ts`、`deploy/.env.example`、`backend/config/catalog.py` | 新增配置 key |
| `useTOCStore` / 行政区划面板 / 树节点 | 年份切换、懒加载、层级徽标与加载态 |
| `DistrictManager` / Cesium scene facade | 12 位编码、乡镇面 / 村级点、查询源注册 |
| README / CHANGELOG / 结构树 / TODO 索引 | 版本 V3.7.21 与文件登记 |

### 4. 候选方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 前端直连 ruiduobao | 改动最少 | 无 CORS，必然失败；违反平台架构约定 | 否 |
| B. 后端 FastAPI 加代理 | 可控 | HF Space 明令禁止代理 / 隧道，触碰红线 | 否 |
| C. CF Worker 代理 + 前端数据层 | 合规、边缘缓存、与现有架构一致 | Worker 在外部仓库，需单独部署 | **选用** |

### 5. 数据流与文件交互（Mermaid）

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

---

## 二、修改内容

1. **接口逆向**：实测五级 tree、年份列表、gson 导出、SSE 搜索、坐标落区全部可用；确认 6/12 位编码规律、村为 Point 且带 `hasPolygon:false`、县 / 乡镇 feature 含冗余 WKB `geom`。
2. **Worker 路由**（`NEGIAO.github.io/workers/github-stats/src/index.js`）：新增 `/api/district/tree|geojson|search|point`，统一 `{ok,schemaVersion,source,fetchedAt,cacheTtl,data}` 信封；`geojson` 走「触发导出 → filepath → 最多 3 次重试 → 剥离 geom」；TTL 分别 6h / 24h / 1h / 6h。
3. **配置登记**：`VITE_DISTRICT_FIVE_LEVEL_BASE_URL` 按登记前置顺序写入 `deploy/.env.example` 与 `backend/config/catalog.py`，再由 `publicRuntime.ts` 读取。
4. **数据层**：新增 `fiveLevelDistrictTypes.ts` 与 `fiveLevelDistrictClient.ts`，提供层级判定、树、矢量、搜索、落区四类方法，统一超时与信封校验；不 import ol / cesium。
5. **五级树 UI**：`useTOCStore` 标注静态三级树层级与可展开性，展开时按父名懒加载下一级；面板新增年份选择，树节点显示加载态；搜索框仍为已加载节点的本地过滤（跨层级搜索 UI 未接线，见 TODO T6）。
6. **双引擎加载**：OL `DistrictManager` 与 Cesium `focusDistrictByAdcode` 支持 12 位编码，乡镇面 / 村级点分流，村级使用圆点样式；行政区注册查询源并在移除 / clear 时注销；`handleControlsDistrictSelect` 校验放宽到 6/12 位。
7. **文档与版本**：README 三处 → V3.7.21，CHANGELOG 新增条目，前端结构树登记 2 个新文件，方案状态改为 🔵，版本表恒定 3 行。

## 三、修改原因

- 用户明确提出扩展为五级并要求依赖阿里云与目标网站接口；三级 → 五级是跨模块能力变更，按 L3 走方案批准流程。
- 源站无 CORS 且 HF Space 禁止代理，唯一合规路径是既有 CF Worker；统一数据层避免四个入口重复解析上游差异。
- 村级点位与乡镇面几何类型不同，必须分流样式，否则面填充对 Point 无效。

## 四、影响范围

- 行政区划面板（年份、树展开、搜索）、OL / Cesium 边界加载、TOC 图层元数据、统一查询注册表。
- 构建期配置 key（+1）、Worker 外部仓库、根 README / CHANGELOG / 结构树。
- 后端业务代码、数据库、部署面、密钥：**零改动**。

## 五、解决方案

- 选用 CF Worker 代理；前端只跟自己的 Worker 通信。
- 静态三级树保留为骨架，展开时以 Worker 返回覆盖下一级，避免一次性拉全量数据。
- 以树返回的 12 位 code 为唯一匹配键，忽略村级 feature 中实测为占位值的 `cuncode`。
- Worker 侧剥离 `geom`，避免 WKB 十六进制串随 GeoJSON 重复传输。

## 六、性能指标

未实测（本次为代码实施 + Worker 模块的真实上游功能调用，未做浏览器实机性能采样）。缓存 TTL 与路由重试次数已在 Worker 中固定，后续可按实际请求量调整。

## 七、测试方案

### Agent 已执行

- 用 Node 直接加载 Worker 模块，对四条路由发起**真实上游**调用，全部返回 200：省级树 34 条、村级树 4 条、村级 gson 1 个 Point、搜索 2 条、坐标落区返回青羊区。
- `node --check src/index.js` 通过。
- `CheckConfigRegistry.py` ✅（catalog 162 key，前端 VITE_ 13 个）、`CheckVueParadigm.py` ✅（73/73）、`CheckStructureTree.py` ✅（新增文件已登记）。
- `tsc --noEmit` 0 错误；ESLint（无 `--fix`）0 问题；平台红线自查仅 `maxRayDistance` 已知假阳性。
- 全程未执行任何 Git 写操作。

### 待用户实机验证

1. 在 `D:/Dev/GitHub/NEGIAO.github.io/workers/github-stats` 执行 `npx wrangler deploy`（Worker 源码改动不会自动上线）。
2. 打开行政区划面板，切换年份后逐级展开到乡镇与村，确认节点名称 / 编码与年份一致。
3. 点击乡镇显示面、点击村显示点，确认属性面板来源名与代码正确；OL 与 Cesium 均验证。
4. 搜索「锦江区」确认跨层级结果；点击坐标落区确认返回正确区县。
5. 触屏视口下年份选择器与树节点可点击（≥40px 触达区）。

## 八、变更文件清单

**外部仓库（未执行 Git 写操作）**

| 文件 | 说明 |
|---|---|
| `NEGIAO.github.io/workers/github-stats/src/index.js` | 新增四条 district 路由、统一信封、有限重试与 geom 清洗 |
| `NEGIAO.github.io/workers/github-stats/wrangler.toml` | 路由注释同步 |

**本项目**

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/district/fiveLevelDistrictTypes.ts` | 新增五级数据契约 |
| `frontend/src/domains/common/district/fiveLevelDistrictClient.ts` | 新增唯一数据客户端 |
| `frontend/src/config/publicRuntime.ts` | 新增基址常量 |
| `deploy/.env.example` / `backend/config/catalog.py` | 配置 key 登记 |
| `frontend/src/domains/common/layer-tree/stores/useTOCStore.ts` | 年份、静态树标注、懒加载 |
| `frontend/src/domains/ol/components/AdministrativeDivisionPanel.{vue,ts}` | 年份选择、加载事件 |
| `frontend/src/domains/ol/components/AdministrativeDivisionTreeNode.{vue,ts}` | 可展开性、加载态、事件冒泡 |
| `frontend/src/domains/ol/services/DistrictManager.ts` | 12 位编码、点样式、查询源注册 / 注销 |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | 12 位编码与数据源分流 |
| `frontend/src/app/composables/useHomeLayerAndMapRouting.ts` | adcode 校验放宽 |
| `README.md` / `Docs/Guide/CHANGELOG.md` / `Docs/Guide/frontend-structure.md` / `Docs/TODO/README.md` / 方案文档 | 版本与文档同步 |
| 本日志 | 完整审查与实施记录 |

## 九、遗留与风险

- **Worker 未部署**：源码已改但线上 `api.negiao.cn` 尚无新路由，用户部署前五级链路不可用。
- **许可限制**：源仓库标注「禁止用于商业目的」，商用前需另行确认授权。
- **上游限流**：源站提示下载超 20 次要密码、超 100 次封 30 分钟；本实现仅用浏览类接口并加缓存，但仍需观察实际请求量。
- **数据质量**：村级 `cuncode` 为占位值；以树 code 为准，若上游修正后需回归验证。
- 实机验证未执行，本日志不声称视觉 / 交互已通过。

## 十、门禁与验证结果

| 检查 | 结果 |
|---|---|
| `node --check src/index.js`（Worker） | ✅ |
| Worker 四路由真实上游调用 | ✅ 全部 200，村级为 Point |
| `python Scripts/CheckStructureTree.py` | ✅ 新增 3 个文档条目 / 2 个前端文件全部登记 |
| `python Scripts/CheckConfigRegistry.py` | ✅ B1–B4 / F1–F3 全通过 |
| `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73/73 |
| `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 跨域依赖 0 |
| `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | ✅ 0 错误 |
| ESLint（改动文件，`--no-fix`） | ✅ 0 error / 0 warning |
| 平台红线自查 | ✅ 仅 `maxRayDistance` 已知假阳性 |
| Git 写操作 | ✅ 全程未执行 `add` / `commit` / `stash` / `reset` / `checkout` |

---

## 十一、零散修补（19:28，用户实机反馈）

### 症状

用户部署 Worker 后在页面上点击乡镇 / 村级节点，弹出提示「行政区 adcode 必须是 6 位数字」。

### 根因

`frontend/src/domains/ol/spatial-analysis/composables/useDistrictManager.ts` 的 `focusDistrictByAdcode` 入口仍保留 `/^\d{6}$/` 校验与旧错误文案。该 composable 是 `MapContainer.focusDistrictByAdcode` 的实际实现，P3 只改了更下游的 `services/DistrictManager.ts` 与 Cesium facade，遗漏了这一层入口校验。

### 修复（L1 微改，版本号不变，仍属 V3.7.21 同批次）

- 校验放宽为 `/^\d{6}(\d{6})?$/`；错误文案改为「行政区 adcode 必须是 6 位（省市县）或 12 位（乡镇村）数字」；JSDoc 同步。
- 天气相关模块的 6 位校验（天气接口本身只支持市级码）**未改动**，避免越权扩大范围。

### 验证

- 全仓搜索「行政区 adcode 必须是 6 位数字」→ 0 命中。
- `tsc --noEmit` 0 错误；该文件 ESLint（`--no-fix`）0 问题。
- 用户需刷新页面（dev 模式 HMR 自动生效；生产环境需重新构建部署）后重试逐级点击。

### 变更文件

- `frontend/src/domains/ol/spatial-analysis/composables/useDistrictManager.ts`（6 位 → 6/12 位校验与文案）

---

## 十二、零散修补（19:30，env 同步）

### 症状与根因

`VITE_DISTRICT_FIVE_LEVEL_BASE_URL` 此前只登记在 `.env.example`，未同步到实际生效的 `.env` 与 `.env.local`，导致「登记表与实际配置漂移」；用户实机查看时发现两个文件差异过大。

### 修复（L1 微改，版本号不变）

- `deploy/.env` 与 `deploy/.env.local` 均新增该 key，值为 `https://api.negiao.cn/api/district`（与 `.env.example`、`catalog.py`、`publicRuntime.ts` 默认值一致，共 5 处同步）。
- `CheckConfigRegistry.py` ✅ 全通过（catalog 162 key · 前端 VITE_ 13 个）。

### 差异核对结论（未越权修改）

对 `.env.example`（148 key）与 `.env`（124 key）做了集合比对：

1. **example 有而 .env 无的 25 项**：绝大多数是绝密（`SUPER_USER`、OAuth secrets、`GUEST_TOKEN_SECRET`、`SUPABASE_KEY`、SMTP 等），按 `Force_command.md` §2.3 **绝密禁止写入仓库**，.env 留空由部署平台 Secrets 注入是正确设计，不予同步。其余为非密默认值（`AGENT_TOKENS_PER_UNIT=1000` 等），`catalog.py` 已有 default 兜底，不影响运行。
2. **.env 有而 example 无的 1 项**：`DOWNLOAD_TOKEN_LIFETIME_MINUTES=60`，全仓代码已无消费方（V3.x 删除常量后的残留），属历史孤儿；按 §2.5 不在本任务范围顺手删除，已记入 `Docs/TODO/bugfix-optimization-plan.md` 待后续清理。

### 变更文件

- `deploy/.env`、`deploy/.env.local`（新增五级代理基址）
- `Docs/TODO/bugfix-optimization-plan.md`（登记 env 孤儿 key 清理项）

---

## 十三、暂存区 Code Review（19:36，V3.7.21 收口复审）

### 13.1 审查范围与方法

对 `git diff HEAD` 的 24 文件 / 984 行新增做逐文件复审，并对两个疑点用**真实上游数据**取证，避免臆断：

- 年份参数：实测 2023 / 2017 / 2010 三个年份的 `geojson?code=510104/510100/510104022000` 数据 hash 完全一致 → 上游 gson 不随年份变化（年切换只影响树节点），**不是 bug**。
- 乡镇 / 村编码：实测锦江区全部乡镇码均以 `000` 结尾、村码不以 `000` 结尾 → `districtLevelOf` 的 `^\d{9}000$` 判定正确，**不是 bug**。村级 feature 的 `cuncode: 510104000000` 是占位值，但匹配用的是树 code，不受影响。

### 13.2 已修复的真实缺陷

1. **重命名后查询来源名陈旧**（`DistrictManager.ts`）：行政区查询源 descriptor 在 load 期固化 `name`，TOC 重命名只改 meta，点击地图弹出的来源名仍是旧值。修复：`resolveDistrictQuery` 增加 `nameProvider`，resolve 期从 `tocStore.getLayerMeta(layerId)?.name` 实时读取；与 V3.7.20 用户图层同类修复对齐。
2. **请求失败留下幽灵图层**（`DistrictManager.ts`）：原实现先 `createLayerForDistrict`（已 `map.addLayer`）再 fetch，若请求失败或空数据，图层留在地图与内部 Map 中，却未写 TOC meta 与查询源，违反 §3「场景对象必须进 TOC」。修复：把图层创建推迟到数据获取与 `features.length` 校验通过之后。

### 13.3 文档超报修正

- `CHANGELOG.md` V3.7.21 第 3 项与 `README.md` 版本表原称「搜索入口走 Worker 汇聚后的 JSON」「跨层级搜索与坐标落区」已上线；实测 `searchDistricts` / `queryDistrictByPoint` 全仓 0 调用方，面板搜索仍是本地过滤。已改为如实描述，并把 UI 接线记入 `Docs/TODO/bugfix-optimization-plan.md` T6。

### 13.4 变更文件

- `frontend/src/domains/ol/services/DistrictManager.ts`（来源名实时读取、图层创建时序）
- `Docs/Guide/CHANGELOG.md` / `README.md`（表述修正）
- `Docs/TODO/bugfix-optimization-plan.md`（T6）
- 本日志（本章节）

### 13.5 验证

- `tsc --noEmit` 0 错误；相关文件 ESLint（`--no-fix`）0 问题；四门禁全绿。
- 未执行 Git 写操作；实机验证仍待用户执行。

---

## 十四、坐标系错误修复（19:42，用户指出）

### 14.1 问题

用户明确指出：**ruiduobao 数据本身就是 WGS-84，被重复转换成了 GCJ-02 反向结果**。经复核属实——这是本批次最严重的缺陷，会造成乡镇面与村点整体偏移约 500 米。

### 14.2 根因

方案文档 §2.2 写入「两者均为 GCJ-02」的**未经核实的臆断**（违反 `Force_command.md` §2.6），实施时 `normalizeBoundaryGeoJSON` 与 Cesium `transformGcj02Geometry` 对**所有**行政区数据无条件执行 `gcj02ToWgs84`，把已是 WGS-84 的 gson 又转了一次。

### 14.3 证据链（推翻原臆断）

1. 源站前端脚本 `/js/app-main.js`（76 KB）全量搜索 `wgs84|gcj02|transform|convert` → **零命中**；`loadGeoJSONfromPath` 直接把 gson 交给高德地图渲染，无坐标转换。
2. gson 内嵌 PostGIS WKB 头 `0106000020E6100000`：`E6100000` 小端序 = `0x10E6` = **SRID 4326（WGS-84）**。
3. 锦江区 510104 与阿里云 DataV（GCJ-02）包围盒对比：ruiduobao `104.057750~104.168330 / 30.549384~30.672644`，阿里云 `104.059963~104.171620 / 30.546449~30.670089`，差值 0.002°~0.003°，远小于 GCJ-02↔WGS-84 的系统性偏移。

### 14.4 修复

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/ol/services/DistrictManager.ts` | `normalizeBoundaryGeoJSON(payload, needsGcj02Conversion)` 按源分流；`loadBoundary` 中 `needsGcj02Conversion = !isLowerLevel`（阿里云转换、ruiduobao 透传） |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | `needsConversion = level !== 'town' && level !== 'village'`，非转换路径直接透传 `f?.geometry` |

### 14.5 修正的错误文档

- 方案文档 §2.2「两者均为 GCJ-02」→ 需改为「阿里云 DataV 为 GCJ-02，ruiduobao gson 为 WGS-84」。
- CHANGELOG V3.7.21 第 4 项已补「坐标系按源分流」说明。

### 14.6 验证

- `tsc --noEmit` 0 错误；ESLint 0 问题。
- **待用户实机验证**：乡镇与村级矢量应落在正确位置（与 ruiduobao 官网一致），不再整体偏移。

---

## 十五、村级几何类型假设纠错（19:55，用户指出）

### 15.1 问题

用户指出：**村级不一定是点，也可能是面**。此前我用单个村级样本（`510104022011` 返回 Point）推断「所有村级都是点」，属采样偏差与臆断（违反 §2.6）。

### 15.2 证据链

1. 源站前端 `app-main.js` 的 `loadCunData` 明确按 `data.message === 'Point'` 分支处理点/面两种村级数据，说明两者都存在。
2. 源站下载选项含独立值 `polygon`（面（村级边界）），与 `point` / `point_plus_xiang` 等并存。
3. 当前线上 `/getCunAddress?code=` 的 `message` 已改为 `"Data exported successfully"`，不再传几何类型——**唯一可靠判据是实际 GeoJSON 的 `geometry.type`**。

### 15.3 修复

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/ol/services/DistrictManager.ts` | 注释改为「按实际 geometry 自适应」（样式代码早已按 type 分流，无需改逻辑） |
| `frontend/src/domains/cesium/composables/interaction/useCesiumSceneFacade.ts` | 注释改为点/面混合说明；`marker*` 只作用于点、`stroke/fill` 只作用于面，OL/Cesium 均自适应 |
| CF Worker `src/index.js` | `geometryType` 从「首个 feature 类型」改为 `geometryTypes` 集合（去重统计），兼容字段保留首个 |
| `fiveLevelDistrictTypes.ts` / `fiveLevelDistrictClient.ts` | `DistrictGeoJsonMeta` 新增 `geometryTypes: string[]` 并透传 |
| CHANGELOG / README / 方案 / 本文 §二、§三 | 「村级为点」错误表述改为「按实际 geometry 自适应」 |

### 15.4 说明

本日志 §二、§三中「村级点」等表述是当时的原始记录，保留不删改；以本章节为准。

### 15.5 验证

- Worker `node --check` 通过；前端 `tsc --noEmit` 0 错误；ESLint 0 问题。
- **待用户实机验证**：找到返回 Polygon 的村级 code 后确认面样式正确（点样式用于 Point，面样式用于 Polygon/MultiPolygon）。

### 15.6 追加：用户截图揭示的真实 Bug（20:02）

用户截图给出实例：**汕头市潮南区凤岗街道峰下居委会 `440515002004`** 在源站显示为**面（MultiPolygon）**。用户明确指出我应先看开源源码而非靠脚本片段推断。

**实测复现**：该 code 经我 Worker 的 `/api/district/geojson` 返回 `502 invalid filepath` —— 面数据根本加载不出来。

**源码取证**（`git clone ruiduobao/china-divisions-map`）：

1. `routes/vector.js`：`queryCunByCode` 支持 `loadMode=point|polygon|auto`，`polygon` 模式查 `"CUN"` 面表；默认配置为 `point`，所以不显式传就只出点。
2. `app.js` 兼容路由 `/getGsonFile?code=<file>` 从 `public/vectordata/<file>.gson` 读文件。
3. 线上实测 `getGsonDB?code=440515002004&loadMode=polygon` → `filepath="/getGsonFile?code=440515002004_poly"`；直取该 URL 得到 `MultiPolygon` GeoJSON（936 字节）。

**根因**：我 Worker 的 filepath 白名单 `^\/vectordata\/\d{6,12}\.gson$` 只认旧的静态路径，拒绝了新的 `/getGsonFile?code=*_poly` 兼容路径；且未传 `loadMode=polygon`，上游默认只给点。

**修复**（`NEGIAO.github.io/workers/github-stats/src/index.js`）：

- 12 位 code 的触发 URL 追加 `&loadMode=polygon`（上游无面数据时自动回退点）。
- filepath 白名单扩展为两种形态：`/vectordata/<安全文件名>.gson` 与 `/getGsonFile?code=<安全文件名>`，只做形态校验不拼接路径，避免 SSRF。
- 元信息 `geometryTypes` 集合已在上一步加入。

**验证**：本地加载 Worker 模块直调——`440515002004 → MultiPolygon`、`510104022011 → Point`，均 200。Worker 已改源码，**需重新 `wrangler deploy` 才在线生效**。

**教训**：逆向必须 `clone` 开源仓库读后端源码（routes/services/config），不能只看前端脚本片段和少量样本；Force_command §2.6 禁止臆断的部分我这次连续犯了三次。
