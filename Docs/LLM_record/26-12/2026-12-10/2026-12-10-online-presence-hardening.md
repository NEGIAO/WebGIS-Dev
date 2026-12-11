# 2026-12-10 在线人数统计加固：口径一致性 + 隐私 + 防刷（P0+P1）

- **日期与时间**：2026-12-10 17:35（实施完成 18:05）
- **任务等级**：L2
- **本次版本**：V3.7.28（V3.7.27 已于 17:36 提交为 `23f3f9646`，故按「后完成者顺延」取值 V3.7.28）
- **触发**：用户询问「实时在线人数怎么统计、跳页/切 tab 为何仍算在线」→ 代码审计 + 线上实测 → 提出改进清单 → 用户批准实施
- **当前状态**：**已实施完成**（代码 + 单测 + 门禁 + 文档收口；§7.2 六项实机验证待用户执行）

---

## 一、问题分析

### 1.1 审计范围与方法

| 维度 | 内容 |
|---|---|
| 后端 | `api/realtime_stats.py`（`OnlineUserTracker` / SSE / presence 端点 / 过期扫描）、`api/statistics.py`（DB 口径 SQL + `_merge_online_tracker`）、`api/auth/session.py`（`_get_session_sync`）、`api/auth/dependencies.py`（`_mark_active_safe`） |
| 前端 | `domains/common/user/composables/useRealtimeStats.ts`（心跳 / 离场 beacon / 可见性）、`main.ts`（60s 会话体检） |
| 线上实测 | 用 admin token 调 `/api/statistics/admin/online-debug`，得到 4 个在线身份：心跳 4.6s / 7s / 48.1s / 59.6s，SSE 各 1 条；其中 2 条连接的 `device_presence_id` 为空 |

### 1.2 核心结论（先肯定正确部分）

核心判定**不需要改**，且已符合业界范式（连接 + 心跳 + 显式离场 + 去重 + 过期扫描）：

- 在线 = 滑动窗口 `now - last_heartbeat <= 150s`，逐身份独立计时，不是时间分桶；
- `/presence/ping` 强制验签（登录 session 或验签游客 token），裸设备头降级 `e:` 且计数时过滤；
- `mark_heartbeat` 强制要求 `client_id`，无标签页标识的请求不产生心跳；
- 正常关页由 `pagehide` + `sendBeacon` 立即撤销，150s 只是强杀/断网的兜底；
- 5s 过期扫描（`_heartbeat_expiry_watch_loop`）在过期瞬间剔除并广播。

用户关心的「150s 内有 ping、token 有效是否算在线」——**算，且这 4 个全部符合**。48.1s / 59.6s 是后台标签节流后的真实 ping（SSE 年龄与心跳年龄完全相等，证明只有 `mark_heartbeat` 在刷新，`/auth/me` 未参与）。

### 1.3 真实缺陷（本次要修的部分）

| # | 症状 | 根本原因 | 位置（已核实） |
|---|---|---|---|
| 1 | 无法判断「SSE 连接还在但客户端已不应答」 | `touch_connection()` 定义后**从未被调用**，SSE 写出不刷新 `last_seen`；`sse_conn_age_seconds` 实际恒等于心跳年龄 | `realtime_stats.py:386`（无调用点） |
| 2 | 任意访客可枚举在线用户名 | `/api/statistics/realtime` 返回 `realtime_online_userlist`（含 `u:真实用户名`），依赖仅 `require_api_access_or_guest_readonly` | `statistics.py::_merge_online_tracker` |
| 3 | 持有效 token 的脚本可高频 ping | `/presence/ping` 无限频，每次都要拿全局锁并可能触发广播 | `realtime_stats.py::statistics_presence_ping` |
| 4 | 同浏览器「登录 + 游客」可能重复计数 | 实测 4 条连接中 2 条 `device_presence_id` 为空（含 admin），去重键缺失；SSE 建连路径未携带设备 ID | `realtime_stats.py` ticket/建连路径 |
| 5 | DB 口径可能多算旧 token | 在线 SQL 只判 `expires_at > now`，4h 硬闸仅在 `_get_session_sync` 读路径生效；旧版 72h token 在「最后一次心跳后 5 分钟内无请求」时仍被计入 | `statistics.py::_get_realtime_global_stats_sync` |
| 6 | 「在线 4」被误读为 4 个注册用户 | 游客与登录用户混在同一计数；`online_by_role` 有分类但前端未拆开展示 | `statistics.py` / 用户中心 |
| 7 | 同名 `online_by_role` 两种含义 | DB 版 `COUNT(*) GROUP BY (username, role)` 统计**会话数**；tracker 版统计**身份数**。前者合计 = `online_sessions`，后者合计 = `online_users` | `statistics.py` 两处 |
| 8 | DB 版 `online_users` 含游客 | SQL 为 `COUNT(DISTINCT username)`，游客 username 形如 `guest_*`，被算进「用户数」 | 同上 |

