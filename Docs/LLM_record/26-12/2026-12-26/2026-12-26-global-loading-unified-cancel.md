# 全局加载/下载遮罩统一取消按钮封装

- **日期**：2026-12-26
- **状态**：已完成

## 验证结果

### Automated Verified
- `cd frontend && npm run typecheck`：通过（0 errors）
- `npx eslint ... --max-warnings=0`（本次修改的全部 12 个源码与测试文件）：通过（0 warnings, 0 errors）
- `npx vitest run tests/data-import/importActivity.test.ts tests/georef/georefStudioPanel.test.ts tests/georef/georefLocalTiffExport.test.ts tests/georef/georefVectorizeWorkflow.test.ts tests/cesium/moduleResourceLoader.test.ts`：`5 passed (34/34 tests)`
  - 新增 `GlobalLoading.canCancelGenericLoading` + `withImportMask` 自动启用取消/中止 `AbortSignal`/尊重显式 `cancelable: false` 用例；
  - 新增 `useGeorefExport` 取消请求后静默退出（不弹错误 toast）用例。
- `python Scripts/CheckDomainDeps.py frontend/src`：TOTAL: 0
- `python Scripts/CheckVueParadigm.py frontend/src`：90/90 全部通过
- `python Scripts/CheckUiConventions.py`：通过
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0, BE SCC=0, barrels=7/7, inlineVue>150=0）
- `python Scripts/CheckStructureTree.py --quiet`：漏登记 0 · 幽灵条目 0
- `python Scripts/CheckDocumentation.py --quiet`：通过

### Needs Real-Device / Manual Verification
- 在浏览器中分别触发以下遮罩，确认底部统一取消按钮位置、对比度与点击/按 `Escape` 取消行为：
  - AI 影像地理重建导出瓦片包、坐标重建、本地 GeoTIFF 提取、矢量化；
  - 路径规划请求；
  - 其他已接入 `showLoading({ cancelable: true })` 的场景（空间分析、WMS 元数据、Cesium Ion 资产、地形采样、模块资源下载）。

## 背景与根因

用户反馈系统大部分数据加载/下载遮罩（如 AI 影像地理重建导出瓦片包、坐标重建、GeoTIFF 提取、矢量化、路径规划等）缺少统一的取消按钮，并明确指出应在母组件处统一封装取消按钮，供各业务遮罩复用。

经全仓排查 `showLoading` 与 `withImportMask` 调用点：

1. **母组件层（`GlobalLoading.vue` + `GlobalLoading.ts` + `useAppStore.ts`）**：
   - Store 层已支持 `loadingCancelable`、`onCancel` 和 `cancelLoading()`，但 `GlobalLoading.vue` 的通用长任务取消按钮被塞在 `.generic-progress-meta` 进度计数行内，样式透明弱对比且仅在进度行中存在，未作为遮罩母组件的统一底部操作栏封装，也未支持 `Escape` 快捷键取消。
2. **公共遮罩包装层（`yieldUi.ts` 的 `withImportMask`）**：
   - `withImportMask(text, run, options)` 不向 `run` 提供 `AbortSignal`，也不默认开启取消能力，导致所有基于它的调用方都漏接取消按钮。
3. **业务调用层**：
   - `api/georef.ts` 中 `apiGeorefVectorizeInspect` / `apiGeorefVectorize` 已支持 `signal?: AbortSignal`，但其余 6 个请求函数（`apiGeorefExport`、`apiGeorefRestore`、`apiGeorefFromGeoTiff`、`apiGeorefRestoreStaged`、`apiGeorefDownloadStaged`、`apiGeorefRestoreModel3d`）尚未透传 `signal`。
   - `useGeorefExport.ts`、`useGeorefRestore.ts`（×3）、`useGeorefTiffSource.ts`、`useGeorefVectorize.ts` 均未向 `withImportMask` 接通取消。
   - `RoutePlannerPanel.ts` 已具备 `AbortController` 与 `cancelInFlightRequest()`，但 `showLoading` 未传 `cancelable: true, onCancel`。

