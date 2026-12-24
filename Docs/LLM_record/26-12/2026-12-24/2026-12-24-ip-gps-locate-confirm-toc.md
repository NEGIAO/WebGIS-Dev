# IP/GPS 自动定位改为 3 秒询问确认移动视图并自动加入 TOC

## 背景与根因

用户反馈：进入系统后的 IP/GPS 自动定位会直接移动地图视图，体验打扰较强。期望改为：
1. **不再自动移动视图**，而是主动向用户发起允许/确认询问；
2. **3 秒内没有同意**（超时、点击「暂不」或关闭），**不移动**地图视图到用户的 IP/GPS 位置；
3. 无论是否同意移动视图，**都必须自动将用户 IP/GPS 位置加入到 TOC 图层树并显示**。

经源码排查，根因在以下两处：
1. `frontend/src/domains/ol/composables/useMapBootstrap.ts` 的 `runDeferredStartupTasks()` 在非分享入口直接调用 `zoomToUser()`，而 `zoomToUser` 默认 `animate: true`，在 `useUserLocation.ts` 的 `updateUserPosition()` 中直接执行 `mapInstance.value.getView().animate({ center: coord, zoom: 18, duration: 1000 })`，无条件劫持了用户视野（且 IP 城市级定位也会错误放大到 zoom 18）。
2. `useMapBootstrap.ts` 创建的 `userLayer`（使用 `userLocationSource`）从未通过 `addManagedLayerRecord` 登记进 `userDataLayers` / TOC，导致用户既无法在 TOC 中看到/控制自己位置的显隐、透明度、缩放与移除，也无法在拒绝自动移动后再从 TOC 按需定位。

另排查确认：
- `frontend/src/main.ts` 调用的 `markIpLocationFromBackend()` 仅写 `globalUserLocationContext` 与 URL `loc=ip`，**不移动视图**，无需改动。
- `useMapState.ts` 监听 `USER_LOCATION_CONTEXT_CHANGE_EVENT` 仅同步 URL 参数，**不移动视图**，无需改动。
- `MapContainer.vue` 的 `@locate-me`（用户主动双击 Home 按钮）为显式用户意图，保留直接定位移动行为，但显式包裹参数以防事件对象误传，并同样同步更新 TOC。

## 改动方案

### 1. 复用全局吐司岛支持「严格 3 秒倒计时 + 操作按钮」（非阻塞）

不新建全屏模态遮罩（避免首屏出现暗色 backdrop 阻塞地图交互与焦点陷阱），在既有全局 `#global-message-host` 吐司岛增加最小通用能力：

- `frontend/src/domains/common/shell/useMessage.ts`：
  - 新增 `MessageAction` 类型（`label` / `primary?` / `showCountdown?` / `onClick?`），并在 `ToastMessageItem` 与 `createMessage` 支持可选 `actions` 与 `strictDuration`。
  - 对含 `actions` 或 `strictDuration: true` 的消息豁免 `applyFastDuration`（防止首屏 burst 期把 3s 压缩成 800ms）。
- `frontend/src/domains/common/shell/useMessageIslandMotion.ts`：
  - `strictDuration: true` 时跳过错峰顺延（严格 `now + baseDuration` 到期），保证 3s 倒计时准确。
  - `handleItemClick(item)` 对含 `actions` 的消息忽略正文点击关闭，防止误触直接关闭询问。
  - 暴露 `getRemainingMs(id)` 供倒计时文案实时显示。
- `frontend/src/domains/common/shell/Message.ts` & `Message.vue`：
  - 有 `actions` 时渲染按钮行；主按钮支持实时秒数倒计时（如 `允许移动 (3s)` → `(2s)` → `(1s)`），与顶部进度条同相位并在悬停时同步暂停。
  - 严格遵守 UI 规范：零 `transition: all`、零硬编码 6 位 hex 色值、触屏 `@media (pointer: coarse)` 按钮高度 ≥ 40px、尊重 `prefers-reduced-motion`。

### 2. 定位编排：先入 TOC 显示，再弹出 3 秒询问

