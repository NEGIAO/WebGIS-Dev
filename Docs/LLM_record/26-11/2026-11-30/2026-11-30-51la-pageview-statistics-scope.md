# 51.la 统计口径修正：关闭 hashMode 避免地图状态 URL 写入被计为 PV

- **日期与时间**：2026-11-30 09:45
- **任务等级**：L2（Bug 修复：统计口径错误，涉及埋点配置 + 文档 + 版本号）
- **任务来源**：用户指出账号中心「第三方口径 · 51.la」显示「今日访客 1 / 今日访问量 72 / 总访问量 102,107」明显虚高，原因是为提高地图状态实时性而提高了 URL 写回频率，要求调整统计口径。
- **版本**：V3.7.20（V3.7.19 为 2026-11-29 暂存批次，按 §5 顺延修订号）

---

## 一、问题分析

### 1.1 核心症状

| # | 症状 | 观察点 |
|---|---|---|
| S1 | 今日访问量 72 / 今日访客 1，PV 与 UV 比值达 72:1，显著偏离正常浏览行为 | 账号中心「第三方口径 · 51.la」行，与页脚「网站数据概况」同源 |
| S2 | 总访问量累计 102,107，其中包含大量由本地地图操作产生的自访问 | 同上；README 顶部站点访问徽章同口径 |
| S3 | 用户并没有进行 72 次页面加载，只是一次会话内持续移动地图 | 用户陈述：提高了 URL 刷新频率以追踪最新地图状态 |

### 1.2 根本原因

**不是 51.la 服务端算错，而是埋点配置把「URL 状态写入」定义成了「页面访问」。**

`frontend/public/min-enhanced.js` 中 `LA.init()` 传入 `hashMode: true`。下载并核对 51.la 官方 SDK `js-sdk-pro.min.js v1.58.5` 源码，其 `hashMode` 分支执行 `minwKy()`（即 `hV()`）：

```js
function hV(hW) {
  var hX = window.history.pushState, hY = window.history.replaceState, hZ = '';
  window.history.pushState = function () { ...; setTimeout(function () { hW(); }, 0); };
  window.history.replaceState = function () { ...; setTimeout(function () { hW(); }, 0); };
  window.addEventListener('popstate', hW);
  window.addEventListener('hashchange', hW);
}
```

回调 `hW` 比较 `jv !== location.href`，一旦 URL 变化就调用 `fP.report()` 上报一条 PV。即：**SDK 劫持了 `history.replaceState`，每次调用都按一次页面访问上报**，并非只在 hash 路由跳转时上报。

本项目 `querySyncScheduler.ts` 以默认 `minIntervalMs = 150`（约 6.7 次/秒）节流写回地图视图 URL，底层调用 `window.history.replaceState`（见 `domains/common/compass/services/urlState.ts:69` 及 OL/Cesium 的 URL 同步链路）。2026-11-29 又完成了「URL 实时同步」改造并提高了写回频率。两者叠加后，单次会话中每次地图移动都会产生一条 51.la PV —— 这正是 72:1 的直接来源。

**因果链**：地图移动 → URL 状态节流写回（replaceState，最高 ~6.7 次/秒）→ SDK 劫持回调检测到 href 变化 → 上报 PV → 51.la 今日访问量虚高。

### 1.3 受影响模块

| 模块 | 影响 |
|---|---|
| `frontend/public/min-enhanced.js` | 埋点配置错误，`hashMode: true` 是误计源头；本次修正 |
| `frontend/src/domains/common/url-state/querySyncScheduler.ts` | URL 写回调度器本身行为正确；补防回退注释，避免后续会话重新开启 `hashMode` |
| `frontend/src/domains/common/app/visitorStats.ts` | 纯取数/格式化，无需改动 —— 口径错误在埋点侧，不在展示侧 |
| `OverviewTab.vue` / `LandingView.vue` | 展示层无需改动；修正后数字自然回落 |
| 文档 | README 站点访问表、CHANGELOG、本日志；TODO 登记顺带发现 |

**未受影响**：后端（零改动）、部署配置、配置 key（`.env.example` / `catalog.py` 无需登记）、TOC / `loadedDataSources`（不涉及场景数据加载）。

