# 分享按钮改为复制当前视图链接（V3.7.21）

- **日期与时间**：2026-11-30 09:47
- **任务等级**：L2（Bug 修复 + 交互简化，全流程）
- **任务来源**：用户反馈 TopBar 分享按钮点击后把当前地址栏写成 `s=1`，且分享文案依赖逆地理编码解析地点，行为不符合预期。期望：只把「当前视图链接 + `s=1`」复制到剪贴板，不改当前地址栏；接收者打开链接后由 `s=1` 自动以游客身份登录并由后端签发 session token。
- **本次版本**：V3.7.21（V3.7.20 为同日 51.la 统计口径修正任务，按 §5 顺延修订号）

---

## 一、问题分析

### 1.1 核心症状

| # | 症状 | 观察点 |
|---|---|---|
| S1 | 点击分享后，当前浏览器地址栏被写入 `s=1` | 用户提供的 URL：`#/home?lng=...&lat=...&z=...&l=10&view=ol&s=1`，但用户并未主动进入分享模式 |
| S2 | 分享内容不是纯链接，而是一段带地名的文案 | `topbar.shareText` 模板：`我在 ... 分享了一处地点：{place}。点击链接即可共享查看：{url}` |
| S3 | 点击分享后需要等待逆地理编码，存在无谓延迟 | `handleShareView()` 先 `await resolvePlaceLabel()`，再写剪贴板 |
| S4 | 分享文案中的地名可能不准确或与当前视图不一致 | 依赖高德逆地理编码 / 定位上下文 / 坐标文本三级降级，任一环节偏差都会污染文案 |

### 1.2 根本原因

1. **当前地址栏被主动改写**：`TopBar.handleShareView()` 在复制成功后调用 `syncShareFlagInCurrentUrl()`，该方法直接 `history.replaceState` 把 `s=1` 写入当前 hash query。分享标记本应只存在于「被复制的链接」中，不应污染分享者当前会话的 URL。
2. **分享文案与分享动作耦合**：`resolvePlaceLabel()` 为生成一句自然语言文案而调用逆地理编码，把「复制链接」这一即时动作变成了异步网络流程；用户真正需要分享的是可还原视图的 URL。
3. **`s=1` 的接收端语义已经完备**：`router.beforeEach()` 已实现 `s=1` + 无 token 时调用 `injectGuestTokenForShareMode()`，由后端 `POST /api/auth/guest/session` 签发游客 session token；本次无需改后端与路由。

### 1.3 受影响模块

| 模块 | 影响 |
|---|---|
| `frontend/src/domains/common/shell/TopBar.ts` | 分享逻辑主改动：删除逆地理编码、删除当前 URL 写标记、剪贴板只写 URL |
| `frontend/src/locales/zh-CN/ui.ts` / `en-US/ui.ts` | 更新分享成功/失败文案，删除不再使用的分享文案键 |
| `frontend/src/domains/common/shell/TopBar.vue` | 按钮 title 文案改为「复制当前视角链接」（仅文案，无结构改动） |
| `frontend/src/router/index.ts` / `guestIdentity.ts` | 无需改动；确认 `s=1` 游客签发链路已存在且可用 |
| 文档 | README 三处版本号、CHANGELOG、本日志 |

**未受影响**：后端接口契约、游客签发端点、URL 参数 store、OL/Cesium 地图 URL 同步、分享入口解析（`useSharedEntryResolver`）。

### 1.4 候选方案对比

