# 2026-12-17 V3.7.40 暂存区 Code Review、缺陷修复与版本统一

## 日期与时间

2026-12-17 22:15（UTC+8）

## 任务等级

L2 常规（暂存区 Code Review + 缺陷修复 + 文档/版本归并；不执行任何 Git 写操作，不暂存、不提交）

## 问题分析（核心症状 → 根本原因 → 受影响模块）

用户要求按 `Docs/Force_command.md` 审查暂存区代码、修复潜在 Bug、同步文档与文件树，并把暂存区多次不规范的提交信息整合为唯一版本 **V3.7.40**。审查范围：`git diff --cached`（47 文件，+3687/−472，覆盖原过程编号 V3.7.40 Docker AI 网关、V3.7.41 移动端缩放锁、V3.7.42 三维模块加载遮罩与人物漫游、V3.7.43/V3.7.44 地名搜索折叠与 UI 重构五批改动）。

| # | 症状 / 风险 | 根本原因 | 受影响模块 |
|---|---|---|---|
| 1 | 同模块两轮加载重叠时，旧会话收尾会关闭新会话的 HUD 遮罩、迟到进度写入新遮罩 | `createModuleLoadingSession` 以固定 `owner` 字符串标识会话，`hideLoading(owner)` / `setLoadingProgressDetail(detail, owner)` 只校验 owner 字符串，同 owner 多实例无法区分 | `frontend/src/domains/cesium/utils/moduleResourceLoader.ts`（风场/人物漫游/路线漫游/面状航线/无人机共用） |
| 2 | 人物漫游加载期再次触发启动（双击/重入）会并发下载 3.75 MB GLB 与双份 Rapier 初始化，并互相竞争 `startGeneration` | `startPlayer` 仅用 `isActive` 守卫，而 `isActive` 在初始化完成后才置 `true`，加载期间无重入保护 | `frontend/src/domains/cesium/modules/player-controller/usePlayerController.ts` |
| 3 | 取消加载/Viewer 销毁时 `playerController.destroy()` 可能抛出并掩盖原始 Abort 错误；`init` 失败清理无容错 | `destroy()` 直接访问 `viewer.scene.primitives` / `screenSpaceCameraController`；`init` 的 `catch` 未保护 `destroy()` | `.../player-controller/playerController.ts` |
| 4 | 人物模型就绪失败或取消时模型仍留在 `primitives` 中（调用方拿不到引用，无法释放） | `loadAndConfigurePlayerModel` 在 `primitives.add(model)` 之后 `waitForModelReady` 失败只释放 Blob URL，未移除已挂入的 primitive | `.../player-controller/utils/playerModelLoader.ts` |
| 5 | 主动切换动画时，被移除的旧动画会被误判为「一次性动画自然播完」，递归触发 `jumpLoop`/`resolveGroundAnim`，产生多余动画与 `onAnimationChange` 抖动 | `activeAnimations.remove()` 同步派发 `animationRemoved`，而 `playByName` / `play(force)` / `switchLocomotionSet` 在 `remove` 之前/之后才解绑 `entry.runtime`，`onAnimFinished` 通过 `entry.runtime === evt` 识别完成事件 | `.../player-controller/systems/AnimationSystem.ts` |
| 6 | 一键清空或发起新检索后，旧搜索迟到的响应会回填结果，或把新检索的 `loading` 提前复位；清空时若仍停留在 `ensureApiQuota`，随后仍会发请求并写回结果 | `runSearch` 无检索代次，`clearSearch` 之后在途请求无法被丢弃 | `frontend/src/domains/ol/search/components/LocationSearch.ts` |
| 7 | 路线漫游加载期重复触发会并发创建两轮会话/CZML 数据源；取消瞬间完成的 Blob URL 无引用可释放 | `startFly` 无加载期守卫；`fetchBlobUrlWithProgress` 返回后直接 `throwIfAborted` | `frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts` |
| 8 | iOS Safari 忽略 `user-scalable=no` 且走独立的 `gesturestart/gesturechange` 捏合事件，仅有 touch 监听时整页捏合仍可能放大 | `mobileViewportLock` 只监听 `touchstart/touchmove/touchend` | `frontend/src/utils/mobileViewportLock.ts` |
| 9 | `deploy/.env` 的在线僵尸检测空闲阈值被改为 1800s（30 分钟），与 `.env.example`（300）和安全架构文档（300）不一致；`deploy/.env.local` 缺少文件尾换行 | 暂存改动未同步文档；编辑器保存丢失换行 | `deploy/.env`、`Docs/Architecture/identity-auth-security.md`、`deploy/.env.local` |
| 10 | 版本记录碎片化：README 三处为 V3.7.44，CHANGELOG 并存 V3.7.40–V3.7.44 五条，结构树/注释混用过程编号 | 多轮改动各自递增版本号，用户现要求整合为唯一版本 V3.7.40 | `README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/*-structure.md`、过程日志 |

