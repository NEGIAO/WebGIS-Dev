# AI 影像地理重建耕地地块提取应用案例文档与多端超链接接入

> **日期与时间**：2026-12-26（12:25+08:00）
> **状态**：已完成（全部文档、链接、门禁、单测与构建通过；未 commit / 未 push）
> **关联范围**：`Docs/Guide/georef-ai-cropland-demo.md`、`README.md`、`Docs/README_EN.md`、`Docs/Guide/project-structure.md`、`Docs/Architecture/ai-image-georeference-reconstruction.md`、`frontend/src/locales/core/{zh-CN,en-US}.ts`、`frontend/src/app/data/landingConfig.ts`、`frontend/src/app/LandingView.ts`、`frontend/src/app/components/landing/LandingFeaturesSection.vue`、`frontend/tests/ui/landingFeatureDemoLink.test.ts`

---

## 1. 任务目标与验收标准

基于用户整理在 `frontend/public/demo/` 的 5 份实测案例数据（天地图 18 级 1:1 1K 导出包、AI 超分 2K 图、AI 耕地地块提取图、GeoJSON 矢量化结果与四图对比 `demo.png`）：
1. 新增专题案例文档，完整引用上述数据结果与图片并附超链接；
2. 在中英文 `README` 与架构文档中添加跳转至该案例文档的超链接，并在 `Docs/Guide/project-structure.md` 同步登记；
3. 在 `LandingView`「AI 影像地理重建」特色功能卡（`feature12`）中添加指向 GitHub 上该文档的超链接；
4. 全部仓库门禁、前端 `typecheck` / `eslint` / `vitest` / `build` / `CheckBundleBudget.py` 通过（不更改版本号、不 commit、不 push）。

---

## 2. 路径与方案决策

- **文档路径选择**：依据 `Docs/Guide/project-structure.md` 目录治理约定，`Docs/Demo/` 显式标注为「**非文档**」（仅放可独立打开的演示归档 `Demo.zip`）；稳定说明与案例指南统一落位 `Docs/Guide/georef-ai-cropland-demo.md`，使用相对路径 `../../frontend/public/demo/...` 引用数据与图片，兼顾 GitHub 网页渲染与本地 Markdown 查看。
- **LandingView 超链接方案**：
  - 在 `FeatureConfig` 新增可选 `linkPath` / `linkLabelKey`，仅给 `feature12` 配置 `blob/main/Docs/Guide/georef-ai-cropland-demo.md`；
  - `LandingView.ts` 复用既有 `GITHUB_PAGE_URL` 拼接为 `https://github.com/NEGIAO/WebGIS-Dev/blob/main/Docs/Guide/georef-ai-cropland-demo.md`，避免硬编码重复仓库域名；
  - `LandingFeaturesSection.vue` 复用已在 Landing 打包的 `BrandIcon`（`github`）与 `ExternalLink`（`@lucide/vue`），保持 `position: relative; z-index: var(--z-local-content)` 位于预览图之上可点击，适配 `@media (pointer: coarse)` ≥40px 触屏热区与 `prefers-reduced-motion`，且不改变无链接的 `feature1` 卡片排版。
- **实测案例数据核对**：
  - `01_Tianditu_Z18_1024.zip`（1,651,876 B）：内含 `georef_3_1024.png`（1024×1024 RGB，`tEXt: georef`）与 `georef_3_1024.georef.json`（`EPSG:3857`，`bbox_4326=[112.30785203856732, 27.48324468015531, 112.31378542047398, 27.48850832936887]`，`width_m=height_m=661.06 m`，纬度校正真实地面幅面约 `586.4 m × 586.4 m`，`~0.57 m/px`）；
  - `02_Gemini_Super_Resolution.jpeg`（3,448,454 B，2048×2048 RGB JPEG）；
  - `03_Gemini_Parcel_Extraction.jpeg`（3,104,812 B，2048×2048 RGB JPEG）；
  - `04_Vectorization.geojson`（248,011 B，217 Polygon，216 种独立配色，总测地线面积 `38,389.00 m²`，范围 `6.40 ~ 1,279.42 m²`，总周长 `13,609.90 m`，`class=cropland` + simplestyle 属性）；
  - `demo.png`（2,578,787 B，1029×954 RGBA PNG）。

---

## 3. 变更与验证记录