（`router/index.ts`、`useHomeEngineSwitch.ts`、`useCesiumBootstrap.ts` 属于极短系统启动/引擎切换过渡，保持不可取消，避免误中止导致状态残缺。）

## 设计方案

1. **`GlobalLoading.vue` / `GlobalLoading.ts` 统一取消操作栏**：
   - 移除 `.generic-progress-meta` 内挤占空间的弱对比 `.import-cancel` 按钮。
   - 在 `.hud-text-container` 底部新增统一的 `.loading-cancel-bar` / `.loading-cancel-btn`（带 `X` 图标 + `t('common.cancel')`、主题令牌高亮边框、`pointer-events: auto`、触屏 `@media (pointer: coarse)` ≥ 40px、`focus-visible` 焦点环），无论是否带进度条，所有可取消遮罩均保持一致外观与位置。
   - 支持 `Escape` 键取消当前可取消的通用加载遮罩（当不存在待确认导入卡片且未 `defaultPrevented` 时生效）。
2. **`yieldUi.ts`（`withImportMask`）内置 `AbortController`**：
   - `run` 签名升级为 `(signal: AbortSignal) => Promise<T>`（完全兼容无参 `() => Promise<T>`）。
   - `ImportMaskOptions` 支持可选 `signal` 与 `cancelable` / `onCancel`。
   - 当 `options.cancelable !== false` 且（`options.cancelable === true` 或传了 `onCancel` 或 `run.length > 0`）时，自动启用遮罩取消按钮并绑定 `controller.abort()` + `options.onCancel?.()`；若在 `nextPaint()` 让步期间已取消，直接抛出 `AbortError` 不再执行 `run`。
3. **公共工具与 API**：
   - `frontend/src/api/georef.ts`：为其余 6 个请求函数增加可选 `signal?: AbortSignal`。
   - `frontend/src/domains/common/data-import/utils/georefTransfer.ts`：新增零副作用辅助函数 `isAbortError(error, signal)`，供各 `useGeoref*.ts` 统一静默吞掉用户主动取消导致的异常（不弹错误 toast）。
4. **全量接通缺失取消的调用点**：
   - `useGeorefExport.ts`、`useGeorefRestore.ts`、`useGeorefTiffSource.ts`、`useGeorefVectorize.ts`：将 `withImportMask` 的 `signal` 传入对应 API，并在取消后静默退出。
   - `RoutePlannerPanel.ts`：`beginRouteRequest` 的 `showLoading` 补充 `cancelable: true, onCancel: () => this.cancelInFlightRequest()`。

## 验收标准

- 所有带取消能力的 `showLoading` / `withImportMask` 遮罩均通过 `GlobalLoading.vue` 同一取消栏展示统一样式的取消按钮（含无进度条场景）。
- 点击取消按钮或按 `Escape` 可立即隐藏遮罩并触发 `AbortController.abort()` / `onCancel()`，中止真实底层请求且不弹出错误提示。
- 不可取消的系统启动/切换遮罩不显示伪取消按钮。
- 现有与新增单元测试、TypeScript 类型检查、ESLint、结构与范式门禁全部通过。

## 涉及文件

- `frontend/src/domains/common/shell/GlobalLoading.vue`
- `frontend/src/domains/common/shell/GlobalLoading.ts`
- `frontend/src/domains/common/data-import/yieldUi.ts`
- `frontend/src/domains/common/data-import/utils/georefTransfer.ts`
- `frontend/src/api/georef.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefExport.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefRestore.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefTiffSource.ts`
- `frontend/src/domains/common/data-import/composables/useGeorefVectorize.ts`
- `frontend/src/domains/ol/routing/components/RoutePlannerPanel.ts`
- `frontend/tests/data-import/importActivity.test.ts`
- `frontend/tests/georef/georefStudioPanel.test.ts`