## 候选方案对比 → 选定方案

1. **同 owner 会话隔离**：a) 为每个会话生成唯一 owner 字符串（会破坏 `loadingOwner === 'cesium-wind'` 等既有契约与测试）；b) 保留外部 owner 字符串不变，在工具内部以 `Map<owner, symbol>` 令牌判断「是否仍是该 owner 的最新会话」（选定）：旧会话的 `closeMask` / 进度上报 / 阶段上报在令牌失效后均为空操作，`showLoading`/`hideLoading` 的对外语义与既有测试契约不变。
2. **人物漫游重入**：a) 允许并发、靠代次取消旧流程（旧流程仍会发起双份下载，且旧会话收尾影响遮罩）；b) `isActive || starting` 守卫（选定），加载期间重复触发直接忽略，取消走 HUD 取消按钮。
3. **销毁容错**：在 `destroy()` 内以 `viewer.isDestroyed?.()` 判定是否可安全访问场景对象，`init` 的 `catch` 用 `try/catch` 包裹 `destroy()` 后重新抛出原始错误（选定）；不改变正常销毁顺序与清理项。
4. **动画完成事件误判**：新增私有 `detachRuntime(runtime, owner?)`，统一「先清空所有引用该 runtime 的 `entry.runtime`，再调用 `remove`」，使主动切换触发的 `animationRemoved` 不再命中 `onAnimFinished`；自然播完（Cesium 侧停止）仍保留 `entry.runtime === evt` 正常识别（选定）。
5. **检索过期响应**：引入 `searchSeq` 代次；`runSearch` 在 `await ensureApiQuota()`、`await fetcher()` 之后以及 `finally` 收尾前校验代次，`clearSearch` 与关键词清空分支递增代次（选定）。相比仅依赖 `AbortError`，可覆盖「还在配额预检就被清空/重新检索」的窗口。
6. **路线漫游重入**：`if (this._loadingSession) return;` 守卫 + 取消瞬间显式 `res.revoke()`（选定）；不改动 `stop()/clearFlight()` 语义。
7. **iOS 捏合**：在既有 touch 监听外增加 `gesturestart/gesturechange` 非被动监听并复用地图/表单豁免判定（选定）；不改全局 `touch-action`，避免影响 OL/Cesium 画布自身手势。
8. **版本统一**：以 **V3.7.40** 为唯一正式版本——README 三处统一 V3.7.40、版本表合并为 V3.7.40 / V3.7.39 / V3.7.38 三行；CHANGELOG 将 V3.7.40–V3.7.44 五条合并为单一 V3.7.40 条目并加「版本归并说明」；过程日志保留原文件名并各加一行归并说明；新增本审查日志并录入 `project-structure.md`。
9. **未修改项（避免越权）**：`usePlayerController.ts` 中 `player.onGroundChange` 被用于刷新 `isFlying`（按 F 切换飞行后 HUD 状态可能滞后）属 HEAD 存量问题，登记 `Docs/TODO/bugfix-optimization-plan.md`，不在本次顺手改；`deploy/.env` 阈值 1800s 保留（尊重暂存内容）并在交接块提示用户确认。

## 影响范围

- 三维模块加载：`moduleResourceLoader` 遮罩归属与进度/阶段写入；人物漫游启动/取消/销毁/模型装载；动画状态机切换；路线漫游启动与模型 Blob 缓存。
- 地名搜索：`runSearch` 并发/清空时序；不影响网络参数、配额预检与后端接口。
- 移动端视口：iOS Safari 捏合手势拦截范围（地图画布与表单控件仍豁免）。
- 配置与文档：`deploy/.env` 阈值口径、`identity-auth-security.md` 配置说明、README/CHANGELOG/TODO/结构树与过程日志版本口径统一为 V3.7.40。

## 实施步骤