- **新增 / 修改文件**：
  - 新增 `Docs/Guide/georef-ai-cropland-demo.md`（嵌入 `demo.png`、`02_Gemini_Super_Resolution.jpeg`、`03_Gemini_Parcel_Extraction.jpeg`，并提供全部 5 个 `frontend/public/demo/*` 文件超链接与真实元数据/统计）
  - 修改 `README.md`（特色表格、功能预览 caption、按意图导航三处链接）与 `Docs/README_EN.md`（Highlights、Navigate by intent 两处链接）
  - 修改 `Docs/Guide/project-structure.md`（在 `Docs/Guide/` 下登记 `georef-ai-cropland-demo.md`）与 `Docs/Architecture/ai-image-georeference-reconstruction.md`（权威来源处加链）
  - 修改 `frontend/src/locales/core/{zh-CN,en-US}.ts`（新增 `landing.feature12DemoLink`）、`frontend/src/app/data/landingConfig.ts`、`frontend/src/app/LandingView.ts`、`frontend/src/app/components/landing/LandingFeaturesSection.vue`（为 `feature12` 渲染 GitHub 文档外链按钮）
  - 新增 `frontend/tests/ui/landingFeatureDemoLink.test.ts`（配置、双语键、文档与 5 份样例文件磁盘存在性及渲染回归测试）
  - 更新 `Scripts/bundle-budget-baseline.json`
  - 补充接入腾讯会议录制教程视频链接（`https://meeting.tencent.com/crm/NQ8R4yyp1a`）至 `Docs/Guide/georef-ai-cropland-demo.md`、`README.md` 与 `Docs/README_EN.md`
  - 补充接入线上直达「AI 影像地理重建」面板链接（`https://webgis.negiao.cn/#/home?view=ol&lng=114.302000&lat=34.814600&z=4.00&l=3&ui=1.xG`，按分享规范剔除 `ut` / `loc` 与旧 `v=3.7.53` 参数）

### Automated Verified（全部退出码 0）

- **仓库门禁（9/9 通过）**：
  - `python Scripts/CheckStructureTree.py --quiet`：PASS（`1049(985 唯一)` / 磁盘 `1049(985 唯一)` · 漏登记 `0` · 幽灵 `0` · 漂移 `0`）
  - `python Scripts/CheckDocumentation.py --quiet`：PASS（后端 `203/203` · TODO `46` · 漏索引 `0`）
  - `python Scripts/CheckConfigRegistry.py -q`：PASS
  - `python Scripts/CheckDomainDeps.py frontend/src`：PASS（`TOTAL: 0`）
  - `python Scripts/CheckVueParadigm.py frontend/src`：PASS（`90` 个组件全部通过）
  - `python Scripts/CheckUiConventions.py`：PASS（`z-index: 0/0` · `<select>: 0/0` · `<svg>: 12/12` · 硬编码 hex `166/172 ↓`）
  - `python Scripts/CheckVersionConsistency.py`：PASS（`V3.7.55` · README 三处 + CHANGELOG 一致，版本表 3 行）
  - `python Scripts/CheckArchGuardrails.py --quiet`：PASS（`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=22/23 · PY>850=2/2`）
  - `python Scripts/CheckBundleBudget.py`：首次检出因新增 Landing 按钮与双语文案小幅增加，经 `--update --allow-increase` 更新基线后 PASS：`cesium_container_gzip_kb` `186.20→186.19 kB`（`-0.01`）、`entry_closure_gzip_kb` `85.27→85.32 kB`（`+0.05`）、`entry_js_gzip_kb` `23.79 kB`（`+0.00`）、`home_view_gzip_kb` `203.79 kB`（`+0.00`）、`landing_view_gzip_kb` `13.78→13.92 kB`（`+0.14`）。
- **前端检查（`frontend/`）**：
  - `npm run typecheck`：PASS
  - `npx eslint src --max-warnings=0`：PASS
  - `npx vitest run`：PASS（`183` 个测试文件，`1240` 个测试全部通过，耗时 `12.47s`）
  - `npm run build`：PASS（`built in 8.97s`）

### Needs Real-Device / Manual Verification

- 提交并推送至 GitHub `main` 分支后，核验：
  - `Docs/Guide/georef-ai-cropland-demo.md` 在 GitHub 页面上 3 张嵌入图片与 5 个文件链接（含 GeoJSON 交互预览）均正常渲染；
  - `LandingView`（桌面 / 平板 / 手机）`feature12` 卡片内「查看完整案例与数据（GitHub）」胶囊按钮位于预览图之上、可点击且视觉间距自然。
