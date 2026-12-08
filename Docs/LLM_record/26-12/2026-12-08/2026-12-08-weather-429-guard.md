# 天气看板取点链路 429 防护（P0：分流反馈 + 取点节流）

> **版本归并说明**：本日志所属改动与同批其余迭代（内部号 V3.7.24–V3.7.31 共 8 个）一并归并为唯一版本 **V3.7.24**，详见 [CHANGELOG](../../../Guide/CHANGELOG.md)。日志内容按当时实施过程记录，不回溯改写；文中出现的 V3.7.25–V3.7.31 均为归并前的内部迭代号。

- **日期与时间**：2026-12-08 16:57
- **任务等级**：L2
- **版本**：V3.7.30
- **触发**：用户在 V3.7.28（天气取点）交付后提出「这个接口可能 429 啊」

---

## 一、问题描述

V3.7.28 把天气查询从「手输 adcode」改为「点地图任意位置」。改动本身数据链路零改动，但把**用户操作频率**从「手动输入 6 位数字（低频、需要思考）」变成了「随手点地图（高频、零成本）」。用户担心取点接口会被限流。

核查结论：担心成立，且比「可能」更确定 —— 一次取点**固定消耗 3 次后端配额**，而 429 当前是**完全静默**的。

---

## 二、配额消耗链路核查

### 2.1 三个端点全部计费

`backend/api/external_proxy.py` 中三个端点均挂 `Depends(require_api_access_or_guest)`：

| 调用 | 端点 | 配额 |
|---|---|---|
| 逆地理编码 | `/api/proxy/amap/geocode/regeo` | 1 |
| 实况 | `/api/proxy/amap/weather?extensions=base` | 1 |
| 预报 | `/api/proxy/amap/weather?extensions=all` | 1 |

关键点：`require_api_access_or_guest`（`backend/api/auth/dependencies.py:313-341`）在 **handler 执行之前**就调用 `_consume_api_quota_sync` 扣 1。因此：

- **abort 省不了配额** —— 请求一旦到达后端、Depends 已执行，配额已落库。前端 `globalAbortManager.run('weather')` 只能释放浏览器连接槽位。
- **上游失败也照扣** —— 高德返回错误时后端配额已扣，属双重损耗。

### 2.2 默认额度

`backend/api/auth/constants.py:104-105`（L2 `system_config` 可覆盖）：

- 游客：`GUEST_DAILY_API_QUOTA = 100` → 约 **33 次取点**耗尽
- 注册：`REGISTERED_DAILY_API_QUOTA = 1000` → 约 **333 次取点**耗尽
- 管理员：不受限（`_consume_api_quota_sync` 提前返回 `allowed=True`）

打开天气面板本身还要先扣 2（`onMounted` → `loadWeatherByAdcode` 双请求）。

### 2.3 429 的两个独立来源（前端当前无法区分）

```mermaid
flowchart TD
    A[取点 / 天气请求] --> B{后端 require_api_access_or_guest}
    B -->|配额池耗尽| C["429 detailCode=QUOTA_EXCEEDED<br/>不可重试 · 明日恢复"]
    B -->|通过| D[扣 1 配额]
    D --> E{高德上游}
    E -->|infocode 10003/10004/10014/10015/10019/10020/10044| F["429 detail=高德接口调用失败<br/>配额已扣 · 可稍后重试"]
    E -->|成功| G[200]
```

`backend/api/external_proxy.py:265` 的 `_amap_error_status_code` 把上述 7 个 infocode 映射为 HTTP 429，与后端自身配额池的 429 在前端看来**同为 status=429**。

区分依据：`client.ts:157-174` 解析后端 `detail` —— 结构化 detail 走 `detail.code`（配额耗尽时为 `QUOTA_EXCEEDED`），字符串 detail 只填 `detailMsg`（上游限流时 `detailCode` 为空）。

---

## 三、三个真实缺口

### 缺口 ①：429 零 UI 反馈（最严重）

链路三处全部静默：

| 位置 | 行为 |
|---|---|
| `api/backend/client.ts:233-248` | 429 分支 `return Promise.reject(apiError)` **提前返回，绕过下方 `showError`** |
| `api/weather.ts:146-149` | `isQuotaExceeded` 时仅 `console.warn` |
| `useWeatherData.loadWeatherByAdcode` catch | 只判断 `AbortError`，其余**全部静默吞掉** |

