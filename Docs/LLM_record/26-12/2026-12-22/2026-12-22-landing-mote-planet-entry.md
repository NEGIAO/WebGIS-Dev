# 落地页新增 MOTE 微型星球沙盒入口 实施日志

> 日期：2026-12-22  
> 范围：`frontend/public/play/mote/index.html`、`frontend/src/app/LandingView.ts`、`frontend/src/app/LandingView.vue`、`frontend/src/locales/core/{zh-CN,en-US}.ts`、`Docs/Guide/project-structure.md`

## 1. 任务目标与验收标准

用户提供了一份单文件 WebGL2 互动星球网页（`download.html`，约 1.55 MB，标题 `MOTE`，含陨石、火山、龙卷风、风暴、巨浪、黑洞、生命复苏、时间倒流等实时模拟效果），要求在首页添加一个入口访问该页面。

验收标准：

- A1 静态资源置于 `frontend/public/play/mote/index.html`，**自动激活 MOTE 原生返回按钮**（源码中 `vR()` 以 `location.pathname.includes('/play/')` 为显示条件），且移除原站第三方 Cloudflare Insights 统计脚本，避免向原作者令牌发送请求。
- A2 首页（根路径 `/` `LandingView`）首屏操作区 `.hero-actions` 新增「MOTE 星球 / MOTE Planet」入口，使用 `ASSET_BASE_URL` 派生路径（`${ASSET_BASE_URL}play/mote/index.html`），兼容根路径部署、子路径部署与 Vite dev server。
- A3 沿用落地页既有 `.btn-outline` 视觉语汇与主题令牌（`@lucide/vue` 图标 `Orbit`，无硬编码色值、无内联 SVG），桌面端横排居中不换行、窄屏（≤768px）纵排等宽、触屏目标 ≥40px。
- A4 中英文案同步补入 `locales/core/{zh-CN,en-US}.ts`（首屏同步包）。
- A5 `typecheck`、`eslint`、相关单测、构建与仓库门禁均通过；不修改任何 Git 写状态。

## 2. 现状与分析

- **路由定义**：`/` 为 `LandingView.vue`（宣传主页/首页），`/home` 为需鉴权的地图工作台 `HomeView.vue`。用户所说的「首页」对应 `LandingView`。
- **源文件审查（`download.html`）**：
  - 单文件自包含 HTML（1,547,983 字节，4,846 行），无外部 JS/CSS/字体/纹理依赖。
  - 全部外部 URL 仅 4 处：`http://www.w3.org/2000/svg`（SVG 命名空间）、`og:url`/`og:image`/`twitter:image`（指向 `lab.edizegemercan.com`，仅元信息，加载时不发起请求）、以及第 4844 行第三方 `https://static.cloudflareinsights.com/beacon.min.js/...`（需移除）。
  - 原生返回按钮条件：`location.pathname.includes('/play/') && window.self === window.top`，点击后若同源来源则 `history.go(gR ? -2 : -1)`，否则跳 `/`；因此放置路径选 `frontend/public/play/mote/index.html` 最契合（用 `index.html` 显式后缀避免 Vite dev server SPA 回退误拦截）。
- **静态资源托管**：
  - Vite 构建期会将 `frontend/public/**` 原样拷贝至 `dist/**`；
  - `deploy/Dockerfile.dockerignore` 已放行 `!frontend/**`；
  - `deploy/nginx.conf` 的 `location /` 使用 `try_files $uri $uri/ /index.html;`，可直接命中 `/play/mote/index.html`。
- **首页布局**：
  - `.hero-actions` 现有「立即体验」（`btn-large`）和「GitHub 源码」（`btn-outline`）两枚按钮，桌面端居中横排（`flex-wrap: wrap`），≤768px 纵排 `width: 100%`。新增第 3 枚 `.btn-outline` 入口处于首屏折叠线以上，且悬停时会自然触发 `.hero-actions` 的 `heroSpin` 轨道环加速效果。

## 3. 选定方案与不做事项

- **选定方案**：
  1. 将 `download.html` 复制到 `frontend/public/play/mote/index.html`，仅移除第 4844 行 Cloudflare Insights `<script>` 标签，其余代码保持原样。
  2. `LandingView.ts` 基于 `ASSET_BASE_URL` 派生 `moteUrl = `${normalizedBase}play/mote/index.html``，并注册 Lucide `Orbit` 图标。
  3. `LandingView.vue` 在 `.hero-actions` 的「立即体验」与「GitHub 源码」之间插入 `<a :href="moteUrl" class="btn-outline btn-mote" :title="t('landing.motePlayTitle')">`，内部图标着色使用 `var(--brand-primary-dark)`，同页打开以便利用 MOTE 原生返回按钮（Ctrl/中键仍可新标签打开）。
  4. `locales/core/{zh-CN,en-US}.ts` 补充 `landing.motePlay` 与 `landing.motePlayTitle`。
  5. 同步在 `Docs/Guide/project-structure.md` 提及 `frontend/public/play/`（按需，视 `CheckStructureTree` 覆盖范围决定）。
- **不做事项**：
  - 不改动导航栏与 `github-live` 区域（避免窄屏拥挤或混淆社区指标语义）。
  - 不修改 `router/index.ts` 或 `backend/`。
  - 不修改 MOTE 内部 WebGL2 / 音频 / 交互实现（仅剔除第三方统计脚本）。

