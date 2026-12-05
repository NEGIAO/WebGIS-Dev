# 2026-12-05 修复 Americana 矢量底图字体解析 SyntaxError

- 日期与时间：2026-12-05 10:25
- 任务等级：L2
- 目标版本：V3.7.24（前序 V3.7.23–V3.7.25 已按用户指令归并为 V3.7.23，本次为归并后首个新任务）

## 问题分析

### 核心症状

浏览器控制台：

```
Uncaught (in promise) SyntaxError: Could not resolve 'Americana-Italic 400 16px "Americana-Italic"' as a font.
Uncaught (in promise) SyntaxError: Could not resolve 'Americana-Bold-Italic 400 16px "Americana-Bold-Italic"' as a font.
```

加载 OSM Americana 矢量底图时触发，属未捕获的 Promise rejection。

### 根本原因（完整链路）

1. **上游样式**：`category-vector.ts:569` 登记的 `vector_americana` 使用 `https://americanamap.org/style.json`，该样式的 `text-font` 为连字符式字体族名：`Americana-Italic`、`Americana-Bold-Italic`、`Americana-Bold`、`Americana-Regular`。
2. **第三方库缺陷**：`ol-mapbox-style@13.9.0` 的 `getFonts()`（`text.js:172`）用 `mapbox-to-css-font` 的 `mb2css(font, 16)` 解析字体栈。该库 `index.js:78-83` 的 `italicRE = /(italic|oblique)$/i` 分支：
   - `Americana-Italic` 是单个 token（无空格），`maybeWeight = "americana-italic"` 命中 `italicRE`
   - 剥离后缀后 `maybeWeight = "americana-"`，执行 `style = parts[last].replace(maybeWeight, '')`
   - **大小写不匹配**（`parts[last] = "Americana-Italic"`，`maybeWeight` 已小写）→ `replace` 无效 → `style = "Americana-Italic"`
   - 最终 `cssFont = "Americana-Italic 400 16px \"Americana-Italic\""`
3. **浏览器拒绝**：`text.js:197-199` 的 `document.fonts.load(\`${style} ${weight} 16px "${family}"\`)` 收到非法 CSS font shorthand（font-style 位置是字体名），抛 `SyntaxError`。IIFE 内 `await` 无 catch → unhandled rejection。
4. **项目现状**：`basemapLayerFactory.ts:247` 与 `vectorTileStyleAdapter.ts:437` 已用 `webfonts: 'data:text/css,'` 禁用 CDN 字体注入，但该选项只控制注入的 CSS URL，**不影响 `document.fonts.load()` 调用**。

### 受影响模块

| 模块 | 文件 | 影响 |
|---|---|---|
| OL 底图 · 样式图层组 | `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts` | Americana 通过 `applyStyle` 加载时触发 |
| OL 底图 · 矢量样式适配器 | `frontend/src/domains/ol/basemap/composables/vectorTileStyleAdapter.ts` | 其它 Mapbox 样式含连字符字体名时同样触发 |
| 控制台 | — | unhandled rejection 噪音，可能被错误监控捕获 |

### 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| A. 升级 ol-mapbox-style | 等上游修复 | 根本解决 | 无可用版本；升级引入回归风险；违反依赖稳定性 | 否决 |
| B. patch-package 修改 node_modules | 改 `mapbox-to-css-font` | 根本解决 | 依赖重装即失效；需新增构建钩子 | 否决 |
| C. 全局拦截 `document.fonts.load` | try/catch 包裹 | 一行生效 | 污染全局 API；掩盖其它真实字体错误 | 否决 |
| D. 送入 applyStyle 前规范化 `text-font` | 把连字符字体族名转为含空格形式 | 项目侧可控；不改依赖；不改全局 | 需遍历样式 JSON 的表达式 | **采纳** |

### 选定方案：样式 JSON 字体名规范化

在样式 JSON 送入 `applyStyle` 之前，递归改写 `text-font` 中的连字符字体族名：