1. `moduleResourceLoader.ts`：新增模块级 `activeOwnerTokens`，会话 `start()` 登记令牌，`closeMask` 仅在令牌仍为当前时 `hideLoading(owner)`，`reportFileProgress`/`setStage` 增加令牌校验。
2. `usePlayerController.ts`：新增 `starting` 标志，`isActive || starting` 守卫，`finally` 复位。
3. `playerController.ts`：`init` 的 `catch` 保护 `destroy()`；`destroy()` 先复位自身状态，场景相关清理按 `viewerAlive` 容错。
4. `playerModelLoader.ts`：记录 `addedToScene`，异常路径移除已挂入的 primitive 并释放 Blob URL。
5. `AnimationSystem.ts`：新增 `detachRuntime`，替换 `playByName` / `play(force)` / `switchLocomotionSet` 中的裸 `remove`。
6. `LocationSearch.ts`：新增 `searchSeq`，在配额预检、结果回填、`catch` 与 `finally` 处校验；`clearSearch` 与关键词清空分支递增。
7. `firstPersonFlyController.ts`：`startFly` 增加 `_loadingSession` 守卫；取消瞬间释放 Blob URL。
8. `mobileViewportLock.ts`：新增 `gesturestart/gesturechange` 拦截与清理；测试桩补充 `event.target` 并新增 2 项断言。
9. 回归测试补充：`moduleResourceLoader.test.ts` +1（同 owner 会话接管）、`locationSearchCollapse.test.ts` +1（清空后迟到响应）、`playerControllerFixes.test.ts` 动画用例改为 remove 同步派发 `animationRemoved` 并断言主动切换不触发嵌套切换、`mobileViewportLock.test.ts` +1（iOS 手势）。
10. 文档/版本：README 三处、CHANGELOG 合并条目、`project-structure.md`（补录 `cesium-module-loading` 日志与本日志、过程日志版本标注）、`frontend-structure.md`（版本注释改为 V3.7.40 并补新测试说明）、`Docs/TODO/README.md`、`Docs/TODO/bugfix-optimization-plan.md`、`Docs/Architecture/identity-auth-security.md`、5 篇过程日志加归并说明；`deploy/.env.local` 补尾换行。

```mermaid
flowchart TD
  subgraph 遮罩归属["moduleResourceLoader owner 令牌"]
    S1[会话A start] --> M1["activeOwnerTokens.set(owner, tokenA)"]
    S2[同 owner 会话B start] --> M2["set(owner, tokenB) 接管"]
    M2 --> F1[会话A finish / report]
    F1 --> C1{"tokenA 仍是当前?"}
    C1 -- 否 --> N1[仅复位本地 active<br/>不 hideLoading / 不写进度]
    C1 -- 是 --> H1[hideLoading owner]
  end
  subgraph 交界清理["人物漫游 / 路线漫游 重入与销毁"]
    G1[startPlayer / startFly] --> G2{"isActive || starting<br/>或 _loadingSession?"}
    G2 -- 是 --> G3[忽略重复触发]
    G2 -- 否 --> G4[进入加载]
    G4 --> G5[取消 / Viewer 销毁]
    G5 --> G6["destroy 容错 + detach 已挂模型<br/>+ revoke Blob URL"]
  end
  subgraph 动画事件["AnimationSystem animationRemoved"]
    P1[playByName 切换] --> P2[detachRuntime<br/>先清 entry.runtime]
    P2 --> P3[activeAnimations.remove]
    P3 --> P4["animationRemoved 同步派发"]
    P4 --> P5{"entry.runtime === evt?"}
    P5 -- 否, 主动切换 --> P6[忽略, 不递归切换]
    P5 -- 是, 自然播完 --> P7["onAnimFinished 推进状态机"]
  end
  subgraph 检索时序["LocationSearch 检索代次"]
    Q1[runSearch] --> Q2["seq = ++searchSeq"]
    Q2 --> Q3[await ensureApiQuota / fetcher]
    Q3 --> Q4{"seq === searchSeq?"}
    Q4 -- 否 --> Q5[丢弃过期响应<br/>不复位新 loading]
    Q4 -- 是 --> Q6[回填 items / 收尾 refreshQuota]
    Q7[clearSearch / 清空关键词] --> Q8[searchSeq++ 使在途请求过期]
  end
```

## 性能指标

未实测（缺陷修复均为边界时序与容错，不改变正常路径复杂度；`detachRuntime` 对 `actions` 的遍历为个位数条目）。

## 测试方案

### Agent 已执行

- `cd frontend && npx vitest run`：**101 files / 777 tests passed**（新增 3 项 + 动画断言）。
- `cd frontend && npx vue-tsc --noEmit`：退出码 0。
- `cd frontend && npx eslint <本次改动与新增前后端/测试文件>`：零输出通过。
- `cd backend && python -m unittest tests.test_net_guard`：**2 tests OK**。
- 门禁：`python Scripts/CheckStructureTree.py`、`CheckConfigRegistry.py`、`CheckDocumentation.py`、`CheckDomainDeps.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`、`CheckVueParadigm.py` 全部通过（结果见交接块）。

