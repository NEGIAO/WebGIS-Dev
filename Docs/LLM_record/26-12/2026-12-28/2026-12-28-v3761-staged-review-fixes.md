# V3.7.61 暂存区代码审查、集中修复与版本发布

> **日期与时间**：2026-12-28
> **状态**：已完成（设计 → 实施 → 验证全部回填）
> **关联范围**：`.github/workflows/deploy.yml`、`deploy/Dockerfile.hf*`、`frontend/src/domains/cesium/**`、`frontend/src/domains/common/**`、`frontend/src/domains/ol/components/AdministrativeDivisionPanel.vue`、`README.md`、`Docs/Guide/CHANGELOG.md`
> **用户授权**：本次会话用户要求对暂存区代码做 code review、修复全部问题，并给出 commit message（不执行远端推送）。

---

## 1. 审查范围与结论

暂存区 43 个文件（+2579 / −262），覆盖 5 条改动线：

1. HF Space 改为复用 GitHub Actions 预构建同源 `dist`（`deploy.yml` + `Dockerfile.hf*`）；
2. Cesium 1.146 `Primitive.recomputeBoundingSpheres` 崩溃运行时补丁；
3. 三维矢量高度拉伸字段（导入期自动拉伸 + 右键菜单手动切换）；
4. 三维矢量内部规模预检与实时进度条；
5. 移动端/横屏适配（`AdministrativeDivisionPanel`、`TOCStyleTab`、`PortrayalShowcasePanel`）。

审查结论：整体达到可发布水平，但存在 1 个发布阻塞项 + 3 个功能性缺陷 + 若干风险/细节，需修完再合并。

### 1.1 已确认无问题的部分（不再改动）

- HF 复用 CI `dist` 链路自洽：`Dockerfile.hf` 与原 `Dockerfile` 运行阶段一致（`uv sync` / nginx `root /usr/share/nginx/html` / 启动脚本 / healthcheck）；CI 以 frontmatter + 仓库 README 正文拼接（`deploy.yml`），保留「当前版本 Vx.y.z」供后端 `_read_app_version()` 读取；`Dockerfile.hf.dockerignore` 白名单与 `dist/` 布局匹配；`dist` 无 `stats.html` 与 sourcemap，最大非 LFS 文本为 `Cesium.js` 5.25 MB（< 10 MB），`frontend/public` 无漏配 LFS 的音频等类型。
- 边界球补丁与引擎原生语义一致（逐行比对 `node_modules/@cesium/engine/Source/Scene/Primitive.js:1376-1466`）：原生 `combinedEastBS` / `combinedWestBS` 在 else 分支收同一集合，故结果数组索引 1/2 互换不影响取值；`transformBoundingSphere` 的 TOP/ALL 语义与补丁 `applyOffsetToSphere` 等价。
- 轮廓同步监听无泄漏：`applyCesiumEntityPresentation` 每次编译先 `clearParts()` 摘除旧监听再注册。
- 结构树/文档/配置登记/领域依赖/Vue 范式/UI 约定/架构门禁在审查时全部通过。

---

## 2. 缺陷根因与修复方案

### 2.1 P0 — 版本号未升 V3.7.61（发布阻塞）

- **现象**：`README.md` 三处（项目简介行 / 版本演进表首行 / 页脚）与 `Docs/Guide/CHANGELOG.md` 首条仍为 `V3.7.60`，`CheckVersionConsistency.py` 通过的是 3.7.60。
- **影响**：README 是 `vite.config` 注入 `__APP_VERSION__` 与后端 `_read_app_version()` 的机器读取源，漏改会让前端与 HF 后端显示 3.7.60。
- **方案**：README 三处 + CHANGELOG 首条统一为 `V3.7.61`（2026-12-28），版本演进表保持恒定 3 行。
- **验收**：`python Scripts/CheckVersionConsistency.py` 输出 `OK V3.7.61 · README 三处 + CHANGELOG 一致，版本表 3 行`。

### 2.2 P1 — 拉伸切换失败会先改场景再报错（状态与场景不一致）

- **根因**：`applyVectorExtrusionField`（`vectorExtrusion.ts`）在 `field !== ''` 且某面无有效高度时，会走 `else if (!options.skipAlreadyExtruded)` 把该面回落贴地；`useCesiumLayerAdapter.setExtrusionField` 先调用它，再判 `count === 0` 返回 `false`。于是「一个有效值都没有」时，图层已被整体拔掉拉伸，而 `record.extrusionField` 仍保留旧值。
- **方案**：新增只读探测 `countExtrudablePolygons(dataSource, Cesium, field)`；`setExtrusionField` 先探测，`normalizedField !== '' && eligible === 0` 时**直接提示并返回 false，不写场景**；仅在确有可拉伸面时才执行写入。
- **验收**：字段无有效值时切换失败，图层几何与 `record.extrusionField` 均保持不变。

### 2.3 P1 — 批量拉伸仍逐属性触发派生轮廓重算

