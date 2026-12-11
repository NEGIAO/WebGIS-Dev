# 坐标往返导出/重建补进度反馈

- **日期与时间**：2026-12-11 12:31 ~ 12:40
- **任务等级**：L2（交互反馈 + 文案 + 版本/日志收尾）
- **版本**：V3.7.36 → V3.7.37

---

## 问题分析

**用户反馈**：导出 PNG 与重建 GeoTIFF 时，后端在处理或上传，前端没有任何进度提示，用户完全无感。

**现状**：
- 导出按钮始终显示静态下载图标，仅 `exporting` 标志禁用按钮，没有文字或遮罩；
- 重建按钮有旋转图标，但没有说明当前在做什么；
- 后端 `export_png()` 虽有 `progress_callback` 参数，路由未暴露流式进度，当前是单个长请求，拿不到百分比。

**结论**：在现有单请求契约下，先补「明确的处理中状态 + 全局遮罩 + 预计瓦片量」，避免用户误以为卡死；真实百分比需要另开 SSE/任务队列改造。

---

## 修改内容

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts` | 新增 `progressText`；导出/重建分别设置进度文案，用 `withImportMask()` 包住后端请求；结束时清空；`canExport`/`canRestore` 互锁避免遮罩嵌套 |
| `frontend/src/domains/common/data-import/components/GeorefStudio.vue` | 导出按钮加旋转图标；两个按钮下方各加内联进度行；新增 `.field-hint.progress` 样式（仅用既有 CSS 变量） |
| `frontend/src/locales/{zh-CN,en-US}/misc.ts` | 新增 `georef.exporting`（带 `{tiles}`）与 `georef.restoreProcessing` 文案 |

进度文案示例：
- 导出：`正在请求约 88 片瓦片、裁剪并生成 PNG，请稍候…`
- 重建：`正在上传图片并回注坐标、生成 GeoTIFF，请稍候…`

---

## 修改原因

长请求必须有可见反馈，否则用户会重复点击或认为页面卡死；显示瓦片量能建立合理等待预期。复用 `withImportMask()` 而非自造遮罩，保证与数据导入管线一致的握手（双 rAF 等遮罩上屏）与 `hideLoading` 收尾。

## 影响范围

仅坐标往返面板的导出/重建交互；请求契约、后端算法、配额策略不变。两个按钮在处理期间互锁，避免两个遮罩互相 `hideLoading`。

## 解决方案

**选型对比**：① 后端改为 SSE/任务队列推送真实百分比（改动大，需新增路由与前端订阅，另开任务）；② 全局遮罩 + 面板内联文案 + 预计瓦片量（采用，最小改动且立刻消除无感）。

## 性能指标

无性能影响；遮罩握手额外 2 个 rAF，约 32ms。

## 测试方案

**Agent 已执行**：`vue-tsc --noEmit` 0 错误；`eslint`（GeorefStudio.ts/.vue 与两个 locale 文件）0 问题。

**待用户实机验证**：
- 选超清档导出，确认按钮旋转、面板与全局遮罩同时显示「正在请求约 N 片瓦片…」；
- 上传图片重建，确认显示「正在上传图片并回注坐标…」，完成后自动加载与下载照常。

## 变更文件清单

**修改（前端 4）**：`GeorefStudio.ts`、`GeorefStudio.vue`、`locales/zh-CN/misc.ts`、`locales/en-US/misc.ts`

**修改（文档 3）**：`README.md`、`Docs/Guide/CHANGELOG.md`、本篇日志

## 遗留与风险

- 当前没有真实百分比，只有阶段文案与预计瓦片量；如需百分比需另开 SSE/任务队列任务。
- 旧 bundle 需硬刷新。

---

## 交接块

- **本次版本**：V3.7.37（2026-12-11）
- **任务等级**：L2
- **一句话结论**：导出 PNG 与重建 GeoTIFF 增加全局遮罩、旋转图标与内联进度文案，长请求不再无感。
- **改动文件**：见「变更文件清单」
- **日志路径**：`Docs/LLM_record/26-12/2026-12-11/2026-12-11-georef-progress-feedback.md`
- **待用户操作**：硬刷新后实机验证进度提示；确认后自行 git add/commit（Agent 未执行 Git 写操作）
- **遗留与风险**：无真实百分比；旧 bundle 需刷新
- **下一步建议**：若用户要百分比，改造 `/api/georef/export` 为任务 + SSE 推送

```
V3.7.37

summary:
坐标往返导出/重建补进度反馈（L2）

1、- 导出与重建请求用 withImportMask 包住，显示全局遮罩与内联进度文案，导出按钮补旋转图标
2、- 新增双语 exporting/restoreProcessing 文案，导出展示预计瓦片量；两按钮互锁避免遮罩嵌套
3、- V3.7.37 版本/CHANGELOG/日志同步；类型与 lint 通过
```
