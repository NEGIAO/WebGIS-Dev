# 大体积数据导入前遮罩确认机制设计日志

> 日期：2026-12-19  
> 类型：体验与稳定性增强  
> 目标：用户拖拽或点击导入体积较大的文件/文件夹时，不在解析前直接卡死浏览器，也不再在 `useFileUpload` 中硬性拦截 >200 MB 文件；而是在现有导入遮罩（`GlobalLoading`）中先提醒「文件体积过大，可能卡顿或崩溃」，并尊重用户选择（「继续导入」/「取消导入」）。

## 1. 现状与问题
1. `useFileUpload.ts` 在选择文件阶段对 `>200 MB` 直接 `message.error(...)` 硬拦截，没有给用户自主决定的机会。
2. `useGisDropZone.ts`（拖拽上传区/地图）及 `useLayerDataImport.ts` / `useCesiumDataImport.ts` 对大体积文件（如 50 MB–200 MB+ 的 GeoJSON/SHP/ZIP/GeoTIFF）没有导入前提醒，直接进入解压与解析阶段，容易导致主线程卡死或页面崩溃。
3. 现有导入管线已支持 `waitForInput({ display: 'overlay' })` 并在 `GlobalLoading` 中渲染交互卡片（已用于非原生坐标系确认），可直接复用。

## 2. 方案设计
1. **扩展 `ImportInputKind`**（`pipeline/types.ts`）：新增 `'large-file-confirm'`。
2. **新增 `frontend/src/domains/common/data-import/largeFileConfirm.ts`**：
   - 阈值：`LARGE_FILE_WARN_BYTES = 50 MB`、`CRITICAL_FILE_WARN_BYTES = 200 MB`（与 `MAX_FILE_SIZE_MB = 200` 对齐）。
   - `measureImportPayloadSize(input)`：安全统计 `File` / `Blob` / `ArrayBuffer` / `string` / `resources[]` 数组的总字节数、文件数、最大单文件体积与名称（不读文件内容、不阻塞主线程）。
   - `confirmLargeFileImport(context, input)`：总体积或最大单文件 ≥ 50 MB 时通过 `context.waitForInput({ kind: 'large-file-confirm', display: 'overlay', meta })` 暂停；≥ 200 MB 标记 `severity: 'critical'`；用户点取消时抛出 `ImportPipelineError('CANCELLED', ...)`。
3. **移除硬拦截、统一在管线入口拦截**：
   - `useFileUpload.ts`：不再阻断 `>200 MB` 文件，全部透传到导入管线由遮罩统一提醒与决策。
   - `useLayerDataImport.ts`（OL）：在 `importUploadInternal` 解压/分发/解析之前调用 `confirmLargeFileImport`；若传入 `entries`（文件夹拖拽），先统计再解析或沿 `gisInlet` 路径覆盖。
   - `useCesiumDataImport.ts`（Cesium）：在读取出 `files` 数组后、`loadTilesetFromFileMap` / `importFilesInContext` 解析前调用 `confirmLargeFileImport`。
4. **`GlobalLoading.ts` / `GlobalLoading.vue` + i18n**：
   - 使用 `activeTaskEntries` 计算属性派生 `largeFilePrompt`（模板零 TS 断言，纯 JS 语法）；
   - 渲染大体积警告卡片（风险级别样式区分、总体积/文件数/最大单文件、崩溃风险说明、「继续导入」与「取消导入」按钮，触控热区 ≥40px）。

## 3. 验证记录

### Automated Verified
- **单元测试**：`npx vitest run tests/data-import/largeFileConfirm.test.ts tests/crs/multiCrsImport.test.ts tests/data-import/importActivity.test.ts tests/ol/importPipeline.test.ts` → **4 文件 27 用例全部通过**（含体积统计、格式化、小文件免确认、≥50 MB `warning` / ≥200 MB `critical` 遮罩确认与取消）。
- **Vue 模板纯 JS 编译校验**：`GlobalLoading.vue` 通过 `vue/compiler-sfc` + `new Function(...)` 校验。
- **ESLint（全部改动文件）**：`--max-warnings=0` 通过（已将 `useFileUpload.ts` 中未使用的 `message` 参数改为 `message: _message` 兼容原签名）。
- **仓库门禁**：`CheckDomainDeps.py`（TOTAL: 0）、`CheckVueParadigm.py`（通过）、`CheckUiConventions.py`（通过，硬编码十六进制色值维持 **672**）；`CheckStructureTree.py` 无新增漏登记（`largeFileConfirm.ts` 已同步，仅余既有 3 条）。
- **类型检查**：`cd frontend && npm run typecheck` → **exit 0**。

### Needs Real-Device / Manual Verification
- 拖拽或点击导入 ≥50 MB（warning）或 ≥200 MB（critical）的 GeoJSON/SHP/ZIP/GeoTIFF 或文件夹，验证遮罩正确弹出体积与崩溃风险提示，且「继续导入」与「取消导入」均按选择生效。