### 1.4 受影响模块

- 统计链路：`api/realtime_stats.py`（tracker / SSE / presence 端点）、`api/statistics.py`（口径 SQL 与聚合）。
- 前端：`useRealtimeStats.ts`（仅在补设备 ID 时可能涉及）、用户中心在线人数展示。
- 无数据库结构变更；无配置 key 新增；不触碰 `deploy/` 与平台红线相关代码。

---

## 二、候选方案对比

### 2.1 `touch_connection` 死代码

| 方案 | 做法 | 结论 |
|---|---|---|
| A 直接删除 | 删掉方法与调试字段 | ❌ 丢失「连接是否真被写出」的观测能力 |
| B 接线 | SSE 每次写出（keep-alive / 广播）后调用 `touch_connection(pid, conn_id)` | ✅ **选定**：恢复 `sse_conn_age_seconds` 语义，也为后续「心跳 AND 连接」判定留出基础 |

### 2.2 在线用户名暴露

| 方案 | 做法 | 结论 |
|---|---|---|
| A 删除字段 | 公开接口不再返回名单 | ❌ admin 调试也需要，删了要另开接口 |
| B 参数化 | `_merge_online_tracker(stats, include_userlist=False)`，公开路由关闭、admin 端点开启 | ✅ **选定**：一次改动同时满足隐私与调试 |

### 2.3 兜底心跳（`mark_authenticated_activity`）

| 方案 | 做法 | 结论 |
|---|---|---|
| A 删除兜底分支 | 在线只认显式 ping | ❌ SSE 被企业代理/插件拦截的用户会完全不计在线 |
| B 保留并打标 | 兜底心跳记 `fallback=true`，统计与展示可区分 | ✅ **选定**：不牺牲覆盖率，同时保留「真正 ping 过」的判据 |

### 2.4 `online_by_role` 语义

| 方案 | 做法 | 结论 |
|---|---|---|
| A 改名 | 保留会话数，改叫 `online_by_role_sessions` | ⚠️ 破坏既有前端字段 |
| B 改为身份数 | SQL 改 `COUNT(DISTINCT username)` 按角色聚合 | ✅ **选定**：与 tracker 口径一致，字段名不变、语义变正确 |

### 2.5 多实例 presence

| 方案 | 结论 |
|---|---|
| 现在引入 Redis | ❌ 当前单进程单实例，收益为零，属 L3（新增外部依赖） |
| 延后到扩容前 | ✅ **选定**：本次不做，仅在遗留项登记前置条件 |

### 2.6 本次默认取值（批准即视为同意，有异议请在批准时指出）

1. 兜底心跳**保留并打标**，不删除；
2. `online_by_role` **改为身份数**；
3. Redis **不做**；
4. 新增字段只增不改：`online_users` 保持总数语义，另加 `online_login` / `online_guest`。

---

## 三、解决方案（实施步骤）

### 3.1 P0 正确性与安全