- `frontend/src/domains/common/map-view/useUserLocation.ts`：
  - `UseUserLocationOptions` 新增可选回调 `onLocationSynced`。
  - `zoomToUser(options)` 新增可选参数 `confirmBeforeMove?: boolean`（默认 `false`）。
  - 选出最佳候选（GPS/IP）后，**立即**执行 `updateUserPosition(..., false)` 写入 `userLocationSource` 并回调 `onLocationSynced` 将位置图层加入 TOC 且保持可见（`visible: true`）。
  - 若 `confirmBeforeMove && !silent`：与逆地理编码并行弹出 3s 询问吐司（`允许移动` / `暂不`），**不等待** 8s 逆地理超时；
    - 仅当用户在 3s 内点击 `允许移动` 且未被 `abort` 时调用 `moveViewToCandidate`（GPS → `zoom: 18`；IP → 优先 GCJ-02→WGS-84 纠偏后 `fitToLonLatExtent`，无范围则 `zoom: 11`）。
    - 超时、点击 `暂不`、关闭或 `abort` 均不移动视图，且 `abort` 时主动移除询问吐司避免残留。
    - 逆地理编码完成后仅就地更新 `position` 要素属性与 TOC 记录元数据（不清空重绘，不移动视图），并继续更新 `globalUserLocationContext` 与 URL `loc=` 标记。
    - `confirmBeforeMove` 模式下不再重复弹出第二条「定位成功」提示。
  - `silent: true`（如分享链接 `?s=1`）时既不询问也不移动视图，但仍静默加入 TOC 并显示。
  - 显式手动调用（`confirmBeforeMove: false, animate: true`）保持立即移动到目标位置（同步修正 IP 定位 zoom 策略）。

### 3. TOC 托管注册与「定位图层」分组

- `frontend/src/domains/ol/composables/useMapLayerAndRoutePipeline.ts`：
  - 新增 `syncUserLocationManagedLayer`，参照 `useRouteRendering.ts` 既有 `busRouteManagedLayerIdRef` 托管模式维护 `locationManagedLayerIdRef`：
    - 复用 `addManagedLayerRecord` 注册容器持有的 `userLayer`（`sourceType: 'location'`、`type: 'point'`），支持在 TOC 显隐、透明度、缩放至定位范围、属性表查看、复制坐标及移除。
    - 若用户此前已在 TOC 移除定位图层，下次定位自动重新 `addLayer` 并建档。
    - 重复定位更新要素时，同步刷新 `originalFeatureStyles`、`presentation.sourceStyles`、`features`、`featureCount`、`metadata` 与 `emitUserLayersChange()`，确保精度圈与定位点样式不丢失。
- `frontend/src/domains/ol/composables/useMapBootstrap.ts`：
  - 暴露 `setUserLocationLayer(userLayer)` 回调。
  - `runDeferredStartupTasks()` 非分享入口改为 `zoomToUser({ animate: false, confirmBeforeMove: true })`。
- `frontend/src/domains/ol/components/MapContainer.ts` & `MapContainer.vue`：
  - 串联 `userLayer` 引用与 `onLocationSynced` → `syncUserLocationManagedLayer`。
  - 新增显式 `handleLocateMe` 调用 `zoomToUser({ animate: true, confirmBeforeMove: false })`。
- `frontend/src/domains/ol/stores/useLayerStore.ts`、`layerTreeBuilder.ts`、`layerHelpers.ts`、`LayerPropertiesDialog.ts`、`frontend/src/locales/zh-CN/ui.ts`、`frontend/src/locales/en-US/ui.ts`：
  - 新增 `locationLayers`（`sourceType === 'location'`），在「二维数据」下归入 `folder-location`（`定位图层`），`layerTreeExpandedState['folder-location'] = true`，`LABEL_CAPABLE_GROUPS` 加入 `'location'`，`SOURCE_TYPE_KEYS` 与中英文语言包补齐 `sourceLocation`。

### 4. 单元测试与验证

