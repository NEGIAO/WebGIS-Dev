# 废弃转发壳、冗余静态资产、路径归一化与坐标 HUD 本地化清理（V3.7.34）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 13:15
- **任务等级**：L2（常规 · 废弃模块移除、死资产清理、重复工具函数收敛与 Cesium 坐标 HUD 国际化；第 2 批顺序执行）
- **本次版本**：V3.7.33 → **V3.7.34**

---

## 一、问题分析

1. **核心症状**：
   - `frontend/src/api/backend.ts` 注释早已标注 `⚠️ DEPRECATED 转发壳`，但全仓仍有 31 个模块在导入 `@/api/backend`（或 `../api/backend`），导致废弃转发壳长期无法下线。
   - `frontend/public/images/njnu-media/` 遗留 `d-bg2_2.png`（542 KB）与 `hero-ring-preview.html`（20.8 KB），全仓零引用却随 `public/` 被打包部署至线上；`frontend/scripts/generate-fa-subset.py` 与 `subset-fontawesome.py` 功能重叠；`frontend/package.json` 残留无消费方的 `"extra_dependencies"` 非标准字段。
   - `decompressor.ts` 与 `parsers/shp/datasets.ts` 各自保留私有 `normalizePath` 副本，未复用 `@common/utils/pathUtils.ts`（其中 `decompressor.ts` 仍用 `/^\.?\//`，存在误剥 `../` 首点隐患）。
   - Cesium 右下角坐标 HUD（`useCesiumInteractions.ts` / `useCesiumAtmosphereAndHud.ts` / `CesiumContainer.vue`）中「位置 / 姿态 / 相机海拔 / 经度 / 纬度 / 海拔 / 方位 / 俯仰 / 翻滚 / 速度 / 漫游 / 移动鼠标取点」全部硬编码中文，英文界面仍显示中文标签。
2. **根本原因**：历史模块拆分与局部重构后，旧入口、临时预览资产与私有工具函数副本未作最终下线收口。
3. **受影响模块**：`frontend/src/api/` 及其 31 个消费方、`frontend/public/images/njnu-media/`、`frontend/scripts/`、`frontend/package.json`、`frontend/src/domains/common/data-import/`、`frontend/src/domains/cesium/` 坐标 HUD 与 `frontend/src/locales/{zh-CN,en-US}/cesium-basic.ts`。

---

## 二、修改内容

1. **移除 `frontend/src/api/backend.ts` 转发壳并迁移 31 处引用**：
   - 删除 `frontend/src/api/backend.ts`（`tsconfig.json` `moduleResolution: bundler` 与 Vite 目录解析使既有的 `@/api/backend` 自动落到 `frontend/src/api/backend/index.ts`，零导入改动兼容），并同步更新 `Docs/Guide/frontend-structure.md`。
2. **清理零引用静态资产与过时配置**：
   - 删除 `frontend/public/images/njnu-media/d-bg2_2.png` 与 `hero-ring-preview.html`（全仓静态扫描零引用，减少约 563 KB 构建部署体积）。
   - 删除早期重复脚本 `frontend/scripts/generate-fa-subset.py`。
   - 移除 `frontend/package.json` 中过时的 `"extra_dependencies"` 残留字段。
3. **路径工具去重（`pathUtils` 单一真相源）**：
   - `decompressor.ts` 改为从 `@common/utils/pathUtils` 导入 `normalizePath` 与 `getExtension`，删除本地私有 `normalizePath`（顺带消除 `/^\.?\//` 误伤 `../` 的风险）与 `extOf`。
   - `parsers/shp/datasets.ts` 改为从 `@common/utils/pathUtils` 导入 `normalizePath` 与 `getNameStem`，删除私有 `normalizePath` 与 `stemOf`。
4. **Cesium 坐标 HUD 中英双语本地化**：
   - `useCesiumInteractions.ts` 新增结构化 `coordinateParts = ref<{ lng, lat, height } | null>`（同时保留派生 `coordinateDisplay` 兼容），鼠标移出/未命中时置 `null`。
   - `useCesiumAtmosphereAndHud.ts` 与 `CesiumContainer.ts` / `.vue` 消费 `coordinateParts` 与 `t('cesium.coordHud.*')`，并在 `zh-CN/cesium-basic.ts`、`en-US/cesium-basic.ts` 补齐 10 个双语词条（含「漫游」徽标与「移动鼠标取点」空态）。