- **判据**：仅处理形如 `<Family>-<Style>` 且 Style ∈ {`Italic`, `Bold-Italic`, `Bold`, `Regular`, `Medium`, `Light`} 的 token；转为 `<Family> <Style>`（空格分隔），使 `mapbox-to-css-font` 正确识别为「族名 + 样式/字重」两个 token。
- **表达式兼容**：`text-font` 可能是数组、字符串或 Mapbox 表达式（如 `["match", ["get","class"], ...]`），需递归遍历数组元素，只替换匹配的字符串 token。
- **副作用**：字体名变化后 `document.fonts.load()` 会尝试加载 `@fontsource` 中对应字体（如 `americana-italic`），但项目已禁用 CDN 注入（`webfonts: 'data:text/css,'`），字体不会真正加载，`document.fonts.load()` 返回空数组（不抛错），文字仍用系统 fallback 渲染——与当前实际观感一致。

## 模块关系图

```mermaid
flowchart LR
    STYLE["americanamap.org/style.json\ntext-font: Americana-Italic"] --> NORM["规范化工具\n连字符 → 空格分隔"]
    NORM -->|Americana Italic| OMS["ol-mapbox-style.applyStyle"]
    OMS --> MB2CSS["mapbox-to-css-font\n正确拆分为 style + family"]
    MB2CSS --> LOAD["document.fonts.load\nitalic 400 16px Americana"]
    LOAD --> OK["合法 shorthand\n无 SyntaxError"]
```

## 修改内容

1. `vectorTileStyleAdapter.ts`：新增 `FONT_STYLE_SUFFIXES` / `normalizeFontNameToken()` / `normalizeStyleFontNames()`；`applyStyle` 调用改为传入 `normalizeStyleFontNames(styleJson)`。
2. `basemapLayerFactory.ts`：导入 `normalizeStyleFontNames`，在 `splitHillshadeStyle` 前规范化样式 JSON。

## 修改原因

消除加载 Americana 矢量底图时的未捕获 Promise rejection，避免被错误监控误报，同时不改变实际字体渲染（项目本就禁用 CDN 字体注入，文字用系统 fallback）。

## 影响范围

所有经 `applyStyle` 加载的 Mapbox/MapLibre 样式。仅改写 `layout['text-font']`，且仅在命中后缀白名单时；其它样式字段与其它 provider 不受影响。

## 解决方案

采纳方案 D（样式 JSON 字体名规范化），详见上文候选方案对比与模块关系图。

## 性能指标

未实测（样式解析期一次性遍历，图层数量级 ~500，开销可忽略）。

## 测试方案

**Agent 已执行**：
- 真实 `mapbox-to-css-font` 库验证：`Americana-Italic` / `Americana-Bold-Italic` / `Americana-Bold` / `Americana-Regular` / `Noto Sans Regular` 规范化前后 CSS shorthand 合法性——规范化前 2 项非法，规范化后 0 项非法
- `npm run typecheck`（vue-tsc --noEmit）— 0 错误
- `npx eslint`（2 个改动文件）— 0 error
- `npm run build`（vite build）— 通过
- `python Scripts/CheckStructureTree.py` — 781/781
- `python Scripts/CheckConfigRegistry.py` — B1–B4 / F1–F3 全绿

**待用户实机验证**：
1. 加载 Americana 矢量底图，控制台不再出现 `Could not resolve ... as a font`
2. 地图文字标注仍正常显示（字体 fallback 行为不变）
3. 其它 Mapbox 样式底图无回归

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/ol/basemap/composables/vectorTileStyleAdapter.ts` | 新增字体名规范化工具并在 applyStyle 接入 |
| `frontend/src/domains/ol/basemap/composables/basemapLayerFactory.ts` | 样式组加载前规范化字体名 |
| `README.md` | 版本号 V3.7.23 → V3.7.24（三处） |
| `Docs/Guide/CHANGELOG.md` | 顶部追加 V3.7.24 条目 |
| `Docs/LLM_record/26-12/2026-12-05/2026-12-05-fix-americana-font-syntaxerror.md` | 本文 |

## 遗留与风险

- 规范化只针对已知样式后缀白名单（`Bold-Italic` / `Italic` / `Bold` / `Regular` / `Medium` / `Light`），非常规连字符族名保持原样（避免误伤）。
- 若上游样式改用 `_` 蛇形命名，`mapbox-to-css-font` 的 `toWords()` 已能处理，本工具不介入。
- 本修复是第三方库缺陷的项目侧规避；若 ol-mapbox-style 上游修复该问题，可评估移除本工具。