### 1.4 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A 关闭 hashMode** | `LA.init({ hashMode: false })`，SDK 不再劫持 history，只在整页加载时上报 PV | 一行配置、无运行时开销、口径清晰（PV = 页面加载）；地图状态 URL 写回与统计彻底解耦 | SPA 内部路由切换不再单独计 PV | **选定** |
| B 降低 URL 写回频率 | 把 `minIntervalMs` 从 150ms 调大到秒级 | 不改埋点 | 直接削弱用户要求的「实时追踪地图状态」，且只是把虚高变小，口径仍然错误 | 否决 |
| C 保留 SDK 补丁但恢复原始 replaceState | 在 `LA.init()` 后把被劫持的 `replaceState` 还原，保留 pushState / hashchange 监听 | 可继续统计路由切换 | 二次 monkey-patch 第三方 SDK，脆弱且不可维护；`referrer` 定义等副作用残留 | 否决 |
| D 改 Worker 侧数字 | 在 CF Worker 对 51.la 返回的 PV 做减法 | 不动前端 | Worker 只拿到聚合值，无法识别哪些 PV 是状态写回；且污染历史数据 | 否决 |

### 1.5 选定方案与口径定义

采用 A。修正后的统计口径明确为：

- **PV（访问量）= 整页加载次数**（含刷新、含新会话）；SPA 内部 hash 路由切换与地图状态 URL 写回**均不计 PV**。
- **UV（访客数）仍由 51.la 按设备/会话去重**，不受本次改动影响。
- 历史累计值（102,107 等）不会被追溯扣除 —— 51.la 侧无法区分历史 PV 来源，只能从修正生效时起回落。

该口径对本站是合理的：主要使用场景是「打开一次页面后长时间操作地图」，把每次地图移动计为新访问没有业务意义。

---

## 二、模块关系（变更前后）

```mermaid
flowchart LR
    subgraph FE["前端"]
        MAP["地图交互<br/>moveend / camera.changed"]
        SCHED["querySyncScheduler<br/>150ms 节流"]
        URL["urlState.commitCompassUrl<br/>history.replaceState"]
        SDK["51.la js-sdk-pro<br/>hashMode=true 时劫持 replaceState"]
        CFG["min-enhanced.js<br/>LA.init 配置"]
    end
    subgraph EXT["第三方"]
        LA["collect-v6.51.la<br/>PV 上报"]
        W["api.negiao.cn/api/51la<br/>Worker 聚合"]
    end
    subgraph UI["展示面"]
        VS["visitorStats.ts（不变）"]
        OT["OverviewTab / LandingView（不变）"]
    end

    MAP --> SCHED --> URL -->|"变更前：每次写回触发"| SDK --> LA
    CFG -. "hashMode: true → false" .-> SDK
    URL -->|"变更后：不再触发 PV"| LA
    LA --> W --> VS --> OT
```

---

## 三、修改内容

| # | 文件 | 改动 |
|---|---|---|
| 1 | `frontend/public/min-enhanced.js` | `LA.init()` 的 `hashMode` 由 `true` 改为 `false`；补充注释说明「地图状态 URL 以 replaceState 高频写回，hashMode 会劫持它并把每次写回计为 PV」 |
| 2 | `frontend/src/domains/common/url-state/querySyncScheduler.ts` | 文件头注释追加防回退说明：URL 实时写回依赖 `replaceState`，统计侧必须保持 `hashMode: false` |

仅此两处逻辑改动；展示层、后端、Worker 均不动。

---

## 四、修改原因

- **事实依据**：51.la 官方 SDK v1.58.5 源码中 `hashMode` 分支显式劫持 `pushState` / `replaceState` 并 `setTimeout(..., 0)` 调用上报回调，回调只比较 `location.href` 是否变化，不区分路由跳转与状态写回。
- **业务依据**：用户明确要求高频率 URL 写回以追踪地图状态；统计不能反过来惩罚这一功能。
- **口径依据**：PV 应代表「页面访问」，而非「URL 变更次数」。两者在本项目已被高频状态同步彻底解耦。

## 五、影响范围

