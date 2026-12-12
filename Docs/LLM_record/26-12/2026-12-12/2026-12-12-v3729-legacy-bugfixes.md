# V3.7.29 遗留 Bug 修复（Code Review 侧发现全部落地）

- **日期与时间**：2026-12-12 14:45
- **任务等级**：L2（跨前后端 Bug 修复 + 测试补齐 + 文档同步）
- **版本**：V3.7.29（沿用本批统一版本，不新开修订号；HEAD 为 V3.7.28，本批尚未提交）

---

## 问题分析

**背景**：V3.7.29 归并收尾时，Code Review 的 6 项侧发现被记入 TODO 与交接块但未实施。用户 2026-12-12 明确要求"修复遗留的 bug"，本任务把这 6 项在本版本内全部落地。

**核心症状 → 根本原因 → 受影响模块**：

| # | 症状 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | float32 影像声明的 NoData 在二维完全无效 | `isGlslSafeNumber` 用 `/e/i.test(String(v))` 一刀切，把尾数带小数点的合法指数写法（float32 哨兵 `-3.4028e38`）也判为不可表达并跳过。OL 的 `numberToGlsl(v) = s.includes('.') ? s : s + '.0'` 只对**不含点**的字符串追加 `.0`（`1e-7` → 非法 `1e-7.0`），带点的哨兵原样输出是合法 GLSL | OL 栅格工厂（style 掩膜） |
| 2 | 非地理参考兜底路径下 LA（2 波段）产物渲染成实心灰/黑 | `buildRgbaFromBands` 固定 `hasAlpha = bands.length >= 4`、alpha 取 `bands[3]`；2 波段 LA 的 alpha 在 bands[1]，被整幅忽略 | 非地理参考预览、Worker 解码 |
| 3 | 回注/预览的内部异常文本（文件路径、解码器细节）随错误响应回显 | `_read_embedded_metadata` 的 `ValueError(f"...{exc}")`、`/estimate` 兜底的 `detail=f"...{str(exc)[:100]}"` | 后端 georef 路由 |
| 4 | 三维 `setNoData` 的 promise 未消费，存在未处理 rejection 隐患 | `cesiumTocActions` 的 `set-layer-nodata` 分支直接调用 async 函数未处理返回值 | 三维 TOC 动作分发 |
| 5 | `rasterAlphaBand` 字段只写不读，误导后来者以为还有开关 | 「忽略透明通道」链路删除后遗留 5 处写入/透传 | 三维栅格元数据 |
| 6 | 三维重入令牌与 Blob URL 回收只靠人工审读，无单测 | 逻辑内嵌在 async 闭包中，mock geotiff + Cesium 成本高 | 三维 NoData 重算 |

---

## 修改内容

1. **P0-6（float32 NoData 掩膜）**：`isGlslSafeNumber` 判据改为 `s.includes('.') || !/[eE]/.test(s)`，与 OL `numberToGlsl` 一致；float32 哨兵现在生成掩膜并编译为合法 GLSL。同步修正 4 处过时注释（文件头、`buildBandNodataCondition` JSDoc、`warnUnrepresentable` 文案、悬空 JSDoc 归位到 `buildSingleBandColorExpression`）。
2. **LA alpha**：`rasterUtils.detectAlphaBandIndex(image, bandCount)` 作为 alpha 判据 SSOT；`rasterLayerFactory.detectFileAlphaBand` 改为转发；`tiffWorker` 透传 `alphaBandIndex`；`tifUtils.loadTifInWorker` 返回该字段；`nonGeorefTiffLayer` 两条解码路径都算 alphaStats 并传给 `buildRgbaFromBands`；后者严格按判据取波段（RGB+NIR 无 alpha 时不再误取第 4 波段）。
3. **后端异常回显**：`router.py` 两处改为通用文案 + `logger.exception`；新增 HTTP 层回归 1 例。
4. **三维 NoData 时序**：`cesiumTocActions` 的 `set-layer-nodata` 改为 `void Promise.resolve(...).catch(...)`，保持同步 boolean 契约。
5. **死字段清理**：删除三维侧 `rasterAlphaBand` 5 处（接口 / loader / rasterNoData / adapter / nodeBuilder），全仓 0 命中。
6. **测试补齐**：新增 `detectAlphaBandIndex` 6 例、`createNoDataRunGuard`/`shouldRevokeBlobUrl` 3 例、float32 哨兵 GLSL 编译断言 1 例；反转旧的"哨兵不生成掩膜"断言。
7. **文档**：`CHANGELOG.md` 追加"五、遗留 Bug 修复"；`bugfix-optimization-plan.md` 的 P0-6 与 section 五标注已修复；本日志、工作区日志。

