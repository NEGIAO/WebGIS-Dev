# 2026-11-30 暂存区代码审查与批次统一（V3.7.20）

- **日期与时间**：2026-11-30 17:48
- **任务等级**：L2（全流程）
- **任务来源**：用户明确指令——按 `Docs/Force_command.md` 审查暂存区代码；**不执行任何 Git 写操作**（只读审查 + 工作区修改，供用户自行查看 changes 并决定提交）；把多次不规范的内部版本号整合为唯一版本 **V3.7.20**；修复潜在 Bug；同步文档与文件树。
- **强制规范依据**：§0 优先级 1（用户本次指令）> §2.1（禁 Git 写）；版本号统一按用户指令豁免 §5「逐任务 +1」，其余条款照常执行。

---

## 一、问题分析（阶段一产出）

### 1. 核心症状

1. 暂存区包含 39 个文件、约 2300 行新增，README/CHANGELOG 连续使用 V3.7.20–V3.7.29 共 10 个内部迭代号，与用户要求的「一个统一版本」不符；Vite 从 README 简介行提取版本号，若不同步会把 `__APP_VERSION__` 注入为 V3.7.29。
2. 统一查询注册契约（新增 `common/data-protocol/querySource.ts`）替换旧 `feature-selected` / `service-feature-query` 双事件后，若干链路的入参与生命周期没有同步收口，产生可被用户触发的功能性缺陷。
3. 瓦片网格覆盖层的新增逻辑存在 OL API 误用与初始化时序缺口，部分文档声称已修复的场景实际不生效。

### 2. 根本原因

- **批次式提交缺少收口**：每轮小改动各自升号并写独立日志，未做批次归并。
- **事件契约替换采用「删除旧 emit + 新增 resolve」的机械替换**：调用方携带的上下文（地图投影、图层可见性、重命名后的名称）未进入新的 `QueryContext`，注册期闭包又固化了名称与匹配条件。
- **OL 类型化 API 以字符串传参**：`getTile` / `getTileUrlFunction` 的第 5/3 参数要求 `Projection` 对象，传 `'EPSG:3857'` 字符串会在 `equivalent()` 内抛错，且被空 `catch` 静默吞掉。
- **开关状态与异步地图实例解耦**：`setActive(true)` 在 `mapInstance` 尚未赋值时直接返回，但按钮状态已置为 active，缺少后续补偿。

### 3. 受影响模块

| 模块 | 影响 |
|---|---|
| `common/data-protocol/querySource.ts` | 查询契约、内部字段黑名单、系统信封 |
| `ol/composables/useMapEventHandlers.ts` | 单击/右键点查上下文 |
| `ol/layer/composables/useManagedLayerRegistry.ts` | 矢量/栅格查询解析、名称与可见性 |
| `ol/composables/useMapTileGridOverlay.ts` | 像元宽度探测、URL 解析、生命周期、角标样式 |
| `app/HomeView.ts` / `useHomePanels.ts` | 面板载荷类型与属性表联动条件 |
| `cesium/stores/cesiumLayers.ts` | 查询源注销范围 |
| `ol/drawing/composables/useDrawMeasure.ts` | 兜底清理路径的注册泄漏 |
| `common/basemap/remoteServices.ts` | import 位置破坏 JSDoc 绑定 |
| Docs（README / CHANGELOG / 结构树 / TODO 索引 / 归档方案） | 版本 SSOT 与归档计数 |

### 4. 候选方案对比

| 方案 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| A. 仅改 README/CHANGELOG 的版本号，代码原样保留 | 改动最小 | 已知 Bug 继续存在，与「修复潜在 bug」要求不符 | 否 |
| B. 逐条回退到 V3.7.19 再重做 | 历史干净 | 违反 §2.4 禁止删除他人文件；代价高且会冲掉并行会话改动 | 否 |
| C. 保留过程日志作追溯链，工作区精确修补 Bug，文档合并为单一 V3.7.20 条目 | 兼顾追溯与交付一致性；不触碰 Git 历史 | 需要在 CHANGELOG 中重写 10 段叙述，工作量较大 | **选用** |

### 5. 数据流与文件交互（Mermaid，供审查）