用户表现：**点了地图，界面完全不动**。无提示、无空态、无错误标记。

### 缺口 ②：取点失败提示是误导性的

`useWeatherData.resolveAdcodeByLonLat` 的 catch 与 adcode 校验失败**共用同一句** `weather.pickResolveFailed`（"该位置未解析出有效行政区划，请换个位置再试"）。429 时这句话是错的 —— 用户会不断换位置、不断 429，永远找不到原因。

### 缺口 ③：无节流，连续取点放大消耗

- `isResolvingLocation` 只 disable 了面板按钮（`WeatherChartPanel.vue` 查询区），**地图点击侧无门控**。
- `startMapPick` 的 `if (this.isPicking.value) return` 只防「重复进入取点态」，不防「解析中再次取点」。
- 解析期间（逆地理编码在途）用户再点一次，会再发一次 regeo。

### 已有的部分缓解（不需改动，记录备查）

1. **逆地理编码有免配额兜底**：`reverseGeocodeByPriority` 高德失败时降级天地图，而天地图是浏览器直连（`api/geocoding.ts:25-30` 的 `tiandituClient`），**不走后端配额**。所以 regeo 的高德 429 能自愈。
2. **天气接口无等价兜底** —— 只有高德一个来源，429 即彻底失败。
3. **adcode 未变化时跳过请求**：`loadWeatherByAdcode` 的 `lastLoadedAdcode` 判据在非 force 模式下生效，同一 adcode 重复取点不会重发天气双请求（但 regeo 仍会发）。
4. **上游 HTTP 429 会被后端 `_raise_upstream_http_error` 映射**，但高德业务层限流走的是 infocode 路径（HTTP 200 + status≠1），不会命中该分支。

---

## 四、修改内容

### 4.1 范围（用户决策）

用户选择：**只做 P0，纯前端，不加缓存**。

| 项 | 决策 |
|---|---|
| P0-a 429 分流反馈 | ✅ 做 |
| P0-c 取点节流 | ✅ 做 |
| P0-b / P1-a 缓存（前端） | ❌ 不做（用户选「暂不加缓存」） |
| P1-b 后端 TTL 缓存 | ❌ 不做（不碰 `backend/` 与 `deploy/`） |

### 4.2 429 分流判据

在 `useWeatherData` 内新增分类函数，按错误对象字段分流：

| 判据 | 分类 | 提示 | 可重试 |
|---|---|---|---|
| `status === 429` 且 `detailCode === 'QUOTA_EXCEEDED'` | 平台配额耗尽 | `weather.quotaExhausted` | 否 |
| `status === 429` 且 `detailCode !== 'QUOTA_EXCEEDED'` | 上游限流 | `weather.upstreamRateLimited` | 是 |
| `isQuotaExceeded === true`（无 status） | 归入上游限流 | `weather.upstreamRateLimited` | 是 |
| 其它 | 保持现状（静默 / `pickResolveFailed`） | — | — |

### 4.3 接入点

1. `loadWeatherByAdcode` catch：非 AbortError 时按上表分流，`QUOTA_EXCEEDED` 用 `message.warning`（不可重试，不给"再试一次"暗示），上游限流同样 warning 但文案含"稍后再试"。
2. `resolveAdcodeByLonLat` catch：429 走分流提示，**替换**误导性的 `pickResolveFailed`；非 429 保持原提示。
3. 新增 `isQuotaBlocked` 状态：配额耗尽后置 true，用于在查询区给出持续可见的说明（一次性 toast 会被用户忽略），配额未耗尽时为 false。

### 4.4 取点节流

1. `WeatherChartPanel.startMapPick` 入口增加 `isResolvingLocation` / `isQuotaBlocked` 判据，解析中或配额耗尽时直接返回，不再进入取点态。
2. `useWeatherData.resolveAdcodeByLonLat` 入口增加在途门控：已有解析在途时丢弃新请求（**不 abort** —— abort 省不了配额，直接不发才省）。

