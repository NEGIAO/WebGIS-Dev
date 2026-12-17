# 统一数据源注册 → TOC → 点击查询 契约方案（L3）

> 状态：✅ 已完成（P0–P4 主体与兼容桥清理均随 V3.7.20 批次落地；内部迭代号 V3.7.28–V3.7.29 已归并）
> 提出日期：2026-11-30
> 任务等级：L3（跨模块数据契约重构，未经批准不得施工）
> 调研依据：[2026-11-30 属性查询面板无效载荷审计](../../LLM_record/26-11/2026-11-30/2026-11-30-query-panel-invalid-payload-audit.md)

## 一、问题定性

当前「属性信息」面板的数据来自各点击入口**临时拼装**的 payload：地图点选、右键、在线服务 identify、栅格采样、绘图测量、瓦片网格标签各有各的字段形状，且同一份"内部字段黑名单"在两处重复定义。V3.7.27 的修复只是给每个入口补兜底字段，**没有改变"点击时才现攒数据"这一根本结构**。

结果是：新增任何可查询对象，都必须同时改 ① 建数据源、② 建 TOC 节点、③ 点选处理器、④ 面板渲染，四处漏一处就出现"面板打开但数据无效"。

这不是增加几个字段能解决的问题，需要补一层**注册期声明、点击期复用**的统一契约。

## 二、现状证据（基于实际代码）

| 现状 | 代码位置 | 后果 |
|---|---|---|
| `EngineTreePort` 只有 `prefix/listRecords/buildGroup/isStyleSupported/handleAction`，无查询能力位 | `common/layer-tree/engineTreePort.ts:37-48` | 地图点击从不向 TOC/端口查能力 |
| 在线服务注册记录有 `queryable/infoFormat`，但 identify 时另建 `{...record, arcgis:true}` 临时对象，且还有第二份 `WMS_INFO_CACHE` | `common/basemap/remoteServices.ts:30-82`；`ol/layer/composables/useLayerControlHandlers.ts:152-176`；`common/basemap/wmsService.ts:28-29` | 注册记录不是查询真相源 |
| 用户图层/栅格有 `managedLayerId` 与 `rasterSampler`，但点击只拿 id 做高亮，不拿注册信息做查询 | `ol/layer/composables/useManagedLayerRegistry.ts:150-185`；`ol/composables/useMapEventHandlers.ts:278-303` | 能力信息存在但点选链路用不上 |
| 瓦片网格覆盖层明确不进 TOC，却有 `tileGridInfo` 直接进面板 | `ol/composables/useMapTileGridOverlay.ts:11,391-398` | 完全绕过注册，是"临时拼 payload"的典型 |
| 内部字段黑名单重复两份 | `ol/composables/useMapEventHandlers.ts:39-42`；`app/composables/useHomeTocAndAttributeActions.ts:63-65` | 易漂移 |
| 两条属性通道并行（左下查询面板 / 属性表 attrStore），无注册期裁决 | `useHomePanels.ts:296-302`；`stores/useAttrStore.ts:235-249` | 同一数据源在不同入口表现不一致 |

`common/data-protocol/` 目前只有 `featureKey.ts`，没有任何 QueryPayload / IdentifyResult / 数据源能力类型。

## 三、目标与非目标

**目标**
1. 数据源在创建时**一次注册**查询能力、字段装配规则与展示方式，注册结果进入 TOC 节点。
2. 地图点击只做一件事：定位命中对象 → 按注册记录解析 → 产出统一结果信封 → 面板渲染。
3. 新增可查询对象只需改"注册点"，不再改点击处理器和面板。
4. 无注册数据源不弹面板；不编造占位数据。

**非目标**
- 不改变底图瓦片请求、图层渲染与 URL 同步逻辑；
- 不合并左下查询面板与属性表为同一个 UI（本次只统一数据契约，展示仍可分流）；
- 不扩展后端 API。

## 四、核心契约设计