```mermaid
flowchart LR
    Click[地图单击/右键] --> EH[useMapEventHandlers<br/>构造 QueryContext]
    EH --> M[querySource.matchQuerySource]
    M -->|命中注册源| R[source.resolve ctx]
    M -->|未命中| NoPanel[不弹面板]
    R --> Env[QueryResultEnvelope]
    Env --> Emit[emit query-result]
    Emit --> Home[HomeView.handleQueryResult]
    Home --> Panels[useHomePanels 校验后展示]
    Home --> Sync[syncQueryResultSelection<br/>仅在校验通过时]
    Reg[useManagedLayerRegistry] -.注册期.-> M
    Grid[useMapTileGridOverlay] -.注册期.-> M
    Cesium[cesiumLayers] -.注册期.-> M
```

---

## 二、修改内容（实施清单）

以下 12 项均已在本次会话实施完成：

1. **修复栅格点查坐标投影缺失**：`QueryContext` 增加 `projection`；事件处理器传入 `map.getView().getProjection()`；`resolveRasterQuery` 用该投影调用 sampler，使 EPSG:4326 栅格可被正确重投影采样。
2. **修复栅格兜底点查忽略可见性与叠序**：注册项记录 `visible` / `order` 并在 `emitUserLayersChange` 同步；兜底遍历先过滤不可见源、再按 `order` 降序取最上层。
3. **修复重命名后来源名陈旧**：resolve 时从 `userDataLayers` 实时读取图层名，不再闭包捕获创建时的 `name`。
4. **修复瓦片像元宽度主动探测失效**：`getTile` 第 5 参数改为 `getProjection()` 返回的 Projection 对象。
5. **修复瓦片地址 URL 误判**：`tileUrlFunction([z,x,y], dpr, projection)`，去掉错误的第 4 个坐标元素并传 Projection 对象，避免多子域选择漂移。
6. **修复开关早于地图初始化的时序缺口**：`watch(mapInstance)`，地图就绪且 `active` 时补建图层与监听；`dispose` 时停止 watch。
7. **修复监听与实测宽度残留**：`update()` 清理已移除的 source/layer 监听；仅当前可见源可以写入 `lastPixelWidth`。
8. **修复角标颜色**：红色调试残留改回文档约定的亮青 `rgba(125, 220, 255, 0.78)`。
9. **修复面板联动条件**：`handleQueryResult` 返回是否接受；`HomeView` 仅在接受时调用 `syncQueryResultSelection`；`queryEnvelope` 使用真实类型。
10. **修复注销范围**：Cesium 只注销真正被移除的注册项；`clearAllGraphics` 兜底路径补注销；移除过期内部字段黑名单项；`remoteServices.ts` import 归位。
11. **恢复移动端触达基线**：工具行 5 枚按钮在 `pointer: coarse` 下保持 ≥40px，并允许横向滚动兜底。
12. **版本与文档归并**：README 三处 → V3.7.20，版本表恢复 3 行（V3.7.20/19/18）；CHANGELOG 10 段 → 1 段并保留 10 条日志链接；TODO 索引版本标注与归档篇数修正；归档方案关闭审批门并区分「待实机验证」。

---

## 三、修改原因

- 用户要求把暂存区多次不规范的版本信息整合为**单一 V3.7.20**，并修复潜在 Bug。
- 统一查询契约是本次批次的核心改动；若投影、可见性、名称等上下文缺失，会出现「点不到」「读到隐藏图层」「显示旧名称」等用户可感知故障，不能随批次交付。
- 瓦片网格的 512 瓦片探测与 URL 显示是多条过程日志的验收点，实际代码因 OL 参数类型错误而未生效，属于文档与代码不符，必须修正后交付。

## 四、影响范围

- 打开属性查询面板的全部入口（地图单击、右键、绘图测量、在线服务点查、TOC 动作）。
- OL 瓦片网格调试覆盖层的像元宽度判定、标签 URL、生命周期。
- 版本展示（README、`__APP_VERSION__`）、CHANGELOG、结构树与 TODO 索引。
- 后端、部署面、配置 key、平台红线范围：**零改动**。

## 五、解决方案

- 采用方案 C；所有代码修改限定在既有文件内部，不新建逻辑文件（符合「新建逻辑默认 .ts」的约束）。
- Bug 修复按「上下文补全 → 注册项状态同步 → OL 参数类型 → 生命周期 → 面板校验」顺序实施，避免交叉影响。
- 文档按 SSOT（§4）归并：过程日志保留原文件名与内容不改写，作为追溯链；CHANGELOG 只保留一条 V3.7.20 摘要；README 版本表恒定 3 行。

## 六、性能指标

未实测（本次为静态代码审查 + 定向修补，未运行实机浏览器会话）。

## 七、测试方案

### Agent 已执行