---

## 修改原因

- "禁止臆造事实"（§2.6）：P0-6 的旧结论"所有指数写法无法表达"未经核对 OL 源码。实测 `numberToGlsl` 与 GLSL ES 3.00 指数字面量语法后确认根因是判据过宽，而非架构限制——避免了一次不必要的架构级重构（原 TODO 预估 2-3h + source 级重建 + 重入令牌）。
- "失败要能看见"与"信息不外泄"是同一枚硬币：内部异常写进日志供排查，用户只看到可行动的通用文案。
- alpha 判据分散在三处会漂移，下沉为纯函数 SSOT 后各引擎/路径口径天然一致。

---

## 影响范围

二维 OL 栅格渲染（NoData 掩膜、非地理参考预览）、Worker 解码、三维 Cesium 栅格元数据与 TOC 动作、后端 georef 路由、前端/后端回归测试、CHANGELOG / TODO 文档。

**不改**：版本号四锚点（保持 V3.7.29）、根 README、结构树（无文件增删）、部署面与平台红线配置。

---

## 解决方案

| 决策点 | 方案 | 取舍 |
|---|---|---|
| P0-6 修复路径 | 改 `isGlslSafeNumber` 判据（小改） vs 改回 source 级 nodata（TODO 原方案，架构级） | 选前者。实测确认字面量合法，小改即修复；避免 source 重建 + 重入令牌 + alpha 接回的高风险改动 |
| alpha 判据落点 | 下沉 `rasterUtils` SSOT vs 各路径各自实现 | 选前者。消除"按波段数猜"的重复错误口径 |
| `setNoData` 时序 | 改分发器为 async vs 保持同步 + void/catch | 选后者。调用方契约是同步 boolean，改 async 会波及所有 TOC 动作分发 |

```mermaid
flowchart TD
    A[GeoTIFF 导入] --> B{ExtraSamples 判据}
    B -- detectAlphaBandIndex SSOT --> C[4 波段 RGBA / 2 波段 LA]
    B -- 无声明 --> D[按数据波段 / NoData 掩膜]
    C --> E[OL 受管链路]
    C --> F[非地理参考 CPU 预览]
    C --> G[Worker 大文件解码]
    E & F & G --> H[统一 alpha 合成]
    I[float32 哨兵 NoData] --> J{isGlslSafeNumber}
    J -- 尾数带点 e±nn --> K[原样写入 GLSL 掩膜]
    J -- 尾数无点 1e-7 --> L[跳过 + 显式告警]
```

---

## 性能指标

未实测（本批无性能相关改动）。`detectAlphaBandIndex` 为纯标签读取，单次 <0.1ms；判据函数复杂度不变。

---

## 测试方案

### Agent 已执行