| 步骤 | 做法 | 验收 |
|---|---|---|
| P0-1 | SSE 写出路径（keep-alive 与广播）调用 `touch_connection(pid, conn_id)` | `online-debug.sse_conn_age_seconds` 在 keep-alive 周期内 ≤10s，且与心跳年龄解耦 |
| P0-2 | `_merge_online_tracker(stats, include_userlist=False)`；公开路由 `/statistics/realtime`、`/statistics/center` 关闭名单，`/statistics/admin/online-debug` 保留 | 游客调公开接口无 `realtime_online_userlist`；admin 仍可见 |
| P0-3 | `/presence/ping` 按「身份 + 标签页」做 1 次/5s 内存节流，并对同一身份加 8 个标签页硬上限，超限直接返回（不写 tracker、不广播） | 100 req/s 压测下 `mark_heartbeat` 实际调用 ≤0.2/s（固定 client_id）/ ≤1.6/s（轮换 client_id），在线数不抖动 |
| P0-4 | SSE ticket 的设备 ID 在**建连时**写入 conn 记录（`mark_connection` 已有该参数，此前仅 `u:` 身份保留） | 携带设备 ID 的客户端 `sse_device_presence_ids` 非空率 100%（无设备 ID 的客户端不可能非空，见 §9.6） |
| P0-5 | 在线 SQL 增加 `created_at > now-4h`（三条：`online_users` / `online_sessions` / `role_rows`） | 构造 created_at=5h 前、expires_at=+72h 的行，不计入 |

### 3.2 P1 口径一致性

| 步骤 | 做法 | 验收 |
|---|---|---|
| P1-1 | `_merge_online_tracker` 增加 `online_login = admin + registered`、`online_guest`；前端用户中心展示「注册 N · 游客 z」（管理员并入注册一侧） | 两段相加 = `online_users` |
| P1-2 | DB 版 `online_by_role` 改 `COUNT(DISTINCT username)` 按角色聚合 | 多标签用户只计 1，合计 = `online_users` |
| P1-3 | DB 版 `online_users` 增加 `AND username NOT LIKE 'guest_%'`，另给 `online_guests` 字段 | 与 `online_by_role.registered` 口径一致 |

> **实施偏差（详见 §7.1）**：P1-2 与 P1-3 字面叠加后「合计 = `online_users`」与「`online_users` 排除游客」互相矛盾。实际改为单一身份源派生（`DISTINCT` 去重 + `normalize_role` 归一），三个字段由同一份映射算出，恒等关系由构造保证；游客判据由 username 前缀改为角色归一，遗留游客不再被算进注册用户。另：前端展示按用户要求**只分「注册 / 游客」两类，管理员并入注册一侧**（副行不写「注册用户」全称，避免与相邻 KPI 撞名），后端 `online_by_role` 仍保留 admin 档供管理排查。

### 3.3 变更前后数据流

```mermaid
flowchart LR
    subgraph FE["前端 useRealtimeStats"]
        PING["presence/ping（25s）"]
        BEACON["pagehide → sendBeacon offline"]
        SSE["SSE 连接（ticket）"]
    end

    subgraph BE["后端 OnlineUserTracker"]
        MH["mark_heartbeat<br/>client_id 必填"]
        MAA["mark_authenticated_activity<br/>兜底心跳（打标 fallback）"]
        TC["touch_connection<br/>（本次接线）"]
        WIN["滑动窗口 150s<br/>按 presence_id 去重"]
        CNT["snapshot_online_with_roles"]
    end

    subgraph API["对外接口"]
        RT["/statistics/realtime<br/>名单：本次关闭"]
        DBG["/statistics/admin/online-debug<br/>名单：保留"]
    end

    PING --> MH --> WIN
    MAA --> WIN
    SSE --> TC --> WIN
    BEACON -.即时撤销.-> WIN
    WIN --> CNT
    CNT --> RT
    CNT --> DBG
    DBG -.修复.-> TC
```

---

## 四、修改原因

1. **可观测性失真**：`touch_connection` 未接线，使「连接在但客户端不应答」无法被观测，也阻碍了更严格的判定策略。
2. **隐私**：任意访客可拉取在线用户名列表，属信息泄露，且与「只展示人数」的产品意图不符。
3. **抗滥用**：presence ping 是唯一无鉴权成本（不扣配额）且需全局锁的写路径，无限制即为放大面。
4. **去重可靠性**：设备 ID 缺失使同浏览器登录/游客可能双计，直接影响人数准确性。
5. **口径一致性**：两套同名不同义的 `online_by_role` 与含游客的 `online_users`，会让运营与排查长期对不上数。

