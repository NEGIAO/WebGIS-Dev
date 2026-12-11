# 修复 blob 错误体解析位置：4xx 必须进错误拦截器

- **日期与时间**：2026-12-11 12:28 ~ 12:36
- **任务等级**：L2（Bug 修复：拦截器位置错误 + 版本/日志收尾）
- **版本**：V3.7.35 → V3.7.36

---

## 问题分析

**用户现象**：后端已返回 `{"code":400,"message":"图片内未找到坐标元数据，请同时上传 .georef.json","data":null}`，但页面 toast 仍显示固定文案「请求参数错误 [/api/georef/restore]」。

**根因**：V3.7.34 把修复写在了响应成功拦截器 `backendAPI.interceptors.response.use(onFulfilled, onRejected)` 的 `onFulfilled` 分支里（调用 `parseBlobError()`）。但 axios 对 HTTP 4xx/5xx 直接 reject，**只会进入 `onRejected`**，`onFulfilled` 完全不执行。因此那段解析代码是死代码，`error.response.data` 仍是 Blob，`data?.detail` 恒为 `undefined`，最终落到 `buildHttpErrorMessage(400, '', { endpoint })` 生成「请求参数错误 [/api/georef/restore]」。

**勘误**：V3.7.34 关于「回挂 response/config/isBlobError 即可回显后端文案」的结论不成立；代码保留但不再是修复手段。

---

## 修改内容

`frontend/src/api/backend/client.ts` 的 `onRejected` 改为 `async`：

1. 若 `error.response.data` 是 `Blob` 或 `ArrayBuffer`，先用 `readErrorPayload()` 解析；
2. 把解析结果回填成普通对象 `{ detail: <后端文案>, detail_code?: <业务码> }`，让下方既有的 detail 提取与 401/402/429 分支照常工作；
3. 原始二进制保留在 `error.response.originalData`，便于排查。

实测 `readErrorPayload()` 对用户真实响应体解析结果：
`{"message":"图片内未找到坐标元数据，请同时上传 .georef.json","detailCode":""}`。

---

## 修改原因

axios 的错误分流是硬规则：非 2xx 不进 `onFulfilled`。任何依赖「成功拦截器里解析错误体」的写法都不可靠，必须在 `onRejected` 里处理二进制响应体。

## 影响范围

所有 `responseType: 'blob' | 'arraybuffer'` 且返回 4xx/5xx 的请求：toast 与抛出的 `Error.message` 现在都会带上后端原文，不再退化成状态码映射文案。普通 JSON 错误路径不变。

## 解决方案

**选型对比**：① 删除 `onFulfilled` 里的 `parseBlobError()` 并把解析移入 `onRejected`（采用，最小且符合 axios 语义）；② 让所有 blob 请求改用独立 axios 实例（改动大、重复拦截器）；③ 在每个调用点自行解析（遗漏风险高）。

## 性能指标

无性能影响；仅在错误路径多一次异步 `Blob.text()` 解析。

## 测试方案

**Agent 已执行**：
- 用用户真实 JSON 错误体构造 Blob，调用 `readErrorPayload()` 验证解析结果正确。
- `vue-tsc --noEmit` 0 错误；`eslint src/api/backend/client.ts` 0 问题。

**待用户实机验证**：硬刷新后故意上传「无内嵌元数据且不带 sidecar」的图片，确认 toast 显示「400，图片内未找到坐标元数据，请同时上传 .georef.json」。

## 变更文件清单

**修改（前端 1）**：`frontend/src/api/backend/client.ts`

**修改（文档 3）**：`README.md`、`Docs/Guide/CHANGELOG.md`、本篇日志

## 遗留与风险

- 旧 bundle 缓存需硬刷新，否则仍复现旧文案。

---

## 交接块

- **本次版本**：V3.7.36（2026-12-11）
- **任务等级**：L2（Bug 修复）
- **一句话结论**：把 blob 错误体解析从永远不执行的成功拦截器移到错误拦截器，后端 `message` 终于能显示。
- **改动文件**：见「变更文件清单」
- **日志路径**：`Docs/LLM_record/26-12/2026-12-11/2026-12-11-fix-blob-error-interceptor.md`
- **待用户操作**：硬刷新后重测缺少元数据的上传；确认后自行 git add/commit（Agent 未执行 Git 写操作）
- **遗留与风险**：旧 bundle 需刷新；V3.7.34 的相关日志结论已由本篇勘误

```
V3.7.36

summary:
修复 blob 错误体解析位置（L2）

1、- onRejected 中解析 Blob/ArrayBuffer 错误体并回填 detail/detail_code，后端 message 不再被状态码文案覆盖
2、- 实测用户真实响应体解析出「图片内未找到坐标元数据，请同时上传 .georef.json」
3、- V3.7.36 版本、CHANGELOG 与日志同步；类型与 lint 通过
```