| 方案 | 做法 | 优点 | 缺点 | 结论 |
|---|---|---|---|---|
| **A 只复制带 `s=1` 的当前视图 URL** | 复用 `buildShareMarkedUrl()` 生成链接，剪贴板只写该链接；删除 `syncShareFlagInCurrentUrl()` 与 `resolvePlaceLabel()` | 行为与用户预期一致；零网络等待；当前地址栏不被污染；接收端 `s=1` 游客链路原样复用 | 分享内容没有地名描述 | **选定** |
| B 保留地名文案，仅移除地址栏写入 | 仍逆地理编码并复制「文案 + URL」 | 分享语更友好 | 未解决用户明确提出的「改为 copy 当前视图链接」诉求；仍有网络延迟与地名偏差 | 否决 |
| C 使用 `navigator.share` 调系统分享 | 调起系统分享面板 | 移动端体验原生 | 桌面兼容性差、行为不可控；V3.7.13 已明确移除 | 否决 |
| D 在地址栏保留 `s=1` 并同步剪贴板 | 维持现状，仅改文案 | 改动最小 | 继续污染分享者 URL，且用户已明确指认这是错误行为 | 否决 |

### 1.5 选定方案与行为定义

采用 A。分享按钮的最终行为：

1. 以当前 `window.location.href` 为源，清空私有参数（`ut` / `loc` / `p` / `customUrl` / `layerId`），归一化底图参数 `l`，写入 `s=1`，得到分享 URL。
2. 只把该 URL 写入剪贴板（优先 `navigator.clipboard.writeText`，失败回退 `execCommand('copy')`）。
3. **不调用 `history.replaceState`**，当前地址栏保持不变。
4. 接收者打开分享 URL：路由守卫识别 `/home` + `s=1`，无 token 时自动签发游客 session token；签发失败仍按既有语义跳转 `/register`。

---

## 二、模块关系（变更前后）

```mermaid
flowchart LR
    subgraph BEFORE["变更前"]
        U1["用户点击分享"] --> G1["逆地理编码<br/>resolvePlaceLabel()"]
        G1 --> T1["生成文案<br/>shareText(place,url)"]
        T1 --> C1["写剪贴板"]
        C1 --> R1["history.replaceState<br/>当前地址栏写入 s=1"]
    end

    subgraph AFTER["变更后"]
        U2["用户点击分享"] --> B2["buildShareMarkedUrl()<br/>当前视图 + s=1<br/>清私有参数"]
        B2 --> C2["剪贴板只写 URL"]
        C2 --> N2["当前地址栏保持不变"]
        C2 --> V2["接收者打开 URL"]
        V2 --> A2["路由守卫识别 s=1"]
        A2 --> G2["后端签发游客 session token"]
    end
```

---

## 三、修改内容

1. `frontend/src/domains/common/shell/TopBar.ts`
   - 删除 `apiReverseGeocode` / `getGlobalUserLocationContext` 导入。
   - 删除 `resolvePlaceLabel()`（逆地理编码 + 定位上下文 + 坐标文本三级降级）。
   - 删除 `syncShareFlagInCurrentUrl()`（当前地址栏写 `s=1`）。
   - `handleShareView()` 改为：`buildShareMarkedUrl()` → 剪贴板写纯 URL → 成功/失败提示；不再有异步地理编码与地址栏写回。
   - 更新文件头与 `SHARE_EXCLUDED_PARAMS` 注释，明确「分享标记只进剪贴板链接，不改当前 URL」。
2. `frontend/src/locales/zh-CN/ui.ts` / `frontend/src/locales/en-US/ui.ts`
   - `shareTitle` 改为「复制当前视角链接」/「Copy current view link」。
   - `shareCopied` 改为「当前视角链接已复制，粘贴即可分享！」/「Current view link copied — paste it to share!」。
   - `shareCopyFailed` / `shareManualCopy` 改为链接语境。
   - 删除不再使用的 `shareText` / `sharePlaceFallback` / `shareResolving`。
3. 文档
   - `README.md` 三处版本号更新为 V3.7.21；版本演进表首行新增本任务摘要，移除最旧一行。
   - `Docs/Guide/CHANGELOG.md` 顶部新增 V3.7.21 条目。
   - 本日志。

## 四、修改原因