---

## 五、影响范围

- **接口契约**：`/statistics/realtime` 移除 `realtime_online_userlist`。已全局检索：前端无任何引用（`FloatingAccountPanel.ts` / `OverviewTab.ts` 只消费 `realtime_online_users` / `online_users` / `online_users_db`），仅 admin 调试端点使用名单，故移除不影响现有 UI。
- **字段语义保护**：`online_users` 被 `FloatingAccountPanel.ts:304-306` 与 `OverviewTab.ts:123-125` 按「tracker → online_users → online_users_db」降级链消费，**必须保持总数语义**，因此新口径只以新增字段（`online_login` / `online_guest`）承载拆分。
- **统计口径**：`online_by_role`（DB）由会话数改为身份数，管理面对比数据会变化；该值仅落 `online_by_role_db` 供管理对比，前端未消费。
- **性能**：ping 增加一次内存节流判断（**仅挡住 tracker 写入与广播，不挡 `_resolve_presence_context` 的会话 SELECT**，见 §9.7）；`touch_connection` 每次写出一次加锁写时间戳，代价与现有 `mark_heartbeat` 同级。
- **不涉及**：数据库结构、配置 key、部署面、平台红线相关代码。

---

## 六、性能指标

| 项 | 变更前 | 变更后（实测/预期） | 说明 |
|---|---|---|---|
| `/presence/ping` tracker 写入次数 | 无上限（脚本可刷） | 固定 `client_id`：≤1 次/5s/标签页；轮换 `client_id`：≤8 次/5s/身份 | 节流在写 tracker 前拦截；维度是「身份 + 标签页」而非仅身份（仅按身份会让后开标签页永远写不进心跳，关一个页签即整人掉线）；会话查库仍在节流之前，见 §9.7 |
| SSE 写出时锁操作 | 0 | 1 次轻量写时间戳 | 与广播同频（10s keep-alive / 事件驱动），实测单次 <1µs（同一把 `_ThreadLock`，无 IO） |
| 在线 SQL | 3 条（`COUNT(DISTINCT username)` / `COUNT(*)` / `GROUP BY(username,role)`） | 2 条（`COUNT(*)` 会话数 + `DISTINCT (username,role)` 身份行；各多一个 `created_at` 条件） | 身份/角色/游客三个数字改由 Python 从同一份映射派生，省掉 1 条聚合查询；`sessions(expires_at)` 索引不变，10s 快照缓存不变 |
| 单测耗时 | 1.31s / 198 例 | 1.51s / 210 例 | 新增 12 例中 3 例走 `TestClient`，其余为内存 tracker / 内存 SQLite |

未做压测（本次为正确性与安全修复，不涉及热路径算法）；100 req/s 压测由用户在实机按 §7.2 第 6 项执行。

---

## 七、测试方案

### 7.1 Agent 已执行（实际结果）