## 4. 改动文件清单

> **变更补充（2026-12-22）**：按用户要求将入口从 Hero `.hero-actions` 迁移至页脚 `.footer-quick` 第 5 枚快捷圆钮（46px 圆形、`Orbit` 图标、复用 `.footer-link-pop` / `.footer-pop` 弹层）；`.footer-quick` 补 `flex-wrap: wrap; justify-content: center;` 防止极窄屏横向溢出；移除不再使用的 `.btn-mote svg` 规则。

> **变更补充（2026-12-23）**：完成 `frontend/public/play/mote/index.html` 全量用户可见英文汉化（`<html lang="zh-CN">`、标题/meta 描述、WebGL/显卡异常兜底页、着陆按钮、13 项能力名称与说明、交互提示、菜单/画质/快捷键说明、拍照/录屏提示、触控按钮标签、诊断面板等），并将左上角 `#exit` 改造为常驻玻璃胶囊按钮 **「回到首页」**（含房屋 SVG 图标、移除 `fade` 自动隐藏类与 `/play/` 路径限制，仍跟随 `.hidden-ui` / 拍照模式 / `?clean` 隐藏；无同源 referrer 时回退相对路径 `../../` 以兼容根路径与子路径部署）。经 `node --check` 校验内联 `<script>` 与 `<script type="module">` 语法通过，剩余英文 `aria-label` 为 0。

| 文件 | 改动 |
| --- | --- |
| `frontend/public/play/mote/index.html` | 新增：自 `c:\Users\NEGIAO\Desktop\download.html` 复制（1,547,983 → 1,547,614 字节，差 369 字节），仅移除原站 Cloudflare Insights 统计 `<script>` 标签；保留 `includes('/play/')` 原生返回按钮逻辑 |
| `frontend/src/app/LandingView.ts` | 引入并注册 Lucide `Orbit` 图标；新增 `moteUrl` 并由 `ASSET_BASE_URL` 派生为 `${normalizedBase}play/mote/index.html` |
| `frontend/src/app/LandingView.vue` | `.footer-quick` 新增第 5 枚快捷圆钮（`.footer-entry` + `Orbit` 图标 + `.footer-pop` 提示），`.footer-quick` 允许换行居中以适配窄屏；Hero `.hero-actions` 恢复为原有双按钮 |
| `frontend/src/locales/core/zh-CN.ts` | 新增 `landing.motePlay`、`landing.motePlayTitle` |
| `frontend/src/locales/core/en-US.ts` | 新增 `landing.motePlay`、`landing.motePlayTitle` |

## 5. 实测验证结果

### Automated Verified（最终一次编辑之后运行）

- 拷贝校验：`Removed: 1 | srcBytes: 1547983 | dstBytes: 1547614 | diff: 369 | hasBeacon: False | hasPlayCheck: True`；文件末尾闭合完整（`</script>\n</body>\n</html>`）。
- 仓库门禁全部 exit 0：
  - `python Scripts/CheckStructureTree.py --quiet` → 文档 918 · 磁盘 918 · 漏登记 0 · 幽灵条目 0
  - `python Scripts/CheckDocumentation.py --quiet` → 后端 142/142 · 顶层 TODO 46/46
  - `python Scripts/CheckConfigRegistry.py -q` → 全部通过
  - `python Scripts/CheckDomainDeps.py frontend/src` → TOTAL: 0
  - `python Scripts/CheckVueParadigm.py frontend/src` → 范式化组件 88 个，全部通过
  - `python Scripts/CheckUiConventions.py` → 通过（z-index 0 / 原生 select 0 / 内联 svg 12 / 硬编码色值 672 ≤ 703，本次无新增）
  - `python Scripts/CheckVersionConsistency.py` → OK V3.7.44
- `cd frontend && npm run typecheck` → exit 0
- `cd frontend && npx eslint src --max-warnings=0` → exit 0
- `cd frontend && npx vitest run tests/ui/landingVersionSourceOrder.test.ts` → 2/2 passed
- `cd frontend && npm run build` → exit 0（15.73s，迁至 footer 后复测）；`frontend/dist/play/mote/index.html` 已生成（1,547,614 字节），`index-*.js` 含 `play/mote/index.html`，`useLocale-*.js` 含 `MOTE 星球` 与 `MOTE Planet`。
- 迁至 footer 后复跑 `CheckVueParadigm.py`（88 个组件，通过）、`CheckUiConventions.py`（通过，硬编码色值 672 ≤ 703）、`typecheck`、`npx eslint src/app/LandingView.ts src/app/LandingView.vue --max-warnings=0` 均 exit 0。

### Needs Real-Device / Manual Verification

- 桌面与真机浏览器打开 `/` 目视确认页脚 `.footer-quick` 5 枚快捷圆钮（GitHub / 个人主页 / 正式站点 / 统计报表 / MOTE 星球）在绿/蓝主题、中/英文及极窄屏（≤320px）下的对齐、弹层与换行。
- 点击「MOTE 星球」进入 `/play/mote/index.html` 验证 WebGL2 渲染、音频交互及左上角原生返回按钮（`#exit`）回跳 `/` 是否顺畅。
- 生产环境（GitHub Pages / HF Space nginx）直访确认 MIME 与缓存头符合预期。