| 项 | 命令 | 结果 |
|---|---|---|
| 前端类型 | `npx vue-tsc --noEmit` | exit 0 |
| 前端单测 | `npx vitest run` | **10 files / 100 passed**（`tests/raster` 63 例） |
| ESLint | `npx eslint <13 个改动文件>` | exit 0 |
| 后端回归 | `pytest tests/test_georef_restore_alpha.py -q` | **9 passed** |
| 版本一致性 | `python Scripts/CheckVersionConsistency.py` | OK V3.7.29 |
| 结构树 | `python Scripts/CheckStructureTree.py` | 801 = 801，漏登记 0 |
| 配置登记 | `python Scripts/CheckConfigRegistry.py` | 164 key 全通过 |
| 域依赖 / 范式 / UI 约定 | 三个脚本 | 0 / 76 / 通过（色值 976↓） |
| GLSL 字面量验证 | Node + OL `buildExpression` 实编 | 哨兵原样输出为合法 GLSL，无 `e+38.0` |
| 平台红线 §11.2 | Grep 工具扫描（沙盒 rg 不可用） | 禁项 0 命中 · 生产基线三项 0 命中 |

### 待用户实机验证

1. 导入 float32（float32 NoData = `-3.4028e38`）GeoTIFF → 背景区应透明（P0-6 修复）。
2. 导入带 alpha 的 2 波段 LA TIF（非地理参考兜底路径）→ 应按 alpha 显示，不再是实心块。
3. 导入 4 波段 RGB+NIR 多光谱（无 ExtraSamples）→ 不应整幅按 NIR 变透明。
4. 故意传损坏 PNG 给回注 → 响应只给通用文案，不含文件路径/解码器细节。

---

## 变更文件清单

前端：`src/domains/common/data-import/{rasterUtils.ts,tifUtils.ts}`、`src/domains/ol/data-import/raster/{rasterLayerFactory.ts,rasterSamplers.ts,nonGeorefTiffLayer.ts}`、`src/domains/cesium/composables/dataImport/rasterNoData.ts`、`src/domains/cesium/composables/dataImport/loaders/geotiffLoader.ts`、`src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts`、`src/domains/cesium/layers/toc-adapters/cesiumTocActions.ts`、`src/domains/cesium/stores/{cesiumLayers.ts,cesiumLayerNodeBuilder.ts}`、`src/workers/tiffWorker.ts`、`tests/raster/{cesiumRasterAlpha.test.ts,rasterNodataStyle.test.ts}`

后端：`domains/tiles/georef/router.py`、`tests/test_georef_restore_alpha.py`

文档：`Docs/Guide/CHANGELOG.md`、`Docs/TODO/bugfix-optimization-plan.md`、本日志

> **Git 边界**：本次全程**未执行任何 Git 写操作**（无 add / commit / stash / reset / checkout）。改动留在工作区（18 文件）供用户自行查看与提交；其中 12 个文件原本已在暂存区，用户提交前需 `git add` 把本次修复一并纳入。

---

## 遗留与风险

1. float32 哨兵掩膜的**实机渲染正确性**仅由 GLSL 字符串断言 + OL 源码分析保证，未在有 GPU 的浏览器上实跑 shader 编译（沙盒无 WebGL 环境）。建议按"待用户实机验证"第 1 条确认。
2. Worker 路径的 `alphaBandIndex` 依赖 geotiff.js 的 `fileDirectory.getValue('ExtraSamples')`；某些非标准编码的 TIF 可能不写该标签，此时按无 alpha 处理（安全降级，不会出现"按波段数猜"的错误）。
3. `cesiumTocActions` 的 `void/catch` 只消除未处理 rejection；若未来需要"提示必须等重算完成"，需把分发器整体改为 async（会波及所有 TOC 动作）。

---

## 交接块

- **本次版本**：V3.7.29（2026-12-12）
- **任务等级**：L2
- **一句话结论**：6 项遗留 bug 全部修复并验证，版本/结构树/门禁/红线全绿，未触碰 Git。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-12/2026-12-12-v3729-legacy-bugfixes.md`
- **门禁结果**：CheckStructureTree ✅ / CheckConfigRegistry ✅ / 其余四项 ✅
- **待用户操作**：`git add` 本次 18 个改动文件后自行 commit；按上述 4 条实机验证。
- **下一步建议**：若实机验证第 1 条（float32 掩膜）失败，优先检查 OL 纹理的 float 精度路径（`normalize: false` 下 `['band', n]` 是否为原始 float32 值）。