| 检查 | 实际结果 |
|---|---|
| 新增单测 | ✅ `backend/tests/test_online_presence.py` 12 例全绿：① 写出路径调用 `touch_connection`（keep-alive 2 次 → 2 次调用）且只刷新 `last_write`、`prune_stale_connections` 仍按 `last_seen` 剔除；② 公开路由响应无 `realtime_online_userlist`、`include_userlist=True` 时恢复；③ ping 第 2 次立即调用 `throttled=True` 且 `mark_heartbeat` 只调用 1 次；④ 设备 ID 落到 `u:`/`g:` 两类 conn，脏值（`u:alice`）被丢弃；⑤ `created_at=5h 前 + expires=+72h + last_seen=now` 不计入，`online_sessions` 同步过滤；⑥ 6 条会话行 → `online_sessions=6`、`online_users=2`、`online_guests=2`、`online_by_role={registered:1, admin:1, guest:2}`（含 username 不带 `guest_` 前缀的遗留游客）；⑦ 节流维度按「身份 + 标签页」、单身份 8 标签页上限、节流表在高基数下仍有界；⑧ 同账号两标签页各自有心跳、关掉一个后身份仍在线；⑨ 缓存命中后 `online_users_db` / `online_by_role_db` 保持 DB 口径 |
| 后端全量 | ✅ `unittest discover` **210 passed**（基线 198 + 12）；另跑 `pytest tests` **262 passed**（补上 unittest 不收集的裸函数用例） |
| 前端 | ✅ `vue-tsc --noEmit` 0 错误；`eslint`（7 个改动文件）0 问题；`vitest run` **37 passed**（与基线一致） |
| 门禁 | ✅ `CheckStructureTree` 795/795 · `CheckConfigRegistry` 全通过 · `CheckUiConventions` 四项指标与基线持平 · `CheckVersionConsistency` V3.7.28 四处一致 · `CheckDomainDeps` TOTAL 0 |
| 红线自查 | ✅ §11.2 两条命令等价检索：`backend/`、`deploy/`、`.github/` 零命中；`frontend/src/` 8 文件命中均为 `maxRayDistance`（§11.2 已登记的已知误报）；`deploy/.env` 无 `ALLOW_PRIVATE_HOSTS=true|ALLOWED_HOSTS=*|RATE_LIMIT=0` |

**实施中的判断（与原文表述的偏差，已按更保守方向落地）**

1. **`last_write` 与 `last_seen` 分离**：§3.1 P0-1 字面要求「SSE 每次写出后调用 `touch_connection`」，而 `touch_connection` 原实现改的是 `last_seen`——若照字面接线，会直接回退 V3.7.11 针对代理半开连接的修复（`last_seen` 被写出动作无限刷新 → TTL 永不剔除）。故拆成两个时间戳：`touch_connection` 只写 `last_write`，`sse_conn_age_seconds` 改为报告写出年龄（满足 ≤10s 且与心跳解耦的验收），新增 `sse_heartbeat_age_seconds` 保留原语义。写出动作置于 `yield` 之前：套接字阻塞时生成器停在 yield，`last_write` 自然停更，不会自证存活。
2. **`online_by_role` 合计口径**：P1-2 要求「合计 = `online_users`」，P1-3 又要求 `online_users` 排除游客——两者叠加后字面矛盾。实际改为**单一身份源**：`SELECT DISTINCT (username, role)` 去重后按 `normalize_role` 归一成「username → 角色」映射，`online_users`（= 总数 − 游客）、`online_guests`、`online_by_role` 三者全部由这份映射派生，恒等关系（`by_role.admin + by_role.registered == online_users`、`by_role.guest == online_guests`）由构造保证，不靠两条 SQL 碰巧对齐。副产物：游客判据从 `username LIKE 'guest_%'` 前缀改为 `normalize_role`，遗留游客（`role='guest'` 但 username 为旧随机值）不再被算进注册用户；查询数由 3 条降为 2 条（`COUNT(*)` 会话数 + `DISTINCT` 身份行）。
3. **`online_guests_db` 语义冲突**：该字段原义是 `guest_identity_records` 窗口计数，与新增的「sessions 去重游客身份数」不同源。保留原名给新口径（`online_guests_db` = sessions 去重游客），旧口径改名 `online_guest_records_db` 并在代码注释与 CHANGELOG 注明；两者均无前端消费方。