- **统计面**：51.la 今日/本月/总 PV 自修正生效起停止因地图操作虚增；UV 不变。
- **功能面**：地图状态 URL 实时同步、分享链接、跨引擎同步全部保持原样，零行为变化。
- **展示面**：页脚与账号总览数字会自动回落（受 Worker 300s 缓存影响，最多滞后 5 分钟看到变化）。
- **SPA 路由**：首页/地图等路由切换不再单独产生 PV，整页加载仍计入 —— 见「遗留与风险」。
- **历史数据**：不追溯修正，历史累计值保留。

## 六、解决方案

1. 先落本文档，再动代码（Force_command §3）。
2. 关闭 `hashMode`，保留 `autoTrack`（事件埋点）与 `screenRecord`（会话录制）—— 这两项与 PV 口径无关，不扩大改动面。
3. 在调度器注释中固化「不得重新开启 hashMode」的约束，避免后续会话把口径改回去。
4. 性能监控 SDK（`LingQue.Monitor`）的 `sendSpaPv: true` 经核对同样劫持 `replaceState`，属另一个产品、另一个 ID，且会影响性能数据分段，本次**不越权修改**，登记 TODO 并在交接块提示（§2.5）。
5. 版本号 +1 修订号，README 三处与 CHANGELOG 同步，跑门禁。

## 七、性能指标

不适用（本次为埋点配置修正，无渲染/网络性能目标）。URL 写回频率保持 150ms 节流不变，未引入额外计算或请求。

## 八、测试方案

### 8.1 Agent 已执行

| 项 | 命令 / 方法 | 结果 |
|---|---|---|
| 根因取证 | 下载 `https://sdk.51.la/js-sdk-pro.min.js` 并检索 `hashMode` / `hV` / `autoTrack` | 确认 `hashMode` 分支劫持 `history.replaceState` 并上报 PV；`autoTrack` 仅加载 `js-sdk-event.min.js`（事件埋点），与 PV 无关 |
| 旁证取证 | 下载 `https://sdk.51.la/perf/js-sdk-perf.min.js` 检索 `sendSpaPv` | 确认性能监控同样劫持 `replaceState` 并 `record({dt: PV})`，已登记 TODO |
| 类型检查 | `cd frontend && npx vue-tsc --noEmit` | exit 0，0 报错（本次未新增 `.ts` 逻辑，仅注释） |
| 结构树门禁 | `python Scripts/CheckStructureTree.py` | 文档条目 772 · 磁盘文件 772 · 漏登记 0 · 幽灵条目 0 |
| 配置登记门禁 | `python Scripts/CheckConfigRegistry.py` | B1~B4 + F1~F3 全绿；catalog 161 key · 前端使用 VITE_ 12 个 |
| 平台红线自查 | `grep -rniE` 复核 §11.2 模式串（排除 `.venv` / `node_modules` / `dist`） | 剩余命中均为 `maxRayDist` / `maxRayDistance` 中 `xray` 子串误报（已知假阳性），无真实禁项；红线 9 生产基线未被破坏 |

**未执行**：实机浏览器观察 51.la `collect` 请求（需用户本地环境，见下）。

### 8.2 待用户实机验证

1. 构建/重启 dev 后打开站点，F12 → Network 过滤 `collect-v6.51.la`：
   - 页面首次加载应出现 **1 条** collect 请求；
   - 持续拖动/缩放地图 30 秒（URL 参数持续变化），**不应再新增** collect 请求。
2. 账号中心「第三方口径 · 51.la」观察 5~10 分钟：今日访问量应停止随地图操作增长（Worker 缓存 300s，有滞后）。
3. 确认地图状态 URL 仍实时更新、分享链接仍可还原视图 —— 本次改动不应影响该功能。
4. 切换一次导航路由（如首页 ↔ 地图）后刷新：整页加载仍应计 1 次 PV，路由切换本身不再单独计。

## 九、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/public/min-enhanced.js` | `hashMode: true` → `false`，补口径注释 |
| `frontend/src/domains/common/url-state/querySyncScheduler.ts` | 文件头补防回退注释 |
| `README.md` | 版本号三处 V3.7.20 + 版本演进表首行 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.20 条目 |
| `Docs/TODO/bugfix-optimization-plan.md` | 登记性能监控 `sendSpaPv` 顺带发现 |
| 本日志 | 问题分析、方案、测试与交接 |

## 十、遗留与风险

