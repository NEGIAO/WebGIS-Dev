# 2026-12-01 修复导入图层「标注」开关不可用（V3.7.24）

- **日期与时间**：2026-12-01 11:05
- **任务等级**：L2（3 个前端文件的判据修正）
- **任务来源**：用户反馈「2D 文件上传后无法进行标注 action 的开关」。
- **规范依据**：`Docs/Force_command.md` §2.8（禁静默降级）、§4（SSOT）、§5（版本号）、§6（日志）。

---

## 一、问题分析

### 1. 排查过程

先按「导入 → 数据源注册 → TOC」全链路审计（OL/Cesium 双引擎），确认导入主体均已入树：

| 入口 | TOC | 查询源 |
|---|---|---|
| 2D 上传（GeoJSON/SHP/KML/TIF/ZIP/KMZ/文件夹） | ✅ `userDataLayers` + `standardTocItem` | ✅ |
| 2D 栅格 / 无地理参考 TIF | ✅ | ✅ |
| 建筑抓取 / 共享资源 | ✅ 复用上传管线 | ✅ |
| 3D 导入（GLB/3D Tiles/KML/CZML/GeoTIFF/SHP） | ✅ `loadedDataSources` + `type` | ✅ |

「导入但不在 TOC」未复现。随后聚焦用户指出的「标注开关」，链路为：
`TOCTreeItem.menuCapabilities` → `contextMenu` 渲染菜单项 → `commandDispatcher` 派发
`toggle-layer-label-visibility` → `HomeView` → `MapContainer.setUserLayerLabelVisibility`
→ `useUserLayerActions.setUserLayerLabelVisibility` → 标注层样式重建。

### 2. 根因

**根因 A（主因，判据错位）**

`TOCTreeItem.ts:201` 原实现：

```ts
const canToggleLabel = !!actions.label && isValidLabel(node?.raw?.name || node?.name, 100).valid;
```

标注文本实际取自**要素属性**（`metadata.labelField`，导入时由 `pickFeatureLabelField` 选定），
而菜单可用性却由**图层名**决定。`isValidLabel` 的规则包括：

- 名称以「无」「未知」开头 → 无效（`labelValidator.ts:71-72`）；
- 非白名单特殊符号出现 **2 个以上** → 无效（`labelValidator.ts:138-147`）；
- URL 编码比例 > 60%、长度 > 100 → 无效。

因此文件名形如 `未知区域.geojson`、`A&B+C.shp`、百分号编码名时，即使图层有合法标注字段，
「开启标注」整项菜单**直接消失** —— 用户看到的就是「无法进行标注 action 的开关」。

**根因 B（WebGL 单层）**

要素数 > 5000 时 `createManagedVectorLayer` 走 `WebGLVectorLayer`（`useCreateManagedVectorLayer.ts:192-204`），
此时 `labelLayer = null`，且 WebGL 图层的 style 契约是**扁平对象**（`{ 'fill-color': … }`）而非 OL `Style`。
标注开关走到 `applyManagedLayerStyle` 会退化为 `buildManagedLayerStyle` 并 `setStyle(OL Style)`，
对 WebGL 图层静默失效 —— 开关可点但无任何效果。

### 3. 方案

| 方案 | 结论 |
|---|---|
| A. 直接去掉 `isValidLabel` 校验 | 否：无标注字段的图层会退回用「无标题」之类名称当标注 |
| B. 有标注字段即开放，无字段时回退校验图层名 | **选用**：与真实标注来源对齐，且保留垃圾名兜底 |
| C. WebGL 图层继续开放标注并改造样式契约 | 否：需为 WebGL 单独实现文字渲染，超出本次范围；先诚实禁用 |

---

## 二、修改内容

1. `TOCTreeItem.ts`：`menuCapabilities` 读取 `raw.metadata.labelField`，有字段即开放标注项，无字段时才回退 `isValidLabel(图层名)`。
2. `layerHelpers.ts`：`canToggleLabel` 增加 WebGL 判定（`_useWebGL`），此类图层不开放标注项，并注明原因。
3. `useUserLayerActions.ts`：`setUserLayerLabelVisibility` 找不到目标图层时 `console.warn`，不再静默 return。

## 三、影响范围

- 2D 导入图层的 TOC 右键菜单与标注开关；3D 节点不受影响（走 `cesiumTocActions` 独立分流）。
- 后端、Worker、配置 key：零改动。

## 四、验证

| 项目 | 结果 |
|---|---|
| `vue-tsc --noEmit` | ✅ exit 0 |
| `eslint`（改动文件） | ✅ 0 问题 |

**未验证**：未做浏览器实机复验（不声称交互通过）。需用户用原先失败的那份数据重新导入，确认「开启标注」出现且可切换；若仍不可用，控制台会输出 `[userLayers] 标注开关找不到目标图层` 或菜单仍缺项，据此可继续定位。

## 五、遗留

- WebGL 大数据图层（> 5000 要素）目前不支持标注：需为 WebGLVectorLayer 实现独立的文字样式契约，属功能增强，未在本批处理。
- 顺带审计发现的其它缺口（未改，属另一批）：Cesium Ion 地形图层显隐走 `entity.show` 无效；绘制/搜索/空间分析产物未传 `standardTocItem`，`layerType` 退化为几何类型。

## 六、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/layer-tree/components/TOCTreeItem.ts` | 标注可用性判据 |
| `frontend/src/domains/ol/stores/layer/layerHelpers.ts` | WebGL 图层不开放标注 |
| `frontend/src/domains/ol/layer/composables/useUserLayerActions.ts` | 找不到目标时告警 |
| `Docs/Guide/CHANGELOG.md` / `README.md` | V3.7.24 |
| 本日志 | 排查与修复记录 |