新增 `frontend/src/domains/common/data-protocol/querySource.ts`（零 OL/Cesium 依赖）：

```ts
export type QuerySourceKind = 'vector' | 'raster' | 'service' | 'system';
export type QueryEngine = 'ol' | 'cesium' | 'common';

export interface QueryField {
  key: string;
  label: string;
  value: unknown;
  kind?: 'text' | 'url' | 'number' | 'coordinate';
  group?: string;
}

export interface QueryContext {
  feature?: any;
  layer?: any;
  coordinate?: [number, number];   // EPSG:3857
  nodeId?: string;                 // TOC 节点 id
  extra?: Record<string, unknown>;
}

export interface QueryResultEnvelope {
  schemaVersion: 1;
  sourceId: string;
  sourceName: string;
  sourceKind: QuerySourceKind;
  title?: string;
  fields: QueryField[];
  meta?: Record<string, unknown>;  // layerId/featureId 等内部字段，不直接渲染
}

export interface QuerySourceRegistration {
  id: string;                      // 与 TOC 节点同源：layer_<n> / rsvc:<id>:L:<name> / cesium:<id> / system:<id>
  nodeId?: string;
  kind: QuerySourceKind;
  engine: QueryEngine;
  name: string;
  queryable: boolean;
  matcher?: (ctx: QueryContext) => boolean;
  resolve: (ctx: QueryContext) => QueryResultEnvelope | null;
  capabilities?: {
    attributeTable?: boolean;
    identify?: boolean;
    export?: boolean;
  };
}
```

注册表 API（与 `engineTreePort` 同风格，按 id 幂等）：

```
registerQuerySource(reg): () => void
unregisterQuerySource(id)
getQuerySource(id)
matchQuerySource(ctx): QuerySourceRegistration | null
listQuerySources(): QuerySourceRegistration[]
```

内部字段集合与"是否有可展示字段"判定下沉到此文件，删除现有两处重复黑名单。

## 五、架构图

```mermaid
flowchart TB
    A[数据源创建<br/>矢量/栅格/在线服务/系统覆盖层] --> B[注册期<br/>registerQuerySource<br/>声明 queryable + resolve + fields]
    B --> C[(QuerySourceRegistry<br/>按 id / nodeId 索引)]
    B --> D[TOC 节点<br/>layer_ / rsvc: / cesium: / system:]
    E[地图点击<br/>feature + layer + coordinate] --> F[节点解析<br/>managedLayerId / rsvc / cesium / matcher]
    F --> C
    C -->|未注册或 queryable=false| G[不弹面板]
    C -->|命中注册| H[resolve → QueryResultEnvelope]
    H --> I[查询面板<br/>按 group 渲染 fields<br/>url 渲染为链接]
    H --> J[属性表 attrStore<br/>capabilities.attributeTable=true 时联动]
    D -.展示注册来源与能力.-> I
```

```mermaid
sequenceDiagram
    participant U as 用户
    participant M as 地图点击处理器
    participant R as QuerySourceRegistry
    participant S as 已注册数据源 resolve
    participant P as 查询面板
    U->>M: 单击要素/标签
    M->>M: 提取 feature/layer/coordinate/nodeId
    M->>R: matchQuerySource(ctx)
    alt 无注册或不可查询
        R-->>M: null
        M-->>U: 不弹面板
    else 已注册
        R-->>M: registration
        M->>S: resolve(ctx)
        S-->>M: QueryResultEnvelope
        M->>P: emit('query-result', envelope)
        P-->>U: 分组字段 + 可点击链接
    end
```

## 六、注册点清单