4. **节流维度由「身份」改为「身份 + 标签页」**：只按身份节流会造成真实故障——同账号两标签页的 ping 相位固定相差若干秒，后开的标签页会**永远**落在先开标签页的 5s 窗口内，永远写不进自己的 beat；先开标签页一关，剩下那个会在最多 25s 内被误判离线（关一个页签 → 整人掉线）。故改为按「身份 + 标签页」节流，并对同一身份加 8 个标签页硬上限以挡住 `client_id` 轮换绕过。代价：固定 `client_id` 的脚本仍被压到 1 次/5s，但轮换 `client_id` 的脚本上限是 8 次/5s（而非原文的 0.2/s）；多标签正确性优先于最后这 8 倍。
5. **前端 ticket 不再显式传 `guest_device_id`**：`backendAPI` 请求拦截器已为每个请求附带 `X-Guest-Device-Id` 头，ticket 端点也是「头优先、查询参数兜底」，走查询参数纯属冗余，还会把浏览器稳定标识写进 URL 与 HF/CF 访问日志。同浏览器去重的可靠性由后端「ticket → conn 记录」链路保证。
6. **顺带修掉一处存量缺陷**：`_get_realtime_global_stats_sync` 原先把缓存本体返回给调用方，`_merge_online_tracker` 就地改写 `online_users` / `online_by_role`，导致 10s TTL 内下一次缓存命中把 tracker 数当成 DB 数回填进 `*_db`（实测 2 → 0）。本次新增的 `online_guests_db` 与既有 `online_users_db` 都依赖这条链路，故一并修正为「缓存与返回值各存独立副本」。

**测试文件为何用 `TestCase` 而非裸函数**：`python -m unittest discover` 不收集模块级 `test_*` 函数，`tests/test_realtime_stats.py` 的 21 个函数式用例因此从未进入该门禁（本批实测：discover 198 vs pytest 258）。新文件统一用 `unittest.TestCase` + 自带 `patch_attr` 回滚，两种运行器都能收集，避免复刻这一盲区。

### 7.2 待用户实机验证

1. 打开两个浏览器（一个登录、一个游客）→ 用户中心显示「注册 1 · 游客 1」，总数 2。
2. 同一浏览器同时开登录页签与游客页签 → 只计 1（去重生效）。
3. 关闭其中一个页签 → 1 秒内数字减 1。
4. 强杀浏览器进程 → 150 秒内数字减 1。
5. 游客身份调 `/api/statistics/realtime` → 响应中无 `realtime_online_userlist`。
6. 脚本以 100 req/s 打 `/presence/ping` → 在线数不抖动，服务端无明显 CPU 抬升（响应中 `throttled=true` 占比应 ≥95%）。

### 7.3 观测方法（新增）

`GET /api/statistics/admin/online-debug`（admin）现可区分三类证据：

| 字段 | 含义 | 健康区间 |
|---|---|---|
| `sse_conn_age_seconds` | 服务端最近一次写出的年龄（keep-alive 驱动） | ≤10s |
| `sse_heartbeat_age_seconds` | 客户端心跳/鉴权活跃的年龄（TTL 依据） | ≤25s（后台节流 ≤120s） |
| `fallback_only_presence_ids` | 仅有兜底活跃、从未显式 ping 的身份 | 长期非空说明该用户 SSE 被拦 |

---

## 八、变更文件清单（实际）

| 路径 | 说明 |
|---|---|
| `backend/api/realtime_stats.py` | `touch_connection` 接线 SSE 写出（新增 `last_write` 字段，与 `last_seen` 分离）；`allow_presence_ping` 按「身份 + 标签页」1 次/5s 节流 + 单身份 8 标签页上限 + 容量兜底；ticket/conn 设备 ID 落库 + `mark_heartbeat` 回填；兜底 beat 打 `fallback=True`；调试快照拆分写出/心跳年龄并新增 `fallback_only_presence_ids`；admin debug 端点补 `realtime_online_userlist` |
| `backend/api/statistics.py` | `_merge_online_tracker(stats, include_userlist=False)`；`online_login` / `online_guest`；DB 口径改单一身份源（`DISTINCT` 去重 + `normalize_role` 派生 `online_users`/`online_guests`/`online_by_role`）；在线 SQL 加 `created_at` 4h 硬闸；`online_guests_db` 旧口径改名 `online_guest_records_db`；快照缓存与返回值改为独立副本（修 merge 污染） |
| `backend/tests/test_online_presence.py`（新增） | 上述 6 类共 12 个 `TestCase` 用例 |
| `frontend/src/domains/common/user/components/FloatingAccountPanel.ts/.vue` | 速览胶囊 `title` 挂在线拆分明细（胶囊宽度仅约 1/3 面板，正文放总数） |
| `frontend/src/domains/common/user/components/tabs/OverviewTab.ts/.vue` | 总览「在线用户」KPI 增副行「注册 N · 游客 z」（管理员并入注册一侧；不写「注册用户」全称以免与相邻 KPI 撞名） |
| `frontend/src/assets/user-center-theme.css` | 新增 `.uc-kpi-sub` 原语（10.5px、允许折行、`overflow-wrap: anywhere`，窄侧栏不被省略号吞掉） |
| `frontend/src/locales/{zh-CN,en-US}/account.ts` | 新增 `overview.onlineBreakdown` 文案 |
| `Docs/Guide/backend-structure.md` | 登记新测试文件；`statistics.py` / `realtime_stats.py` 条目补 V3.7.28 说明 |
| `README.md` / `Docs/Guide/CHANGELOG.md` | 版本号三处 + 版本表首行 + CHANGELOG 条目（含口径变更日期声明） |