---

## 三、修改原因与影响范围

- **原因**：消除死文件与构建产物冗余、消灭重复路径处理逻辑并修复英文模式下 Cesium 坐标面板半本地化问题。
- **影响范围**：前端 API 导入路径（行为完全等价）、`public/images/njnu-media/` 静态文件、`data-import` 路径规范化与 Cesium 右下角 HUD 展示；不触及后端与数据库结构。

---

## 四、解决方案

```mermaid
flowchart LR
    CALLERS["既有 @/api/backend 消费方"] -->|自动解析| IDX["@/api/backend/index.ts"]
    SHELL["废弃 api/backend.ts"] -->|删除| DEL1["结构树同步移除"]
    DUP["decompressor / shp datasets"] -->|复用| PU["@common/utils/pathUtils"]
    INT["useCesiumInteractions"] -->|coordinateParts| HUD["useCesiumAtmosphereAndHud"]
    I18N["locales cesium.coordHud.*"] --> HUD --> VIEW["CesiumContainer.vue"]
    ASSETS["d-bg2_2.png / hero-ring-preview.html / generate-fa-subset.py"] -->|零引用清理| SLIM["构建体积与仓库瘦身"]
```

---

## 五、性能指标

未实测运行时帧率；静态构建部署产物减少零引用静态资源约 `563 KB`（`d-bg2_2.png` + `hero-ring-preview.html`）。

---

## 六、测试方案

### Agent 已执行
- `cd frontend && npx vue-tsc --noEmit`（验证 31 处导入切换与 Cesium HUD 类型安全）。
- `cd frontend && npx eslint src tests --max-warnings=0`。
- `cd frontend && npx vitest run`。
- 7 项仓库门禁脚本复跑。

### 待用户实机验证
- 切换英文界面进入 Cesium 3D 视图：移动鼠标、开启人物漫游并点击复制坐标，核对右下角坐标 HUD（Position / Attitude / Camera Alt / Roaming / Move pointer to pick）与剪贴板输出均为英文，中文界面保持原有文案与格式。
- 本机若需把已忽略的 `frontend/stats.html` 从 git 索引剔除，可自行执行 `git rm --cached frontend/stats.html`。

---

## 七、变更文件清单

- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-code-and-asset-cleanup.md`：本维护日志（新增）。
- `frontend/src/api/backend.ts`：删除废弃转发壳（`@/api/backend` 直接解析至 `api/backend/index.ts`）。
- `frontend/public/images/njnu-media/d-bg2_2.png`、`hero-ring-preview.html`、`frontend/scripts/generate-fa-subset.py`：删除零引用/重复文件。
- `frontend/package.json`：移除残留 `"extra_dependencies"` 字段。
- `frontend/src/domains/common/data-import/decompressor.ts`、`parsers/shp/datasets.ts`：复用 `@common/utils/pathUtils`。
- `frontend/src/domains/cesium/composables/interaction/useCesiumInteractions.ts`、`composables/scene/useCesiumAtmosphereAndHud.ts`、`components/CesiumContainer.{ts,vue}`、`frontend/src/locales/{zh-CN,en-US}/cesium-basic.ts`：坐标 HUD 结构化并接入双语 i18n。
- `Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/README_EN.md`、`frontend/index.html`、`README.md`、`Docs/Guide/CHANGELOG.md`：同步结构树、销项与版本号至 `V3.7.34`。

---

## 八、遗留与风险

1. 根工作区 `frontend - Shortcut.lnk`（来源未确认，`.gitignore` 已忽略）与已入库但被忽略的 `frontend/stats.html` 仍需用户决定是否本机执行 git 清理。
2. 随后第 3 批将推进 Font Awesome → `@lucide/vue`、移除 BootCDN 与 `--ctp-*` 旧令牌及 UI 门禁棘轮收紧。