### 4.5 变更前后取点链路

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as WeatherChartPanel
    participant D as useWeatherData
    participant B as 后端代理

    Note over U,B: 变更前
    U->>P: 点「取点」
    P->>P: isPicking = true
    U->>P: 点地图
    P->>D: setMapPointTrigger
    D->>B: regeo（扣 1）
    B-->>D: 429（静默）
    D->>D: catch → 提示「请换个位置再试」（误导）
    Note over U: 界面无任何 429 反馈

    Note over U,B: 变更后
    U->>P: 点「取点」
    P->>P: isResolvingLocation? isQuotaBlocked? → 直接返回
    P->>P: isPicking = true
    U->>P: 点地图
    P->>D: setMapPointTrigger
    D->>D: 在途门控：已有解析 → 丢弃（不发请求）
    D->>B: regeo（扣 1）
    B-->>D: 429
    D->>D: 分流：QUOTA_EXCEEDED / 上游限流
    D->>U: 明确提示 + 查询区持续说明
```

---

## 五、修改原因

1. 静默失败是最严重的问题：用户无法判断是「点错了」「网断了」还是「额度没了」，只能反复重试，反而加速配额消耗。
2. 误导性提示会引导用户做无效操作（换位置），而真实原因是配额。
3. 节流是纯前端唯一能真正减少配额消耗的手段（abort 无效，不发才有效）。
4. 缓存被用户明确排除（行政区划边界敏感，不愿引入近似），故本次不做。

---

## 六、影响范围

- **改动文件**：`frontend/src/domains/common/weather/composables/useWeatherData.ts`、`frontend/src/domains/common/weather/components/WeatherChartPanel.ts`、`frontend/src/domains/common/weather/components/WeatherChartPanel.vue`、`frontend/src/locales/{zh-CN,en-US}/misc.ts`、`README.md`、`Docs/Guide/CHANGELOG.md`
- **不改动**：`backend/`（全部）、`deploy/`（全部）、`frontend/src/api/**`（429 已在拦截器正确 reject，问题在消费侧）、`frontend/src/domains/ol/**`（取点通道不变）
- **行为变化**：
  - 429 时从「完全静默」变为「明确提示 + 查询区持续说明」
  - 解析在途时再次取点会被丢弃（此前会并发发 regeo）
  - 配额耗尽后「取点」按钮不可用（此前可无限重试）
- **兼容性**：无 API 契约变化；`api/weather.ts` / `client.ts` 零改动。

---

## 七、解决方案

见 §四。核心原则：**问题在消费侧而非传输侧**。`client.ts` 的 429 分支「提前 reject 不弹 toast」是有意设计（避免多引擎降级链路中间失败弹红色报错），因此不应改动拦截器，而应在天气链路这个**具体消费点**做分流提示。

---

## 八、性能指标

未实测。本次无渲染热路径改动；节流门控反而减少并发请求数。

---

## 九、测试方案

### 9.1 已执行

| 检查 | 结果 |
|---|---|
| `npx vue-tsc --noEmit` | ✅ 0 报错 |
| `python Scripts/CheckStructureTree.py` | ✅ 791/791 |
| `python Scripts/CheckConfigRegistry.py` | ✅ 通过 |
| `python Scripts/CheckUiConventions.py` | ⚠️ 未通过（失败项属并行会话） |
| 离线预览四态截图（430px） | ✅ 布局符合预期（见 §十一.2） |

### 9.2 待用户实机验证

1. 正常取点：点「取点」→ 点地图 → 天气正常加载（回归验证，确认节流未误伤）
2. 连续取点：解析中立刻再点「取点」→ 应无法进入取点态（按钮禁用 + 入口兜底）
3. 模拟 429（DevTools 拦截 `/api/proxy/amap/*` 返回 429 + `detail.code=QUOTA_EXCEEDED`）→ 应提示「今日额度已用完」且查询区持续显示说明，取点按钮禁用
4. 模拟上游限流（429 但无 `detailCode`）→ 应提示「稍后再试」，且**不**显示配额耗尽说明
5. 城市名查询路径同样受 429 影响 → 提示一致
6. 刷新页面后 `isQuotaBlocked` 复位（不持久化，避免跨会话误锁）

---

## 十、变更文件清单

| 文件 | 改动 |
|---|---|
| `frontend/src/domains/common/weather/composables/useWeatherData.ts` | 新增 `isQuotaBlocked` 状态、`isQuotaExhaustedError` / `isUpstreamRateLimitedError` / `notifyIfRateLimited` 三个 429 分流函数；`loadWeatherByAdcode` / `resolveAdcodeByLonLat` / `resolveCityAndQuery` 三处 catch 接入分流；`resolveAdcodeByLonLat` 增加在途门控与配额锁 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.ts` | 接入 `isQuotaBlocked`；`startMapPick` 入口增加 `isResolvingLocation` / `isQuotaBlocked` 自守兜底 |
| `frontend/src/domains/common/weather/components/WeatherChartPanel.vue` | 提示条新增 `blocked` 态与配额文案分支；取点 / 城市名按钮增加 `isQuotaBlocked` 禁用判据；新增 `.wx-quota-note` 常驻说明条与其样式 |
| `frontend/src/locales/zh-CN/misc.ts` | 新增 `quotaExhausted` / `quotaBlockedHint` / `upstreamRateLimited` |
| `frontend/src/locales/en-US/misc.ts` | 同上（英文） |
| `README.md` | 三处版本号 → V3.7.30 + 版本演进表新增一行 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.30 条目 |

**未改动（明确排除）**：`backend/**`、`deploy/**`、`frontend/src/api/**`、`frontend/src/domains/ol/**`。

---

## 十一、遗留与风险

### 11.1 门禁结果

| 检查 | 结果 |
|---|---|
| `npx vue-tsc --noEmit` | ✅ 0 报错 |
| `python Scripts/CheckStructureTree.py` | ✅ 791/791（漏登记 0 · 幽灵条目 0） |
| `python Scripts/CheckConfigRegistry.py` | ✅ 通过（catalog 162 key） |
| `python Scripts/CheckUiConventions.py` | ⚠️ 未通过，**失败项与本次无关**（见下） |
| 平台红线自查（Grep 工具） | ✅ 前端命中全为已知假阳性 `maxRayDistance`；`deploy/.env` 生产基线完好；本次未触碰后端 / 部署面 |

**UI 门禁失败项归属**：`z-index` 魔数 90 → 91，定位到 `app/HomeView.vue`（174 / 343 / 383 / 422 / 432 行），属并行会话改动。已核验本次改动文件（`domains/common/weather/` + `locales/{zh-CN,en-US}/misc.ts`）的 `git diff` 中 z-index 与硬编码 hex 新增行数均为 **0**，按「禁止越权扩大范围」未修改，待并行会话自行收紧基线。

> 过程中曾出现硬编码 hex 1046 → 1047：原因是新增注释里写了 `#f8b600` 说明 `--warning` 对比度。已将注释改为不含 `#` 的表述，指标回到基线（1046 = 1046）。**教训：注释里的色值也会被门禁计入。**

### 11.2 视觉核验

用「抽取组件 `<style scoped>` + link 真实令牌 CSS + 手写静态 markup」生成离线预览（沙盒跑不了 Vite），四态（空闲 / 等待点击 / 解析中 / 配额耗尽）截 430px 图核验：

- 提示条宽 358px，四态文字 `scrollWidth <= clientWidth`（无截断）
- 配额态描边 `rgba(248,182,0,0.45)`、弱底 `rgba(248,182,0,0.08)`、文字 `rgb(102,102,102)`
- 常驻说明条与提示条同宽对齐，按钮禁用态明确

### 11.3 遗留

1. **配额消耗本身未降低** —— 用户明确排除缓存与后端 TTL 缓存，故一次取点仍固定扣 3。P0 只解决「用户不知道发生了什么」与「无效重试放大消耗」，不解决额度总量。
2. **天气接口无免配额兜底** —— 逆地理编码有天地图直连兜底（不走后端配额），天气只有高德一个来源，429 即彻底失败。
3. **`isQuotaBlocked` 不持久化** —— 刷新页面后复位，用户可能重新触发一次 429（会再提示一次）。这是有意取舍：持久化会导致次日额度恢复却仍被锁死。
4. **上游限流不做退避重试** —— 只提示「稍后再试」，不自动重试。自动重试会放大配额消耗，与本次目标相悖。
5. **未做移动端真机验证**；429 的两类来源未在真实环境复现（需 DevTools 拦截模拟，见 §九.2）。

