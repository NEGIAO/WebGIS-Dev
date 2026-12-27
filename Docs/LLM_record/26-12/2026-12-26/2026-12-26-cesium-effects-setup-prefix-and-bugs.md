# 2026-12-26 修复 CesiumAdvancedEffects setup 保留前缀警告及相关隐患

## 1. 背景与问题

启动 Cesium 3D 场景（`useCesiumBootstrap.ts:598` 置位 `cesiumReady.value = true` 挂载 `CesiumAdvancedEffects`）时，控制台报 Vue 运行时警告：

```
[Vue warn]: setup() return property "_scratchCartographic" should not start with "$" or "_" which are reserved prefixes for Vue internals.
  at <CesiumAdvancedEffects key=1 headless="" get-viewer=fn<getViewer> ... >
```

同时排查了全仓所有范式化组件（`setup()` 返回 `new Instance(...)` 的 91 个组件）以及 `CesiumAdvancedEffects.ts`、`useCesiumEffectsChart.ts`、`Scripts/CheckVueParadigm.py`。

## 2. 根因分析

1. **Vue 保留前缀警告（`CesiumAdvancedEffects.ts:670`）**
   - `CesiumAdvancedEffects` 采用 `X.vue` + `X.ts` 类实例范式，`setup()` 直接返回 `new Instance(props, ctx)`。
   - TypeScript 的 `private` 仅在编译期生效，运行时 `private _scratchCartographic: any = null;` 仍是返回对象的**自有可枚举属性**。
   - Vue 3 `exposeSetupStateOnRenderContext` 遍历 `setup()` 返回对象的所有自有键，遇到 `_` 或 `$` 前缀即告警。
   - 全仓扫描 91 个范式化组件后确认，仅 `CesiumAdvancedEffects.ts` 存在该问题。

2. **门禁盲区（`Scripts/CheckVueParadigm.py:76`）**
   - 规则 2.5 正则仅匹配 `public`，漏检 `private` / `protected` 实例字段与构造函数参数属性，导致 `_scratchCartographic` 未在门禁阶段拦截。

3. **同链路可确认的真实隐患**
   - **`CesiumAdvancedEffects.ts` `bootstrapWhenReady`**：`setInterval` 回调无 `await` 却标记为 `async`，且仅判断 `if (viewer && Cesium)` 未校验 `isViewerAlive(viewer)`，若 Viewer 在轮询窗口内已销毁则会向已销毁对象挂载监听与后处理 stage。
   - **`CesiumAdvancedEffects.ts` `initCinematicEffects`**：初始 `atmosphereEnabled` 为 `false` 时调用 `restoreAtmosphereState(viewer)` 未同步置位 `atmosphereRestoredOnce = true`，导致首帧 `preRender` 再次重复执行 `restoreAtmosphereState` 并触发一次多余的 `scene.requestRender?.()`。
   - **`CesiumAdvancedEffects.ts` `degradeEffectsAfterRenderError`**：渲染异常降级时立即关闭了 fog/tiltShift/HBAO stage，但大气增强仅置 `atmosphereEnabled.value = false`，未立即调用 `restoreAtmosphereState(viewer)`；在按需渲染（`requestRenderMode`）下若无后续帧，大气增强可能仍保持开启。
   - **`useCesiumEffectsChart.ts` `disposeChart` + `initEchartsRuntime`**：`disposeChart()` 将 `echartsModule` 置为 `null`，但保留了已 resolve 的 `echartsRuntimePromise`。若后续再次调用 `toggleChartVisibility()`，`ensureEchartsReady()` 直接返回已 resolve 的 Promise 而不会重新赋值 `echartsModule`，导致 `echartsModule.init(chartRef.value)` 抛出 `TypeError: Cannot read properties of null (reading 'init')`。

## 3. 修复方案

1. `frontend/src/domains/cesium/components/CesiumAdvancedEffects.ts`：
   - 将 `private _scratchCartographic` 重命名为 `private scratchCartographic`（同步更新 `getCameraHeight` 内引用）。
   - `bootstrapWhenReady` 移除多余 `async`，将就绪判定改为 `if (isViewerAlive(viewer) && Cesium)`。
   - `initCinematicEffects` 在初始 `else` 分支恢复大气后置位 `this.atmosphereRestoredOnce = true;`。
   - `degradeEffectsAfterRenderError` 在 `isViewerAlive(viewer)` 时立即调用 `this.restoreAtmosphereState(viewer)` 并置 `this.atmosphereRestoredOnce = true;`。
2. `frontend/src/domains/cesium/composables/scene/useCesiumEffectsChart.ts`：
   - `initEchartsRuntime` 中接收 `const echarts = await ensureEchartsReady();`，同步回写 `echartsModule = echarts;` 并使用 `echarts.init(chartRef.value)`。
3. `Scripts/CheckVueParadigm.py`：
   - 规则 2.5 扩展为检测 `public` / `private` / `protected`（不含 `static`）的 `_` / `$` 前缀实例属性（匹配 `^[ \t]*(?:public|private|protected)\s+(?:readonly\s+)?([_$][A-Za-z0-9_$]*)\s*(?::|=|;|\?)`），补全运行期自有属性门禁盲区。

## 4. 验收标准

- 3D 场景启动挂载 `CesiumAdvancedEffects` 不再输出 `_scratchCartographic` 的 Vue 保留前缀警告。
- `python Scripts/CheckVueParadigm.py frontend/src` 通过，且能够拦截 `private`/`protected`/`public` 的 `_`/`$` 前缀实例属性（零误报）。
- `useCesiumEffectsChart` 在 `disposeChart()` 后再次展开图表不会因 `echartsModule === null` 崩溃。
- 前端 `typecheck`、`eslint`、`vitest` 与相关仓库门禁全部通过。

## 5. 变更文件

- `frontend/src/domains/cesium/components/CesiumAdvancedEffects.ts`
- `frontend/src/domains/cesium/composables/scene/useCesiumEffectsChart.ts`
- `Scripts/CheckVueParadigm.py`

## 6. 验证结果

### Automated Verified
- `python Scripts/CheckVueParadigm.py frontend/src`：通过（范式化组件 91 个，0 问题）
- `CheckVueParadigm.py` 临时夹具自测：准确拦截 `private _badField` 与 `protected $other`（exit code 1），且未误报普通构造函数参数 `_unused`
- `python Scripts/CheckDomainDeps.py frontend/src`：通过（TOTAL: 0）
- `python Scripts/CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2；初版编辑曾使 `CesiumAdvancedEffects.ts` 达 705 行触发门禁，已收敛至基线以内后复验通过）
- `python Scripts/CheckStructureTree.py --quiet`：通过（漏登记 0 · 幽灵条目 0 · 同名计数漂移 0）
- `cd frontend && npm run typecheck` (`vue-tsc --noEmit`)：通过（exit code 0）
- `cd frontend && npx eslint src/domains/cesium/components/CesiumAdvancedEffects.ts src/domains/cesium/composables/scene/useCesiumEffectsChart.ts --max-warnings=0`：通过（exit code 0）
- `cd frontend && npx vitest run tests/ui/uxInteractionClosure.test.ts`：通过（1 file / 4 tests passed）

### Needs Real-Device / Manual Verification
- 浏览器打开 3D 场景（触发 `useCesiumBootstrap.ts:598` 挂载 `CesiumAdvancedEffects`），确认控制台不再出现 `setup() return property "_scratchCartographic"` 警告，高度雾 / HBAO / 移轴 / 大气增强及实时曲线面板功能正常。