- 分享标记 `s=1` 的语义是「这是一条分享链接」，只应存在于被分享出去的 URL 中；把它写回分享者当前地址栏会让分享者自身会话被误判为分享入口，属于状态污染。
- 分享动作的核心是「让对方打开后看到同一视图」。视图状态完全由 URL 参数承载，地名文案不是必需信息，反而引入网络延迟与不一致风险。
- 接收端游客签发链路已经存在且经过 V3.7.18 死循环修复，本次只收敛发送端行为，避免扩大改动面。

## 五、影响范围

- TopBar 分享按钮：由「异步生成地名文案 + 复制 + 改写当前 URL」变为「同步复制当前视图链接」。
- 当前地址栏：不再因点击分享而出现 `s=1`。
- 分享链接接收端：行为不变，`s=1` 仍触发游客 session token 自动签发。
- 不涉及后端、数据库、底图链路、图层管理、URL 实时同步与登录/注册流程。

## 六、测试方案

### Agent 已执行

- `cd frontend && npm run typecheck`（`vue-tsc --noEmit`）：0 报错。
- `cd frontend && npm test`：6 个测试文件 / 24 条测试全部通过。
- `python Scripts/CheckStructureTree.py`：文档条目 772 / 实际文件 772，漂移 0。
- `python Scripts/CheckConfigRegistry.py`：B1~B4 + F1~F3 全绿（catalog 161 key，前端 VITE_ 12 个）。
- `python Scripts/CheckVueParadigm.py frontend/src`：范式检查 73 处，全部通过。
- 静态检索确认 `shareText` / `sharePlaceFallback` / `shareResolving` / `syncShareFlagInCurrentUrl` / `resolvePlaceLabel` 已无引用。
- 平台红线自查：仅命中 `backend/.venv` 依赖与 `maxRayDistance` 既有误报，无本次改动引入的命中；`deploy/.env` 生产基线三项未被破坏。

### 待用户实机验证

1. 以普通方式打开 `/#/home?...`（地址栏无 `s=1`），点击 TopBar「分享」：
   - 预期：提示「当前视角链接已复制」；地址栏保持不变（仍无 `s=1`）；剪贴板内容为单条 URL，hash 内含 `s=1`。
2. 新开无痕窗口粘贴该 URL：
   - 预期：自动以游客身份进入 `/home`，Network 中出现一次 `POST /api/auth/guest/session` 且返回 token；地图定位/层级/底图与分享者一致。
3. 在分享者已登录状态下重复步骤 1：
   - 预期：剪贴板 URL 仍含 `s=1`，但分享者当前会话与地址栏不受影响。

## 七、变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/common/shell/TopBar.ts` | 分享逻辑改为复制当前视图链接；删除逆地理编码与当前 URL 写标记 |
| `frontend/src/domains/common/shell/TopBar.vue` | 分享按钮 title 文案随行为更新（仅文案） |
| `frontend/src/locales/zh-CN/ui.ts` | 中文分享文案更新与死键清理 |
| `frontend/src/locales/en-US/ui.ts` | 英文分享文案更新与死键清理 |
| `README.md` | 版本号三处更新 + 版本演进表首行 |
| `Docs/Guide/CHANGELOG.md` | 新增 V3.7.21 条目 |
| `Docs/LLM_record/26-11/2026-11-30/2026-11-30-share-button-copy-view-url.md` | 本日志 |

## 八、遗留与风险

- 剪贴板 API 在非安全上下文（非 HTTPS / 非 localhost）被权限拒绝时，已补 `execCommand('copy')` 兜底；若两者均失败，提示改为「检查浏览器剪贴板权限后重试」——因为地址栏已不再写入 `s=1`，旧文案「从地址栏复制」会给出缺少分享标记的链接。这是浏览器能力边界，非代码缺陷。
- 分享 URL 会剔除 `ut` / `loc` / `p` / `customUrl` / `layerId`：接收者不会继承分享者的身份标签与精准 GPS 编码，这是既有的隐私设计，本次保留。
- 若分享者当前 URL 本身已是 `s=1`（例如从分享链接进入），复制出的链接继续保留 `s=1`，语义正确，无需额外处理。
