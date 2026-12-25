# 修复 `arraybuffer` / 无类型 `Blob` 响应中 JSON 错误体被截断展示问题

- **日期**: 2026-12-25
- **基准版本**: `V3.7.50`（不递增版本号）
- **状态**: 已完成并通过自动化验证（待真机/手工回归）

## 1. 现象与根因

用户实测触发 `POST /api/geo/raster/reproject`（`responseType: 'arraybuffer'`）返回 HTTP `402 QUOTA_EXCEEDED` 时，警告弹窗显示被截断的原始 JSON 字符串：
`[402] {"code":402,"detail_code":"QUOTA_EXCEEDED","message":"今日 API 调用额度已用完 (100/100)...","detail":{"limit":100,...,"regis，已自动回退前端在线解析...`

排查根因：
1. `frontend/src/api/backend/client.ts` 对 `ArrayBuffer` 直接 `new Blob([rawData])`，未传入响应头 `content-type`（`type` 变为空串）。
2. `frontend/src/api/blobError.ts` 的 `readErrorPayload()` 仅在 `/json/i.test(data.type || '')` 时才执行 `JSON.parse`，无 MIME 类型的 JSON Blob 落入非 JSON 分支并被截取前 200 字符，丢失 `message` 与 `detailCode`。
3. `client.ts` 用 `{ detail: blobMessage, detail_code }` 覆盖了整个 `error.response.data`，丢弃了 402 配额逻辑与额度快照缓存所需的 `detail` 结构化字段（`limit` / `used` / `remaining` / `role` / `can_upgrade` / `registered_limit`）。

## 2. 修复方案

1. `frontend/src/api/blobError.ts`：
   - `ErrorPayload` 新增可选 `json?: Record<string, unknown>`；
   - 新增 `tryParseJsonText` 工具函数；
   - `readErrorPayload` 直接支持 `ArrayBuffer` / `ArrayBuffer.isView`（`TextDecoder('utf-8')` 解码）；对 `Blob` 先读文本，当 `data.type` 含 `json` 或文本以 `{` 开头时尝试 JSON 解析，成功则返回干净 `message`、`detailCode` 与完整 `json`；真正非 JSON 响应仍保留 200 字符截断兜底。
2. `frontend/src/api/backend/client.ts`：
   - 从响应头提取 `content-type`（兼容普通对象与 `AxiosHeaders.get`）构造带类型的 `Blob`；
   - 当 `readErrorPayload` 返回 `json` 时保留结构化字段回填 `error.response.data`，确保下游 `401` / `402` / `403` / `429` 逻辑与额度缓存正常读取。
3. `frontend/src/domains/common/data-import/crs/rasterReproject.ts`：
   - `formatBackendFallbackReason` 去除尾部多余句号/分号（`/[。.;；]+$/`），避免拼接 `"。，"`。
4. `frontend/tests/auth/blobErrorParsing.test.ts`（新增）：覆盖无类型 `Blob`、原始 `ArrayBuffer`、非 JSON HTML `Blob` 以及 `backendAPI` `arraybuffer` 402 拦截器行为。
5. `Docs/Guide/project-structure.md`：登记本日志并更新 `2026-12-25/` 计数（`12 篇` → `13 篇`）。

## 3. 验证记录

### Automated Verified
- **9/9 仓库一致性门禁通过**：
  - `CheckStructureTree.py --quiet`：`1032`（`968` 唯一），零漂移（PASS）
  - `CheckDocumentation.py --quiet`：后端 `193/193`，TODO `46/46`（PASS）
  - `CheckConfigRegistry.py -q`（PASS）
  - `CheckDomainDeps.py frontend/src`：`TOTAL: 0`（PASS）
  - `CheckVueParadigm.py frontend/src`：`89` 个全部通过（PASS）
  - `CheckUiConventions.py`：`z-index=0/0`、`select=0/0`、`svg=12/12`、`hex=172/172`（PASS）
  - `CheckVersionConsistency.py`：`V3.7.50` 一致（PASS）
  - `CheckArchGuardrails.py --quiet`：`FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · TS>700=23/23 · PY>850=2/2`（PASS）
  - `CheckBundleBudget.py`：`entry_js` (`23.77 kB`)、`entry_closure` (`85.20 kB`)、`landing_view` (`13.77 kB`) 均为 `+0.00`；`cesium_container` (`185.95 → 185.96`, `+0.01 kB`) 与 `home_view` (`205.33 → 205.34`, `+0.01 kB`) 经 `--update --allow-increase` 更新后复检 `PASS`。
- **前端校验**：
  - `npm run typecheck`（`vue-tsc --noEmit`）→ `0` 错误
  - `npx eslint src --max-warnings=0` → `0` 错误 `0` 警告
  - `npx vitest run` → `172 passed (172)` 测试文件 / `1152 passed (1152)` 用例（`10.23s`，含新增 `frontend/tests/auth/blobErrorParsing.test.ts` 5 项测试）
  - `npm run build` → `built in 11.48s`，无 `[INEFFECTIVE_DYNAMIC_IMPORT]`

### Needs Real-Device / Manual Verification
- 在线触发访客当日额度用完（HTTP `402 QUOTA_EXCEEDED`）后上传非原生 CRS GeoTIFF：确认警告提示为干净文案（不含 `{"code":402,...` 截断原文及 `"。，"` 连用），同时额度快照缓存与 402 引导正常更新。
