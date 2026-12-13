# Font Awesome 下线、`--ctp-*` 令牌收编与 UI 门禁棘轮收紧（V3.7.35）

> **版本归并**：按本次用户指令，本批工作统一纳入正式版本 V3.7.32；下文内部编号与阶段验证结果保留作过程记录，最终修复和验证见 [统一审查日志](2026-12-13-v3732-staged-review-and-consolidation.md)，正式版本以根 README 为准。

- **日期与时间**：2026-12-13 13:35
- **任务等级**：L2（常规 · 图标库统一、旧主题令牌文件清理与内联 SVG/色值收敛；第 3 批顺序执行）
- **本次版本**：V3.7.34 → **V3.7.35**

---

## 一、问题分析

1. **核心症状**：
   - `frontend/index.html` 仍向 `cdn.bootcdn.net` 预加载与加载 Font Awesome 6.4.0 woff2 字体，`App.vue` 仍导入 `fontawesome-subset.css`（52 个规则），落地页、法务页、登录页与账号中心多处混用 `<i class="fas/fab fa-*">`，与 `Force_command.md` §3「统一使用 `@lucide/vue`」规范不一致且依赖外部 CDN。
   - `frontend/src/assets/cesium-tool-theme.css` 定义了 47 个 `--ctp-*` 语义已塌缩的别名令牌，实际仅 `CesiumToolPanel.vue` 与 `LilGuiControls.vue` 少量引用。
   - `CheckUiConventions` 基线仍停留在内联 `<svg> = 58`、硬编码十六进制色值 `= 819`，`OAuthCallbackView`、`MapSwipeController`、`MapDownloader`、`MyDownloadTasks`、`AttributeTable` 等仍有大量可被 `@lucide/vue` 替代的纯 UI 内联 `<svg>` 及非地图色板硬编码色值。
2. **根本原因**：历史页面沿用 Font Awesome 与早期独立色彩命名空间，且 UI 图标/色值迁移按功能线分批推进尚未完成尾盘收敛。
3. **受影响模块**：`frontend/index.html`、`App.vue`、`LandingView`、`RegisterView`、`OAuthCallbackView`、`NotFoundView`、`PrivacyPolicy`、`TermsOfService`、`FloatingAccountPanel`、`OverviewTab`、`PreferencesTab`、`SecurityTab`、`CesiumToolPanel`、`LilGuiControls`、`MapDownloader`、`MyDownloadTasks`、`MapSwipeController`、`AttributeTable`、`LogMonitor`、`ChatServiceStatus`、`TOCPanel`、`theme.css`、`ui-panel-theme.css`、`user-center-theme.css` 与 `Scripts/ui-conventions-baseline.json`。

---

## 二、修改内容

1. **彻底移除 Font Awesome 与 BootCDN 外部字体依赖**：
   - 新增 `frontend/src/domains/common/ui/BrandIcon.{ts,vue}` 复用组件（统一承载 Google / GitHub / Vue / Docker 品牌徽标）。
   - 将 `LandingView`、`PrivacyPolicy`、`TermsOfService`、`RegisterView`、`FloatingAccountPanel`、`OverviewTab`、`PreferencesTab`、`SecurityTab` 中的全部 `fa-*` 替换为 `@lucide/vue` 组件或 `<BrandIcon>`；旋转动画改用纯 CSS 关键帧（移除 `.fa-spin`）。
   - 清理 `index.html` 的 BootCDN `<link rel="preload">` 与 `@font-face` 块，移除 `App.vue` 的 `fontawesome-subset.css` 导入与 `ui-panel-theme.css` 注释里的旧类名，删除 `fontawesome-subset.css`、`frontend/scripts/subset-fontawesome.py` 与 `package.json` 的 `"fonts:subset"` 脚本。
2. **下线 `cesium-tool-theme.css`（收编 `--ctp-*`）**：
   - 将 `CesiumToolPanel.vue`（17 处）与 `LilGuiControls.vue`（6 处）的 `--ctp-*` 替换为 `theme.css` 标准令牌（`--text-primary`、`--brand-primary`、`--brand-primary-rgb`、`--bg-primary`、`--bg-secondary`、`--panel-title`、`--brand-primary-dark`）。
   - 删除 `frontend/src/assets/cesium-tool-theme.css`，同步移除 `App.vue` 导入、`Scripts/CheckUiConventions.py` `HEX_EXEMPT_FILES` 条目与 `Docs/Guide/frontend-structure.md` 记录。
1. **内联 `<svg>` 清理与硬编码色值收紧**：
   - 将 `OAuthCallbackView.vue`、`MapSwipeController.vue`、`MapDownloader.vue`、`MyDownloadTasks.vue`、`AttributeTable.vue`、`HomeView.vue`、`MapContainer.vue` 中的纯 UI 内联 `<svg>` 批量迁移至 `@lucide/vue`（并清理 `MapControlsBar.vue` 注释死 SVG）。
   - 收敛 `OAuthCallbackView.vue`、`AttributeTable.vue`、`ChatServiceStatus.vue`、`TOCPanel.vue` 等处 UI 状态/表面硬编码十六进制色值至 `theme.css` 变量，并运行 `python Scripts/CheckUiConventions.py --update` 收紧棘轮基线。

---

## 三、修改原因与影响范围

- **原因**：消除首屏唯一跨域字体 CDN 依赖，统一全站图标组件体系（`@lucide/vue` + `BrandIcon`）与主题变量体系（单一 `theme.css` 绿/蓝联动），大幅压低内联 SVG 与硬编码色值技术债。
- **影响范围**：前端图标渲染、账号中心/登录/法务/落地页/表格/下载面板样式与 `CheckUiConventions` 基线；不改变任何业务逻辑与后端接口。

