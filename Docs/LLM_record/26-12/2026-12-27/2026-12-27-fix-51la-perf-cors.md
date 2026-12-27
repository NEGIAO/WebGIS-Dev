# 修复 51.la 应用监控 SDK（`js-sdk-perf.min.js`）CORS 加载报错

> **日期与时间**：2026-12-27（15:29+08:00）
> **状态**：已完成（自动化验证通过，待浏览器刷新确认）
> **关联范围**：`frontend/public/min-enhanced.js`、`frontend/tests/config/analyticsHashMode.test.ts`

---

## 1. 问题与根因分析

控制台报错：
```
:5173/?v=3.7.59#/:1 Access to script at 'https://sdk.51.la/perf/js-sdk-perf.min.js' from origin 'http://localhost:5173' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.
```

排查结果：
1. `frontend/public/min-enhanced.js` 中 `loadLingQuePerfMonitor()`（L64）为动态 `<script>` 设置了 `s.crossOrigin = 'anonymous';`，但未搭配 SRI（`integrity`）。
2. 同文件上方的 `load51LaStats()`（`//sdk.51.la/js-sdk-pro.min.js`）未设置 `crossOrigin`，按普通脚本加载不受 CORS 响应头缺失影响。
3. 实测 `sdk.51.la` 不同 CDN 边缘节点缓存版本不一致（如 `CACHE17` `Last-Modified: 15 May 2023` 与 `CACHE27` `Last-Modified: 10 Jun 2023` 不同 ETag），且一旦命中未返回 `Access-Control-Allow-Origin` 的节点、重定向或无 CORS 缓存响应，`crossOrigin = 'anonymous'` 会导致浏览器直接拦截脚本加载并报 CORS 错误。

---

## 2. 选定方案与验收标准

1. **移除非必需的 `s.crossOrigin = 'anonymous';`**（`frontend/public/min-enhanced.js`）：
   - 与同文件 `load51LaStats()` 加载方式保持一致，按常规异步 `<script async>` 加载，不再强制触发 CORS 校验。
   - 同步更新 L50 注释（`async + crossorigin` → `async`）。
   - 保持 `hashMode: true`、`sendSuspicious: true`、`sendSpaPv: true` 与幂等守卫完全不变。
2. **补充回归测试断言**（`frontend/tests/config/analyticsHashMode.test.ts`）：
   - 断言 `min-enhanced.js` 的 `LINGQUE_PERF_SDK` 加载段不再设置 `crossOrigin`，避免后续回退。
3. **验收标准**：
   - `analyticsHashMode.test.ts` 与 `CheckStructureTree.py` / `CheckVersionConsistency.py` / `CheckUiConventions.py` 等相关门禁通过。
   - 浏览器强刷 `http://localhost:5173/?v=3.7.59#/` 不再出现 `js-sdk-perf.min.js` CORS 拦截报错，且 `[统计] 51.la 应用监控已初始化` 正常输出（若未受广告拦截/网络影响）。

---

## 3. 改动文件清单

- `frontend/public/min-enhanced.js`：移除 `loadLingQuePerfMonitor()` 中的 `s.crossOrigin = 'anonymous';`，并同步更新顶部注释（与上方 `load51LaStats()` 一致，避免部分 CDN 边缘节点/缓存缺失 `Access-Control-Allow-Origin` 头时整脚本被 CORS 拦截）。
- `frontend/tests/config/analyticsHashMode.test.ts`：新增回归测试，断言 `min-enhanced.js` 加载 `js-sdk-perf.min.js` 时不再设置 `crossOrigin`。

---

## 4. 实测验证结果

### Automated Verified（最后一次代码编辑后实跑）

- `npx vitest run tests/config/analyticsHashMode.test.ts`：1 文件 / 2 用例通过（EXIT 0）。
- `npx eslint tests/config/analyticsHashMode.test.ts --max-warnings=0`：PASS（EXIT 0）。
- `node --check frontend/public/min-enhanced.js`：语法检查通过。
- `CheckStructureTree.py --quiet`：PASS（1071/1071，漏登记 0）；`CheckUiConventions.py`：PASS。

### Needs Real-Device / Manual Verification

- 浏览器强刷 `http://localhost:5173/?v=3.7.59#/`（注意清空该 JS 资源的本地缓存，如 DevTools 勾选 Disable cache 后刷新），确认控制台不再出现 `js-sdk-perf.min.js` 的 CORS 拦截报错，且 `[统计] 51.la 应用监控已初始化` 正常输出。