- **根因**：`entityCollection.suspendEvents()` 只抑制集合级事件，不抑制 `polygon.definitionChanged`；按 `polygonTopSurface` 的判据（`cesiumPortrayalGeometry.ts`），写入顺序 `heightReference → extrudedHeightReference → perPositionHeight → height → extrudedHeight` 的前 3 步时 `height` / `extrudedHeight` 仍为 `undefined`，`terrainReference` 仍为 `false`，因此每面仍会触发 2~3 次完整就地重算（每次对所有环做 `Cartographic.fromCartesian`）。原日志「首个几何属性变化即处于 terrainReference 稳态」与实现不符。
- **方案**：`cesiumEntityCompiler` 导出 `setPolygonOutlineSyncSuspended(boolean)`；`onPolygonChanged` 在挂起期间直接返回（编译入口 `syncPolygonOutlineParts` 不受影响，仍是权威重建）；`useCesiumLayerAdapter.setExtrusionField` 与 `geojsonLoader` 的导入期拉伸在 `try/finally` 中挂起→写入→恢复，随后统一 `presentation.sync()` 重建一次轮廓。
- **验收**：批量拉伸期间不产生任何派生折线增删；恢复后轮廓与填充处于同一表面。

### 2.4 P1 — 预检确认在无导入上下文时被静默跳过

- **根因**：`preflightCesiumVectorData` 仅在 `context && typeof context.waitForInput === 'function'` 时弹确认；静默重载 / 坐标系重设 / 2D→3D 转移等非管线入口拿不到 context，超大数据既不提示也不降级（硬拒绝已按用户要求移除）。
- **方案**：结果新增 `unconfirmed` / `unconfirmedReason`；需要确认但无 context 时 `console.warn` + 强制 `allowAutoExtrude = false`；两个 loader 在 `preflight.unconfirmed` 时给出 `message.warning`。
- **验收**：无 context 的超大矢量导入不再静默放行，且不自动拉伸。

### 2.5 P2 — 拉伸字段探测采样上限与「单字段」语义

- **根因**：`detectExtrusionFields` 只扫前 500 个面即 break；稀疏高度字段（仅部分要素有值）可能探测不到，导致既不自动拉伸、右键菜单也没有该字段，而 `hasExtrudableHeight` 仍全量扫描默认键，可能出现「判定为建筑白模但不拉伸」。
- **方案**：默认高度键（`height_m/height/h/elevation/altitude`）对**全部**面要素扫描（配合既有 WeakMap 缓存），仅「其他数值字段」的全字段扫描保留采样上限（提高到 2000）；补齐文档说明「全图层单一字段」语义。

### 2.6 P2 — CI 耦合与 sed 静默失败

- **根因**：fullstack 构建被塞进 `build` job，失败会连带阻塞 `deploy-to-self` / `sync-to-main-repo` / `deploy-frontend-to-hf`（均 `needs: build`），而此前 HF 侧失败是隔离的；`sed` 无匹配校验，一旦 `deploy/.env` 键被改名会静默产出跨源包，HF 运行时 `/api` 全挂。
- **方案**：该步骤加 `set -euo pipefail` + 改写前 `grep -q` 存在性断言 + 改写后 `^VITE_BACKEND_URL=/$` 断言；步骤 `continue-on-error: true`（`id: fullstack`），artifact 上传加 `if: steps.fullstack.outcome == 'success'`，从而恢复「HF 侧失败不阻塞 Pages」的既有隔离语义（缺失 artifact 时 `sync-to-huggingface` 显式失败）。

### 2.7 P2 — 边界球补丁两处残留

- 非 `completed` 且 `!_geometries && show`（如 `_va` 尚未成数组）时脏标记被永久丢弃 → 偏移永不计入边界球（不崩但可能误剔除）：改为「非 completed 一律恢复脏标记」。
- 实例边界球全为 `undefined` 时 `mergedSpheres` 为空却仍以 `forceUpdate` 调 `Primitive._updateBoundingVolumes`（原生在无有效球时提前返回）：改为空结果直接清脏标记返回。
- 补一次性 `console.warn`，便于线上确认补丁是否真正介入（内部字段随 SDK 升级变化时 `needsGuard` 会恒为 false，崩溃将静默回归）。

### 2.8 P3 — 细节

- `AdministrativeDivisionPanel.vue`：`@media (max-height: 560px)` 补 `and (pointer: coarse)`，避免短高桌面窗口被切到 fixed + 400px 布局。
- `LayerPanel.ts` / `TOCTreeItem.ts`：`.themed-select-menu` 的 pointerdown 豁免收窄为「触发器（`aria-controls` 指向该面板）位于 `.toc-context-menu` 内」，抽为 `menu/contextMenu.ts` 的共享纯函数，消除两份独立实现。
- `vectorPreflight.ts`：`LargeFileConfirmInfo` 新增可选 `hint`，矢量预检提供准确风险文案，`GlobalLoading.vue` 优先渲染 `hint`；`thresholdMB` 改用既有字节阈值常量，不再用文件自身大小反推。
- `cesiumLayerSync.ts`：用户所选 `extrusionField` 若已不在新的 `extrusionFields` 中则回落 `''`，避免菜单值落在选项之外。
- `useCesiumLayerAdapter.setExtrusionField`：补 `isViewerAlive(viewer)` 守卫。
- `Docs/Guide/project-structure.md`：原判定的树形对齐偏移经实测为误报（注释列均在第 39 列），未改动。