- 新增 `frontend/tests/map-view/useUserLocationPrompt.test.ts`，覆盖：
  1. `confirmBeforeMove: true` 未同意/3s 超时：不移动视图，但立即调用 `onLocationSynced` 加入 TOC。
  2. `confirmBeforeMove: true` 用户在 3s 内同意：移动视图至目标位置（GPS zoom 18 / IP zoom 11 或范围适配）。
  3. `confirmBeforeMove: true` 用户点击暂不/关闭：不移动视图。
  4. `silent: true`（分享入口）：不弹窗、不移动视图、仍加入 TOC。
  5. 并发/abort：取消上一次定位时清理旧询问吐司且不移动视图。
  6. `buildLayerTree` 将 `locationLayers` 归入 `folder-2d` → `folder-location`。

## 验收标准

- 进入主页自动 IP/GPS 定位时，不会擅自移动地图视图，而是弹出带 3 秒倒计时的询问提示。
- 3 秒内未同意（超时/点暂不/关闭）时不移动视图，但定位图层已自动加入 TOC「二维数据 → 定位图层」并在地图上显示。
- 3 秒内点击「允许移动」后，视图平滑移动到定位位置（GPS zoom 18，IP 适配范围/城市级 zoom 11）。
- 在 TOC 中可正常控制定位图层的显隐、透明度、缩放定位、查看属性与移除。
- 全量相关门禁与测试通过（结构树、文档、配置、域依赖、Vue 范式、UI 约定、版本一致性、typecheck、eslint、vitest）。

## 验证结果

### Automated Verified
- **仓库一致性门禁**（全部退出码 0）：
  - `python Scripts/CheckStructureTree.py --quiet`：文档条目 916 · 磁盘文件 916 · 漏登记 0 · 幽灵条目 0
  - `python Scripts/CheckDocumentation.py --quiet`：后端 147 / 147，TODO 索引 46 / 漏索引 0
  - `python Scripts/CheckConfigRegistry.py -q`：通过
  - `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL 0
  - `python Scripts/CheckVueParadigm.py frontend/src`：89 个范式化组件全部通过
  - `python Scripts/CheckUiConventions.py`：通过（`z-index=0`、原生 `<select>=0`、内联 `<svg>=12`、硬编码十六进制色值 `503=503`）
  - `python Scripts/CheckVersionConsistency.py`：OK（V3.7.46）
- **前端检查**（全部退出码 0）：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（最终编辑 `useMapLayerAndRoutePipeline.ts` `let -> const` 后已复验通过）
  - `npx eslint <15 个改动文件> --max-warnings=0`：初跑仅报 `useMapLayerAndRoutePipeline.ts:392 prefer-const`，修复后复验通过（0 error / 0 warning）
  - `npx vitest run tests/layer-tree tests/url-state/useMapStateRealtime.test.ts`：10 个测试文件、40 个用例全部通过
  - `npx vitest run tests/map-view/useUserLocationPrompt.test.ts`：1 个测试文件、7 个用例全部通过（改为 node + 显式 stub `window`/`navigator`/`localStorage`，未引入额外依赖）

### Needs Real-Device / Manual Verification
- 浏览器进入 `/#/home` 触发自动 IP/GPS 定位：
  - 确认首屏不自动跳转移动地图视图；
  - 确认顶部吐司岛出现「允许移动 (3s)」「暂不」按钮及同相位倒计时进度条，悬停时暂停、移出后继续；
  - 确认 3 秒内未同意 / 点击「暂不」 / 关闭时视图保持不动，但 TOC「二维数据 → 定位图层」下已自动出现「我的位置（系统定位/IP定位）」并在地图显示蓝点与精度圈；
  - 确认 3 秒内点击「允许移动」后平滑移动（GPS zoom 18，IP 优先适配城市范围或 zoom 11）；
  - 确认 TOC 中可正常切换显隐、调节透明度、缩放定位、查看属性与移除；移除后再次双击 Home 手动定位可重新挂回地图并显示；
  - 确认触屏设备下（`pointer: coarse`）吐司操作按钮与关闭按钮高度 ≥ 40px。