| 数据源 | 注册时机 | nodeId | resolve 职责 |
|---|---|---|---|
| 用户矢量图层（绘制/上传/搜索/路线） | `useManagedLayerRegistry.addManagedLayerRecord` | `layer_<n>` | 读要素属性 + 坐标兜底 |
| 栅格图层 | `rasterLayerFactory` / `nonGeorefTiffLayer` 建层时 | `layer_<n>` | 调 `rasterSampler` 出波段/像元/坐标 |
| 在线服务 | `registerRemoteService` | `rsvc:<id>[:L:<sub>]` | 复用 `queryCandidateAtPoint`，带 serviceId/infoFormat |
| Cesium 数据源 | `useCesiumLayersStore` 新增记录时 | `cesium:<id>` | 3D 属性/高亮（沿用 2D 专属能力关闭的约定） |
| 系统覆盖层（瓦片网格、经纬网） | 覆盖层 `ensureLayer` 时 | `system:tile-grid` 等 | 从要素 `tileGridInfo` 生成字段；URL 走 `getTileUrlFunction` |

系统覆盖层是否要在 TOC 中显示为可见节点，见第八节待决策项。

## 七、迁移阶段（每阶段可独立验收）

1. **P0 契约层**：新增 `querySource.ts` 与注册表；补 `query-result` emit 声明；不接任何调用方，行为不变。
2. **P1 OL 主链路**：用户矢量 + 栅格 + 在线服务三个注册点接入；地图单击/右键改为 `matchQuerySource → resolve`；暂时保留 `feature-selected` 兼容桥接事件，避免 Agent 工具链路断裂。
3. **P2 面板渲染**：`featureQueryResult` 升级为 `QueryResultEnvelope`，面板按 `group` 分组、`kind:'url'` 渲染链接；来源标签由 `sourceName/sourceKind` 提供。
4. **P3 系统覆盖层**：瓦片网格/经纬网注册，TOC 增 `system:` 分组；移除点击处理器对 `tileGridInfo` 的特判。
5. **P4 收尾**：Cesium 注册接入；删除两处重复黑名单与旧 `feature-selected` 兼容桥；更新架构文档、结构树、版本号；全量门禁与实机验证。

## 八、待用户决策项

1. **系统覆盖层是否入 TOC**：方案默认为「注册但不建可见节点（system 分组可折叠展开）」，避免两个面板按钮同时控制同一层；若你要求完全入 TOC 并接管显隐，需要同步改按钮与 TOC 动作。
2. **无注册要素的处理**：方案默认「不弹面板」（不再用 V3.7.27 的坐标兜底），以保证"没注册就不展示"；若你希望保留兜底，需注册一个 `system:unnamed` 通用源。
3. **兼容桥保留时长**：建议保留一个版本周期（V3.7.28）供 Agent 工具迁移，下一版本移除。

## 九、风险与取舍

- **id 一致性**：`rsvc` 子图层 id 采用 `encodeURIComponent` 编码，注册与点击解析必须复用同一构造函数，不自行拼字符串。
- **生命周期**：Cesium store 在模式切换时清档，注册需随记录增删同步注销，否则出现幽灵查询源。
- **兼容成本**：Agent 工具能力目前读 `feature-selected`，桥接期新旧事件并存，字段口径最终以 envelope 为准。
- **不编造数据**：resolve 拿不到真实值时返回 `null` 或省略字段，不生成"未知"占位——这是修复"无效面板"的核心原则。

## 十、验收标准

1. 新增一个可查询图层只需在注册点登记 `QuerySourceRegistration`，不改点击处理器与面板代码；
2. 点击任何未注册对象不弹面板；
3. 瓦片网格标签、矢量要素、栅格、在线服务四类点击均给出正确分组字段，URL 可跳转；
4. TOC 节点能展示该数据源的查询能力来源（`sourceId/sourceKind`）；
5. 两处重复内部字段黑名单归零；
6. 双引擎门禁、结构树、配置登记、tsc、ESLint、build 全绿；**实机验证待用户执行，本次不声称通过**。

---

**方案已于 V3.7.20 批次实施完毕并归档；第八节三个决策项随批次落地，追溯见 [本次审查日志](../../LLM_record/26-11/2026-11-30/2026-11-30-staged-code-review-v3.7.20.md) 与各过程日志。**