---

## 3. 验收标准

1. `python Scripts/CheckVersionConsistency.py` 输出 `V3.7.61`。
2. 拉伸字段无有效值时切换失败且不改动场景；批量拉伸期间零派生折线增删，恢复后轮廓与填充同面。
3. 无导入上下文时超大矢量不再静默放行，且不自动拉伸。
4. 稀疏默认高度字段可被探测并自动拉伸。
5. CI fullstack 步骤失败不再阻塞 Pages 部署，且 `VITE_BACKEND_URL` 未改写时显式失败。
6. `CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckArchGuardrails` / `typecheck` / `eslint` / 相关 `vitest` 全部通过。

---

## 4. 验证结果

### Automated Verified

以下命令均在**最终编辑后**重新执行，全部通过：

| 检查 | 结果 |
|---|---|
| `python Scripts/CheckStructureTree.py --quiet` | 文档条目 1090(1026 唯一) · 磁盘文件 1090 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckDocumentation.py --quiet` | 后端结构树 205/205 · TODO 顶层方案 46 · 漏索引 0 |
| `python Scripts/CheckConfigRegistry.py -q` | 配置登记门禁全部通过 |
| `python Scripts/CheckDomainDeps.py frontend/src` | `common→ol/cesium`、`cesium→ol`、`ol→cesium` 全部 0 · `TOTAL: 0` |
| `python Scripts/CheckVersionConsistency.py` | `OK  V3.7.61 · README 三处 + CHANGELOG 一致，版本表 3 行` |
| `python Scripts/CheckVueParadigm.py frontend/src` | 范式化组件 92 个 · 全部通过 |
| `python Scripts/CheckUiConventions.py` | z-index 0/0 · 原生 `<select>` 0/0 · 内联 `<svg>` 12/12 · 硬编码色值 169/169（均持平基线） |
| `python Scripts/CheckArchGuardrails.py --quiet` | `FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2` |
| `cd frontend && npm run typecheck` | 退出码 0 |
| `npx eslint <18 个变更文件> --max-warnings=0` | 退出码 0（首轮 2 error + 2 warning 已修：`no-useless-assignment` 改 IIFE、移除多余 `no-console` disable 指令） |
| `npx vitest run tests/cesium/vectorPreflight.test.ts tests/cesium/primitiveBoundingSphereFix.test.ts tests/cesium/buildingImportOpaque.test.ts tests/portrayal/groundPlacementStyleReplay.test.ts` | 4 文件 **29/29 通过**（审查时 22 → 新增 7） |

新增/扩展的回归用例：

- `countExtrudablePolygons` 只读探测：无有效值返回 0 且**不改写**几何（覆盖 P1-2 副作用）。
- 默认高度键全量扫描：2500 个面中仅末尾要素含 `height` 仍可探测并选为默认字段（覆盖 P2-5 漏检）。
- `reconcileImportedRecords`：用户所选字段消失时回落 `''`（覆盖 P3）。
- 批量拉伸挂起：挂起期间派生实体**零新增零移除**，恢复并重编译后轮廓与填充同面（覆盖 P1-3）。
- 预检无上下文：返回 `unconfirmed` 且 `allowAutoExtrude=false`；critical 卡片携带 `hint` 与 `thresholdMB=200`（覆盖 P1-4 / P3）。
- 边界球补丁：`_va` 未就绪时保留脏标记；实例球全缺失时清脏标记且**不**调用 `_updateBoundingVolumes`（覆盖 P2-7）。

### 审查结论修订

- 原 P3「`Docs/Guide/project-structure.md` 新增两行树形对齐偏移」经实测为**误报**：45–54 行注释列均位于第 39 列，无需改动。
- 原 P1-3 中「日志声称首个几何属性变化即处于 `terrainReference` 稳态」经 `polygonTopSurface` 判据核实确为不成立，已在代码注释中更正并以挂起开关兜底。

### Needs Real-Device / Manual Verification

- 手机横屏（667×375、812×375、844×390、915×412）与带刘海安全区设备打开行政区划面板，确认不再塌陷成 40px 细条（`max-height: 560px` 断点已限定 `pointer: coarse`，需确认触控设备命中）。
- 导入默认跳过自动拉伸的大型建筑 GeoJSON（如 `邓州市.geojson`），右键「拉伸字段 → `height`」：确认旧菜单立即收起、风险确认框先退出再拉伸、切回「不拉伸（贴地）」后恢复贴地并保留贴合轮廓。
- 字段无有效值的图层切换拉伸字段：确认提示后场景与菜单状态均不变。
- 推送后观察 GitHub Actions：`build` 上传 `dist-fullstack` → `sync-to-huggingface` → HF Space 构建耗时与运行健康；并验证 fullstack 步骤失败时 Pages 部署不受影响（`continue-on-error` + 缺失 artifact 时 HF job 显式失败）。