---

## 九、遗留与风险

1. **多实例失真**：tracker 是进程内存态，一旦出现多 worker/多实例，各节点各算各的。前置条件是引入 Redis presence（`SETEX presence:{pid} TTL` 或 `ZADD` + `ZCOUNT`），属 L3，本次不做。
2. **兜底心跳覆盖率**：保留 `mark_authenticated_activity` 的兜底分支是为了 SSE 被拦的用户，代价是「只轮询 API 不发 ping」的客户端仍会在线。若后续要求严格「只认 ping」，需接受这部分用户不计在线。
3. **公开字段移除的兼容性**：`realtime_online_userlist` 已检索确认前端无引用，但外部脚本/第三方看板若曾消费该字段会失效；该字段从未在文档中承诺为稳定契约，按内部字段处理。
4. **DB 口径变更的对比落差**：`online_by_role` 由会话数改为身份数后，管理面历史截图/导出数据不可直接比较，需在 CHANGELOG 注明口径变更日期。
5. **`e:` 与无 `client_id` 的边界**：storage 被禁的浏览器拿不到 `client_id`，不会产生心跳，因此不计在线——属预期，但用户可能反馈「我明明在看」。本次不改。
6. **设备 ID 非空率不可能 100%**：设备 ID 来自浏览器 localStorage，被禁或非浏览器客户端必然为空，此时 conn 记录的 `device_presence_id` 只能为空、同浏览器去重也失效（退化为「同 client_id 接管」）。§3.1 P0-4 的验收因此改为「携带设备 ID 的客户端 100% 落库」。
7. **节流在身份解析之后**：`/presence/ping` 的节流点在 `_resolve_presence_context` 之后，DB 会话读取（`_get_session_sync`，15s 节流写库）仍在节流之前。固定 `client_id` 的脚本已被压到 1 次/5s 的 tracker 写入，但 100 req/s 仍会产生 100 次会话 SELECT/s。若要连读路径一起挡住，需在验签前按 token 指纹做一层前置节流（会削弱「必须先验签」的约束），本次不做。
8. **4h 硬闸依赖 ISO 字符串字典序比较**：`created_at > now-4h` 以字符串比较实现，隐含「sessions.created_at 全部带 `+08:00` 偏移」这一前提（当前所有写入路径都走 `_iso`）。若存在历史无偏移行，比较结果会偏向「算在线」。建议上线后抽查一次 `SELECT COUNT(*) FROM sessions WHERE created_at NOT LIKE '%+08:00'`。
9. **多标签上限 8**：同一身份 5s 窗口内最多 8 个标签页各自续期。正常用户达不到，但极端场景（同账号在 9 个以上标签页）第 9 个标签页只能靠其余标签页维持在线，其自身心跳不会被记录。

---

## 十、批准状态

- [x] 用户已批准本文档（2026-12-10 17:38「给我执行」）
- [x] 实施完成，已回填 §六 性能与 §七「Agent 已执行」实际结果
- [ ] 用户实机验证 §7.2 六项（待执行）
- [ ] 提交（`V3.7.28`）