### 待用户实机验证

1. 人物漫游：启动后取消/再次启动、连续快速点击启动按钮，仅出现一个进度遮罩且不被旧加载关闭；取消后可再次启动。
2. 人物漫游（实机 WebGL/Rapier）：行走贴地不悬空、可爬坡不穿地；第三人称按 WASD 朝向正确、无 90° 偏转；跳跃/落地动画切换无僵直与抖动。
3. 风场 / 路线漫游 / 面状航线 / 流体淹没：加载期间 HUD 显示实时字节与阶段、取消按钮可中止并提示；重复点击启动不会出现遮罩提前消失。
4. 移动端（iOS Safari 与微信）：双击文字/空白不放大整页，双指在非地图区不放大整页；地图画布可双指缩放；输入框可正常选字。`gesturestart` 行为需 iOS 真机确认。
5. 地名搜索：清空关键词瞬间若检索仍在进行，结果不会回填；连续切源/翻页时 loading 不闪烁；高德默认源、自动折叠、捕获阶段外部收起、白卡视觉按既有验收步骤复查。

## 变更文件清单

| 文件 | 说明 |
|---|---|
| `frontend/src/domains/cesium/utils/moduleResourceLoader.ts` | owner 会话令牌：旧会话不关闭新遮罩、不写过期进度/阶段 |
| `frontend/src/domains/cesium/modules/player-controller/usePlayerController.ts` | 加载期 `starting` 重入守卫 |
| `frontend/src/domains/cesium/modules/player-controller/playerController.ts` | `init` 清理容错；`destroy` 在 Viewer 已销毁时安全复位 |
| `frontend/src/domains/cesium/modules/player-controller/utils/playerModelLoader.ts` | 就绪失败/取消时移除已挂入场景的模型 |
| `frontend/src/domains/cesium/modules/player-controller/systems/AnimationSystem.ts` | `detachRuntime`：主动切换动画不再被误判为播完 |
| `frontend/src/domains/ol/search/components/LocationSearch.ts` | `searchSeq` 检索代次，丢弃过期响应、避免旧请求复位新 loading |
| `frontend/src/domains/cesium/modules/route-fly/firstPersonFlyController.ts` | 加载期重入守卫与取消瞬间 Blob URL 释放 |
| `frontend/src/utils/mobileViewportLock.ts` | iOS `gesturestart/gesturechange` 兜底拦截与清理 |
| `frontend/tests/cesium/moduleResourceLoader.test.ts` | 新增「同 owner 会话接管」回归 |
| `frontend/tests/cesium/playerControllerFixes.test.ts` | 动画用例模拟 `animationRemoved` 同步派发并断言无嵌套切换 |
| `frontend/tests/ol/locationSearchCollapse.test.ts` | 新增「清空后迟到响应不回填」回归 |
| `frontend/tests/ui/mobileViewportLock.test.ts` | 新增 iOS 手势拦截断言 |
| `deploy/.env.local` | 文件尾补换行 |
| `README.md` | 版本三处统一 V3.7.40，版本表合并为 3 行（V3.7.40/39/38） |
| `Docs/Guide/CHANGELOG.md` | V3.7.40–V3.7.44 五条合并为单一 V3.7.40 条目 + 版本归并说明 |
| `Docs/Guide/project-structure.md` | 补录 `cesium-module-loading` 日志与本日志；过程日志版本标注改归并口径 |
| `Docs/Guide/frontend-structure.md` | 版本注释统一 V3.7.40；补录新回归测试 |
| `Docs/TODO/README.md` | 移动端缩放方案状态版本改为 V3.7.40 |
| `Docs/TODO/bugfix-optimization-plan.md` | 记录审查旁发现（`onGroundChange` 刷新 `isFlying`）与 `deploy/.env` 阈值口径 |
| `Docs/Architecture/identity-auth-security.md` | 同步 `PRESENCE_IDLE_CHALLENGE_SECONDS` 部署值 1800 的说明 |
| 5 篇过程日志 | 文首各加一行「归并至 V3.7.40（过程编号保留追溯）」 |
| 本日志 | 审查、修复、验证与交接记录 |

## 遗留与风险