- 只读 `git diff --cached` / `git status` 全量核对暂存区，未执行任何 Git 写操作。
- 对照 `frontend/node_modules/ol/source/TileImage.js`、`ol/proj.js` 与 `rasterSamplers.ts` 验证 API 签名与投影逻辑。
- 运行结构树门禁与配置登记门禁（结果见文末「门禁结果」）。
- 运行类型检查与范式检查（结果见文末）。

### 待用户实机验证

1. 打开高清底图后开启瓦片网格，确认标签 m/px 随 256/512 瓦片变化，且「瓦片地址」指向当前子域的真实请求地址。
2. 在图层面板快速切换瓦片网格开关、切换底图、重置地图，确认无残留网格与控制台异常。
3. 上传 EPSG:4326 GeoTIFF 后单击，确认属性面板显示波段值；隐藏该图层后单击不再弹出其像元值。
4. 重命名用户图层后单击要素，确认面板来源名为新名称。
5. 320px 触屏视口下工具行 5 枚按钮均可点击（≥40px 或可横向滚动到达）。

## 八、变更文件清单

**本次审查修复（工作区，未暂存）**

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/data-protocol/querySource.ts` | `QueryContext` 增加投影字段；注册项增加运行时状态；移除过期黑名单项 |
| `frontend/src/domains/ol/composables/useMapEventHandlers.ts` | 单击/右键传地图投影；栅格兜底按可见性+叠序筛选；废弃桥标记 |
| `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts` | 采样投影透传；名称/可见性/叠序运行时同步并在 resolve 期读取；状态 Map 随图层裁剪 |
| `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts` | OL 投影对象修正、URL 坐标修正、角标颜色、地图延迟就绪 watch、监听与回退宽度裁剪 |
| `frontend/src/app/HomeView.ts` / `useHomePanels.ts` | `queryEnvelope` 真实类型；面板接受后才联动属性表 |
| `frontend/src/domains/cesium/stores/cesiumLayers.ts` | 注销范围排除 kept 豁免记录 |
| `frontend/src/domains/ol/drawing/composables/useDrawMeasure.ts` | 兜底清理补查询源注销 |
| `frontend/src/domains/common/basemap/remoteServices.ts` | import 归位，恢复 JSDoc 绑定 |
| `frontend/src/domains/ol/layer/components/LayerControlPanel.vue` | 触屏档 ≥40px 触达区 + 横向滚动兜底 |

**文档同步（工作区，未暂存）**

| 文件 | 说明 |
|---|---|
| `README.md` | 简介/版本表首行/页脚统一 V3.7.20；版本表恢复 3 行 |
| `Docs/Guide/CHANGELOG.md` | V3.7.20–V3.7.30 共 11 段合并为单一 V3.7.20 条目，保留 11 条过程日志链接 |
| `Docs/Guide/project-structure.md` | 归档方案篇数 11 → 14 |
| `Docs/TODO/README.md` | 归档索引版本标注改为 V3.7.20（原 V3.7.28–29） |
| `Docs/TODO/archive/2026-11-30-unified-query-source-registration-plan.md` | 状态改为随 V3.7.20 落地；关闭审批门；实机验证改为「待用户执行」 |
| 本日志 | 新增完整审查记录与 Mermaid 图 |

## 九、遗留与风险

- 仓库存在并行会话实时修改工作区文件（审查期间观察到 `useHomeTocAndAttributeActions.ts`、`basemapLayerFactory.ts`、`useManagedLayerRegistry.ts` 出现新的未暂存改动）。本次仅对已核实的目标行做精确替换，未覆盖其改动；用户提交前应自行确认这些未暂存改动是否属于同一批次。
- 所有实机验证项均待用户执行；本次不声称视觉/交互已通过。
- 属性表可见性仍由 `useLayerStore` 驱动，`QuerySourceRegistration.capabilities.attributeTable` 目前无消费方，已记入 TODO 待后续统一，不在本批次扩大范围。

---

## 十、门禁与验证结果

| 检查 | 结果 |
|---|---|
| `python Scripts/CheckStructureTree.py` | ✅ 文档条目 775 · 磁盘文件 775 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ B1–B4 / F1–F3 全通过；catalog 161 key，前端 VITE_ 12 个 |
| `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73 个范式化组件全部通过 |
| `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 跨域依赖违规 0 |
| `node node_modules/typescript/bin/tsc --noEmit` | ✅ 0 错误（首次发现 OL `getProjection` 导出不存在，已改为 `get as getProjection`） |
| ESLint（10 个改动文件，不带 `--fix`） | ✅ 0 error / 0 warning |
| 平台红线自查（§11.2） | ✅ 仅命中 `maxRayDistance` 中的 `xray` 子串，属规范已记录的假阳性；未发现后端/部署面禁项 |
| Git 写操作 | ✅ 全程未执行 `add` / `commit` / `stash` / `reset` / `checkout` |

> 运行 tsc 前由并行会话修正了 `ol/proj` 的导入名（`getProjection` → `get`）；本次审查未覆盖该改动，仅复核其正确性。

---

## 十一、补充审查（18:05，同属 V3.7.20）

### 11.1 新发现的缺陷

| # | 文件 | 症状与根因 | 修复 |
|---|---|---|---|
| 1 | `common/basemap/remoteServices.ts` | 新增 `syncServiceQuerySource` 插在 `registerRemoteService` 的 JSDoc 与其函数之间，`@returns 记录 id` 错误绑定到新函数（上一轮只修了 import 位置） | 调整函数与 JSDoc 顺序，两个函数各自绑定正确的注释 |
| 2 | `ol/basemap/composables/basemapLayerFactory.ts` | MVT 查询源 id 恒为 `basemap:vector-tile`：无 `definitionId` 的卷帘对比层互相覆盖注册项；`querySourceUnregister` 只写不读，图层替换后旧 matcher 滞留 | 匿名层改用递增唯一 id；新增 `disposeVectorTileQuerySource`，在 `replaceLayerWithSource` 中释放旧层注册 |
| 3 | `ol/basemap/composables/useBasemapSwipe.ts` | 卷帘对比层每次重建都新增 MVT 注册，清理时只 `removeLayer` | 清理前调用 `disposeVectorTileQuerySource` |
| 4 | `ol/composables/useMapTileGridOverlay.ts` | `LABEL_STYLE_CACHE` 以 `z/x/y` 文本为 key 且无上限，持续平移/缩放会线性累积 Style 对象 | 超过 4000 条时清空缓存（命中率不受实质影响） |
| 5 | `ol/composables/useMapEventHandlers.ts` / `ol/layer/composables/useManagedLayerRegistry.ts` | 查询解析与栅格采样的空 `catch` 静默吞错，违反 §2.8「禁止静默降级」 | 保留不弹面板的行为，同时 `console.warn` 记录 sourceId / layerId 与错误 |
| 6 | `app/composables/useHomePanels.ts` | `handleQueryResult(envelope: any)` 弱类型且只校验 `fields`，任意对象可打开面板 | 入参改为 `QueryResultEnvelope | null`，补 `sourceId` / `sourceName` 字符串校验 |

### 11.2 补充修复的文件清单（工作区未暂存）

- `frontend/src/domains/common/basemap/remoteServices.ts`
- `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts`
- `frontend/src/domains/ol/basemap/composables/useBasemapSwipe.ts`（本轮新增改动，原本不在暂存区）
- `frontend/src/domains/ol/composables/useMapTileGridOverlay.ts`
- `frontend/src/domains/ol/composables/useMapEventHandlers.ts`
- `frontend/src/domains/ol/layer/composables/useManagedLayerRegistry.ts`
- `frontend/src/app/composables/useHomePanels.ts`
- `README.md`、`Docs/Guide/CHANGELOG.md`（V3.7.20 条目追加第 13 项）

### 11.3 本轮验证结果

| 检查 | 结果 |
|---|---|
| `python Scripts/CheckStructureTree.py` | ✅ 文档条目 775 · 磁盘文件 775 · 漏登记 0 · 幽灵条目 0 |
| `python Scripts/CheckConfigRegistry.py` | ✅ B1–B4 / F1–F3 全通过；catalog 161 key，前端 VITE_ 12 个 |
| `python Scripts/CheckVueParadigm.py frontend/src` | ✅ 73 个范式化组件全部通过 |
| `python Scripts/CheckDomainDeps.py frontend/src` | ✅ 跨域依赖违规 0 |
| `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | ✅ 0 错误 |
| ESLint（7 个改动文件，`--no-fix`） | ✅ 0 error / 0 warning |
| `git diff --check` | ✅ 无空白错误（仅 CRLF 归一化提示，`core.autocrlf=true` 下属正常） |
| 平台红线模式串扫描 | ✅ 仅命中 `maxRayDistance` 假阳性，与 §11.2 已知记录一致 |
| Git 写操作 | ✅ 全程未执行 `add` / `commit` / `stash` / `reset` / `checkout` |

> 本轮仍未做任何实机浏览器验证；§七的待用户验证项继续有效。用户提交前请自行确认 `useBasemapSwipe.ts` 这一新增未暂存改动与本批同属一个意图。