---

## 四、解决方案

```mermaid
flowchart LR
    FA["Font Awesome + BootCDN + fontawesome-subset.css"] -->|迁移| LUC["@lucide/vue"]
    FA -->|品牌标| BI["BrandIcon.vue (Google/GitHub/Vue/Docker)"]
    CTP["cesium-tool-theme.css (--ctp-*)"] -->|收编| TH["theme.css 标准令牌"]
    SVG["OL/认证内联 <svg> UI 图标"] -->|替换| LUC
    HEX["UI 表面/文字硬编码色值"] -->|令牌化| TH
    LUC --> GATE["CheckUiConventions.py --update 收紧棘轮"]
    BI --> GATE
    TH --> GATE
```

---

## 五、性能指标

- 首屏 `index.html` 消除对 `cdn.bootcdn.net` 的字体预加载与 6 条 `@font-face` 外链请求；删除 `fontawesome-subset.css` 与 `cesium-tool-theme.css`。
- `CheckUiConventions` 棘轮收紧前后实测对比：
  - `inline_svg`：`58 → 12`（-46，-79.3%；其余 12 处为品牌徽标/罗盘/粒子地球/HUD 圆环等专用矢量图）
  - `hardcoded_hex`：`819 → 768`（-51）
  - `select`：`0 → 0`
  - `z_index`：`0 → 0`

---

## 六、测试方案

### Agent 已执行
- `cd frontend && npx vue-tsc --noEmit`：0 错误。
- `cd frontend && npx eslint src tests --max-warnings=0`：0 错误、0 警告（并将 Lucide `Circle`/`Map`/`Search` 别名为 `CircleIcon`/`MapIcon`/`SearchIcon` 满足 `vue/no-reserved-component-names`）。
- `cd frontend && npx vitest run`：22 个测试文件、178 项用例全部通过。
- `cd frontend && npm run check:layer-definitions`：307 条定义通过；`npm run check:basemap-catalog`：292 预设通过。
- `cd frontend && npx vite build --outDir "$env:TEMP\webgis-audit-build" --emptyOutDir`：4849 模块构建成功（耗时 8.47s，构建产物未写入仓库）。
- `cd backend && .\.venv\Scripts\python.exe -m pytest -q`：310 passed、10 subtests passed。
- 全部 7 项仓库门禁（`CheckStructureTree` `819=819`、`CheckDocumentation` 后端 `118=118` / TODO `34` 漏索引 `0`、`CheckConfigRegistry` 全绿、`CheckDomainDeps` `0` 违规、`CheckVueParadigm` 82 组件全绿、`CheckUiConventions` 更新基线后全绿、`CheckVersionConsistency` `V3.7.35` 全绿）及 `Scripts/tests` 11 项全部通过。

### 待用户实机验证
- 打开落地页（技术栈徽标 / CTA 入口）、注册登录页（OAuth 三方登录钮）、隐私政策/服务条款页、账号中心（FAB + 4 个页签）、OL 属性表 / 地图下载 / 卷帘对比、Cesium 3D 控制台：核对绿/蓝主题下所有图标清晰居中、加载旋转正常、面板开关与下拉颜色正常，且 Network 面板无 `bootcdn.net` 字体请求。

---

## 七、变更文件清单

- `Docs/LLM_record/26-12/2026-12-13/2026-12-13-ui-icons-and-tokens-cleanup.md`：本维护日志（新增）。
- `frontend/src/domains/common/ui/BrandIcon.{ts,vue}`：新增品牌图标组件。
- `frontend/index.html`、`frontend/package.json`、`frontend/src/App.vue`、`frontend/src/assets/ui-panel-theme.css`、`frontend/src/assets/user-center-theme.css`：移除 BootCDN/FontAwesome/cesium-tool-theme 引用，补充 `.uc-spin` CSS 动画关键帧。
- 删除：`frontend/src/assets/fontawesome-subset.css`、`frontend/src/assets/cesium-tool-theme.css`、`frontend/scripts/subset-fontawesome.py`。
- 图标与色值迁移：`HomeView.{ts,vue}`、`LandingView.{ts,vue}`、`PrivacyPolicy.{ts,vue}`、`TermsOfService.{ts,vue}`、`RegisterView.{ts,vue}`、`OAuthCallbackView.{ts,vue}`、`FloatingAccountPanel.{ts,vue}`、`OverviewTab.{ts,vue}`、`PreferencesTab.{ts,vue}`、`SecurityTab.{ts,vue}`、`CesiumToolPanel.vue`、`LilGuiControls.vue`、`MapContainer.{ts,vue}`、`MapControlsBar.vue`、`AttributeTable.{ts,vue}`、`MapDownloader.{ts,vue}`、`MyDownloadTasks.{ts,vue}`、`MapSwipeController.{ts,vue}`、`ChatServiceStatus.vue`、`TOCPanel.vue`。
- 门禁与文档：`Scripts/CheckUiConventions.py`、`Scripts/ui-conventions-baseline.json`、`Docs/Guide/frontend-structure.md`、`Docs/Guide/project-structure.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/TODO/2026-12-08-ui-primitives-plan.md`、`Docs/README_EN.md`、`README.md`、`Docs/Guide/CHANGELOG.md`。

---

## 八、遗留与风险

1. 专用地图图形（如罗盘 SVG、天气风羽图、OAuth 装饰圆环）及图表/地图要素语义色板按分类继续保留，不机械替换。
2. 随后将整理并提交 Batch 4（L3 架构级遗留项）方案文档，等待用户审批。