- **`deploy/.env` 阈值变更需用户确认**：`PRESENCE_IDLE_CHALLENGE_SECONDS` 300→1800（30 分钟）在暂存区中无对应日志，本次按「尊重暂存内容」保留并同步安全文档；若属误改，回退为 300 即可（`.env.example` 与代码默认仍为 300）。
- **`usePlayerController.ts` `isFlying` 刷新时机**（HEAD 存量）：按 F 切换飞行只触发 `isFlying` 内部状态，宿主 `isFlying` ref 仅在 `onGroundChange` 时同步，界面飞行态标签可能滞后；已登记 TODO，未在本次修改。
- 人物漫游 `spawnHeight` 为 0 时语义由 `|| 500` 改为 `?? 500`（允许显式传 0），与旧行为不同但更符合参数语义。
- 三维模块加载遮罩、移动端触屏与 iOS `gesturestart`、白卡视觉均未在真实浏览器/真机验证，见「待用户实机验证」。

## 🔁 交接块
- **本次版本**：V3.7.40（2026-12-17；本批暂存区整合为唯一版本）
- **任务等级**：L2
- **一句话结论**：完成暂存区（47 文件）Code Review，修复 7 类边界缺陷（遮罩会话归属、漫游/路线重入、销毁容错、模型清理、动画误判播完、检索过期响应、iOS 捏合）并同步文档与结构树，版本统一为 V3.7.40。
- **改动文件**：见上方「变更文件清单」。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-17/2026-12-17-v3740-staged-review-and-consolidation.md`
- **门禁结果**：CheckStructureTree ✅ / CheckConfigRegistry ✅ / CheckDocumentation ✅ / CheckDomainDeps ✅ / CheckUiConventions ✅ / CheckVersionConsistency ✅ / CheckVueParadigm ✅；`vue-tsc --noEmit` ✅；ESLint ✅；Vitest 101 files / 777 tests ✅；后端 `test_net_guard` ✅
- **待用户操作**：① 确认 `deploy/.env` 的 `PRESENCE_IDLE_CHALLENGE_SECONDS=1800` 是否符合预期；② 按「待用户实机验证」5 步在浏览器/触屏/真机复验；③ 确认无误后自行 `git add -A && git commit`（Agent 未执行任何 Git 写操作）。
- **遗留与风险**：`isFlying` 宿主同步滞后（已记 TODO）；WebGL/Rapier 漫游与移动端真机待验收；`deploy/.env` 阈值口径待确认。
- **下一步建议**：实机复验人物漫游碰撞/动画与 iOS 手势；若需补齐 `isFlying` 同步，可在 `playerController` 增加 `onFlyChange` 回调并在 `usePlayerController` 订阅（`InputSystem.ts` 的 `toggleFly` 分支）。

**Commit message**：

```text
V3.7.40

summary:
暂存区批量整合：本地 Docker AI 网关、移动端整页缩放锁、三维模块统一进度遮罩与人物漫游碰撞/朝向修复、地名搜索折叠/高德默认/UI 重构，并修复边界时序缺陷

1、- 本地 Docker AI 宿主播关：deploy/.env.local 开启 AGENT_ALLOW_INSECURE_BASE_URL 并注明 host.docker.internal 用法，core.net_guard 将 host.docker.internal 识别为回环并补回归测试
2、- 移动端整页缩放锁：viewport 固定缩放 + pointer:coarse 设备拦截双击/双指整页缩放（地图/表单豁免，补 iOS gesturestart/gesturechange），main.ts 挂载前安装
3、- 三维模块资源加载接入统一 HUD 实时字节/阶段进度与取消（风场/人物漫游/路线漫游/面状航线/流体淹没，修正无人机模型路径，新增 moduleResourceLoader 与 owner 会话令牌避免旧会话关闭新遮罩）
4、- 人物漫游修复：去除每帧 +5m 拉回改为 -3m 防穿地兜底、碰撞网格改为 1km/2km 并修正三角网 +Y 法线、修正列主序旋转矩阵与相机偏转、动画改为集合级 animateWhilePaused + 单活跃 runtime 且先解绑再移除避免误判播完，补充重入守卫、销毁/模型清理容错
5、- 地名搜索默认高德（海外 nominatim）、选中结果自动折叠失焦与再聚焦无感展开、一键清空/Esc/捕获阶段 pointerdown+focusin 外部收起、统一 .search-results-card 白卡与服务源胶囊/勾选菜单（消除 9 处硬编码色值），新增检索代次丢弃过期响应
6、- 审查修复与文档同步：路线漫游重入守卫与 Blob 释放；deploy/.env 僵尸检测空闲阈值 300→1800 并同步安全文档；README 三处与 CHANGELOG 合并为唯一 V3.7.40，结构树/TODO/过程日志口径统一
7、- 回归：前端 101 files / 777 tests、vue-tsc、ESLint、后端 test_net_guard 与全套门禁通过
```