1. **历史累计值不回溯**：51.la 侧无法区分历史 PV 来源，`总访问量 102,107` 中包含的虚高部分只能随新数据占比上升而稀释。若需要「干净」的总量，只能在 51.la 后台新建统计 ID（会丢失全部历史，需用户决策）。
2. **SPA 路由切换不再单独计 PV**：这是关闭 `hashMode` 的确定代价。本站主要场景是单页长时间操作地图，该口径更贴合业务；若未来需要按路由统计，应改用 51.la 事件埋点而非重新开启 `hashMode`。
3. **性能监控 `sendSpaPv: true` 仍会随 `replaceState` 上报**：已登记 TODO，未在本批修改（§2.5 禁止越权扩大范围）。
4. **`screenRecord: true` 仍开启**：高频 URL 变化可能增加会话录制的数据量，但不影响 PV 口径；本次未动，若后续发现配额异常再单独处理。
5. **Worker 缓存 300s**：修正后前端数字不会立刻变化，验证时需留出至少一个缓存周期。

## 十一、收尾核对（DoD）

- [x] 代码改动完成，遵守分层边界与单一职责
- [x] 新增 `.ts` 未引入 `tsc --noEmit` 报错（`vue-tsc --noEmit` exit 0；本次无新增 `.ts` 逻辑）
- [x] 新建逻辑文件默认 `.ts`（本次未新建逻辑文件）
- [x] 维护日志已按 §6 创建并写全章节
- [x] 根 README 三处版本号已更新为 V3.7.20（简介行 / 版本表首行 / 页脚）
- [x] CHANGELOG 已追加 V3.7.20 条目
- [x] 新增日志文件已纳入结构树统计（772/772 全绿）
- [x] 无配置 key，配置登记门禁全绿
- [x] 无 UI/icon 改动，移动端基线不适用
- [x] 不涉及场景数据加载，TOC 不适用
- [x] 门禁脚本已运行且通过（结构树 772/772、配置登记全绿）
- [x] 未执行任何 Git 写操作
- [x] 平台红线自查已执行，排除已知误报后无命中
- [x] 交接块已输出

---

## 十二、交接块

- **本次版本**：V3.7.20（2026-11-30）
- **任务等级**：L2
- **一句话结论**：关闭 51.la `hashMode`，停止把地图状态 URL 写回误记为 PV；PV 口径收敛为整页加载，地图 URL 实时同步与 UV 不变。
- **改动文件**：`frontend/public/min-enhanced.js`、`frontend/src/domains/common/url-state/querySyncScheduler.ts`、`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/TODO/bugfix-optimization-plan.md`、本日志
- **日志路径**：`Docs/LLM_record/26-11/2026-11-30/2026-11-30-51la-pageview-statistics-scope.md`
- **门禁结果**：CheckStructureTree ✅ 772/772 / CheckConfigRegistry ✅ B1~B4+F1~F3 / `vue-tsc --noEmit` ✅ / 平台红线 ✅
- **待用户操作**：构建或重启 dev 后 F12 → Network 过滤 `collect-v6.51.la`；首次加载 1 条，持续拖动地图 30 秒不应再新增；账号中心数字在 Worker 缓存周期（≤5 分钟）后应停止随地图操作增长。此前 2026-11-29 的 V3.7.19 暂存批次仍待用户自行决定 commit/push。
- **遗留与风险**：历史累计值不回溯；SPA 内部路由切换不再单独计 PV；性能监控 `sendSpaPv: true` 同类问题已登记 TODO T4，本批未改。
- **下一步建议**：若灵雀后台也出现路由 PV 虚高，从 `frontend/public/min-enhanced.js` 的 `LingQue.Monitor().init({ sendSpaPv: true })` 入手单独评估；若需干净的历史总量，需在 51.la 后台新建统计 ID（会丢失历史，需用户决策）。

```
V3.7.20

summary:
修正 51.la 访问量口径，停止地图状态 URL 写回被计为页面访问。

1、- 埋点配置：LA.init 关闭 hashMode，SDK 不再劫持 history.replaceState，PV 口径收敛为整页加载。
2、- 防回退约束：querySyncScheduler 文件头注明 URL 实时写回与 hashMode 的冲突，避免后续改回。
3、- 文档同步：README 三处版本号、CHANGELOG V3.7.20、日志与 TODO T4；结构树/配置/类型/红线检查全绿。
```
