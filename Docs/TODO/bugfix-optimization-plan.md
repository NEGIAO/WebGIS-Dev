# 修 Bug 与优化规划（2026-07 · 滚动维护）

> 状态：规划定稿，按优先级滚动执行；每完成一项在本文勾选并链接维护日志。
> 盘点方法：全库 TODO/FIXME 扫描 + `tsc --noEmit` 全量 + 近日维护日志「待实机回归/风险」归集 +
> 大文件统计 + 后端安全面走查。基线版本 V3.4.37（2026-07-26）。
> **2026-07-26 合并**：原并行会话的 `archive/next-sprint-bugfix-and-optimization.md`（属性表 B1–B6 + 容器/架构 O 项 + Phase 3）
> 已全量并入本文（B 簇 → P0-4，容器二轮 → P3-1，T2 分域/门禁 CI → P3-3/P3-4，性能项 → P2-4/P3-5/P3-6），
> 该文件已迁 `archive/`（V3.6.37）。本文为**唯一**滚动修复优化规划（Force_command §2.5 指定登记处）。

---

## P0 — Bug 与回归风险（先做，1 个工作日内）

### 2026-12-17 暂存区 V3.7.40 审查旁发现（未顺手改，待确认/可单独立项）

- [x] **人物漫游飞行 HUD 状态滞后（HEAD 存量）**：`frontend/src/domains/cesium/modules/player-controller/usePlayerController.ts` 把 `player.onGroundChange` 当作飞行态刷新入口（`isFlying.value = player.getIsFlying()`），但 `InputSystem.applyAction('toggleFly')` 直接改 `c.isFlying` 不触发 `onGroundChange`，玩家按 F 切换飞行后宿主 `isFlying` ref 可能不更新。建议在 `playerController` 新增 `onFlyChange` 回调并在 `toggleFly`/`reset` 处派发，宿主订阅之。**2026-12-18 已修**：`playerController` 新增 `onFlyChange`/`setFlying`，`InputSystem` 改调 `setFlying`，`usePlayerController` 订阅；`frontend/tests/cesium/playerFlyState.test.ts`。
- [ ] **在线僵尸检测空闲阈值口径不一致**：`deploy/.env` 被调为 `PRESENCE_IDLE_CHALLENGE_SECONDS=1800`（30 分钟），而 `deploy/.env.example` 与 `backend/config/catalog.py` 默认仍为 300（5 分钟）。V3.7.40 审查按「尊重暂存内容」保留 1800 并同步 `Docs/Architecture/identity-auth-security.md`；请用户确认是长期生产基线（则同步 `.env.example`/catalog 默认或在文档固定说明）还是误改（回退 300）。**2026-12-18 已登记**：见下文「2026-12-18 配置口径与行为决策台账」#3。
- 日志：[2026-12-17 V3.7.40 暂存区审查与版本归并](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-staged-review-and-consolidation.md)

### 2026-12-17 本地 Docker AI 助手宿主网关联调（V3.7.40，已收口）

- [x] 本地个人 Key 网关 `http://127.0.0.1:3425/v1` 在 Docker 后端容器内不可达（容器内 127.0.0.1 指向自身）：`deploy/.env.local` 开启 `AGENT_ALLOW_INSECURE_BASE_URL=true` 并注明改用 `http://host.docker.internal:3425/v1`；`core.net_guard` 将 `host.docker.internal` 识别为回环 host，保持生产 false/https 护栏不变。
- [x] 新增 `backend/tests/test_net_guard.py` 回归；后端 417 passed + 24 subtests，实测 user-config/models/chat 全 200。
- [ ] 待用户实机：前端把 Base URL 改为 `http://host.docker.internal:3425/v1` 后保存并发起对话；前端保存失败仍乐观显示“个人 Key 已启用”的状态一致性问题另立 L2。
- 日志：[2026-12-17 本地 Docker AI 宿主网关联调修复](../LLM_record/26-12/2026-12-17/2026-12-17-local-docker-ai-host-gateway-fix.md)

### 2026-12-15 暂存区审查旁发现：云画质回归断言与预设不一致（HEAD 存量）

- [x] ~~`frontend/tests/cesium/cloudRenderBudget.test.ts` 的 `smooth.layer0Coverage` 断言期望 `0.28`，而 `cloudQualityPresets.ts` 当前 `smooth` 预设为 `0.20`（HEAD V3.7.36 提交态已不一致，非 V3.7.37 暂存区引入）。全量 `vitest run` 因此固定 1 项失败；需云画质负责人确认以预设还是断言为准后单独立项修复，本次审查不越权改动云观感参数。记录见 [V3.7.37 审查日志](../LLM_record/26-12/2026-12-15/2026-12-15-v3737-staged-review-and-consolidation.md)。~~ **2026-12-17 已修（V3.7.39）**：经用户确认 `0.20` 是主动优化的观感参数，保留 `cloudQualityPresets.ts` 的 `smooth.layer0Coverage = 0.20`、`balanced.layer1Coverage = 0.20` 不变，将 `cloudRenderBudget.test.ts` 断言由 `0.28` 改为 `0.2` 并加「用户主动优化，勿改回」注释；全量 `vitest run` 转绿。日志 [2026-12-17 遗留清理](../LLM_record/26-12/2026-12-17/2026-12-17-legacy-issue-cleanup.md)。

### 2026-12-17 Turnstile 注册链路修复与在线僵尸检测（并入 V3.7.39，已收口）

- [x] 注册页 Turnstile 线上无效排查与修复：根因 `deploy/.env` 缺 `TURNSTILE_*` 键导致 `mode=off`，且内联 widget 位于表单底部；已补齐 `deploy/.env` L1 键位并保持 `off`（真实 site key/secret 需用户配置），`TurnstileWidget` 默认居中模态层，发码时才弹出。
- [x] 注册校验加固：`RegisterView` 实时校验密码规则/两次密码一致/邮箱格式，未通过禁用发码按钮并在 `handleSendCode` 前置守卫；重置密码弹层加实时提示；注册提交不再申请/校验 `register` Turnstile 令牌（仅发码 `send_code` + 邮箱验证码）。
- [x] 在线僵尸检测：`OnlineUserTracker` 记录业务 API 活跃；5 分钟无业务 API → SSE/`ping` 下发 30s Turnstile 真人验证挑战；超时回收会话 token（多标签共享 token 仅撤销僵尸标签）；`/auth/me`、`/statistics/center` 改为不标活；`presence/ping`/`verify` 失效 token 返回 401 `SESSION_EXPIRED` 复用前端登出跳转。新增 2 个 L1 配置键。
- [x] 暂存区 Code Review 修复（并入 V3.7.39）：业务 API 活动取消待验证挑战并同步关闭前端弹层（含在途 ping 竞态保护与 `expires_in` 下限）；`/api/announcement/current` 与下载任务状态轮询改为只读依赖（新增 `require_login_readonly`），避免自动轮询刷新僵尸检测活跃时间。
- [ ] 待用户操作：在 `deploy/.env` 填真实 `TURNSTILE_SITE_KEY`、HF Secrets 配 `TURNSTILE_SECRET_KEY`，先 `TURNSTILE_MODE=log` 观察后切 `enforce`；实机验证注册实时校验、发码模态、5 分钟空闲弹窗/点击验证、30s 超时踢回 `/register` 与多标签行为。
- 日志：[2026-12-17 Turnstile 注册链路与在线僵尸检测](../LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md)

### 2026-12-17 僵尸验证成功率修复（并入 V3.7.39，已收口）

- [x] 线上截图（剩余 1 秒 + “人机校验暂不可用”）根因定位：① 弹层打开后才懒加载 Turnstile 脚本/配置，30s 窗口被加载耗时消耗；② 后端 `presence/verify` 调 Siteverify（HF 出网 `ConnectTimeout` 约 8s）期间挑战会被扫描协程超时回收，`complete_challenge` 又按当前时间二次判过期；③ 前端倒计时在等待后端响应期间继续归零并 `markExpired`。
- [x] 修复：`TurnstileWidget` 弹层挂载预热脚本与配置（不渲染挑战）；后端新增 `begin_challenge_verification`/`cancel_challenge_verification`、`expire_challenges` 跳过 `verifying`、`complete_challenge` 按 `submitted_at` 判定按时响应；前端提交期间冻结倒计时且不误过期。`test_online_presence.py` 僵尸挑战 10 项通过。
- 日志：[2026-12-17 僵尸验证成功率修复](../LLM_record/26-12/2026-12-17/2026-12-17-v3741-presence-verify-reliability.md)

### 2026-12-17 HF 版本号修复与 Turnstile 仅发码/僵尸验证内嵌门禁（并入 V3.7.39，已收口）

- [x] 线上 `/api/config/public`、`/api/info` 版本恒为 `V0.0.0`：根因 `.github/workflows/deploy.yml` 的 HF 归档未包含根 `README.md` 且只写 frontmatter 覆盖 `hf_deploy/README.md`，容器内 `/README.md` 无「当前版本 Vx.y.z」；已改为 `git archive HEAD README.md deploy backend frontend` 并在仓库 README 正文前追加 HF frontmatter，前后端版本读取同源恢复。
- [x] 登录误触发 Turnstile：前端 `handleLogin` 不再请求 `login` 令牌，后端 `login_user` 移除 `verify_turnstile(action="login")`，`LoginRequest` 移除 `turnstile_token`，`TurnstileAction` 仅保留 `send_code` / `presence_verify`；普通邮箱/账号与游客登录均只走既有节流和凭证校验。
- [x] 发码 Turnstile 全屏模态改为按钮上方内嵌门禁：`TurnstileWidget` 移除 `Teleport`/overlay，新增 `auto` 门禁模式与 `update:ready`/`takeToken`/`reset`；`useTurnstile` 新增 `createTurnstileGate`（持有令牌、消费后重建、过期/错误/超时清空与重试）；注册、绑邮、重置发码/重发按钮未通过挑战均 `disabled`；僵尸验证弹层仍懒触发 `presence_verify` 内嵌挑战。前端定向测试 14 项、后端 18 项通过。
- [ ] 遗留风险（待用户决策/外部排查）：线上 HF Space 日志显示 `challenges.cloudflare.com/turnstile/v0/siteverify` 出现 `ConnectTimeout`（约 8s），当前 `TURNSTILE_FAIL_CLOSED=false` 会 fail-open 放行发码/僵尸验证；需排查 HF 出网链路后再决定是否开启 fail-closed，直接开启会导致验证不可用时返回 503。
- 日志：[2026-12-17 HF 版本号修复与 Turnstile 内嵌门禁](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-hf-version-and-turnstile-inline.md)

### 2026-12-14 大数据导入性能与验收

- [x] 公共进度/取消/并发与期限、JSON Worker、OL 矢量分批/栅格采样与有界预览、Cesium GLB 流式获取/元数据切片、轻量样例、原居中 HUD 内进度已实现，见[专项方案](2026-12-14-large-data-import-pipeline-plan.md)和[实施日志](../LLM_record/26-12/2026-12-14/2026-12-14-large-data-import-pipeline.md)。
- [ ] 最终 HUD 与样例菜单视觉/触屏、设备 GPU/p95、不同压缩布局 TIFF 与复杂 KML/SHP/CSV 数据矩阵仍需人工验收。用户要求停止浏览器/非代码调试，最终只记代码验证；SDK 同步计算与超大压缩块解码尚不能完全抢占，不宣称任意规模不卡顿。

### 2026-12-14 导入任务收尾旁发现：KML 导出 lint 欠账（已清零）

- [x] `frontend/src/domains/common/layer-tree/actions/styledKmlExport.ts` 的 `sourceKey` / `packable` 初始赋值触发 ESLint `no-useless-assignment`：三条分支（`data:` / `blob:` / 烘焙渲染）都会给出键与载荷，空初值在每条路径上都被覆盖。改为**显式类型声明 + 提前返回**（`if (!rendered?.dataUrl) return { href: '' }`），同时去掉两处 `packable!` 非空断言，行为不变。
- 结果：`npx eslint src`（含 warning）**0 error / 0 warning**，全仓 lint 已无欠账。
- 导入 Pipeline 的 WebGL/大文件/触屏验收由[专项方案](2026-12-14-unified-data-import-pipeline-plan.md)与[全功能人工验收清单](2026-12-14-v3734-acceptance-test-plan.md)跟踪。

### P0-1 实机回归欠账（当日大改的验证闭环）⚠️ 最高优先
- **问题**：三层配置/前端 env 归一/三维分析/统一图层管理均只过静态验证（沙盒无 vite/uvicorn）。
- **清单**（合并版）：①启动日志 6 行「[配置]」摘要 + 旧 frontend/.env.local 自动清理；②admin 环境密钥徽章卡；
  ③3D 导入四类数据 → 卡片/TOC 双入口互通、矢量透明度反复 0↔100% 无衰减；④通视/限高两工具；
  ⑤`npm run build` 后 `grep -r "SUPER_USER\|SECRET\|SMTP_" dist/assets` 为空；⑥2D↔3D 往返无残留、2D TOC 零回归。
- **方案**：人工按单回归，发现问题即修（每 bug 单独日志）。验收 = 六项全绿后 git 提交推送，CI/Pages 构建通过。

### ✅ P0-2 `layerTreeBuilder.ts:389` tsc 真实错误 【已完成 V3.4.43 · 日志 2026-07-26-p0-fixes-batch.md】
- **问题**：`Property 'edit' does not exist on type 'StandardLayerCapabilities'` ——V3.4.9 编辑泛化时
  节点用了 `capabilities.edit`，但 `StandardLayerCapabilities` 接口未声明该字段（运行时正常，类型断裂）。
- **方案**：在类型定义补 `edit?: boolean`（连带核对 style/label 等同批字段是否齐全）；全项目 tsc 后仅剩 cesium 模块解析类环境噪音。
- **工作量**：0.5h ｜ **验收**：`tsc --noEmit` 业务代码零错误。

### ✅ P0-3 OAuth 内存 ticket 多 worker 隐患 【已完成 V3.4.43 · 方案 a 落库 · 同上日志】
- **问题**：`oauth.py` 一次性 ticket 存进程内存（配置架构计划已标注）；uvicorn 多 worker 或容器重启瞬间会导致
  回调换 ticket 失败（用户看到"ticket 无效"）。当前 HF 单 worker 未爆，属埋雷。
- **方案**（二选一，倾向 a）：a) ticket 落 SQLite 短表（复用 auth 库，TTL 120s + 启动清理）；
  b) 显式固定 `workers=1` 并在部署文档声明限制。
- **工作量**：a 约 2–3h ｜ **验收**：双 worker 压测下 OAuth 全流程通过；重启窗口失败率仅限秒级。

### P0-4 属性表 Bug 簇（B1–B6，并入自原 next-sprint 计划）

| # | 问题 | 现象/风险 | 修复思路 | 状态 |
|---|------|-----------|----------|------|
| B1 | featureId 依赖 `feature_${index}` 兜底 | 数据无稳定 id 的图层，行序变化后选中/高亮错位到别的要素 | `ensureStableFeatureId` 首次分配写回要素本体（OL setId+`_gid` / 普通对象镜像 properties），useAttrStore 兜底副本删除走归一化单点 | ✅ V3.4.56（07-27 对账补录，日志 2026-07-26-b1-stable-feature-id-writeback.md） |
| B2 | 数据集签名不含 geometry | 几何编辑后行 extent 不刷新 | revision 契约强制替换 | ✅ V3.4.40 |
| B3 | Shift range 多选透传未实测 | 属性表透传 mode='range'，下游 featureStyleStore 的 range 语义未验证 | 端到端五环静态核验全绿（表侧 displayRows 区间→批量 append→store range 追加契约）；顺修高亮查找器无扫描兜底缺口（MapContainer findManagedFeature 补 getId/`_gid` 退化路径）；实机 7 步清单待用户执行 | ✅ V3.4.59（日志 2026-07-27-b3-shift-range-verify-and-highlight-lookup-fix.md） |
| B4 | 3D 模式属性表视图筛选不可用 | 已有提示，功能缺失 | `useCesiumAttrViewExtentSync`（moveEnd+首帧，视域不可解/跨反经线诚实 null 降级）→ 容器双路 stop → 表格动态「范围不可用」态；并行撞车旧副本 `useCesiumAttrExtentSync` 已确认零引用且当前文件系统不存在，仅保留新名实现 | ✅ V3.4.62（收账核验，日志 2026-07-27-b4-cesium-view-extent-sync-closeout.md） |
| B5 | email_service 注释误导 | lru_cache 快照与注释不符 | 改注释 | ✅ V3.4.40 |
| B6 | statsField 不随图层记忆 | 切图层统计字段重置 | 组件内 Map 记忆 | ✅ V3.4.40 |

- 验收口径：每项修复附「复现步骤 → 修后表现」到日志；**B 簇全清后打 V3.5.0 小版本线**（属性表 + 配置 + 架构治理聚合里程碑）。
- 📌 状态（2026-07-27 V3.4.62）：**B1–B6 代码侧全清**。V3.5.0 打线前置条件 = B1（4 步）/B3（7 步）/B4（6 步）实机清单验证通过（见各日志），由用户冒烟后拍板。

### ✅ P0-5 Dependabot 自动合并策略冲突（V3.7.30 已修）

- **当前实现**：已删除自动合并 workflow，恢复 npm/uv 常规更新仅跟 major；安全更新不受该忽略规则影响。以下为历史问题与方案对比。
- **问题**：暂存区新增 `.github/workflows/dependabot-automerge.yml`（`gh pr merge --auto --squash` patch/minor）并移除 `.github/dependabot.yml` 的 `ignore` 块，等同于开启依赖自动合并；与 `Force_command.md` §12.7.1「禁止开启仓库级 auto-merge 或使用 `gh pr merge --auto`」及 §12.1「`allow_auto_merge=false`、机器人不自行合并」的事实基线冲突，且属 §2.3 部署面改动。
- **现象边界**：仓库 `allow_auto_merge` 仍为 `false` 时该 workflow 会因无法启用 auto-merge 而失败（噪音但无害）；一旦用户在 GitHub 设置中打开该开关，patch/minor 依赖将在仅有检查通过的情况下自动进入 `main`。
- **方案**（二选一，需用户明确选择）：
  - a) 保留自动合并 → 同步修订 `Force_command.md` §12.1 事实基线与 §12.7.1 禁令，并在 §12.4 增加「workflow 自合并」例外口径；
  - b) 撤销该能力 → 删除 workflow 文件并恢复 `dependabot.yml` 的 `ignore` 块（仅跟 major）。
- **验收**：文档禁令与仓库实际行为一致，`rg "pr merge --auto" .github/ Docs/` 结果与选定方案相符。

### ✅ P0-6 二维栅格 NoData 的指数写法字面量无法进着色器（V3.7.29 遗留修复，已解决）
- **问题**：V3.7.29 把二维栅格掩膜从「source 级 `nodata`」改为「style 表达式掩膜」，掩膜条件要写成 GLSL 字面量。
  OL 的 `numberToGlsl` 只给**不含小数点**的字符串补 `.0`，早期 `isGlslSafeNumber` 用 `/e/i.test()`
  一刀切跳过所有指数写法。float32 的 GDAL NoData 恒为 `-3.4028234663852886e+38`（尾数带小数点），
  被误判为「无法表达」→ 这类影像的 NoData 掩膜在二维静默失效。
- **修复**（V3.7.29 遗留修复）：读 OL 源码确认 `numberToGlsl(v) = s.includes('.') ? s : s + '.0'`，
  且 GLSL ES 3.00 支持 `e±nn` 指数字面量。`isGlslSafeNumber` 判据改为
  `s.includes('.') || !/[eE]/.test(s)`：只有尾数无小数点的写法（`1e-7`、`1e+21`，会被拼成非法
  `1e-7.0`）才跳过；float32 哨兵原样输出、可精确比较。单测改为断言哨兵生成掩膜且编译出的
  GLSL 合法。三维（JS 精确比较）与非地理参考 CPU 预览本就正常，口径现已统一。
- **历史处置**（V3.7.29 初版，已被上条取代）：曾在「用户改值」路径抛 `NODATA_APPLY_FAILED`、
  导入期 `console.warn`，并以单测锁定「不生成掩膜」；这些断言已随本次修复反转。
- **根治方案**：二维改回 **source 级 `sources[0].nodata`**（OL 在 `composeTile_` 里按原始值精确比较，
  不经着色器、与位深无关），style 只保留单波段色带与「多值 / 区间」这类 source 表达不了的规格。
  代价是改单值需要重建 source（需恢复 `createGeoTiffSource` + `getView()` 校验 + 重入令牌），
  且必须同时接回 OL 自动追加的 alpha 波段（`bandCount + 1`），否则「设了 NoData 但透明没了」。
- **工作量**：2–3h ｜ **验收**：float32 哨兵 NoData 的 DEM 导入二维后背景透明；
  `0`/`255`/`0-10` 三种规格行为与现状一致；`vitest run tests/raster` 全绿。

## P1 — 安全与稳定（本周内）

### ✅ P1-1 后端 CORS 全开收敛 【已完成 · 日志 2026-07-26-p1-cors-style-batch.md】
- **问题**：`app.py` `allow_origins=["*"]`（旁边躺着注释掉的白名单代码）；生产面直接暴露。
- **方案**：新增 L1 key `CORS_ALLOWED_ORIGINS`（登记 catalog + 根 .env.example，逗号分隔；空值=沿用 `*` 保持兼容），
  `app.py` 经统一 loader 读取；生产 HF Variables 配 Pages 域名 + localhost。
- **工作量**：1h ｜ **验收**：本地跨域正常；生产仅白名单来源可跨域；门禁脚本通过（新 key 已登记）。

### ✅ P1-2 tileset 透明度 × 材质模式合成收编 【已完成 · 同上日志：WeakMap 二元状态 + alpha 注入 shader/style + TRANSLUCENT 通道】
- **问题**：两者各写 `tileset.style`，语义"最后操作生效"（设计文档已标注一期妥协）。
- **方案**：`dataSourceDisplay.js` 内建 style 合成器（materialMode + alpha 二元生成），
  `applyTilesetMaterial` 改调合成器；元数据店补 `materialMode` 字段联动。
- **工作量**：2h ｜ **验收**：调透明→切材质→再调透明，两者叠加生效不互吞。

### ✅ P1-3 前端 console.log 清理 【已完成 V3.4.43：业务代码归零；useMapSwipeTest 定性 dev 工具保留（自带 eslint-disable）】
- **方案**：改 `console.warn/error` 或删除；开发期调试日志统一走带开关的轻量 logger（可选）。
- **工作量**：0.5h ｜ **验收**：`grep -rn "console\.log(" frontend/src` 为 0（构建产物更干净）。

### ✅ 后端 code review Bug 批次 14 项 【已完成 V3.4.53 · 日志 2026-07-26-backend-security-bugfix-batch.md】
- 验证码 `used=1` 误判→免验证码注册、OAuth ticket 先删后判致 GitHub 登录挂、`/monitor/logs/stream` 匿名可读日志/PII、
  非 ASCII `compare_digest`→500、`get_bool` fail-open、agent `top_p`/`extra_body` 未透传 + `stream` 覆盖、
  `temperature/top_p=0` 折叠、空间分析 500→400、泰森 2 点/共线、游客记录并发 UPSERT、验证码 30s 节流绕过、
  高德 IP 定位 URL 注入、`online_by_role` 在线管理员计数恒 0。**均无 schema/配置 key/文件增删**。

### P1-4 后端 code review 遗留安全/性能簇（V3.4.53 未纳入，需设计决策 / 行为变更 / 实机验证）
- ✅ **[P0 安全] 代理 SSRF 历史项已被替代（2026-12-12）**：当前后端通用代理与 GCJ 纠偏缓存对象已移除，S3/S4 不再作为当前仓库任务；保留方案中的历史分析，现行下载模块使用共享出站校验及鉴权/配额，不恢复 HF 代理路由。

- ✅ **[P0 安全] agent `override_base_url` 致平台 Key 外泄** 【已完成 V3.4.63 · L3 方案 `archive/agent-override-key-leak-plan.md`
  · 日志 2026-07-27-agent-override-base-url-key-leak-fix.md】成立面经逐行核实纠偏为 `/chat/completions` + `/models`
  两处（`/chat/default-proxy` 只接受 override_model 不成立；漏列的 `/chat/proxy` 无 Key 泄漏，其 SSRF 面归上一条）。
  落地：`_validate_override_base_url` 单点护栏（成对校验 fail-closed + 仅 https + 私网/回环拒绝，`_coerce_ip_literal`
  按 inet_aton 归一堵死 `2130706433`/`0x7f000001`/`127.1`/`0177.0.0.1` 绕过 + 可选 host 白名单默认关）、前端成对透传、
  新增两个默认即安全的 L1 key。单测 23/23 + 双门禁全绿；**实机回归待用户**。
- ✅ **[P1] Agent 配额 check-then-consume 竞态 + 可伪造 quota_subject** 【已完成 V3.7.6 · 日志 [2026-11-21-guest-identity-governance.md](../LLM_record/26-11/2026-11-21/2026-11-21-guest-identity-governance.md)】consume 侧原子扣减+封顶已在早期版本落地；伪造面 V3.7.6 收敛：服务端 HMAC 签发游客 token（/auth/guest/session，按 XFF末跳IP+UA 限频）+ 无 token 桶改 `H(末跳IP|UA)` 确定性派生，轮换 device_id 不再产生新桶。实机验证待用户。
- ✅ **[P1] `require_login` 的 `?s=1`/`X-Share-Mode` 分享模式旁路** 【已完成 V3.7.6 · 同上日志】`require_login` 删游客兜底恢复 fail-closed（401 `LOGIN_REQUIRED`）；11 个游客可达端点显式转 `require_api_access_or_guest_noconsume`（含方案外发现的 preferences/oauth-accounts 两个未登录挂载即调的 GET）；分享模式身份改走真实签发端点。
- ✅ **[P1] 游客 uid 无 device-id 时随机化** 【已完成 V3.7.6 · 同上日志】随机回退废除（`_build_guest_uid` 仅保留给在线 presence 去重并加限用警告）；无 token 桶 = `H(XFF末跳IP|UA)` 确定性派生；`guest_identity_records` 90 天保留期清理任务落地。
- ✅ **[P1] SMTP 明文保护已修（V3.7.30）**：465 使用 SMTP_SSL，其他端口经证书校验的 STARTTLS 后再 AUTH，TLS 失败直接终止。80 STARTTLS 与 465 隐式 TLS 均已完成真实握手；未发送认证凭据或邮件。
  回归：邮件 TLS 3 项单测通过；实际邮件投递仍需使用受控测试账号验收。
- ✅ **[P1] 损坏恢复锁外竞态** 【已闭环 V3.7.6 核验销项 · 证据见 [2026-11-21-admin-secret-masking.md](../LLM_record/26-11/2026-11-21/2026-11-21-admin-secret-masking.md) 遗留节】当前代码（2026-11-21 读码）：损坏检查已在 `_recovery_lock` 内（`db.py` `_db_connection` 拿锁后检查，`_attempt_db_recovery` 拿锁后再验一次，RLock 双保险）；`.dump`「行式导入丢换行」为过时描述——现行恢复管线把整个 dump 文件经 `sqlite3` CLI stdin 导入（`sqlite_recovery.py:_import_sql`），CLI 自身正确解析多行 TEXT 字面量，不存在 Python 行切分路径。
- ✅ **[P2 性能] SQLite 每请求新建连接 + 重复 DDL** 【已完成 V3.7.7 · 日志 [2026-11-21-sqlite-conn-reuse.md](../LLM_record/26-11/2026-11-21/2026-11-21-sqlite-conn-reuse.md)】线程本地连接 + 代际计数器（恢复/重建推进，所有线程丢弃旧连接）+ 四处热路径 DDL（api_keys/agent_chat/api_log/location）代际守卫；实施前审计 98 个开启函数零嵌套、`.close()` 3 处已处理（location close→rollback）。方案基于单 worker 前提（与 LOGIN_THROTTLE 同），多 worker 形态变化需重估。实机验证待用户。
- ✅ **[P2] 管理员 GET 回显 L3 明文 / 表浏览器裸 dump 密钥** 【已完成 V3.7.6 · 日志 [2026-11-21-admin-secret-masking.md](../LLM_record/26-11/2026-11-21/2026-11-21-admin-secret-masking.md)】`core/secret_masking.py` 统一掩码器；`/status`、`GET /{name}`、表浏览器 rows 全部掩码下发；明文改经新增 `GET /{name}/reveal` 逐 key 显式拉取（保留面板查看/复制 UX）；update/insert 增掩码占位值回写拦截（防 UI 误存掩码值静默污染密钥）；备份列表原已脱敏。实机验证待用户。
- ✅ **[P2] 管理员今日用量按 username 查而配额按 quota_subject 记**（已在 V3.7.26 修复，2026-12-13 对账销项）：`backend/api/api_management.py` `_get_user_today_usage_sync` 已改经 `guest_identity_records` 映射 `username → guest_uid` 后按配额主体查询，回归单测见 `backend/tests/test_api_usage_subject.py`。
- 验收口径：每项独立方案文档（SSRF / override / 表脱敏属 L3 需批准）→ 实施 → 实机回归 → 日志。

## P2 — 性能与体验（下周）

### ✅ P2-1 罗盘元数据【定性关闭 · 问题不成立】静态 import 链核验：compass-data.ts 与 twentyEightConstellations.ts（合计 ~4400 行）全 src 零引用——死文件不进任何 bundle，主包无此负担；清理归 P3-3 本机执行清单（Cowork 禁 rm）
- **问题**：`twentyEightConstellations.ts` 为纯数据文件，疑似打进主 bundle（罗盘非首屏功能）。
- **方案**：先 `npm run build -- --mode analyze` 定位 chunk；若在主包 → 转 JSON + 动态 import 随罗盘面板懒加载。
- **工作量**：1–2h ｜ **验收**：主 bundle 减 ~100KB+（以 analyze 报告为准），罗盘功能无回归。

### ✅ P2-2 矢量透明度扩 PolylineOutlineMaterialProperty 【已完成 · 日志 2026-07-26-p2-batch-and-session-handoff.md】
- **问题**：贴图/特效线材质（PolylineOutline 等）暂不参与透明度（一期防守跳过）。
- **方案**：`VECTOR_COLOR_TARGETS` 扩展 `PolylineOutlineMaterialProperty`（color+outlineColor 双缩放）；其余材质维持跳过。
- **工作量**：1h ｜ **验收**：带描边线数据透明度生效，贴图材质不破坏。

### P2-3 高德低级 API → 高级 API（faq 遗留 TODO）
- **方案**：对照官方文档梳理现用端点（搜索/逆地理/IP），切 v5 高级版并解析新字段；`Docs/TODO/OverPassApiIntegration` 一并评估。
- **工作量**：0.5–1 天 ｜ **验收**：搜索/定位功能等价或增强，配额消耗持平。

### 🔵 P2-4 属性表性能与体验（并入自原 next-sprint Phase 3；核心三项已于 V3.7.31 落地）
- ✅ `buildLayerDataset` 的 `searchText` 已惰性化（仅在存在搜索词时按需构建并缓存，`computeDatasetSignature` 改用属性直算哈希而不提前物化）；
- ✅ 列宽持久化至 `localStorage`（拖拽中不落盘、松手一次性写回，上限 50 图层 LRU 且对非法/超界值钳制 `[80, 600]`，禁用存储时静默降级）；
- ✅ CSV 导出已升级为「导出当前视图（筛选 + 排序）/ 导出全部行」双模式菜单（见 `AttributeTable.vue` + `UiPopover` / `UiMenu`）；
- ⏳ 横向列虚拟化（>50 列场景；当前全列渲染，保留待需）。

### ✅ P2-5 自定义 XYZ/MVT 刷新后 TOC 恢复（V3.7.30 已修）

- **当前实现**：自定义 URL 保持唯一源标识；配对元数据持久化并启动回灌，旧 URL 自动迁移，删除后清理旧键，保留 MVT 全关状态；双引擎避免重复 custom 底图。9 项回归通过，真实图源仍待验收。以下为历史问题。
- **问题**：XYZ 经注册表接入后，记录存会话态（刷新即清）+ custom 底图实例退位；但用户自定义 XYZ URL 若走旧持久化通道，
  F5 后地图仍渲染该层而「远程服务」TOC 分组消失，出现"看得见图层、管不了图层"的体验断层。
- **方案候选**：a) XYZ 注册信息持久化到 localStorage 并启动时回灌注册表；b) 明确 XYZ 属临时会话能力，刷新即失效并在 UI 提示。
  倾向 a（与 WMS/WMTS/ArcGIS 行为对齐），但涉及存储格式设计。
- **来源**：日志 [2026-08-25-remote-service-code-review-fixes.md](../LLM_record/26-08/2026-08-25/2026-08-25-remote-service-code-review-fixes.md) 遗留与风险节。

## P3 — 可维护性债（穿插进行，每次只拆一个）

### ✅ P3-13 后端版本展示三处不一致（V3.7.18 版本过期提醒任务顺带发现）【已完成 V3.7.26】
- `backend/app.py:632` `/api/info` 的 `"version": "0.1.0"` 硬编码；`backend/pyproject.toml:3` 同为 `0.1.0`（包版本，可保留）。
- 现 `/api/config/public` 已下发真实 `app.version`（Dockerfile 拷入 README 修复），`/api/info` 仍回旧值。后续统一改为 `app.version` 即可，避免在版本供数链路中出现两个口径。
- 本任务按 §2.5 未顺手改，留待独立 L1 处理。
- **V3.7.26 已修**：`/api/info` 改 `"version": app.version`，与 `/api/config/public` 同源（`_read_app_version`）。核验：`grep -n '"version"' backend/app.py` 仅剩 `app.version` 一处；`pyproject.toml` 包版本保持 `0.1.0` 不动（非发布版本口径）。
- **同批发现并修复的连带缺陷**：FastAPI 0.165 起 `include_router()` 改为延迟展开（`_IncludedRouter` 占位），原 `for route in app.routes` 只拿到 23 条占位/系统路由，`/api/info` 的接口清单**丢失全部业务路由**（实测真实 126 条）。已新增 `_iter_registered_routes()` 递归展开占位；`backend/scripts/check_app_import.py` 的同一缺陷一并修复（修复前门禁误报「核心路由缺失 `/api/auth/login`」）。回归单测 `backend/tests/test_api_info_route_expansion.py`。

### P3-1 巨型文件渐进拆分与 Vue 组件视图/逻辑分离（✅ 2026-11-14 已完成）
> **状态**：**✅ 已完成**。全仓 36 个有效逻辑行 `> 150` 的 Vue 组件均已完成「`X.vue`（DOM 模板 + 内联样式）+ `X.ts`（`class Instance` 逻辑实例层）」物理分离，且所有 `.ts` 实例层经功能域 Composable 拆分后全部控制在 `< 700` 行以内（`HomeView.ts` 375 行、`RegisterView.ts` 561 行、`CesiumContainer.ts` 587 行、`MapContainer.ts` 604 行、`FluidSimulationPanel.ts` 637 行、`LandingView.ts` 659 行、`CesiumAdvancedEffects.ts` 677 行、`FloatingAccountPanel.ts` 688 行、`LayerControlPanel.ts` 695 行）。
> **规范强调**：`.vue` 组件完整承担 DOM 组织（`<template>`）与样式（内联 `<style>`），仅剥离 `<script>` 到同名 `.ts` 文件，**不将 `<style>` 剥离为外部 `.scss` 文件**。详见 [`2026-11-13-vue-component-refactor-plan.md`](2026-11-13-vue-component-refactor-plan.md)。

### P3-2 cesium-navigation 内嵌包上游 TODO（tracking 场景 2 处 bug 注释）
- **定性**：上游遗留、仅实体追踪模式触发（项目暂未用 tracking）→ 挂起观察，触发时再修。

### ✅ P3-3 前端 T2 分域（2026-12-13 对账销项：目录分域与死文件已清理，仅剩同名 `dataImport/` 保留备忘）
- ✅ `frontend/src/utils/` 已完成分域（仅留 `index.ts` 兼容导出，实体迁入 `domains/common/utils/` 22 文件与 `domains/ol/utils/` 4 文件）。
- ✅ `frontend/src/composables/` 已全量分域消除（原 `composables/map/features/` 已分别归位 `domains/ol/` 与 `domains/common/`）。
- ✅ 死文件清理（P2-1 核验结论）：`assets/data/compass-metadata/` 两文件已从磁盘移除。
- 仅余：`ol/data-import`、`cesium/data-import`、`common/data-import` 因各有域前缀，不造成歧义，维持现状。

### ✅ P3-4 门禁进 CI（V3.7.30 已修）

- **当前实现**：PR workflow 已接入 7 项仓库门禁、9 项门禁 fixture 测试、ESLint（禁止告警）、vue-tsc、前端单测、构建和底图定义检查。以下为原始任务说明。
- `CheckStructureTree.py` + `CheckConfigRegistry.py` 加入 GitHub Actions（deploy.yml 前置 job，advisory→强制分两阶段）。｜ 1h

### ✅ P3-5 Cesium 库级代码迁 `src/lib/`（2026-12-13 · V3.7.32 D1 定界闭环）
- **决策**：采用方案 D1「边界定界闭环」——保留 `domains/cesium/modules/cloud/lib/` 与 `domains/cesium/vendors/cesium-navigation/` 于原地，以免破坏 `bundle-shaders.mjs` 构建链路与 `CheckDomainDeps` 隔离；各嵌入模块通过显式文件头及 `frontend-structure.md` 边界注释锁定独立职责，不再单列迁出任务。

### ✅ P3-6 TS 化推进（2026-12-13 对账销项）
- 2026-12-13 实测 `frontend/src/` 已实现 **100% TypeScript**（`.js = 0`、`.ts = 777`、`.vue = 82`），且 `npx vue-tsc --noEmit` 已接入 `.github/workflows/pre-check.yml` 强制门禁。

### ✅ P3-7 TOCPanel 拆解与 `Object.assign(this, ...)` 治理（2026-12-13 · V3.7.32 已实施阶段性拆分与混入清零）
- **已落地（V3.7.32）**：
  1. 彻底消除 `TOCPanel.ts`（4 处）、`LayerControlPanel.ts`（1 处）、`CesiumToolPanel.ts`（1 处）、`AdminControlPanel.ts`（1 处）中的 `Object.assign(this, ...)` 运行时隐式混入（全仓 `Object.assign(this, ...)` 清零），`AdminControlPanel.ts` 消除所有 `(this as any)` 强转；
  2. 将 `TOCPanel.vue` 中的上传/共享资源区与样式页签分别拆出为独立范式组件 [TOCUploadAndSharedSection.{ts,vue}] 与 [TOCStyleTab.{ts,vue}]，`TOCPanel.vue` 从 2059 行缩减至 1163 行，`TOCPanel.ts` 从 708 行缩减。
- **域边界现状**：`CheckDomainDeps` 持续维持 `TOTAL: 0`；`ControlsPanel.{ts,vue}` 已于 V3.7.32 从 `domains/ol/components/` 迁入 `domains/common/shell/`，其全部 2D/3D 扩展子面板均通过 `domainPanelRegistry` 由组合根 `HomeView.ts` 注册。

### ✅ P3-8 cesium.d.ts 83 个 any → 真类型（2026-12-13 · V3.7.32 已落地）
- **已落地（V3.7.32）**：`frontend/src/cesium.d.ts`（124 行全 `any` 声明）已收口为官方 `node_modules/cesium/Source/Cesium.d.ts`（v1.146.0）类型桥接，仅补充 `cesiumReady` / `ensureCesiumLoaded` / `CESIUM_BASE_URL` / `getActiveCesiumBaseUrl` 与 `default` 命名空间；运行时保持 `vite.config.ts` → `cesium-shim.ts` CDN 惰性注入零改动；同步修复 `planar-route`、`routeSerialize.ts`、`cesiumAdapter.ts`、`visibilityAnalysis.ts`、`cesium-navigation` 中暴露的真实类型问题与私有 API 守卫，全量 `vue-tsc --noEmit` 0 错误。

### ✅ P3-9 tsconfig strict:false → strict:true（2026-12-13 对账销项）
- 2026-12-13 核验 `frontend/tsconfig.json` 已开启 `"strict": true` 与 `"noImplicitAny": true`，且全量 `npx vue-tsc --noEmit` 为 0 错误。

### P3-10 存疑缺陷待实机复现（不施工，复现后升级 P 级）
- **罗盘旋转 90° / 文字倒置**：静态读码无法确认（`CompassManager.drawRadialText` 旋转逻辑为标注做法）；需实机复现后定性。
- **Cesium GPU 资源泄漏**：wind/fluid 生命周期静态审查为合理管理；需 DevTools 帧缓冲监控实机复现。

### ✅ P3-11 `registerCesiumTreePort.ts` 头注释过时（V3.7.1 顺带发现，只记不改）【已完成 V3.7.26】
- **问题**：头注释写「注册必须早于图层树首次渲染」，但实际由懒加载的 `CesiumContainer` 模块注册，从未满足该前提；V3.7.1 已将 `engineTreePort` 端口表改为响应式，此约束不再必要。
- **方案**：注释改为「端口表响应式，可晚于图层树首次渲染注册」。L1 微改。日志 `Docs/LLM_record/26-11/2026-11-14/2026-11-14-fix-cesium-draw-toc-registration.md`。
- **V3.7.26 已修**：注释改为「端口表为 shallowReactive（V3.7.1），注册可晚于图层树首次渲染——三维端口由懒加载的 CesiumContainer 模块注册」，并保留「`listRecords`/`buildGroup` 必须即时读取 Pinia 状态」的响应式约束。

### ✅ P3-12 注销后 SSE 停止（现行退出流程已核验）
- **问题**：`useAccountSecurityAndActions` 的 `handleLogout` / `forceBackToLogin` 调用 `useRealtimeStats().disconnect()`，该函数会把 `_dead` 置 `true`、清掉鉴权监听与轮询句柄；若用户停留在同一路由（不触发 `HomeView` 重挂载），SSE 不会以游客身份自动恢复，该用户在在线统计中静默消失直至刷新页面。
- **2026-12-12 核验**：当前 forceBackToLogin 始终导航 /register，离开 HomeView 时停止统计符合生命周期；再次进入 HomeView 后 onMounted 显式 reconnect，重置 _dead 并重新绑定监听。原记录的“注销后停留同一路由”前提不适用于当前标准入口；未新增假设性的身份切换接口。
- **后续边界**：如果将来产品新增“保留地图的原地注销”，应单独实现身份切换而不是复用永久 disconnect；这是未来入口的契约，不计当前标准退出流程缺陷。
- **核验方式**：读取退出入口、路由表与 useHomeLayerAndMapRouting 的挂载/卸载链路；真实多标签页在线计数仍未实机验证。

---

## 建议执行顺序

```text
Sprint 1（1 天）：P0-1 回归+修复 → 提交推送 → ✅P0-2 类型修复 → ✅P1-3 日志清理
Sprint 2（2–3 天）：✅P0-3 ticket 落库 → P0-4 B1/B3（联测类）→ B4 → P1-1 CORS 收敛 → P1-2 style 合成
Sprint 3（穿插）：P3-1 容器二轮（O1/O2 交替）→ P2-1 bundle 分析 → P2-2/P2-3/P2-4 → P3-3 分域 → P3-4 门禁 CI
```

- 冒烟回归（P0-1）中发现的任何回归**自动升为最高优先级**，逐条记录现象后即修。
- P0-4 B 簇全清后打 **V3.5.0** 里程碑（见 P0-4 验收口径）。

*完成一项 → 勾选本文 + 维护日志 + CHANGELOG；新增发现随时按 P 级插入。*

## 顺带发现登记(2026-07-26 · V3.4.54 前端加载性能会话,按 Force_command §2.5 只记不改)

- [ ] **V3.6 跨引擎 UI 统一（SidePanel 面板 Cesium 适配）**：`domains/common/shell/SidePanel.vue` 包含图层管理、绘制、路径规划、底图下载、罗盘等诸多面板，当前全部绑定 OL API，Cesium 模式下全部失灵。目标：各面板通过 MapCommandBus + 引擎 adapter 解耦，全局标识当前引擎（OL/Cesium），各面板自动切换行为。CesiumToolPanel 的已有功能也需纳入统一。属架构级专项，规划到 V3.6 实现。
- [ ] **后端 HF Space 国内不可达**(影响面最大):前端首屏已提速 79%,但国内用户登录/API/瓦片代理仍会失败。建议单独 L3 立项:后端可达性探测 + 降级策略(分享模式/游客只读)或多活方案;涉及部署面与预算,需用户决策。**V3.7.6 补记**：前端曾自加的第三方依赖（api.ipify.org 取 IP 挂在请求拦截器临界路径，被广告拦截/国内慢路径放大卡顿）已移除（日志 [2026-11-21-remove-ipify-critical-path.md](../LLM_record/26-11/2026-11-21/2026-11-21-remove-ipify-critical-path.md)），公网 IP 改由后端 XFF 承担——但 HF 可达性主因仍在，本项保持待决策。
- [x] **CHANGELOG 缺 V3.4.52 完整条目** ✅ 07-27 对账会话已补录（连带修复五会话连环撞号：48 空号注记、53′→55、54′→56、55′→57、56′→58 顺延补录，README 推进 V3.4.58，各日志头同步注记）
- [x] **P0-2 状态与代码疑似脱节** ✅ 07-27 复核销项:`edit?: boolean` 已在 `layerHelpers.ts:22`,全量 `tsc --noEmit` 实测 12 项错误全部为 cesium 模块解析环境噪音、业务代码零错误——修复已随后续提交落地,疑虑解除
- [x] ~~**`next-sprint-bugfix-and-optimization.md` 残留**~~（V3.6.37 已解：该文件迁入 `Docs/TODO/archive/`，未删除，符合 Force_command §2.4「只迁移不删除」；本文文首自述已同步改为「已迁 archive」）
- [ ] `frontend/stats.html`(1.8MB 旧分析产物)与本地 `frontend/dist/` 建议加入 .gitignore(仓库瘦身,CI 全新构建不受影响;用户 2026-07-26 已表态暂不处理,留档备查)
- [ ] tiles/(307MB PNG)长尾优化候选:WebP 转码/抽稀属大工程,按需加载已成立,收益后置
- [ ] **V3.5.17 审查遗留（2026-08-11 · 合并关账会话,按 Force_command §2.5 只记不改）· 日志 [2026-08-11-v3.5.17-consolidated-review.md](../LLM_record/26-08/2026-08-11/2026-08-11-v3.5.17-consolidated-review.md)**：
  - [x] ~~(优先级高) **Cesium 采样范围未接线**：`request-range-sample` 事件无监听方,滑杆范围回填链路未生效;`sampledRangeMap` 兜底被 -10m 截断(采样范围与滑杆下限耦合设计未完成)。需接线 `emitSetHeight`/`setSampledRange` 并复核设计~~ **2026-12-17 复核：已不存在**。CHANGELOG V3.5.32 记载「删除无人消费的 request-range-sample 采样链」，`frontend/src` 对 `request-range-sample` / `sampledRangeMap` / `setSampledRange` 均 0 命中，高程滑杆已改为 TOC 右键菜单内嵌（基座高±100m），本条自然关闭。
  - [ ] (需用户决策) **baimo 白膜样例 CDN 依赖**：`loadSampleBaimoTileset` 硬编码 `https://3dtiles.negiao.cc.cd/baimo/tileset.json`(个人第三方 CDN 非标准公开源,断供即失效);采样 `rootJsonUrl` 指向工程内不存在的 `./tileset/baimo/tileset.json`(静默降级)。去向:自托管 vs 移除样例入口
  - [x] ~~(需设计) **sampledRangeMap 全局共享**：多数据源场景范围互相覆盖(lastRange 覆盖新加载数据源的实际范围)~~ **2026-12-17 复核：已不存在**，`sampledRangeMap` 已随 V3.5.32 采样链删除，全仓 0 命中。
  - [ ] (需设计) **模型升降级语义不清**：`/api/agent/chat/completions` + `user_metrics.tier` 既当限额级别又当模型档位,探测时会切换模型(涉数据库结构,L3)
  - [x] (清理项·已闭环) **freeQuota 后 balanceData 语义失效**：默认 AI 免费化后 `quotaData` 恒 null,`ChatPanelContent` 余额展示逻辑失去意义(数据已不返回,展示未清,仅观感问题)。**V3.7.26 复核**：`grep -rn "balanceData" src` 0 命中，余额展示链路已随免费化移除
- [ ] **管理面板 SQL dump 导出**（2026-08-15 · V3.5.21 分页/CSV 会话遗留）：管理员「看整表」主线诉求已由分页 + CSV 满足；如需数据库备份格式（CREATE TABLE + INSERT），需后端新增 schema 导出端点（与 SQLite 方言耦合），待用户决策是否立项。
- [ ] **KML/KMZ 符号链路顺带发现**（2026-08-18 · V3.5.24 会话，按 Force_command §2.5 只记不改）：
  - [x] **`kmlParser.ts` 死代码仍含旧式编码判定**：零引用（GBK 误判缺陷与 textDecoder 同源），清理或同步新启发式。**V3.7.26 复核：已非死代码** —— `useGisLoader.ts:6` 已 `import { parseKmlBuffer } from '@common/data-import/parsers/kmlParser'`，编码判定与 textDecoder 共用同一启发式，缺口消失
  - [x] (2026-12-13 清理销项) **`decompressor.ts` 自带独立 `normalizePath` 副本**：`decompressor.ts` 与 `parsers/shp/datasets.ts` 已改为复用 `@common/utils/pathUtils` 的 `normalizePath` / `getExtension` / `getNameStem`，删除私有副本（并顺带消除 `decompressor.ts` 原 `/^\.?\//` 误剥 `../` 首点的隐患）。
  - [x] **`kmz` 类型未列入 `OPACITY_SUPPORTED_TYPES`**：TOC 中 KMZ 数据源无透明度滑杆（2026-08-08 已登记，待产品确认）。**V3.7.26 复核已闭环**：`cesiumLayers.ts` 的 `OPACITY_SUPPORTED_TYPES` 已含 `'kmz'`，并注明「KMZ 解包后同为 KML DataSource，透明度路径与 kml/geojson 同构」
- [x] **AdminControlPanel Globe 图标未导入** ✅ 2026-08-20 V3.5.24 合并会话销项：模板第 1250 行 `<Globe :size="16" />`（底图配置卡片标题）原本 script 导入清单无 `Globe`，运行时会告警 "Failed to resolve component: Globe" 且图标渲染为空。已在 `@lucide/vue` 导入中补 `Globe` 一行，修复生效。
- [x] **download_xyz 出站头未套用浏览器特征集** ✅ 2026-08-19 V3.5.24 零散修补销项：`download_xyz/tile_engine.py` `_fetch_tile_bytes` 已合并 `build_browser_headers_no_br()` + 白名单 Referer，三出站面对齐；pytest 34 passed
- [ ] **Cesium 本地化批次顺带发现**（2026-08-22 · V3.5.27 暂存区审查会话，按 Force_command §2.5 只记不改）：
  - [x] (已清理·2026-12-13 核验) **`public/cesium/index.js` + `index.cjs` 为误拷贝的 npm 包入口**：2026-12-13 实测磁盘已不存在（`MISSING`），死重已清除。
  - [x] (门禁盲区·V3.7.31 已修) **CheckConfigRegistry F2 对动态读取的 env key 失明**：`Scripts/CheckConfigRegistry.py` 现已提取 `publicRuntime.ts` 中 `positiveNumberEnv`/`csvEnv`/`boolEnv`/`strEnv` 传入的 `VITE_*` 字面量实参，并同步扫描 `frontend/vite.config.ts` 与 `vite.config.js`（共覆盖 25 个 `VITE_` key）；已在 `Scripts/tests/test_maintenance_gates.py` 补齐 2 项阻断回归用例。
  - [ ] (部署面) **`.env` 的 `VITE_CESIUM_ASSET_BASE_URLS` 勿填绝对路径**：绝对值（如 `/cesium/`）与子路径部署（`build:webgis-dev`，`VITE_BASE_URL=/WebGIS-Dev/`）组合时 Cesium 会请求 `<域名>/cesium/Cesium.js` 而 404。✅ 2026-08-22 已处理：`.env`/`.env.example` 置空走代码相对默认；本条保留作提醒——多处部署场景该 key 恒留空
  - [x] **云资源基址在 `./` 构建下同为绝对路径** ✅ 2026-08-22 续审会话统一治理销项：`publicRuntime.ts` 的 `ASSET_BASE_URL` 源头重定义为保留 BASE_URL 原始形态（'./' 保持相对），10 处消费方（ShareData/cloud-atmosphere/adcode/images/hf-logo 等）一次性对齐相对解析；已核验全部消费模式兼容尾斜杠形态
- [ ] **暂存区多批次归并（V3.6.17）顺带发现**（2026-10-14 · 按 Force_command §2.5 只记不改）：
  - [x] (已销项) **CE 层 7 个自相交几何（裁剪侧）** ✅ 2026-10-14 已修。根因是 `clipRingToRect`/`clipRingToTile` 用的是**单环 Sutherland–Hodgman**：环被瓦片边切成 k>1 块时它只能输出 1 个环，于是用一条沿裁剪线的退化桥把各块串起来，该桥与各块自身的贴边段**重叠** → 环沿同一条线被走两遍 → 自相交。（原判断「缺陷在 `unionRings` 合并产物里」**有误**：实测 10 个里 9 个 `needsUnion=false`，合并环节根本没跑；真正失效点在核心裁剪。）已新增 `clipRingToRectMulti`（半平面逐边裁剪 + 交点沿裁剪线排序两两配对 + 子链沿弦链式闭合），两仓库同步改，所有调用方改为按环数组消费；CE 非法几何 **10 → 3**。详见 [`2026-10-14-tdt-clip-multiring.md`](../LLM_record/26-10/2026-10-14/2026-10-14-tdt-clip-multiring.md)
  - [ ] (上游缺陷·记录项) **CE 层残留 3 个自相交几何（源数据侧）**：`31000001379373` / `31010102329187` / `31010102329194` 的环**完全落在瓦片核心内部**，两级裁剪一个点都没改动；把瓦片原始解码环（1462 个）单独导出后用 GEOS 校验，确认这 3 个在**源瓦片里就已经自相交**（自相交坐标与最终输出逐位相同），属天地图切片自带缺陷。若要输出 100% 合法几何，需新增一环修复（make_valid 式拆环）或在消费侧（dissolve/overlay/面积统计）加容错——**属产品决策**，且与仓库既有约定「标 `_topo_review=1`、不改几何」冲突，暂按 §2.5 只记不改
  - [ ] (已知偏差) **点/线层坐标转换与 mjs 有 ≤6.6cm 偏差**：前端 `tilePointToLngLat` 走 `globalTileToLngLat(round(tx*4096+x), …)`（对齐全局整数栅格 + 真墨卡托反算），mjs `pointToLngLat` 用瓦片内纬度线性插值且**不取整**。实测最大偏移：点层 BI 0.33cm / AD 0.18cm / BV 0.03cm（纯插值差），线层 AA 6.58cm / AB 4.94cm / AM 6.38cm / BK 4.74cm（裁剪引入小数坐标后被 `round` 量化）。要素数、顶点数与 union 几何完全一致，面积差 ≤0.000017%，远低于瓦片自身坐标量子（z16 ≈12.8cm）。如需与 mjs 严格逐位一致，改法是去掉 `tilePointToLngLat` 的 `Math.round` 并改用瓦片内线性纬度插值——**但那会把坐标精度从「精确」降到「近似」，建议维持现状**，此处仅备案
  - [ ] (整理项) **前端在 CE/AP/线层额外注入 `_layer` 属性**：mjs 不写该字段。属前端的可追溯性增强，不影响几何；若未来做「前端输出 == mjs 输出」的逐字节断言，需把它列入白名单
  - [ ] (需用户决策) **`.github/traffic.json` 混在本次暂存区**：该文件由 CI 自动生成（历史上有独立的 `chore: update traffic statistics [auto]` 提交）。本次归并提交若一并带上则与代码变更混在一起，是否剔除由用户执行 git 操作决定
- [x] **自定义图源 XYZ 检测器不识别 `{-y}` 模板** ✅ 2026-10-15 已修复：`frontend/src/domains/ol/tile-source/urlUtils.ts` 的 `looksLikeXYZTemplate(url)` 由 `/\{z\}/ && /\{x\}/ && /\{y\}/` 改为 `/\{[^{}]+\}/`——**只检测是否含 `{…}` 占位符，不再限定内部必须是 x/y/z**，兼容 `y={-y}`、`{-z}/{-x}/{-y}`、`{TileMatrix}/{TileCol}/{TileRow}` 等非标准 token；同步修正 `xyzSource.ts` 两处报错文案（"未检测到{z}/{x}/{y}"→"未检测到{…}"）。自定义腾讯式 URL 现可正确识别为 XYZ。`basemapConfig.ts` 的 `vector_tengxun_wgs` 注释同步更新。回归已用 esbuild 打包真实分类器 `detectCustomTileServiceKind` 实测：腾讯式(-y) 由 unknown→xyz、标准 {z}/{x}/{y} 仍 xyz、.pbf 仍 vector-tile、WMTS KVP(SERVICE=WMTS) 仍 wmts、无占位符普通页仍 unknown。
- [ ] **V3.6.20 暂存区整版审查顺带发现**（2026-10-17 · 按 Force_command §2.5 只记不改，日志 [2026-10-17-v3.6.20-staged-review-consolidation.md](../LLM_record/26-10/2026-10-17/2026-10-17-v3.6.20-staged-review-consolidation.md)）：
  - [ ] (需重设计) **TopBar 六导航钮移动端 36px 未达 40px 触屏基线**：`@media (max-width:768px)` 下 `.nav-btn` 锁 `36×36`，直接提 40px 则六钮在窄屏放不下（会溢出换行压塌导航条）。需先把次要按钮收进溢出菜单再统一 40px，属布局重设计非样式微调；本批仅落地页侧已补 `pointer:coarse` 档
  - [x] (2026-12-13 清理销项) **暂存区两件疑似多余资源**：`public/images/njnu-media/d-bg2_2.png`（542KB）与 `public/images/njnu-media/hero-ring-preview.html`（20.8KB）经全仓零引用核验后已从工作区移除。
  - [ ] (提醒项) **`.github/traffic.json` 再次混入暂存区**：CI 自动生成文件（同 V3.6.17 归并时登记的先例），归并提交是否剔除由用户决定
- [ ] **Cesium 绘制/测量完整化顺带发现**（2026-10-25 · V3.6.24 会话，按 Force_command §2.5 只记不改）：
  - [x] ~~(需用户决策·L3) **`ControlsPanel.vue` 承担双引擎侧栏 shell 职责却寄居 `@ol/components`**：该文件已被 `HomeView` 全局渲染，本次又新增 `engine` prop 与 `@cesium-domain` 面板异步引入，域归属与实际职责持续背离。建议迁至 `@common/shell/`（与 `SidePanel.vue` 同级）并同步结构树——属目录调整，须走 L3 方案批准~~ **2026-12-17 复核：已迁移**。`frontend/src/domains/common/shell/ControlsPanel.{ts,vue}` 存在、`@ol/components` 旧路径已不存在，结构树（`frontend-structure.md` L823-824）已登记；迁移由后续会话完成，本条关闭。
  - [ ] (能力缺口) **3D 侧仍不支持 `Ellipse` / 军标箭头族（`Arrow`/`WindArrow`/`BattleArrow`）/ `SelectEdit`**：本次已补齐矩形、圆、测高距、方位角，其余类型在 3D 仍返回 false 并由 HomeView toast 降级（与迁移方案 §5「非目标：不做 3D 高级图形」一致）
  - [ ] (近似实现·记录项) **3D 圆为 64 边形环近似**（`drawGeometry.circleRingLonLats`，与 Demo 一致），非真椭球圆；导出 GeoJSON 亦按 64 点环输出。若后续需要真圆渲染，应改用 `EllipseGraphics` 并单独处理贴地描边
  - [ ] (体验项) **测量记录清图不清记录**：与 Demo 行为一致（「清除」只清场景，「清空记录」单独按钮）。若产品希望清图时同步清记录，需在 `handleCesiumDrawAction('clear')` 内追加 `clearRecords()`
- [ ] **Cesium 图层样式 / 右键能力扩展顺带发现**（2026-10-25 · V3.6.25 会话，按 Force_command §2.5 只记不改）：
  - [x] (能力缺口·需立项) **3D 侧无属性表** ✅ 2026-10-25 V3.6.26 销项：新增 `CesiumAttributeTableDialog.vue`（只读表格 + 搜索 + 分页 + 行点击 flyTo），`collectEntityProperties` 从 `entity.properties` 提取，`attribute` 对矢量类开放
  - [x] (能力缺口) **3D 侧无要素编辑** ✅ 2026-10-25 V3.6.26 部分销项：绘制成品支持顶点拖拽（`startVertexEdit`），拖拽锁相机、松手提交并重算测量值；**导入矢量仍只读**（无写回通道），测高距/方位角含派生几何暂不开放
  - [x] (能力缺口) **3D 侧无 KML 导出** ✅ 2026-10-25 V3.6.26 销项：`buildKML` 输出 KML 2.2（Placemark + 统一样式 + XML 转义），`canExportKML` 对矢量类开放
  - [ ] (设计限制) **样式补丁仅覆盖纯色材质**：KML 自带的虚线 / 图标 / 贴图材质改色会丢语义，故跳过；如需按要素分级着色应做「样式规则引擎」而非颜色补丁
  - [x] ~~(设计限制) **绘制成品标注开关被测量开关覆盖**：右键「关闭标注」是单条临时态，`setMeasureOptions` 触发的全量重算会重置它（全局优先）。若产品要求持久化，需把单条标注状态并入 handle 并在 `refreshLabels` 中回放~~ **2026-12-17 复核：已失效**。`drawHandleRegistry.setLabelVisible` 已把 `{ label: { enabled } }` 合并进 `handle.presentation` 后再 `refreshLabels`，`effectiveLabel` 从 `handle.presentation` 解析并在刷新时回放；`setMeasureOptions` 只改 measure/showArea/showPerimeter，不再覆盖单条标注状态。

- [ ] **三维地形贴合后续观察**（2026-10-25 · V3.6.26 会话，按 Force_command §2.5 只记不改）：
  - [ ] (需真机) **地形贴合与顶点拖拽未实机验证**：依赖真实地形 provider 采样时序与鼠标拾取，Node 桩件无法覆盖，见日志 §12.7 复验清单
  - [ ] (能力缺口) **导入矢量不可编辑**：需先「转为绘制成品」或建立写回源文件通道，属独立立项
  - [ ] (设计限制) **顶点编辑不覆盖测高距/方位角**：载荷含派生几何（三角形顶点、正北参考点），改顶点需重算整条派生链
  - [ ] (设计限制) **属性表只读**：3D 侧无属性写回通道，开放编辑会造成「改了但没保存」的静默丢失
- [ ] **贴地统一化 P3 收尾**（2026-10-25 · V3.6.26 会话，方案 A 只做到 P2）：
  - [x] (V3.7.35·L3 P1) **源高程恢复和大图层地形切换**：记录 Entity placement Property/缺省态，GeoJSON/KML/SHP 不再预先以 `clampToGround` 改写源状态；贴地/重置分 250 Entity 执行，provider/图层代次变化时中止；TOC/adapter/store 全链路等待异步 reset。零海拔样本有效。回归见 [`Cesium 性能贴地实施日志`](../LLM_record/26-12/2026-12-14/2026-12-14-cesium-performance-grounding-rendering-implementation.md)。
  - [x] (V3.7.35·代码验证通过，真实 SDK/GPU 仍待验收) **KML 源高度与操作竞态补漏**：不剥除 altitudeMode/gx:altitudeMode/extrude；比较常量值避免每次重建 Property；三类拉伸图形补原参考快照；Tileset reset/手动滑杆使旧 fit 失效。用户指定测试/debug 交并行 Agent，本条仅表示实现已写入。
  - [x] ~~**`forceDataSourceClampToGround` 仍 export**：现已只被 `vectorGroundStrategy` 调用，可内联进策略并删导出~~ **2026-12-17 已删（V3.7.39）**：复核 `frontend/src` 零调用（策略实际调用 `forceEntityClampToGround(entity, Cesium)`，该包装只剩测试引用），从 `loaders/utils.ts` 删除死导出并改写注释指向 `forceEntityClampToGround`；`renderingRegressions.test.ts` 改调 `forceEntityClampToGround` 逐 Entity 断言。
  - [x] ~~**`terrainClampService` 仍 export `isTerrainEnabled`**：外部调用点已收敛到 `terrainReadiness`，可改为内部函数~~ **2026-12-17 已收敛（V3.7.39）**：函数体移入 `terrainReadiness.ts` 并改为模块内非导出，`terrainClampService` 改经 `isTerrainReady(viewer, Cesium)` 判定（对外语义不变），删除反向依赖。
  - [ ] **注册自检仍是 `console.warn`**：建议升级为开发期断言，并在结构树门禁里提示「能力表有、策略没有」的类型
  - [ ] (需真机) **贴地统一化未实机回归**：5 类数据导入 + 地形切换 + 高程滑杆需按日志 §13.5 复验

- [ ] **规范补强后续**（2026-10-25 · V3.6.24 会话，按 Force_command §2.5 只记不改）：
  - [ ] (自动化缺口) **「新建 `.js` 逻辑文件」仍靠人工勾选 DoD，无脚本可检出**：可新增 `Scripts/CheckNewJsFiles.py`，读取 git 暂存区新增文件（`git diff --cached --name-only --diff-filter=A`），命中 `frontend/src/**/*.js` 且不属白名单（`vite.config.js`、构建钩子、纯脚本）时告警并要求在交接块补动机说明。需先定白名单口径，属独立立项
  - [ ] (一致性维护) **§2.11 与 `dev-conventions.md` 摘要第 9 条为「压缩-展开」关系**：后续若修订 §2.11 措辞，须同步检查摘要，避免再次方向漂移（§10 已作要求，此处备案提醒）
  - [ ] (门禁可用性) **§11.2 红线自查命令存在两类误报**：① 未排除 `backend/.venv`（`.gitignore:90` 已忽略），直接执行会命中 `numpy` 的 `hermesub`、`uvicorn` 的 `start_keepalive`；② 红线 2 的 `xray` 与 Cesium 云层渲染参数 `xRay` / `maxRayDistance` 大小写不敏感冲突（12+11+5+3+2+2+1 处）。建议给四条命令统一加 `--exclude-dir=.venv --exclude-dir=node_modules`，并把 `xray` 收紧为 `\bxray\b` 或 `xray-core`

- [ ] **V3.6.24 归并审查发现**（2026-10-25 · V3.6.24 归并会话，按 Force_command §2.5 只记不改）：
  - [x] ~~(语义存疑) **矢量样式会把标注文字一并改色**：`dataSourceDisplay.applyVectorDataSourceStyle` 中 `entity.label.fillColor = fill`，深色底图上标注可能失去对比度。若确认应保留标注原色，删掉该分支即可；若确认要跟随主题，需同步评估 KML 图标标注~~ **2026-12-17 复核：已失效**。统一样式路径现只构造 fill/stroke 样式文档并调用 `applyCesiumEntityPresentation(..., { geometryLabels: false })`，不再改写 `entity.label.fillColor`；标注显隐由 `setVectorLabelVisible` 单独控制。
  - [x] (2026-12-13 对账销项) **`en-US` 相对 `zh-CN` 缺 204 个键**：2026-12-13 对 `frontend/src/locales/{zh-CN,en-US}/*.ts` 全量 21 模块键名比对，实测 `missingInEn = 0`、`missingInZh = 0`，中英文词条已完全对齐。
  - [x] ~~(设计限制) **全局测量开关覆盖单条标注开关**：`setMeasureOptions` 触发的全量重算会把 TOC 右键「关闭标注」的单条状态重置为全局值。注释已说明属预期，若产品要求持久化，需把单条状态并入 handle 并在 `refreshLabels` 中回放~~ **2026-12-17 复核：已失效**（同 L290：单条标注状态已并入 `handle.presentation` 持久化）。
  - [ ] (例外备案) **`Docs/Demo/DrawManager.js` 仍为 `.js`**：`draw_manager.html` 以 `<script src>` 直载、无构建链路，属 §2.11 明列例外。若要求全仓无 `.js` 逻辑文件，需为 Demo 引入编译产物或改为 `type="module"` + 构建步骤

- [ ] **Cesium 懒加载后续**（2026-10-25 · V3.6.25 懒加载修复，按 Force_command §2.5 只记不改）：
  - [ ] (需产品确认) **发版后旧 chunk 失效未覆盖**：生产部署新版本后，停留在旧页面的用户再切 3D 会因旧 chunk 已删除而失败（重试同一 specifier 也无济于事）。可解方案是捕获 `Failed to fetch dynamically imported module` 后提示并整页 `location.reload()`，代价是用户输入态丢失，需产品确认
  - [ ] (可调参) **重试上限 2 次 / 退避 150ms×n**：针对 dev server 重启与网络抖动设定；若线上 CDN 抖动更久，调 `maxRetries` 与 `wait()` 基数即可
  - [x] ~~(开发体验) **文件重命名后 dev server 模块图不失效**：本次 4 个 `.js → .ts` 重命名后，运行中的 Vite 仍持有旧路径，表现为 `Failed to fetch dynamically imported module`。建议加 `package.json` 脚本 `"dev:reset": "rimraf node_modules/.vite && vite --force"`（或 Windows 下 `cmd /c rmdir /s /q`），并在 `docs/Guide/dev-guide.md` 写明「重命名/移动源文件后必须重启 dev server」~~ **2026-12-17 复核：脚本已落地**（`frontend/package.json` `dev:reset` → `node scripts/reset-vite-cache.mjs`，CHANGELOG 已记录并补 `predev:reset`）；`dev-guide.md` 未单列重命名提示，留作后续文档小项。

- [ ] **URL z 语义一致性**（2026-10-25 · V3.6.25 视图转换修复，按 Force_command §2.5 只记不改）：
  - [ ] (需产品确认) **`getValidCoordinateParams()` 的 `z: 17` 兜底**：z 被 `validateViewZ` 判非法时硬编码回落 17（街道级），把「参数非法」静默表现为「跳到街道」。建议改为不注入 z、沿用当前视野；但会改变既有分享链接行为，需产品确认后再动
  - [ ] (启发式待评估) **首屏 `writeUrl:false` 分支无语义校验**：`setMapView(getCurrentMapView(), { writeUrl:false })` 不做 z 换算，任何非本应用生成的 URL（手改 / 旧链接）只要 `view=cesium` 就会被按米制解读（`MIN_CAMERA_HEIGHT = 1` 放行 4~30 的缩放级别）。候选判据：`view=cesium && 无 cv && z<=30` → 视为缩放级别并 `olZoomToCesiumHeight` 换算。属启发式，需与 `cv` 写入策略一并评估
  - [x] (已修复) **OL→Cesium 首切视野错乱** ✅ 2026-10-25 V3.6.25 销项：三处时序缺陷——① 换算输入取自未稳定的实时视图（Phase 5 之前是默认 zoom 4，动画中途是插值 zoom），改为 `isStartupViewSettled()` 判定 + URL 语义兜底；② Cesium 加载窗口内 OL 仍同步，用 `view=ol&z=<缩放级别>` 覆盖米制 z，改为 `isEngineSwitching` 冻结写回；③ 加载失败回滚只回滚 `view` 不回滚 `z`，改为快照无损还原。详见 `2026-10-25-cesium-view-convert-on-first-open.md`
  - [ ] (需产品确认) **`MIN_CAMERA_HEIGHT = 1` 偏宽松**：允许把 4 米当作合法相机高度，导致历史污染链接（`view=cesium&z=4.00`）无法自动纠正。若把下限抬到 ~50 m，污染链接会自动回落默认视野；但真实需要 20 m 视角的场景会被重置，属行为变更，需产品确认
  - [ ] (待清理) **历史污染 URL 需一次性恢复**：形如 `...&view=cesium&z=4.00&cv=...` 的链接修复后不会自愈（`cv` 存在，无法用启发式判定 z 语义）。恢复方式：进 3D 后手动缩放到正常视野让 moveEnd 重写 URL，或删除 `z` 参数重进

- [ ] **暂存区代码审计**（2026-10-25 · V3.6.25 归并前置审查 · 基准 `a1c58fc3`，按模板 D 输出 P0–P3）：
  - [x] (P1) **`isEngineSwitching` 异常路径未复位** ✅ 2026-10-25 V3.6.25 销项：原为手工置位/复位（仅加载失败与正常末尾两处），切换流程内多次 `await`（router.replace / 分块加载 / Precision 校正环）任一抛错即跳过复位 → `:url-sync-enabled` 恒 false → OL 拖动不再写 URL。已拆为 `runMapViewSwitch`（纯流程）+ `setMapView`（`try/finally` 保证复位）
  - [x] (P2) **URL 语义误读（本次审查新增发现）** ✅ 2026-10-25 V3.6.25 销项：`buildCesiumQueryPatchFromOl` 的 URL 兜底把 `z` 无条件当作 OL 缩放级别；当 URL 本身是 `view=cesium`（启动直达 3D / 重复请求同一视图）时其 `z` 是米制高度，小值（如 `z=20`）会被换算成数百米并写入 `lastOlToCesiumTarget`，随后 Precision 校正环按错误目标把相机推离原位。已在函数入口加语义守卫：`view=cesium` 时直接透传米制 z 并清空校正目标
  - [x] (P2) **地图实例未就绪被误判为「已稳定」** ✅ 2026-10-25 V3.6.25 销项：`MapContainer.isStartupViewSettled()` 在地图尚未创建时 `getView()` 为 `undefined`，原实现返回 `true`，调用方因此放弃 URL 兜底、退到默认相机高度（正是「过远」故障成因之一）。已补 `if (!mapInstance?.value) return false`
  - [x] (P3·已销项) **ESLint `no-useless-assignment`（本次审查新增发现）** —— `frontend/src/domains/ol/components/MapContainer.vue:1716` 的 `let reverseResult = null;` 初始值未被后续语句使用，`eslint` 报 1 error。判定为**既有问题**（本次改动位于 :2125，未触及该函数），疑为 ESLint 10 / `@eslint/js` 10 升级后新暴露。修复只需删掉 `= null` 初始值，但需先确认 catch 分支是否读取该变量（若无 catch 读取则安全）。按 §2.5 只记不改。预估 0.05 人日。**✅ 2026-11-03 复核销项**：该行现为 `let reverseResult;`（`catch` 分支赋 `null`），`eslint src/domains/ol/components/MapContainer.vue` 0 告警。
  - [x] (P2) **默认缩放 17 两处硬编码** ✅ V3.7.26 销项：新增 `DEFAULT_OL_ZOOM = 17` 于 `@common/url-state/urlConstants`，`useUrlParamStore.getValidCoordinateParams` 与 `useHomeEngineSwitch.readOlViewFromUrl` 统一引用；`grep -rn "DEFAULT_OL_ZOOM"` 命中定义 1 + 引用 2，两处裸 `17` 已清零。预估 0.1 人日
  - [x] (P2) **懒加载重试覆盖范围被高估** ✅ V3.7.26 销项（文档口径）：`useLazyModules.ts` 头注释补「默认 2 次 + 150ms×n ≈ 450ms 总窗口，仅覆盖毫秒级抖动」并显式列出两类不在覆盖范围的场景（Vite 预构建 full-reload → `npm run dev:reset`；发版后旧 chunk 404 → 需整页 reload，属产品决策未实现）。预估 0.1 人日（文档）/ 0.5 人日（含 reload，未做）
  - [x] (P2) **未稳定时改用 URL 坐标无留痕** ✅ V3.7.26 销项：`__zdebug` 门控的 `[zdebug][FWD OL→3D]` 增加 `viewSource: 'live' | 'url'` 字段，并注明「后者可能用旧坐标覆盖视野」。预估 0.1 人日
  - [x] (P2) **三处时序修复自动化回归** ✅ 2026-12-12：提取 resolveOlViewForConversion 并对真实 useHomeEngineSwitch 编排增加 8 项测试，覆盖启动未稳定、零/非有限坐标、加载期冻结、完整 query 回滚、replace 异常释放及 Cesium 米制高度边界；真实 GPU 视野仍待实机验收。
  - [x] (P3) **文档记录构建哈希易过时** ✅ V3.7.26 复核已闭环：`grep -rn "CesiumContainer-[A-Za-z0-9_-]*\.js" Docs/` 0 命中，写死的产物哈希已从 CHANGELOG 移除
  - [x] (P3) **浏览器错误文案匹配脆弱** ✅ V3.7.26 销项：`isTransientModuleFetchError` 注释补「匹配基于浏览器私有文案，属尽力而为；上游改文案后退化为不重试，不影响正确性、不会误重试」
  - [ ] (P3) **新增 expose 未进结构树描述** —— `MapContainer.vue:2125` 的 `isStartupViewSettled` 未体现在 `frontend-structure.md` 的 MapContainer 条目（该条目为一行概述、不含 expose 清单，不构成门禁漂移）。预估 0.05 人日。**V3.7.26 判定：不处理**——结构树条目按设计只写一行概述，逐个补 expose 清单会与其「目录树」定位冲突，且无门禁收益
  - [x] (卫生) **提交前清理 stat 缓存** ✅ V3.7.26 执行：提交前统一 `git add --refresh`，`--numstat` 为 0 的 stat-only 差异不再混入

- [ ] **3D Tiles 贴地与 TOC 动作后续**（2026-10-25 · V3.6.26，按 Force_command §2.5 只记不改）：
  - [ ] (待确证) **TOC 动作「无效」在静态链路中未找到断点**：已逐段核验 TOC → dispatcher → store → adapter → 场景，全部通过；判定很可能由「瓦片集沉入地形不可见」导致（对不可见对象改透明度无反馈）。若 V3.6.26 后仍复现，需用户回传控制台 `[cesiumLayers]` / `[CesiumContainer]` / `[贴地]` 前缀日志定位
  - [x] (V3.7.35·L3 P1) **0 m 海平面不能作为无效/未加载哨兵**：改按 terrain sampling 返回值有效性、Provider 请求状态与 Tileset 代次判定；数值 `0` 是合法地形高程，不能按高度值聚类后剔除。真实 Provider 混合海陆场景保留 P4 验收；自动回归覆盖 0m 地形将 16m Tileset 底座下沉 16m。
  - [ ] (P4·待真实 provider 验收) **provider 激活与目标区域可采样性的关系**：terrain sampling 以有效样本比例、采样结果与请求失败判定，并允许合法 0m；仍须用真实服务确认 availability、瓦片错误、稀疏有效样本和快速区域切换，不以高程值为 0 推断未加载。
  - [ ] (观测) **控制台噪音基线**：V3.6.26 为静默分支补了 `console.warn`，生产构建经 esbuild `drop: ['console']` 剥离，无线上影响；开发期若出现高频刷屏，说明对应分支被真实触发，应按日志修链路而非降级日志级别

- [ ] **模型/图层属性写入正确性**（2026-10-25 · V3.6.26，按 Force_command §2.5 只记不改）：
  - [ ] (已修复) **GLB 高程滑杆无效** ✅ V3.6.26 销项：根因为 `entity.model.height` 非 ModelGraphics schema 字段（1.146 构建实测无 `height`），改为写 position.z + heightReference 语义
  - [ ] (待排查) **同类「写不存在的属性」隐患**：本次只复核了 `ModelGraphics`。建议对全部 `entity.<graphics>.<prop> =` 赋值做一次 schema 比对（尤其 tif / imagery / gltf 分支），确认每个属性都在对应 Graphics 类的属性集中
  - [ ] (需产品确认) **GLB 是否允许下沉到地表以下**：能力表 `offsetRange.min = -20`，负 z 配 RELATIVE_TO_GROUND 会让模型沉入地下。若不应允许，把 min 调为 0 即可
  - [ ] (观测) **高程滑杆范围未随数据自适应**：GLB 固定 −20~200，对超高模型（>200 m）不够用；3D Tiles 走 `record.heightRange`（±100）。建议统一为「按 boundingSphere 半径比例推导」

- [ ] **3D Tiles 大面积 / 大起伏贴地优化**（2026-10-25 · V3.6.26 后，方案见 `Docs/TODO/2026-10-25-tileset-large-area-terrain-fit-plan.md`，**待确认后再动代码**）：
  - [x] (P0·已实施 V3.6.26) **目标函数由中位数改为分位数 + 面积加权** ✅ 默认 p75（嵌入率 50%→25%）、三路足迹面积权重、残余高差画像 `fitResidual` + 跨度 >50 m 主动 toast：模拟显示当前 p50 在 343 m 高差场景下嵌入率 50%、最大埋深 148 m；改 p75 可降到 25%。同时把残余高差写入 `record.terrainFitResidual` 并在 TOC 提示，把「单一平移无法完全贴合」显式告知而非静默接受。预估 0.5 人日
  - [x] (P1·已实施 V3.6.26) **区域化贴合** ✅ TOC 右键「贴合到当前视野」：`terrain-fit-view` 动作 + `GroundCtx.region` + `fitToTerrainInView` adapter，按视野内采样估算，命中 <8 点退回整幅：只对当前视野 / 框选范围内的采样点求偏移，新增右键「贴合到当前视野」；采样跨度收敛后现有估算已足够。预估 1 人日
  - [ ] (P2·需立项) **分区多 tileset 实例**：同 URL 加载 N 份 + `clippingPolygons` + 各自 modelMatrix，可近似消除局部失配；**关键未知项是瓦片内容是否重复驻留**（预计内存 N 倍），需先做内存实测再决定 N 与启用阈值。预估 3–5 人日
  - [ ] (P3·长期) **离线切分数据**：3d-tiles-tools 按空间切分并各自配准，彻底解决「一个 transform 管全图」，但改变数据契约，需与数据生产流程一并设计
  - [ ] (已排除) **零嵌入（offset = max(d_i)）与自定义着色器位移**：前者把误差全推给悬空（最大 343 m），后者需离线烘焙高度纹理且与白膜 CustomShader 抢同一槽位，风险过高

- [ ] **部署加固**（2026-10-25 · V3.6.26，按 Force_command §2.5 只记不改）：
  - [x] (已修复) **GitHub Pages Jekyll 丢弃 `_` 开头产物导致白屏** ✅ V3.6.26：构建侧 `chunkFileNames` 剥前导下划线 + `public/.nojekyll` + `deploy.yml` 根目录 `touch .nojekyll`
  - [ ] (待确认) **pages 仓库根目录 `.nojekyll` 是否真的落地**：workflow 已改为在根目录 `touch`，但若该仓库设了分支保护或被忽略规则拦截仍可能不生效。部署后应确认根目录出现该文件
  - [ ] (建议·控制台操作) **Cloudflare Rocket Loader 处于开启状态**：页面注入了 `/cdn-cgi/scripts/.../rocket-loader.min.js`，它改写 script 标签，与 ES Module / 动态 import 组合时易产生 `ERR_ABORTED` 类次生问题。建议对 `/WebGIS/*` 关闭 Rocket Loader
  - [ ] (可选) **产物命名约定**：现仅对 chunk 剥前导下划线，`assetFileNames`（css/图片）未处理。若后续出现 `_` 开头的静态资源，需同样处理

- [x] **下线专用 ships66 海图代理** ✅ 2026-10-25 V3.6.27：前端预设改用 `tileProxyUrl('http://g3.ships66.com/maps/one/{z}/{x}/{y}.png')` → `/proxy/{上游URL}` 通用代理；删除 `backendTilesUrl()` helper、tile-proxy 专用路由与文档配置项、vpn 侧 systemd `Environment` 与 nginx `location /tiles/`。线上验证：旧端点 404、新路径 3/3 `200 image/png`、其他代理未受影响。详见 `2026-10-25-ships66-proxy-removal.md`
  - [ ] (待发布) **前端 V3.6.27 需发布后才切到新路径**：后端端点已先下线，发布窗口内船舶网底图不可用（此前因 CF 缓存 404 本就不可用，无实质回归）
  - [ ] (待推送) **tile-proxy 仓库本地已提交未推送**（commit `27183ad`）：该仓库为 vpn 部署副本的上游来源，不推送会导致下次同步把专用路由带回来

- [ ] **瓦片下载节点接入**（2026-10-26 · 暂存批次，接口已实测可用但域名被拦）：
  - [x] (已解决) **`gis.negiao.cn` 备案拦截** ✅ 2026-10-26 V3.6.28：改用 **8443 非标端口**——拦截按 SNI（443）/ Host（80）判定且与来源地域无关（香港发起同样被拦），但**不覆盖非标端口**；实测 443 → 000（6/6），8443 → 200（3/3，约 0.65s），全链路建任务/轮询/下载 GeoTIFF 均通过。详见 `Docs/Architecture/download-service.md` §5
    - [ ] (临时性风险) **腾讯云节点为活动赠送、有效期一个月**，到期后下载功能整体失效；证书 Let's Encrypt 2027-01-24 到期。长期方案：ICP 备案 或 并入香港 VPS
    - [ ] (建议) 不要用 Cloudflare 橙云替代 8443：CF 回源必带原域名 SNI，`--resolve` 实验 3/3 复现失败（预期 522/525）
  - [x] (缺陷·已修) **远端路径 blob 错误体未解析** ✅ 2026-11-03 V3.6.40：新增 `frontend/src/api/blobError.ts` 的 `readErrorPayload`，主站 `client.js` 与下载节点 `download.js` 共用；blob 失败体先读文本再解析 `detail` / `detail_code`，MIME 判定放宽到 `/json/i`（原 `includes('application/json')` 漏 `application/problem+json`）。日志 `Docs/LLM_record/26-11/2026-11-03/2026-11-03-blob-error-and-secret-input-hardening.md`。原记录：`frontend/src/api/download.js` 的响应拦截器对 `responseType: 'blob'` 的失败响应直接读 `resp.data.detail`，而 blob 场景下 `data` 是 Blob，取不到 detail → 错误信息退化为「Request failed with status code 4xx」。状态码判定（`isQuotaExceeded`）仍正确。修法：仿 `api/backend/client.js` 的 `parseBlobError`
  - [x] ~~(缺陷·已记未修) **两条路径返回结构不完全一致**：`backendAPI` 会解包 `{code,data}` 信封，远端路径直接返回 `response.data`。当前本机后端已无 `/api/download/*`，无实际影响；若日后恢复需对齐~~ **2026-12-17 复核：前提失效**。V3.7.28 起下载管线已恢复主后端 `/api/download/*`，`api/download.ts` 默认走 `backendAPI`，远端分支同样 `return response.data`；后端下载路由直接返回 status/task_id/tasks 对象（无 `code/data` 信封），两路径均为原始 payload，结构一致。
  - [ ] (运维建议) **下载上游优先选国内源**：实测 2 片瓦片走 `tile.openstreetmap.org` 耗时 122s，而任务 TTL 仅 30 分钟；建议高德/天地图，避免大批量下载超时

- [ ] **管理端密钥框同类自动填充风险**（2026-10-29 · V3.6.32 顺带发现，按 §2.5 只记不改）：
  - [x] (缺陷·已修) **`ApiKeysManagementPanel.vue` 的「默认 AI API Key」为 `type="password"` 且未声明 `autocomplete`**：与 V3.6.32 修复的建筑抓取凭证框属同一类问题 —— Chrome 对 password 字段忽略 autocomplete，会把本站点登录密码填入；该面板一旦「填入并保存」，密码就会写进密钥表，形成真正的 L2 污染（本次事故中数据库未被污染，属侥幸）。修法：改 `type="text"` + `-webkit-text-security` 遮蔽，或至少补 `autocomplete="new-password"` + `data-lpignore` / `data-1p-ignore` / `data-bwignore`，并在保存前加 24~64 位字母数字格式闸门。预估 0.2 人日。**✅ 2026-11-03 V3.6.40 部分销项**：已按首选修法落地（`type="text"` + `-webkit-text-security: disc` + `autocomplete="off"` + `autocorrect`/`autocapitalize`/`spellcheck` + 三组 `data-*-ignore`，写法照抄 `TencentBuildingPanel.vue` 凭证框）。**保存格式闸门未加** —— 密钥形态多样（`sk-*`、含 `-`/`_`/`/` 的串、JSON 服务账号），硬闸门会拒真密钥，需先定口径。日志 `Docs/LLM_record/26-11/2026-11-03/2026-11-03-blob-error-and-secret-input-hardening.md`
  - [ ] (待确认) **游客可打开建筑抓取面板**：本次事故的放大条件 —— 低权限会话触发高权限凭据被注入并外发。是否收紧 `buildings` tab 的可见性或配额，属产品决策，未在本轮改动范围内

- [ ] **「OSM代理」底图被上游拦截**（2026-10-30 · V3.6.33 实测发现，按用户决定保留官方源）：
  - [ ] (缺陷·已记未修) **`osm_Backend_Proxy` 当前不可用**：`vpn.negiao.cn/proxy/tile.openstreetmap.org/*` 返回 256×256「403 Access blocked」提示图。HTTP 状态仍为 200（代理不校验响应内容），且带 `Cache-Control: max-age=604800`，错误图在 Cloudflare 边缘缓存 7 天。实测同期 `tile.openstreetmap.de` 经同一代理正常（37512 B / 27989 B），`mt1.google.com` 亦正常，故问题定位在 OSM 基金会对该出口 IP 的政策拦截，而非代理整体故障。触发特征：短时间十余次请求即可触发，正常浏览一屏地图（数十张瓦片）必然命中。可选修法：① 代理侧为 OSM 单独配置合规 User-Agent（含联系方式）并按政策限速、避免缓存 4xx 内容；② 上游改 `tile.openstreetmap.de`；③ 自托管 OSM 瓦片。预估 0.3 人日（不含 ③）。**进展（2026-10-30）**：① 的身份修复与「相同字节瓦片检测」已在独立仓 `tile-proxy` 1.2.0 实现（待部署）；部署后必须 purge `vpn.negiao.cn/proxy/tile.openstreetmap.org/*` 的 Cloudflare 边缘缓存 —— 旧拦截图带 `s-maxage=604800`，不清会继续按 7 天 TTL 返回。

- [ ] **架构文档坐标系归属失实**（2026-10-30 · V3.6.33 顺带发现，按 §2.5 只记不改）：
  - [x] (缺陷·已修) **`Docs/Architecture/tile-rectify-system.md` §2 把「天地图」列为 GCJ-02 使用者**：与代码现状不符 —— `basemapConfig.ts` 中天地图各图源均以 `tk` 直连 `t0.tianditu.gov.cn` / DataServer，**未走** `gcj2wgsProxyUrl`；实际经纠偏代理的是高德（`imagery_amap_wgs` / `vector_amap_wgs` / `amap_label`）、腾讯（`vector_tengxun_wgs`）、Google 中国（`vector_Google_clean` / `imagery_google_water`），BD-09 仅百度（`vector_baidu_wgs`）。天地图发布 CGCS2000（与 WGS-84 差异 1 m 量级），本无需纠偏。本次撰写对外文案时按代码核对后已避开该错误，但架构文档本身未改。修法：把该表「谁在用」列的「天地图」移除，并补一句「天地图发布 CGCS2000，可直接按 WGS-84 使用」。预估 0.1 人日。**✅ 2026-11-03 V3.6.40 销项**：已改写 §2 首段（点明「需纠偏的是采用加偏坐标系的那几家」而非整个国内图源集合）+ 坐标系表新增 CGCS2000 行 + mermaid 上游节点标注「天地图直连，不经本代理」+ 补「代码对照」段列出实际走 `gcj2wgs` / `bd2wgs` 的 7 个图源。核验命令：`grep -n -B8 "gcj2wgsProxyUrl(" frontend/src/domains/ol/basemap/constants/basemapConfig.ts`

- [ ] **坐标 HUD 可见文本未本地化**（2026-10-30 · V3.6.33 顺带发现，按 §2.5 只记不改）：
  - [x] (2026-12-13 清理销项) **英文界面下右下角坐标卡仍显示中文**：`useCesiumInteractions.ts` 已暴露结构化 `coordinateParts = { lng, lat, height } | null`，`useCesiumAtmosphereAndHud.ts` 与 `CesiumContainer.vue` 全量改用 `t('cesium.coordHud.*')` 双语模板，并在 `locales/{zh-CN,en-US}/cesium-basic.ts` 补齐 10 个键值；真机中英文切换显示与复制待用户复验。
  - [ ] (一致性) **`identifyPresentation.js` 的内联兜底色按绿主题写死**（`#2e7d32` / `#33443a`）：蓝主题下若 InfoBox iframe 注入失败会退回绿字。实际触发概率低（`bindInfoBoxTheme` 在 `initViewer` 即绑定），未改；若后续把 InfoBox 换肤逻辑挪出 iframe，应一并去掉写死值

- [x] **`--ctp-*` 令牌语义塌缩**（2026-10-30 顺带发现，**V3.7.32 已清理收编**）：
  - [x] (重构建议·V3.7.32 已落地) **`cesium-tool-theme.css` v4 把 `--ctp-*` 别名到 `--brand-*`**：已将 `CesiumToolPanel.vue`（17 处）与 `LilGuiControls.vue`（6 处）全部迁至 `theme.css` 标准令牌并删除 `frontend/src/assets/cesium-tool-theme.css`（同步移除 `App.vue` 导入及 `CheckUiConventions.py` `HEX_EXEMPT_FILES` 豁免）。
  - [x] (一致性·V3.7.32 已删) **`--ctp-green-alt` 已成死令牌**：随 `cesium-tool-theme.css` 整文件一并删除。

- [x] **Font Awesome 仍是首屏唯一跨域 CSS 依赖**（2026-10-31 顺带发现，**V3.7.32 已下线**）：
  - [x] (优化·V3.7.32 已落地) **`index.html` 从 `cdn.bootcdn.net` 加载 FA 6.4.0**：已将落地页/法务页/注册页/账号中心（`LandingView`、`PrivacyPolicy`、`TermsOfService`、`RegisterView`、`FloatingAccountPanel`、`OverviewTab`、`PreferencesTab`、`SecurityTab`）全量迁移至 `@lucide/vue` + `BrandIcon.vue`（Google / GitHub / Vue / Docker）；同步清除 `index.html` BootCDN 预加载与 `@font-face`、删除 `fontawesome-subset.css` 与 `subset-fontawesome.py`，并将旋转动画改写为纯 CSS `.uc-spin`。待用户真机视觉核对各页图标对齐与 Network 无 `bootcdn.net` 请求。
  - [ ] (一致性) **`@lucide/vue` 的图标尺寸写法未统一**：仓库仍保留部分历史尺寸写法，后续可在 ESLint 或门禁规则中统一。预估 0.2 人日

- [x] **裸 `defineAsyncComponent` 尚未全量替换**（2026-10-31 · V3.6.35 顺带发现）【V3.7.26 核实销项】：
  - [x] (优化·已闭环) **V3.6.35 只把 6 处关键按需组件换成 `defineResilientAsync`**（账号中心 5 个分页 + 地点搜索框）。**V3.7.26 复核**：`grep -rn "defineAsyncComponent" src` 仅剩 `HomeView.ts:49` 的 `SidePanel` 一处，且它**不是裸用法**——自带 `loader` / `timeout: 15000` / `onError` 重试（`Outdated Optimize Dep` 与 `Failed to fetch dynamically imported module` 时 `retry()`）与失败通知，替换为 `defineResilientAsync` 反而会丢掉该重试语义。其余 `LogMonitor` / `ShallowWaterOverlay` / `MapDownloader` / `ChatPanelContent` / `ToolboxPanel` / `RoutePlannerPanel` / `CompassControlPanel` / `TencentBuildingPanel` / `WeatherChartPanel` 均已迁移。结论：缺口已收敛，无需再批量替换

- [x] **ol 桶导入会绕过 tree-shaking（dev 侧）**（2026-10-31 · V3.6.36 顺带发现，按 §2.5 只记不改）【V3.7.26 已修】：
  - [x] (优化·已修) **`import { X } from 'ol/source'` 这类桶导入在 dev 下会把整个子目录预打包**：Vite 的依赖预打包按 import 说明符整包处理、**不做 tree-shaking**，因此 `ol/source` 桶会把 `ol/source/GeoTIFF`（→ geotiff 309 kB）一并带进首屏模块图；生产构建能 tree-shake，故只在 dev 暴露，极易被误判为「代码有问题」。V3.6.36 已修掉唯一一处 `ol/source` 桶。**V3.7.26 收口**：剩余 6 处桶导入全部改子路径（`ol/geom/Point.js` / `Polygon.js` / `LineString.js`、`ol/control/defaults.js`），并在 `eslint.config.js` 增加 `no-restricted-imports` 的 `paths` 禁令（`ol/geom`、`ol/control`、`ol/source`、`ol/layer`、`ol/format`、`ol/interaction`）。**注意用 `paths` 而非 `patterns`**：gitignore 语义下 `ol/geom` 会连 `ol/geom/Polygon.js` 一并命中，无法表达「只禁桶、放行子路径」。`eslint src` 实测 0 error；`vite build` 通过
  - [x] (文档·已补) **「dev 预打包不做 tree-shaking」应写入约定**：V3.7.26 已把该认知写进 `eslint.config.js` 的 `OL_BARREL_MESSAGE` 与本节；`dev-conventions.md` 的独立小节仍可后续补，但规则已可执行（ESLint 硬报错），不再依赖口头约定

- [x] **ESLint 存量告警（ESLint 10 recommended 新增规则）**（2026-10-31 · V3.6.36 顺带发现，按 §2.5 只记不改）【V3.7.26 复核：0 error / 0 warning】
  - [x] (一致性) **根因**：`frontend/eslint.config.js` 使用 `js.configs.recommended`，ESLint 升级至 10.13.0 后 `preserve-caught-error` / `no-useless-assignment` 进入 recommended 且为 `error`，存量代码写于规则之前。**基线 55 条 / 26 文件**，V3.6.36 已修 `api/locationSearch.js`（20）+ `api/backend/client.js`（2）+ `useMapSearchAndCoordinateInput.js` 的 `let detail`（1），**✅ 2026-11-03 V3.6.40 清零**：30 条全部处置——23 条死初始化逐处确认后删除（规则语义保证初始值从未被读，行为等价）、4 条新抛 Error 补 `cause`、1 条解构未用参数显式化（`backendBaseUrl: _backendBaseUrl`，保留键名）、1 条 `if (Boolean(value))` → `if (value)`、1 处 v-html 就地 disable（内容已转义，理由就地）。`eslint src` 实测 0 problems，此后可作 CI 棘轮基线（棘轮接入仍待批准）
  - [x] (功能·已清零) 剩余分布曾为 `no-useless-assignment` 24、`preserve-caught-error` 5、`@typescript-eslint/no-unused-vars` 1、`no-extra-boolean-cast` 1、`vue/no-v-html` 1。**V3.7.26 实测 `eslint src` 0 error / 0 warning**（重跑命令：`cd frontend && node node_modules/eslint/bin/eslint.js src`）
  - [x] (v-html 处置) `AdminControlPanel.vue` 的 `eslint-disable-next-line` 原挂在元素起始行（949），而 `v-html` 在 953 行，跨行导致指令未生效、告警长期残留；V3.7.26 改为 `<!-- eslint-disable vue/no-v-html -->` / `<!-- eslint-enable ... -->` 块级包裹，告警清零
  - [x] (风险·保留备忘) `preserve-caught-error` **不可机械批量加 `cause`**：少数场景是有意丢弃原始错误（对外脱敏 / 避免泄露上游 URL），应逐处判断后加注释说明「为何不保留」，否则只是把告警搬进注释
  - [ ] (建议·待批准) 评估「锁定 ESLint 大版本 + 升级时先跑一次全量清理」的节奏，否则每次升级都会重复"升级即满屏报红"。涉及 CI/依赖锁定，属 L3，需批准

- [x] ~~**Agent 图层工具（清单 / 显隐 / 透明度 / 定位）**（2026-10-31 · 设计已定稿，待重做）~~ **2026-12-17 复核：已实现**。`AgentExecutor.ts` 已映射 list_layers/get_layer_info/set_layer_visibility/set_layer_opacity/set_layer_style/set_layer_label/zoom_to_layer/solo_layer/export_layer_geojson/remove_layer，`MapCommandBus` 双引擎 COMMAND_SPECS 与 `GISCommander` 对应方法均已存在，本条关闭。
  - [x] ~~(功能) 设计已定稿（双引擎处理器 + 命令总线白名单 + id 解析 + 状态回读），代码全部丢失：`chat/agent/layerCommandHandlers.ts`（未跟踪文件被并行会话清理）、`MapCommandBus` 的 4 条 COMMAND_SPECS、两个 adapter 的 `layerApi` 注入、`HomeView` 的图层投影与依赖注入、4 条工具声明与提示词、`TOOL_REGISTRY` 映射~~ **2026-12-17 复核：已由后续会话重做落地（见父项）。**
  - [x] ~~(已处理) V3.6.36 整合时清掉了 `GISCommander.js` 里遗留的 4 个孤儿方法（`listLayers` / `setLayerVisibility` / `setLayerOpacity` / `zoomToLayer`）及其 typedef —— 它们对应的命令从未在 `MapCommandBus` 注册，调用只会返回 `UNKNOWN_COMMAND`。**重做时从零补齐整条链路，不要再只加门面方法**~~ **2026-12-17 复核：链路已重做并注册。**
  - [x] ~~(流程) 教训：同仓库多会话并行时，`git checkout` / `git clean` 类操作会连带清掉他方未跟踪文件。建议并行期间只在**已提交**基线上开工，或先 `git add -A` 固化再动手~~（留档经验，随父项关闭。）

- [x] ~~**README 版本号三处同步缺口（历史遗留，已在 V3.6.37 整合时闭合）**（2026-11-01 记录，按 §2.5 只记不改）：~~
  - [x] ~~(成因) 上一轮发布只更新了「版本演进」表首行与 `CHANGELOG.md`，**未改「项目简介」行与页脚**，两处长期停留在 `V3.6.36` / `2026-10-31`。§5 明确要求三处同步，缺一即视为未完成~~
  - [x] ~~(影响) 「项目简介」行是 `frontend/vite.config.js` 正则 `/当前版本[^\d]*(\d+\.\d+\.\d+)/` 的**机器读取源**，缺口存续期间构建注入的 `__APP_VERSION__` 与真实发布版本不符 —— 属**用户可见**的版本号错报，非纯文档问题~~（V3.7.39 复核：`CheckVersionConsistency.py` 已纳入门禁。）
  - [x] ~~(已处理)~~ V3.6.37 单版本整合时按 §5 强制三处同步（简介行 / 版本表首行 / 页脚均为 `V3.6.37`），缺口闭合。本条留档记录成因，供后续会话识别「表格改了但简介/页脚没改」这一重复模式
  - [x] ~~(建议) 在 `Scripts/` 增 `CheckVersionConsistency.py`，校验 README 三处 + `CHANGELOG.md` 首条版本号是否一致并纳入门禁，从机制上消灭该缺口。预估 0.2 人日~~ **2026-12-17 复核：已落地**。`Scripts/CheckVersionConsistency.py` 存在并已接入 `.github/workflows/pre-check.yml`（L32）与本地门禁，当前校验 README 三处 + CHANGELOG 首条。

- [ ] **结构树门禁只覆盖 1/3 结构文件**（2026-11-01 · V3.6.37 顺带发现，按 §2.5 只记不改）：
  - [ ] (门禁缺口) **`Scripts/CheckStructureTree.py` 的 docstring 明确只校验 `Docs/Guide/frontend-structure.md` ⇄ `frontend/src`**；`project-structure.md`（根级 + Docs 树）与 `backend-structure.md` 完全不在门禁范围内。而 `Force_command.md` §7 DoD 要求「涉及文件增删 → 对应 `*-structure.md` 已同步」，实际只有 1/3 有机器保障，其余靠人工纪律
  - [ ] (实证) V3.6.37 治理时发现 `project-structure.md` 的 TODO 段只列了 7/23 个文件（其中 2 个已实施、1 个已自我声明归档），且 `Architecture/` 漏列 3 篇、`Demo/` 漏列 2 页 —— 正是「无门禁覆盖」的必然结果，而非偶发疏忽
  - [ ] (建议) 扩展脚本：把 `DOC` 常量改为路径列表（三个 structure 文件），分别与 `frontend/src`、`backend/`、`Docs/` 比对；`Docs/` 侧须排除 `LLM_record/`（按月份聚合）与 `Demo/data|textures`（样例数据）。预估 0.5 人日
  - [ ] (附带) 可一并加两条低成本校验：① `Architecture/decisions/` 内文件名必须匹配 `YYYY-MM-DD-*`（防现行架构混入）；② `Docs/TODO/` 根层每个 md 必须出现在 `TODO/README.md` 索引表中（防索引退化回无索引状态）

- [ ] **V3.6.40 全库盘点新发现**（2026-11-03 · 按 Force_command §2.5 只记不改，日志 [2026-11-03-blob-error-and-secret-input-hardening.md](../LLM_record/26-11/2026-11-03/2026-11-03-blob-error-and-secret-input-hardening.md)）：
  - [x] (记录矛盾·已修) **认证页 `.auth-decor__ring--outer::after` 修法两说冲突**：`2026-11-02-ios-ring-black-fix.md` 遗留节建议「按同样方式拆成兄弟节点」，而 V3.6.40 CHANGELOG 的二分实验第 9 项实测「点从 `::after` 拆成兄弟节点（只留一层旋转）→ 仍黑」。二者不可同时成立，且 iPad / 桌面 Safari 未真机复验 —— **禁止按任一说法猜测性改动**。候选：① 按 `@supports (-webkit-touch-callout: none)` 隐藏点层（能力判据、零桌面影响）；② 结构性改造（去掉「整块透明 + 圆角裁剪 + 绕圆心旋转」组合）；③ 维持现状。**✅ 2026-11-03 V3.6.40 采用候选 ①**：判据经 caniuse/MDN 查证（仅 iOS WebKit 解析该属性，桌面 Safari/Chrome/Firefox 全不命中），iPad 隐藏两点、桌面零影响；矛盾表述已在 11-02 日志遗留节订正；iPad 真机复验待用户执行，若仍黑升级为非旋转画法（dev-conventions 第 16 条）
  - [x] (无效产物·已删除) **`frontend/public/fontawesome/`（396 KB）已无任何引用**：V3.6.35 自托管、V3.6.36 回退 CDN 后遗留；`public/` 会被原样拷进 `dist/`，属无效产物体积。**✅ 2026-11-03 V3.6.40 已 `git rm -r`（6 文件）**：对象库完整保留，commit 前 `git restore --staged && git checkout --` 可恢复；`index.html` 注释补记目录已删；结构树不逐文件登记 public 资源，门禁复验 525:525 无漂移
  - [x] (记录过时·已更正) **`handover.md` §8「存量 tsc 错误」已不成立** ✅ 2026-11-03：`npx tsc --noEmit` 实测 0 错误，文档已改为实测结论 + 复现判据
  - [x] **ESLint CI 缺口已关闭（V3.7.30）**：PR workflow 执行 eslint src tests --max-warnings=0，不使用自动修复。
  - [x] (2026-12-13 对账销项) **`ol/layer/WebGLTile.js` `INEFFECTIVE_DYNAMIC_IMPORT`**：实测 `rasterLayerFactory.ts` 与 `tifUtils.ts` 均已改为动态 `await import('ol/layer/WebGLTile.js')`，`vite build` 已无该警告。

- [x] **前端天地图拓扑原始属性保留（V3.7.30 已修）**：CE 在数字化前保存原始快照；CE/AP/CK/BM 原字段与派生字段共同输出，几何去重与环片合并不再吞属性，respt 挂名顺序已修。10 项单测通过；真实数据属性表待验收，详见 Architecture/2026-12-12-tdt-properties-alignment.md。

- [ ] **IDE 诊断快照漂移与会话内并发写盘**（2026-11-13 · V3.6.47 顺带发现，按 Force_command §2.5 只记不改，日志 [2026-11-13-fix-cesium-tool-panel-lint.md](../LLM_record/26-11/2026-11-13/2026-11-13-fix-cesium-tool-panel-lint.md)）：
  - [x] (已闭环·无需处理) 首轮 `npx eslint`（5 文件）实检出 `useCesiumLayers.ts` **8 条** `@typescript-eslint/no-unused-vars`（5 个 V3.6.46 重构残留 import + 3 个未消费解构变量：`queueTerrainFallback` / `ensureTdtBoundaryLayer` / `ensureTdtTextLabelLayer`）。它们**不在**用户提交的诊断列表内，按 §2.5 未擅自删改；复跑时已全部消失，核查为该文件 import 块被**外部写入**（IDE 保存 / 并行会话）清理，非本会话修改。终态 `eslint --no-cache` 与 `tsc --noEmit` 均 0 问题。若再次出现，按 lint 清理即可；但需先确认这 3 个解构变量是否本应被调用（可能是重构漏调用，而非单纯可删）。
  - [ ] (风险·待用户留意) 同轮 `CheckStructureTree.py` 首跑报 `RegisterView.ts` 漏登记（文档 645 / 磁盘 646，exit 1），数分钟后复跑 646/646 全绿；期间 `frontend-structure.md` 被外部补录一行。加上 `CHANGELOG.md` 中 V3.6.46 标题在同几分钟内被改写三次（16 → 18 → 19 个组件），**同一会话内多次出现磁盘内容被外部写入**。这正是用户 Problems 面板 `modelVersionId` 与磁盘代码不同步、19 条诊断中 17 条已不存在的直接成因。
  - [ ] (建议) 修前端代码前：① 强制 IDE 保存全部缓冲区；② 重启 ESLint Server / TypeScript Server 或重开文件；③ 以 `npx tsc --noEmit` 与 `npx eslint`（不带 `--fix`）的实跑结果为唯一依据，**禁止照 Problems 面板旧行号改代码**。并行会话较多时，写 README / CHANGELOG 前先复核当前版本号（handover §7 已提示撞车风险）。

- [x] ~~**`Object.assign(this, ...)` 注入成员的模板类型检查缺口**（2026-11-13 · V3.6.50 顺带发现，按 Force_command §2.5 只记不改，日志 [2026-11-13-fix-admin-panel-template-types.md](../LLM_record/26-11/2026-11-13/2026-11-13-fix-admin-panel-template-types.md)）：~~ **2026-12-17 复核：TOCPanel 同类 mixin 已消除（见子项），父项关闭。**
  - [x] ~~(同类风险·未复验) `frontend/src/domains/common/layer-tree/components/TOCPanel.ts` 有 **4 处** `Object.assign(this, ...)`（L231 `geocoding` / L253 `dispatcher` / L265 `fileUpload` / L273 `sharedResources`）。与 V3.6.48 `LayerControlPanel`、V3.6.50 `AdminControlPanel` 已修的问题同源：运行时平铺但静态类型不可见，`tsc --noEmit` 不解析 SFC 模板因而全绿，Volar 才会在模板里报 TS2339。建议用户打开 `TOCPanel.vue` 看 Problems 面板确认；若确有报错，按已验证的两种写法之一补类型（V3.6.48 的 `public …!` 逐条声明 / V3.6.50 的 `setup` 返回类型交集）。~~ **2026-12-17 复核：已消除**。`TOCPanel.ts` 中 `Object.assign(this` 0 命中，原 4 处 mixin 注入已改为显式逐字段赋值；`vue-tsc --noEmit` 0 错误。
  - [x] **Vue 模板类型门禁已存在并通过（2026-12-12 核验）**：当前 package.json 已安装 vue-tsc，typecheck 为 vue-tsc --noEmit，PR workflow 已执行；当前 tsconfig 的 strict/noImplicitAny 均为 true。
  - [ ] (范式统一) V3.6.48 用 `public …!` 逐条声明、V3.6.50 用 `setup` 返回类型 `ReturnType` 派生，两者都有效但写法不一。若后续要求统一，应作为独立重构任务评估，不要在功能修复里顺手归并。

- [x] ~~**js→ts 迁移多会话并行期的范围外 tsc 错误快照**（2026-11-13 · V3.6.55 顺带发现，按 Force_command §2.5 只记不改，日志 [2026-11-13-fix-useCesiumHeightSampler-ts-errors.md](../LLM_record/26-11/2026-11-13/2026-11-13-fix-useCesiumHeightSampler-ts-errors.md)）：~~ **2026-12-17 复核：`vue-tsc --noEmit` 0 错误，闭环。**
  - [x] ~~(现象) 本任务收尾时点 `npx tsc --noEmit --pretty false` 实测 5 处错误，均在任务范围外且属并行会话活跃写入区：`common/data-import/parsers/tdtBuildingTopology.ts` L301/302/305/306 ×4 TS2363（算术运算右侧类型不符）、`ol/basemap/composables/useBasemapSelectionWatcher.ts` L203 ×1 TS2339（`targetLayerId` does not exist on type `'{}'`，与 V3.6.48 已修的 `{}` 默认参数同模式）。~~ **2026-12-17 复核：已清零**。`npx vue-tsc --noEmit` 退出码 0。
  - [x] ~~(说明) 同日开工基线为 `AerialPerspectiveEffect.ts` ×24（类字段未声明的 TS2339 模式），收尾复跑已被并行会话清零——多会话并行下错误面持续流动，本条仅为 16:34 时点快照；复跑若已清零则视为闭环。~~ **2026-12-17 复核：闭环。**
  - [x] ~~(建议) 修复一律以 `npx tsc --noEmit --pretty false` 实跑为准；`useBasemapSelectionWatcher` 的 `{}` 参数按 V3.6.48 先例补 payload 接口类型；`tdtBuildingTopology` 的 TS2363 需核对算术操作数是否应先 `Number()` 归一。~~ **2026-12-17 复核：已清零，无需再修。**

- [x] **amapBuildingFetcher.ts 存量 tsc 报错（PbfReader 属性访问 / 对象字面量动态赋值）**（2026-11-13 · V3.6.52 排查 `AerialPerspectiveEffect.ts` 诊断漂移时顺带发现，按 Force_command §2.5 只记不改）【V3.7.26 复核已清零】：
  - [x] (现象) 16:24–16:28 三次 `npx tsc --noEmit` 快照为全项目 53 → 41 → 8 条递减，期间磁盘持续被 IDE 缓冲区外部回写（报错文件数 4 → 3 → 1）。终态快照仅剩 `amapBuildingFetcher.ts` 8 条：`PbfReader` 上 `pos`/`b`/`len` 的 TS2339、对象字面量推断 `{}` 上动态属性赋值的 TS2339、TS2363 算术运算类型、TS2554 参数个数。
  - [x] (影响) 门禁基线退化：2026-11-03 复核时全项目 tsc 为 0 错误（本文件上方条目），当前存量报错违反 dev-conventions「`.ts` 文件 `tsc --noEmit` 零报错」。
  - [x] (建议·已闭环) **V3.7.26 实测 `npx vue-tsc --noEmit` exit 0、全项目 0 错误**，该文件 8 条已随并行会话的 `PbfReader` 类型收敛清零，无需再动

- [ ] **结构树门禁成为并行 JS→TS 改名的「移动靶」**（2026-11-13 · V3.6.52 顺带发现，按 Force_command §2.5 只记录结论，日志 [2026-11-13-fix-map-controls-bar-format-options-type.md](../LLM_record/26-11/2026-11-13/2026-11-13-fix-map-controls-bar-format-options-type.md)）：
  - [x] (已闭环·按 §7 补录) V3.6.50 任务补录 4 处（`AerialPerspectiveEffect` / `gltfLoader` / `useCesiumHeightSampler` / `useCesiumModelManager`），V3.6.52 任务再补录 7 处（6 处 `.js→.ts` + 新增 `LogMonitor.ts`），每次都让门禁转绿（652/652 → 656/656 → 657/657）。漂移全部由**并行会话批量 JS→TS 改名**引起，非本会话代码改动引入。
  - [ ] (建议) 批量改名时应把 `Docs/Guide/frontend-structure.md` 同步纳入同一次改动，否则后续每个任务的收尾都要替它补录；可在改名脚本里按门禁输出的清单自动替换扩展名。
  - [ ] (风险) 并行会话编辑期间 `npx tsc --noEmit` 全量会短暂报大量无关错误（V3.6.50 见 `useLayerControlHandlers.ts`、V3.6.52 见 `useCesiumDataImport.ts`），复跑即消失。判断「是否本次引入」时，宜用 TypeScript 编译器 API 只取目标文件的 semantic diagnostics，避免把并发瞬时状态误判为回归。
  - [ ] (延续观察 · V3.6.53) 移动靶未停止：V3.6.53 任务补录 `main.js→main.ts` 后门禁立刻又报 `useStyleEditor.js→.ts`，再补录才转绿（657/657）。同一任务内若持续出现新漂移，按 Force_command §0 应停止追逐并如实报告，而非无限补录。另：并行会话可在同一分钟内改写**目标源码本身**（`useBasemapSelectionWatcher.ts` L203 从无参数注解变为有注解），核对必须以最后一次读取为准（日志 [2026-11-13-fix-basemap-watcher-reset-param-type.md](../LLM_record/26-11/2026-11-13/2026-11-13-fix-basemap-watcher-reset-param-type.md)）。

- [x] ~~**登录成功点不回填 `authStore.user`（V3.7.6 已面板侧愈合，根修待立项）**（2026-11-21 · V3.7.6 修 admin UI 首进缺失时按 Force_command §2.5 只记不改，日志 [2026-11-21-fix-admin-panel-first-entry.md](../LLM_record/26-11/2026-11-21/2026-11-21-fix-admin-panel-first-entry.md)）：~~ **2026-12-17 复核：V3.7.7 已根修闭环**（`common/user/services/sessionCommit.ts` 的 `commitLoginSession()` 统一回填 `authStore.user`，RegisterView / OAuthCallbackView / useGoogleOneTapAuth / useAuthVerificationFlows / FloatingAccountPanel 5 处登录出口均走该入口）。
  - [x] ~~(现象) 5 处 SPA 登录成功点（`RegisterView.ts` handleLogin/quickGuestLogin、`OAuthCallbackView.ts`、`useGoogleOneTapAuth.ts`、`useAuthVerificationFlows.ts`）只调 `setAuthSession()` 写 sessionStorage，不写 `authStore.user`；而 `authStore.user` 唯一写入口 `ensureValidSession()` 只被路由守卫/预取调用，守卫在 `isInitialGisLoadComplete && isHomeRoute` 或纯 query/hash 变化时短路放行 → SPA 登录后 store 停留旧身份直至整页刷新。~~
  - [x] ~~(现状) V3.7.6 已在 `FloatingAccountPanel.mergeUserPatch` 回填 store 愈合（面板挂载期 `/auth/me` 与打开轮询都会触发），但「登录完成 → 面板首载 `/auth/me`」间仍存秒级窗口，且不打开用户中心的会话里 store 全程过期。~~（V3.7.7 根修后窗口消除。）
  - [x] (已闭环·V3.7.7 选方案 b) 收拢为 `services/sessionCommit.ts` 的 `commitLoginSession()`：5 处登录出口 + FloatingAccountPanel.mergeUserPatch 全部收拢，authStore 回填全链路生效；日志 [2026-11-21-login-session-commit.md](../LLM_record/26-11/2026-11-21/2026-11-21-login-session-commit.md)。成环规避方式：sessionCommit 为独立模块（不被 auth.ts 反向依赖），可安全 import useAuthStore。
  - [x] (已闭环·V3.7.7 同批) `forceBackToLogin` 改走 `resetAuthSessionState()`（clearAuthSession + authStore.resetValidation()），登出残留清理完成。

- [x] **后端结构树缺 `test_agent_stream.py` 条目，且后端树无自动化门禁**（2026-11-22 发现 → 2026-12-13 全量闭环）：
  - [x] (已闭环·V3.7.9) `test_agent_stream.py` 已补登记进 `backend-structure.md`。
  - [x] (已闭环·V3.7.30) `Scripts/CheckDocumentation.py` 已实现 `backend-structure.md` ⇄ `backend/` 全量相对路径双向核对（当前 118=118）及顶层 TODO 索引核对，并已接入 `.github/workflows/pre-check.yml` 强制门禁。

- [x] **流式生成器候选轮换成功后不终止外层循环（P1）**（2026-11-22 · V3.7.8 暂存区 code review 发现，按 Force_command §2.5 只记不改）【V3.7.26 复核已修】：
  - [x] (现象) `backend/api/agent_chat/upstream.py` `_stream_upstream_chat_events`：内层端点循环命中 `if committed or tool_acc or stream_done: break` 只退出**端点**循环，外层 `for api_key in candidates` 继续下一候选——已成功锁定后仍对下一 key×endpoint 重复发起同一请求并再次 yield delta。
  - [x] (影响) 仅多 key 候选配置触发（completions 通道 `api_key_candidates` ≥2；default-proxy / personal proxy 单候选不受影响）：回复文本按候选数重复拼接（前端气泡内容成倍重复）+ 上游重复计费；NVIDIA 空输出排障场景（单候选）不受影响。
  - [x] (建议·已落地) **V3.7.26 复核**：现版本已实现 `stream_locked` 闸门——内层 `if committed or tool_acc or stream_done or emitted_any: stream_locked = True`（≈:1639），内层循环结束后 `if stream_locked: break`（≈:1653）同步跳出外层候选循环；文件头注释亦标明该语义（:1496）。缺口关闭

- [x] **在线服务带与卷帘对比带重叠（V3.7.30 已修）**：底图 0–49、卷帘 50–99、在线服务 100–149、标注 150–199、业务数据 200+，极端索引限幅；单测验证区间互斥。

- [x] ~~**罗盘半径 UI 上限（20,000 km）远超 URL 编码上限（500 km）**~~（2026-11-24 · V3.7.10 加手动输入时发现，**同批已解决**）：
  - [x] (解决) `codec/positions.ts` 半径位宽 23→28 bit、上限 500 km→20,000 km，新增 `r.` V2 短码前缀；无前缀旧码仍按 23 bit 解码，历史分享链接不失效。UI 与编码上限现已对齐。

- [x] ~~**`setPhysicalRadiusMeters` 无上下限钳制**~~（2026-11-24 · V3.7.10 顺带发现，**本次 Code Review 已修**）：
  - [x] (解决) `useCompassStore.ts` 统一 `clamp(Math.abs(numeric), 100, 20_000_000)`，与面板滑杆和 URL V2 短码同源。

- [x] **`writeCompassUrlState` 丢弃 `location.search`**（2026-11-24 · V3.7.10 发现）【V3.7.26 定性关闭：设计决策，非缺陷】：
  - [x] (现象) `commitCompassUrl` 与旧实现均只拼 `${pathname}#${hash}`，`location.search` 被整体丢弃。当前应用所有参数都在 hash query 中，暂无实测影响；但若外链把 `ut`、`p` 等放在 search，罗盘任一同步都会将其清除。
  - [x] (处置) `urlState.ts:60-70` 已就地写明「保留 location.search 会让已删除的 cs 复活，故只拼 pathname + hash」——保留 search 会导致**罗盘状态无法删除**（search 里的旧 `cs` 在下次读取时复活），权衡后选择丢弃 search。约定口径：URL 参数一律走 hash query。若未来确需支持 search 形式，必须先设计 `cs` 的双处删除，再改拼接



- [x] **历史源码注释中的 V3.7.15 曾用号残留**（2026-11-26 · 暂存区 Code Review / 版本归并时发现，按 Force_command §2.5 只记不改，日志 [2026-11-26-staged-code-review-version-merge.md](../LLM_record/26-11/2026-11-26/2026-11-26-staged-code-review-version-merge.md)）【V3.7.26 复核已消失】：
  - [x] (现象) `backend/api/agent_chat/db.py:649` 注释写「V3.7.15：运行时 clamp 上限对齐 schema」，但该号已被 2026-11-22 归并进 V3.7.8（见 CHANGELOG 归并注），属历史曾用号；本次版本统一目标为 V3.7.14，该注释与本批暂存区无关。
  - [x] (复核) **V3.7.26**：该行现为「个人 base_url 仅在同时配了个人 Key 时生效……」的护栏说明，`grep -n "V3.7.15" backend/api/agent_chat/db.py` 0 命中，残留已随文件重写消失
  - [ ] (建议) 作为独立 L1 注释订正任务处理；不要在 IP 地理中枢批次中顺手改动。

- [x] ~~**底图定义 url `'None'` 占位条目**（2026-11-28 · V3.7.16 瓦片底图定义重构会话发现，按 Force_command §2.5 只记不改，日志 [2026-11-27-basemap-definition-refactor](../LLM_record/26-11/2026-11-27/2026-11-27-basemap-definition-refactor.md)）~~：**✅ 2026-11-28 遗留项 A1 已解决**——orders 94/95（`vector_amap_clean_wgs` / `vector_amap_roads_wgs`）的 url 由字面量 `'None'` 修正为 30042a9 之前 group-3.ts 里 gcj2wgs 代理包装的真实 URL（原样解包）并补 `correction: 'gcj2wgs'`，coord 保持 WGS84、order 未动；迁移校验脚本以 `INTENTIONAL_DEVIATIONS` 记录偏离，`check-layer-definitions.mjs` 的 `'None'` 基线收紧为 0 条。
  - [x] (现象) orders 94/95 的 `url` 与旧 `createSource` 均为字面量 `'None'`，无法加载任何瓦片；迁移时原样保留，未修。
  - [x] (建议) 确认这两条是预留占位还是应删除/补真实 URL；若删除需同步处理 `l` 序号契约（orders 1–174 连续，删除会移位）。

- [x] ~~**底图定义 coord 语义不一致**（2026-11-28 · V3.7.16 瓦片底图定义重构会话发现，按 Force_command §2.5 只记不改，日志同上）~~：**✅ 2026-11-28 遗留项 A2 已解决**——语义定为 (b) coord = 纠偏后输出坐标系；只改 order 5 `label_minedata` 与 order 6 `amap_label`（coord `GCJ02`→`WGS84` + description 同步），其余 31 条纠偏定义不动；`types.ts` 注释重写，`validate.ts` 新增 correction→coord 输出侧不变量防回归。
  - [x] (现象) `coord` 实际描述的是纠偏后输出坐标系而非源坐标系：gcj2wgs 的 26 条中 2 条 `coord=GCJ02`、24 条 `coord=WGS84`；wgs2gcj 6 条 `coord=GCJ02`；bd2wgs 1 条 `coord=WGS84`。与类型注释「coord=源坐标系」的说法不符。
  - [x] (建议) 统一 `coord` 的语义定义（源坐标系 vs 纠偏后输出坐标系）并逐条核对修正；改动涉及 33 条纠偏定义，需另立任务，不在重构批次中顺手改。

- [x] ~~**底图定义 orders 146/150 纠偏方向存疑**（2026-11-28 · V3.7.16 遗留项 A2 实施时顺带发现，按 Force_command §2.5 只记不改，日志 [2026-11-27-basemap-definition-refactor](../LLM_record/26-11/2026-11-27/2026-11-27-basemap-definition-refactor.md) 遗留节）：~~ **2026-12-17 复核：已随 V3.7.31 修正闭环**。`Docs/LLM_record/26-11/2026-11-28/2026-11-28-amap-google-tile-definition-audit.md` §3 已按实测修正 8 条 Google 地形纠偏方向（WGS 版补 `gcj2wgs`、GCJ 版移除 `wgs2gcj`）；当前定义重编号后对应 order 182（WGS，`correction: 'gcj2wgs'`）/ order 183（GCJ，无 correction），旧 id `vector_Google_clean` 已不存在。
  - [x] ~~(现象) order 146 `vector_google_combo_clean_terrain_no_road_gcj`（`category-terrain.ts`，coord GCJ02，correction `wgs2gcj`）与 order 150 `vector_Google_clean`（`category-electronic.ts`，coord WGS84，correction `gcj2wgs`）的 URL 模板逐字节相同（`https://mt0.google.com/vt/lyrs=p&x={x}&y={y}&z={z}&s=Ga&apistyle=...`），但纠偏方向相反——同一上游模板不可能既是 GCJ02 源又是 WGS84 源，必有一条 correction 错了。两条均满足新不变量（correction 输出侧与 coord 一致），故静态校验抓不到，必须实测。~~
  - [x] ~~(核查方法) 实测两条图层分别加载后与已知正确底图叠加比对偏移方向（或查旧 `group-*.ts` 里两条的原始包装函数），再定哪条改 correction；未核实前禁止猜测性改动。~~

## 2026-11-28 底图批次暂存区 Code Review（70 文件，修复：V3.7.16，日志：Docs/LLM_record/26-11/2026-11-28/2026-11-28-staged-review-fixes.md）

- [x] ~~**Cesium 面板官方影像服务入口消失（无记录行为变化）**~~：**✅ V3.7.16 已恢复**——目录树下新增「官方影像服务」折叠组（`source==='official'`）；组合底图回归统一目录树（catalogTree + combo tags）。
- [x] ~~**catalog/UI 批次无日志覆盖**（P1）~~：**✅ V3.7.16 已补记**——[2026-11-27-basemap-catalog-ui-batch-retro](../LLM_record/26-11/2026-11-27/2026-11-27-basemap-catalog-ui-batch-retro.md)。
- [x] ~~**V3.7.16 日志 A4「已核实」声明失真（handover.md:84 仍为旧路径）**~~：**✅ V3.7.16 已订正**——handover.md:84 更新为新路径，日志声明勘误。
- [x] ~~**check-basemap-migration.mjs 基线写死 category-*.ts，本仓库必崩**~~：**✅ V3.7.16 已修**——`git ls-tree` 动态发现 + group 布局 order 位置推导 + 基线数量不符显式 SKIP。
- [x] ~~**OL 面板目录树新增控件缺 pointer:coarse 触屏档**~~：**✅ V3.7.16 已补**（关闭钮 40px、搜索框/折叠行/条目 min-height 40px）。
- [x] ~~**combo 死代码链 / publicRuntime 三个纠偏死导出 / registry 无缓存 / 双校验器 correction 口径不一致**~~：**✅ V3.7.16 已全部修复**（详见 V3.7.16 日志变更文件清单）。
- [x] ~~**Cesium 面板目录树触屏档未补**（V3.7.16 遗留）~~：**✅ V3.7.16 零散修补已补**（并行会话落定后）——`CesiumToolPanel.vue` 文件尾新增 `@media (max-width: 700px), (pointer: coarse)` 块：close-search-btn 40px、catalog-search-input min-height 40px、section-toggle/option-card 触屏 40px。
- [x] ~~**V3.7.15 → 本批的既有图源 URL 内容变化未逐条审计**~~：**✅ V3.7.16 零散修补已完成语义级审计**（脚本对 114 条共同 id 逐条求值新旧 OL/Cesium 最终 URL + 全部加载参数；V3.7.15 的 Sentinel 10 条由 `basemapCore.buildS2CloudlessDef` 生成器产生、脚本不可见，单独核对为物化等价）。结论：
  - [x] **真实渲染回归 3 条，已修复**：order 90 `vector_amap`（新挂 `scl=2` 未配 `tilePixelRatio`）、order 92 `vector_amap_clean_hd` / order 93 `vector_amap_clean_roads`（V3.7.15 有 `tilePixelRatio: 2`，本批丢失）——512px 瓦片按 256px 网格渲染会错档；已补 `tilePixelRatio: 2`（OL 侧行为恢复，Cesium 侧本来就不消费该参数）。
  - [ ] **待确认意图 2 条（不回退）**：order 90/91 `vector_amap(_wgs)` 的上游模板挂上 `ltype=9`（90 另加 `scl=2`、91 加 `scl=1`）——推测与 AMAP 256 ltype 统一化相关，但无日志记载；请确认是有意调整（需补记录）还是误改（需回退）。改动证据：`git diff c936c1d64 809239cca -- frontend/src/domains/common/basemap/definitions/category-electronic.ts`。
  - [x] **其余 112 条共同 id 加载语义零变化**（URL/参数逐条等价）；审计盲区仅 5 条静态不可求值项（`theme_arcgis_imagery_root` + 4 条 amap 工厂定义，其 url 字段均无变化，风险低）。
  - [x] **新增 60 条定性**：真新增 50 条（amap_256 ×20 + google_combo ×30）+ Sentinel ×10（生成器物化，非新源）；删除 0 条。
- [x] **V3.7.16 日志「零代码改动」口径失实**（✅ 已于 V3.7.16 零散修补订正：其日志影响范围/变更文件清单已勘误补登记 `CesiumToolPanel.vue`，CHANGELOG V3.7.16 验证行同步订正）。
- [ ] **目录树 UI 文案 i18n 缺口**（随批既有，只记不改）：目录树/搜索占位/空态等硬编码中文（「输入 URL」「没有匹配的底图」等），未接 `useLocale`；Cesium 面板其余区块已 t() 化，建议后续统一。
- [x] **README 版本演进表再次超 3 行**（2026-11-28 发现并已顺手修复）：V3.7.16 批次插入 3 行只删 1 行（5 行），V3.7.16 后达 6 行，重蹈 2026-11-27 B2 覆辙；V3.7.16 已收敛回恒定 3 行（20/19/18）。后续批次加行时必须同步删最旧行。（2026-12-17 复核：V3.7.39 批次仍保持 3 行。）

## 2026-11-27 暂存区全量 Code Review（92 文件，报告：Docs/LLM_record/26-11/2026-11-27/2026-11-27-staged-code-review.md）

- [x] ~~**【阻断 B1】CSS transition 简写语法错误，约 89 处动效失效**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) 大量写成 `transition: background, border-radius, color, height, width 0.15s;`，时长只作用于最后一项（CSS 规范），前面属性 duration=0s 无过渡。代表：`app/HomeView.vue:593`、`cesium/modules/player-controller/NavGuideHUD.vue:282`、`common/user/components/FloatingAccountPanel.vue:819`、`common/compass/components/PalaceExplanationPanel.vue:155`、`ol/components/AdministrativeDivisionPanel.vue:302`。
  - [x] (影响) Vue `<Transition>` 淡入淡出失效、hover/按压动效消失；改动初衷是性能优化，实际是全局动效退化。
  - [x] (建议) 每项独立带时长，或改用 `transition-property` + `transition-duration` 分离写法；剔除 height/width/padding/gap 等布局属性。

- [x] ~~**【阻断 B2】README 版本演进表 17 行，违反「恒定 3 行」硬规范**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) `README.md:622-638`，§5 要求恒定 3 行，本次插入 15 行只删 1 行，现存 17 行（V3.7.16→V3.7.13）。
  - [x] (影响) README 与 CHANGELOG 大量重复，SSOT 破坏；§5「缺一即视为未完成」。
  - [x] (建议) 只保留最新 3 条（V3.7.16/28/27），其余已在 CHANGELOG。

- [x] ~~**【重要 I1】高德底图默认版本反转：规则表 GCJ-02 vs 品牌映射 WGS**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) `tileIntentPresets.ts:38-43,108-112` 把「高德地图/卫星」映射为 GCJ-02 原始版，`chatIntentFallback.ts:41-45` 映射为 WGS 纠偏版。V3.7.16「规则表优先」后全部走原始版。
  - [x] (影响) 底图瓦片与 WGS-84 中心坐标错位；同一句在 V3.7.16/27 结果不同；V3.7.16 类双表不同步复发。
  - [x] (建议) 规则表两条改 WGS 纠偏版，校验函数加 presetId 交叉断言。

- [x] ~~**【重要 I2】罗盘 Cesium 半径六档映射丢失**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) `agentCapabilityRegistry.ts:126` 把 V3.7.16 恢复的六档 cameraHeight 边界压成「同量级换算」，OL 七档完整；`agentToolsSchema.ts:437` 注释称「逐字保留」与事实不符。
  - [x] (影响) 3D 下模型缺档位，可能估算过小半径致罗盘不可见（V3.7.16 修过的回归）。
  - [x] (建议) 补回六档阈值或至少五个边界值。

- [x] ~~**【重要 I3】宫位知识问答指引随工具集按需注入而丢失**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) `COMPASS_MECHANISM_PROMPT` 同时含交互协议与「宫位释义不拒绝、引用严谨」指引，但注入条件是工具集含 enable_compass；「坎宫是什么含义」不命中 compass 触发词，整段指引不注入。
  - [x] (影响) 纯知识问答回退到 V3.7.16 修复前的拒绝行为。
  - [x] (建议) 拆出 `COMPASS_KNOWLEDGE_PROMPT` 常驻注入，或扩充触发词覆盖宫位/山向/干支。

- [x] ~~**【重要 I4】快捷命令回执污染 LLM 历史**（2026-11-27 Code Review）：~~（V3.7.16 已修复）
  - [x] (现象) `ChatPanelContent.ts:867-869` 注释称「不作为 LLM 历史」，但 `pushUser(label)` 无标记，`useChatSession.ts:329-336` 只过滤 isToolStatus；`userTurnsCount` 也按其计数。
  - [x] (影响) LLM 上下文被污染；会话轮次虚高致提前裁剪。
  - [x] (建议) 回执打 `isQuickCommand` 标记，两个过滤点一并排除。

- [x] ~~**【一般 G1】handleQuickCommand 缺请求序号与中断保护**（2026-11-27 Code Review）：`ChatPanelContent.ts:853-899` 无 requestSeq/AbortController，停止生成时异步竞态。建议复用 dispatchSend 机制。~~（V3.7.16 已修复）
- [x] ~~**【一般 G2】身份 IP 为空时静默共用配额桶**：`auth/constants.py:204-234` 全私网 XFF 边界返回空串，同 UA 撞桶。建议告警 + fail-closed。~~（V3.7.16 已修复）
- [x] ~~**【一般 G3】is_private_client_ip docstring 与安全用途脱节**：`auth/constants.py:144-161` 仍写「不作鉴权依据」，现为身份判定核心。建议更新文档契约。~~（V3.7.16 已修复）
- [x] ~~**【一般 G4】客户端完全控制系统提示词**：`routes.py:214-220,848-854` 后端安全规则可能被整体替换。建议固定安全段 + 前端工具清单拼接。~~（V3.7.16 已修复）
- [x] ~~**【一般 G5】规则一致性校验未接线**：`basemapQuickCommands.ts:11-13,88-100` 文件头称「模块加载时校验」，文件尾称「不自动执行」，且 `validateQuickCommandsAgainstRules()` 无调用方。建议接入回归脚本并修正注释。~~（V3.7.16 已修复）
- [x] ~~**【一般 G6】新增架构文档未登记唯一权威树**：`Docs/Guide/project-structure.md:94-119` 缺 `agent-capability-system.md`；README 却自行加了索引。建议补登记。~~（V3.7.16 已修复）
- [x] ~~**【一般 G7】两篇日志章节编号重复**：`markdown-emphasis-fix.md:91,98`、`prompt-autonomy-fix.md:87,94` 均有两个「四、」。建议重编号。~~（V3.7.16 已修复）
- [x] ~~**【一般 G8】CHANGELOG 链接文字错误**：`CHANGELOG.md:49` 链接文字 `prompt-slimming` 指向 `prompt-autonomy-fix.md`。建议改文字。~~（V3.7.16 已修复）
- [x] ~~**【一般 G9】7 篇日志缺「变更文件清单」章节**：§6 必含，仅 `2026-11-26-guest-identity-ip-fix.md` 具备。建议补齐。~~（V3.7.16 已修复）
- [x] ~~**【一般 G10】README 文档计数严重失准**：`README.md:150` 称 550 篇，磁盘实测 761 篇（Guide 14、Architecture 23+3 decisions）。建议核实口径修正。~~（V3.7.16 已修复）

## 2026-11-28 暂存区全量 Code Review 顺带发现（本批未越权修改）

- [x] ~~**【规范冲突 S1】VITE_* 配置登记口径不一致**：~~（V3.7.16 已修复）已将 `.env.example` 中 22 个缺失的 `VITE_*` 键批量登记到 `backend/config/catalog.py`（L1/非密），与既有 2 项合计 24 项；`CheckConfigRegistry.py` 全绿，规范与门禁口径一致，无需修改 Force_command。
- [x] ~~**【文档漂移 S2】两篇现行架构文档仍引用已删除底图文件**：~~（V3.7.16 已修复）`runtime-map-token-pool.md` 改指向 `common/basemap/definitions/resolveTileUrl.ts` 与 `createOlSource`；`tile-rectify-system.md` 改指向 `CORRECTION_PROXY_SEGMENT` 与 `basemap-catalog-redesign.md`。
- [x] ~~**【契约确认 S3】游客 session payload 字段变更**：~~（V3.7.16 已修复）`_build_temporary_guest_session_async` 显式写回 `is_temporary=False` / `temporary_credential=""`，保持 `/auth/me` 与在线镜像 payload 形状不变，并在代码中注明语义。
- [x] ~~**【门禁脆弱 S4】`check-basemap-catalog.mjs` 末项 id 与总数断言硬编码**：~~（V3.7.16 已修复）总数断言改为 `MIN_PRESET_COUNT=181` 下界（追加不失败、回退才失败），末项断言改为非空；首部锚点与组合数量契约保留。

## 2026-11-29 UI 规范复查顺带发现（本批未越权修改）

- [x] **【视觉规范 T1】`.layer-manager-panel` 仍为常驻 `1px` 描边**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（图层管理浮层，`border: 1px solid rgba(var(--brand-primary-rgb), 0.18)`）。该浮层悬于地图影像之上，按 dev-conventions「视觉层次规范」第二条应改环状阴影 `0 0 0 1px`；V3.7.31 仅收敛 layer-switcher 与目录弹层，本浮层留待后续单独处理。**V3.7.26 已修**：改 `border: 0` + `box-shadow: 0 0 0 1px rgba(...,0.18), var(--toc-shadow-lg)`，不新增投影令牌。
- [x] ~~**【类型错误 T2（2026-11-29 L3 任务顺带发现，非本次改动）】**~~（URL 实时同步改动已收尾）`removeChangeEventListener` 与 `cameraUrlSyncScheduler` 已接入 `camera.changed` 帧合并写入及 `cleanupCameraViewSync()`；全量 `vue-tsc --noEmit` exit 0。
- [x] **【图层定义 T3（2026-11-29 14:30 顺带发现，非本次改动）】** `node scripts/check-layer-definitions.mjs` 报 `vector_google_combo_standard_gcj`、`vector_google_combo_standard_wgs`、`vector_google_combo_pb_roadline_gcj`、`vector_google_combo_pb_roadline_wgs`、`imagery_usgs_topo` 五个 preset stack 引用未定义图层。**V3.7.26 复核已闭环**：`node scripts/check-layer-definitions.mjs` → `OK 307 definitions, orders 1..307, stacks resolve`（归属会话已补齐，退出码 0）。

## 2026-11-30 V3.7.21 暂存区 Code Review（本批未越权修改）

- [x] **【功能接线 T6】跨层级搜索与坐标落区已接线（V3.7.30）**：名称搜索两字符起防抖请求，支持取消过期结果；坐标输入和年份透传；层级徽标与既有选择链路复用。外部 Worker 返回 403/1010，真实结果定位待服务可达后验收。

## 2026-11-30 五级行政区划扩展顺带发现（本批未越权修改）

- [x] **【配置漂移 T5】`deploy/.env` 残留孤儿 key `DOWNLOAD_TOKEN_LIFETIME_MINUTES=60`**：全仓代码已无消费方（V3.x 删除 `DEFAULT_DOWNLOAD_TOKEN_LIFETIME_MINUTES` 常量后的残留），且未登记 `backend/config/catalog.py` / `.env.example`。**V3.7.26 已删除**：`grep -rn` 全仓（排除历史日志）0 消费方，`deploy/.env` 该行已移除；`CheckConfigRegistry.py` 七项全通过（catalog 162 key）。`.env.example` 的 25 个绝密项留空由平台 Secrets 注入，属正确设计，未回填。

## 2026-11-30 51.la 统计口径修正顺带发现（本批未越权修改）

- [ ] **【埋点口径 T4】性能监控 `sendSpaPv: true` 同样把地图状态写回计为 SPA PV**：`frontend/public/min-enhanced.js` 中 `LingQue.Monitor().init({ sendSpaPv: true })`。经核对官方 `js-sdk-perf.min.js` 源码，`sendSpaPv` 走 `registerHistoryHandler()`，同样劫持 `history.pushState` / `replaceState` 并 `record({ dt: PV })`；本批已关闭流量统计的 `hashMode`，但性能监控属另一个产品、另一个 ID（3RqgbbZKGnrTOJ2i），且该开关同时驱动 FPS / 卡顿分段重置，贸然关闭会改变性能数据语义。故本次按 §2.5 只登记不改。后续若灵雀后台出现同样虚高的路由 PV，再单独评估改为 `sendSpaPv: false` 或按真实路由切换手动分段。

## 2026-12-08 V3.7.24 批次 Code Review 顺带发现（本批未越权修改）

- [x] **【原语行为 T7】`UiDialog` 的 `closeOnEsc` 只在 `useDismissable` 注册时读一次**：原实现把 `this.props.closeOnEsc` 作为布尔传给 `useDismissable({ escape })`，`register()` 时决定是否挂 `keydown` 监听，运行期改 prop 不生效。**V3.7.24 已修**：`useDismissable` 的 `escape` / `outside` 扩展为 `boolean | (() => boolean)`，`register()` 恒定挂监听、事件内通过 `resolvePolicy()` 求值；`UiDialog` 改传 `escape: () => this.props.closeOnEsc`。`closeOnOverlay` 原本就在 `onOverlayPointerDown` 内读取 props，不受此缺陷影响。
- [x] **【i18n 债 T8】ApiManagementPanel 文案已接入中英文（V3.7.30）**：页签、日期选项、列头、额度设置与提示使用 apiManagement 命名空间，语义已与现有中文功能对齐，并补齐模型成功率列。
- [x] **【i18n 债 T9】`defineResilientAsync` 骨架的 `aria-label` 硬编码 `'内容加载中'`**：`createSkeletonTree()` 在工具函数内构造 VNode，无 `t` 上下文，21 处懒加载面板的读屏文案因此恒为中文。**V3.7.24 已修**：`import { translate }` 后取 `common.loading`（`translate` 在 render 期读取 `messages` ref，切换语言会触发重渲染）；同时把失败态文案改为 `common.loadFailed`（`locales/core` 中英同步登记）。原记录中的「工具函数内无 `t` 上下文」判断不成立——`translate` 是模块级纯函数，不依赖组件实例。
- [x] **【缺陷 T11】`defineResilientAsync` 的「点击重试」入口从未存在**：失败态把 `onClick` / `onKeydown` / `role="button"` / `tabindex` 写进了 `style` 对象（Vue 只把 `style` 内的键当 CSS 属性，事件与 ARIA 属性一律不生效），且 `defineAsyncComponent` 只向 `errorComponent` 注入 `{ error }`、**从不注入 `retry`**，`props.retry` 恒为 `null`。**V3.7.24 已修**：删除假入口与死 prop，失败态改为静态 `role="alert"`。**遗留能力缺口**：若确实需要手动重试，`defineAsyncComponent` 无法支持（其内部 `retry()` 仅在该次 `load()` 的 catch 内调用才有效，外部再调只会重新拉分片而无人消费结果）；需替换为自建异步边界组件（自行持有 loader 状态 + remount key），属独立任务。
- [x] **【并发协作 T10】并行会话写入的版本归属**：V3.7.24 收口期间检测到并行会话连续写入 V3.7.25–V3.7.31（天气面板 / 路线规划 / 罗盘 / 建筑抓取 / 429 防护），合计约 3000 行。按用户指令全部归并到唯一版本 V3.7.24，CHANGELOG 与日志归并说明已同步；当前暂存区已包含上述全部文件。原记录中的「`submitQuery()` 原型方法已修」已失效——该方案被地图交互式取点取代，方法中途移除，不再作为本批变更项。
- [x] **【门禁工具 T12】`CheckUiConventions.py` 不识别 CSS 块内的 `·` 列表注释，产生硬错误误报**（2026-12-08 终审顺带发现）：**V3.7.25 已修**。`scan()` 原仅跳过以 `*` / `/*` / `//` 开头的行，`user-center-theme.css` 里 `     · 过渡只列具体属性，禁 transition: all…` 这类缩进 + `·` 的块注释续行、以及 `.vue` 模板 `<!-- -->` 里的文案都被当成代码，命中 `TRANSITION_ALL_RE` / `SELECT_RE` 产生误报（后者甚至会把「把原生 `<select>` 换成 ThemedSelect」这句说明注释本身计成一次违规）。现改为 `strip_block_comments(line, state)` 状态机：识别 CSS/JS `/* */`、模板 `<!-- -->`、行注释 `//`（**行注释不改变块注释状态**，否则 `// … /proxy/*` 里的 `/*` 会把后续整段代码吞成「注释中」造成大范围漏判）；并按修正后的真实计数重定基线（z-index 89→84、内联 svg 66→65、硬编码色值 1037→990、select 保持 19）。已知取舍：字符串字面量里的 `/*` / `<!--` / `//`（如 URL）按注释处理，代价是漏判而非误报。
- [x] **【凭据 T13】`category-terrain.ts` 新增天地图底图 URL 带 ArcGIS `token=` 长串**（2026-12-08 终审顺带发现）：**V3.7.25 已核实并标注**。2026-12-09 实测该 China Blender 底图（`webgis.henu.edu.cn` ArcGIS Enterprise WMTS）z=3/x=6/y=3 返回 **HTTP 200 · image/png**，token 仍有效；有效期由服务端策略决定，代码侧无法判定。已在定义处写明失效表现（瓦片静默 404、底图空白无报错）、排查入口（Network 面板看 tile 状态码）与两条处置路径（重新签发 token / 改自有后端代理）。**改代理未做**：需新增后端端点并涉及 SSRF 白名单与限频，属独立 L2/L3 任务。

## 2026-12-09 V3.7.25 顺带发现（均已在本批修复）

- [x] **【测试配置 T14】全量后端测试存在 1 项 async 测试失败**：**V3.7.25 已修**。`backend/tests/test_webhook_helpers.py` 的 `async def test_shutdown_webhook_watches_noop_when_idle` 被 pytest 当用例收集，而 `backend/pyproject.toml` 无 `[tool.pytest.ini_options]`（仓库未启用 pytest-asyncio 自动模式），报 `async def functions are not natively supported`。改为「非 `test_` 前缀协程 `_shutdown_webhook_watches_noop_when_idle()` + 同步包装用例（`asyncio.run` 驱动）」——不引入任何异步插件依赖，任意环境稳定通过。全量由 `220 passed / 1 failed` 变为 **`224 passed / 0 failed`**。
- [x] **【死控件 T15】`AdminControlPanel.vue` 的「开启 Stream 流式增量响应」开关从未生效**：**V3.7.25 已修（彻底清除）**。核对 `git show HEAD:backend/api/agent_chat/schemas.py` 确认后端 `AgentConfigUpdateRequest` **自始就没有** `stream` 字段（pydantic 按 extra 忽略），该复选框自上线起就是纯装饰。已删除：`AdminControlPanel.vue` 的 `switch-row`、`useAgentConfig` 的 `stream`（接口字段 / `DEFAULT_AGENT_CONFIG` / `hydrateAgentConfigDraft` / `buildSavePayload` 四处）、`admin.ts` 的 `stream` 转发、`locales/{zh-CN,en-US}/admin.ts` 的 `streamOn` / `streamOff`（已无引用）。真正的开关是 `ApiKeysManagementPanel` 的「流式模式（管理员默认）」三态下拉。
- [x] **【配额语义 T16】流式通道的配额折算恒为最低 1 额度，与文档「按实际 usage 折算」不符**：**V3.7.25 已修（计费语义修正）**。`upstream` 的 `final` 事件此前只把 `usage` 放在 `rawData.usage` 内、顶层无该键，而 `routes.agent_chat_completions_stream` 读顶层 → 恒 `{}` → `total_tokens=0` → 恒扣 1。现两条产出路径（正常 SSE 与非 SSE 降级）的 `final` 均补发顶层 `usage`（与 `rawData.usage` 同源），路由同时兜底读 `rawData.usage`（兼容旧形状/其他产出方），上游不给 usage 时仍按最低 1 额度。补 3 项后端单测。

## 2026-12-09 全量核实：已修复 / 待完成 / 需决策（V3.7.26 批次）

> **核实方法**：以「代码存在性 + 可执行门禁」为唯一判据，不按 `✅` 数量机械判定。
> 实测命令：`vue-tsc --noEmit`（0 错误）、`eslint src`（0 error / 0 warning）、
> `vitest run`（37 passed）、`pytest`（234 passed / 0 failed，含并行会话的管理员配额用例）、
> `CheckStructureTree`（793/793）、`CheckConfigRegistry`（七项全通过）、
> `CheckUiConventions`（四项棘轮持平）、`CheckVueParadigm`（75 组件通过）、
> `CheckDomainDeps`（0 违规）、`check-layer-definitions`（307 定义 / stacks resolve）、
> `CheckVersionConsistency`（V3.7.26 · 版本表 3 行）。

### 一、本轮核实为「已修复」并勾选的项

| 原条目 | 核验依据 |
|---|---|
| T3 图层定义 5 个 preset stack 未定义 | `node scripts/check-layer-definitions.mjs` → `OK 307 definitions, orders 1..307, stacks resolve` |
| 流式生成器候选轮换不终止外层循环（P1） | `upstream.py` 已有 `stream_locked` 闸门：内层置位（≈:1639）→ 外层 `if stream_locked: break`（≈:1653） |
| `amapBuildingFetcher.ts` 存量 tsc 8 条 | `npx vue-tsc --noEmit` exit 0，全项目 0 错误 |
| `kmz` 未列入 `OPACITY_SUPPORTED_TYPES` | `cesiumLayers.ts` 集合已含 `'kmz'`（注释说明与 kml/geojson 同构） |
| `kmlParser.ts` 死代码 | `useGisLoader.ts:6` 已 import `parseKmlBuffer`，非死代码 |
| freeQuota 后 `balanceData` 语义失效 | `grep -rn "balanceData" src` 0 命中 |
| `writeCompassUrlState` 丢弃 `location.search` | 定性为设计决策：`urlState.ts:60-70` 注明「保留 search 会让已删除的 cs 复活」，非缺陷 |
| `db.py` V3.7.15 曾用号注释残留 | `grep -n "V3.7.15" backend/api/agent_chat/db.py` 0 命中 |
| CHANGELOG 写死构建哈希 | `grep -rn "CesiumContainer-[A-Za-z0-9_-]*\.js" Docs/` 0 命中 |
| 裸 `defineAsyncComponent` 约 12 处 | 仅剩 `HomeView.ts` 的 `SidePanel`，且自带 `timeout`/`onError` 重试，非裸用法 |
| ol 桶导入 6 处 | 全部改子路径 + `eslint.config.js` 新增 `no-restricted-imports`（`paths` 精确匹配，避免误伤子路径） |
| ESLint 存量告警 | `eslint src` 0 error / 0 warning；`AdminControlPanel.vue` 的 v-html 跨行 disable 已改块级包裹 |
| 默认缩放 17 两处硬编码 | `DEFAULT_OL_ZOOM` 单点定义，两处引用，裸 17 清零 |
| 懒加载重试覆盖范围被高估 | `useLazyModules.ts` 头注释补 450ms 窗口与两类不覆盖场景 |
| 未稳定时改用 URL 坐标无留痕 | `__zdebug` 输出新增 `viewSource: 'live' \| 'url'` |
| 新增 expose 未进结构树描述 | 判定不处理：结构树条目按设计只写一行概述，逐 expose 清单与其定位冲突且无门禁收益 |
| 提交前 stat 缓存 | 提交前 `git add --refresh` 执行 |
| T1 `.layer-manager-panel` 常驻描边 | 改 `border: 0` + `box-shadow: 0 0 0 1px …, var(--toc-shadow-lg)` |
| T5 `deploy/.env` 孤儿 key | 已删除；全仓 0 消费方；`CheckConfigRegistry` 全通过 |
| P3-13 `/api/info` 版本硬编码 | 改 `app.version`；**连带修复 FastAPI 0.165 `_IncludedRouter` 延迟展开导致的路由清单丢失**（23 → 126 条），`check_app_import.py` 同步修正 |
| P3-11 端口注册头注释 | 改为「端口表 shallowReactive，可晚于首次渲染注册」 |
| 管理员「今日用量」游客恒 0 / 角色错配 | `_get_user_today_usage_sync` 先解析身份，游客经 `guest_identity_records` 映射 `guest_uid`；新增 3 项单测 |
| README 版本表 4 行 | 收敛回 3 行；新增 `Scripts/CheckVersionConsistency.py` 门禁（实测 OK） |
| 懒加载旧模块图残留 | 新增 `npm run dev:reset`（清 `node_modules/.vite` 后 `--force`） |

### 二、可自主实施项（V3.7.30 状态已追记）

| 条目 | 阻塞点 |
|---|---|
| ✅ T6 跨层级搜索与坐标落区接线 | V3.7.30 已实施；外部 Worker 访问与真机验收仍待完成 |
| ✅ T8 ApiManagementPanel i18n 收敛 | V3.7.30 已实施，中英文语义对齐后接线 |
| ✅ 前端天地图拓扑属性保留 | V3.7.30 已改为原始属性快照 + 派生键，CE/AP/CK/BM 及几何合并均保留原字段；10 项回归通过 |
| 三处时序修复的自动化回归 | 0.5 人日，需抽 `resolveOlViewForConversion` 纯函数 |
| ✅ P3-12 注销后 SSE 停止 | 当前标准退出会离开 HomeView，重入时 reconnect；同路由退出假设暂不成立，见上文核验依据 |
| ✅ 在线服务带与卷帘对比带重叠 | V3.7.30 已分为独立区间，并对极端索引限幅；单测通过 |
| ~~orders 146/150 纠偏方向存疑~~（2026-12-17 复核：V3.7.31 已修正，见上） | 已闭环 |
| ✅ TOCPanel 模板类型缺口核验 | 当前全量 vue-tsc --noEmit 已通过，不能按旧 IDE 快照重复修复 |
| 在线服务子图层独立成层 / CesiumToolPanel 迁入 TOC 等 | 独立方案，未批准 |

### 三、待用户决策 / 需批准（本轮不代决）

- **仍需产品或资源确认**：public/cesium/index.js 误拷贝、njnu-media 疑似多余资源、.github/traffic.json 是否随批、baimo 白膜 CDN 去向、离线底图 307MB、HF Space 国内可达性、CE 3 上游残余自相交、Cloudflare Rocket Loader、游客可打开建筑抓取面板。XYZ 刷新语义已于 V3.7.30 落地。
- **独立架构或产品方案（状态更新）**：`cesium.d.ts` 真类型桥接、`ControlsPanel` 域归属迁至 `common/shell`、`TOCPanel` 阶段性拆解与 `Object.assign(this, ...)` 清零、`exportLayerGeoJson` 3D 无头补齐及 `P3-5` D1 闭环均已于 **V3.7.32** 落地；余留大范围 3D Tiles 分区多实例与逐体贴地继续挂接在各自独立方案。代理 S3/S4 已失去原治理对象；CI 门禁、vue-tsc 与 strict/noImplicitAny 已核实落地，不再重复待办。
- **观察项（低优先）**：T4 `sendSpaPv`、目录树 i18n 缺口、`P3-2` 上游 TODO、`@lucide/vue` size 单位规则、TopBar 36px、测量记录清图不清记录（`decompressor.ts` normalizePath 副本已于 V3.7.32 收编；`--ctp-*` 与 Font Awesome 已于 V3.7.32 下线）。

### 四、并行会话协作提示

本批期间存在并行会话同时写入 `Docs/TODO/bugfix-optimization-plan.md`、`README.md`、`CHANGELOG.md` 与管理员配额相关后端文件（`api/admin.py`、`auth/constants.py`、`auth/quota.py`、`tests/test_admin_quota.py`）。版本号经双方归并统一为 **V3.7.26**；若后续再动本文，请先 `git status` + `ls -l` 复核 mtime，避免覆盖对方刚写入的段落。

### 五、V3.7.29 批次 Code Review 侧发现（2026-12-12，均已修复）

> 用户 2026-12-12 明确要求"修复遗留的 bug"，以下 5 项已在本批同版本内实施并验证（不新开版本号）。

| 条目 | 修复方式 |
|---|---|
| ✅ 非地理参考预览未接入 LA（2 波段）alpha | `rasterUtils.detectAlphaBandIndex` 作为 alpha 判据 SSOT（OL 受管链路 / 非地理参考兜底 / Worker 三处共用）；`tiffWorker` 透传 `alphaBandIndex`，`nonGeorefTiffLayer` 两条解码路径均算 alpha 统计并传给 `buildRgbaFromBands`；后者严格按判据取波段，不再按波段数猜。新增 6 例判据单测。 |
| ✅ `rasterAlphaBand` 死字段 | 三维侧 5 处（接口 / loader / rasterNoData / adapter / nodeBuilder）全部删除，全仓 0 命中。 |
| ✅ `/estimate` 与 `_read_embedded_metadata` 回显异常片段 | 两处改为通用文案 + `logger.exception`；新增 HTTP 层回归 1 例锁定内部路径不泄露。 |
| ✅ `cesiumTocActions.ts` 调 `setNoData` 未消费 promise | 分发器保持同步返回 boolean，改用 `void Promise.resolve(...).catch(...)` 消费异步结果，避免未处理 rejection；提示与元数据回写仍由 store 层负责。 |
| ✅ 三维 `rasterNoData` 重入 / 回收无单测 | 抽出纯函数 `createNoDataRunGuard` / `shouldRevokeBlobUrl`，新增 3 例单测覆盖连点只让最后一次落地、跨图层令牌隔离、未接管 URL 必回收。 |
| ✅ P0-6 float32 哨兵掩膜缺失（详见上文 P0-6 条目） | `isGlslSafeNumber` 判据改为与 OL `numberToGlsl` 一致；float32 哨兵原样输出为合法 GLSL，单测反转。 |

### 2026-12-12 第二批续修

引擎时序回归、远程子层透明度、可配置 Turnstile、UI P3 分类迁移与 auth 惰性门面已实施；详细范围与仍待外部验收项见 [第二批方案](2026-12-12-legacy-todo-followthrough-plan.md)。Vite 的大 chunk 告警仍存在，本批仅消除 auth 动静态导入冲突，未提高告警阈值。

### 2026-12-13 审查观察：历史 CHANGELOG 相对链接

- 本批归档方案与日志链接已修复，三份直接迁移方案补旧路径转向页，保留历史引用。
- [x] ~~存量 `Docs/Guide/CHANGELOG.md` 仍有历史相对链接断裂（例如 `LLM_record/26-11/...` 少 `../`、旧 `.js` 源路径、`Architecture/...` 少 `../`）；属于历史文档治理，不在本批审查范围。后续应仅逐项修链接目标并保持历史正文事实，不做版本重写。~~ **2026-12-17 已修（V3.7.39）**：49 条断裂修 45 条（仅改链接前缀/扩展名，正文事实未动）；余 4 条目标日志文件不存在（`2026-07-29-task3-common-domain-migration.md`、`2026-07-29-v3496-frontend-domains-phase9.md`、`2026-07-24-cloud-performance-optimization.md`、`2026-07-23-terrain-clamping-arcgis-optimization.md`），保留原样不臆造目标。
- `mapCommand/shared.ts` 的单要素超大 GeoJSON 仍可能突破 60k 输出目标，进入模型前另有 6000 字符截断；未在本批扩大修改共享导出策略，需单独明确超限时“错误/截断/仅文件下载”的契约。

### 2026-12-13 V3.7.34 侧发现：Cesium 同 id 重绑定未套用已提交样式（待独立任务）

- 症状：`frontend/tests/portrayal/cesiumPresentation.test.ts` 的 "same layer id rebinding applies committed styles to the replacement source and releases old parts" 在全量与单跑中均稳定失败——期望 `Color.GREEN.withAlpha(0.5)`，实得 alpha `0.12`（默认填充不透明度），即替换数据源后已提交 `StyleDocument` 未落到新 source 的 polygon material。
- 归属：`cesiumPresentationBridge.ts` 与该测试均为 V3.7.33 暂存新增；V3.7.34「编辑目标枚举」任务未触碰二者，属既有问题，按 Force_command §2.5 记录而不顺手修改。
- 建议排查入口：`createCesiumPresentationBridge().sync()` 在 `findImport()` 返回新实体集合时是否把 `record.presentation` 重新编译到替换后的实体（新 source 的默认样式覆盖了已提交文档）。修复需配回归并保持旧的 parts 释放语义。
- **2026-12-14 复核更新**：该用例在当前工作区已通过（`npx vitest run tests/portrayal/cesiumPresentation.test.ts -t "same layer id rebinding"` → 1 passed），全量 67 文件 545 项亦全绿；本条保留为历史记录，无需再开独立任务。

### 2026-12-14 V3.7.34 暂存区审查侧发现（同批已全部收口）

- [x] `useLayerControlHandlers.loadCustomMap` 曾只保留 `success` / `message` / `layerId` / `result`，丢弃 `loadCustomMapInternal` 算出的 `kind` / `detail` / `url`。已用对象持有探测结果并在返回时还原三元组（失败路径回退为请求 URL），恢复重构前的返回契约；`switchResult.customLoadResult` 的消费方重新可按识别类型分支。
- [x] `remoteServiceImport.executeRemoteServiceImport` 的 `published` 守卫实为**必要**补偿而非冗余：其窗口严格位于「场景已 `publish()`」与「`context.commit` 交出所有权」之间，该区间唯一可抛点是 `commit` 自身校验，此时记录已写入注册表必须回滚。已重命名为 `recordPublished` 并就地写明分界语义，避免后续误删。
- [x] 版本号比对与 README 解析的前缀大小写口径已对齐（`^v?…$i`）；`useLandingGithubAndVersion.parseVersionFromReadme` 仍接受两段式 `V3.7` 并归一化为 `V3.7.0`——若未来允许两段式正式版本，需同步 `CheckVersionConsistency.py` 的三段式正则（当前不构成缺陷）。
- [x] 共享资源空态文案目录名错字：`zh-CN` / `en-US` 均写 `public/ShareDate`，实际目录为 `public/ShareData`。两处文案已更正。
- [x] 既有 `cesiumPresentation.test.ts` 同 id 重绑定用例已在当前工作区通过（全量 68 文件 551 项全绿），上文条目仅作历史记录。

### 2026-12-14 首轮人工验收缺陷（同日已全部修复）

| 编号 | 症状 | 根因 | 修复 |
|---|---|---|---|
| ✅ B-1 | 武汉建筑样例失败只提示「导入失败，请重试或检查数据」 | 远端 `3dtiles.negiao.cc.cd/baimo/tileset.json` 实测 **403**，Cesium 抛出的错误无 message，归一化后退化为通用文案；且该样例 `rootJsonUrl` 误指本地不存在的路径 | 样例加载统一带出「名称 + 地址 + 状态码」；`rootJsonUrl` 改真实远端；`normalizeImportError` 兜底串拼接错误类型/错误码/资源地址 |
| ✅ B-2 | 美国摄影测量报成功但相机掉到 z≈11.62 m 黑屏 | `destination: boundingSphere.center` 把相机放进模型中心 | 改用 `flyTo(tileset, { offset: HeadingPitchRange(0,-45°, max(1, radius×2.5)) })` |
| ✅ B-3 | 镇远节点显示为「腾讯建筑高度」 | `loadSampleTileset` 记录名沿用历史遗留常量 | 更正为「镇远古城」 |
| ✅ D2 | 5 轮往返 3D 高度在 714.96 / 1244.69 间跳 | 尺度校正 `curH × (targetG/measured)` 为乘性反馈环，逐轮放大残差 | 先置相机于解析高度→在该高度测量→以解析高度求解校正值，结果变为纯函数 |
| ✅ C1 | 成功提示弹两次、导入记录两条 | 同地址被按钮/回车/事件回流重复提交，各自新建任务 | 按「地址+样式地址+图层名」签名去重（进行中复用 Promise，1.5 s 内复用成功结果，失败不缓存） |
| ✅ C5 | 不可用地址未拒绝，TOC 多出坏节点 | 只做格式识别，无端点可达性校验 | 提交前探测首个瓦片 URL；**仅网络层失败拒绝**，HTTP 响应与超时放行 |
| ✅ J5 | 刷新后导入/绘制图层不恢复 | **非缺陷**：用户图层与绘制成果从未持久化 | 已修正验收方案 J5 的预期描述 |
| ✅ B-4 | 系统自产 GeoJSON（`HENU_超分重建后-边框.geojson`）回导 3D 报「三维图层尚未进入可管理的 TOC」 | 该判据把「记录可查」与「adapter 已装配」合并成同一句文案，无法区分原因；且 `getRecord` 用 `===` 直接比较 id，店内 id 恒为字符串、调用方可能持数值 | `getRecord` 统一 `String(id)` 比较；校验器拆成 `ENGINE_NOT_READY`（可重试）与 `REGISTER_FAILED`（带记录名/id/店内条数）；`registrationValidator` 允许返回 Promise 并在 `importItem` 中 `await`，让出一个微任务吸收 adapter 装配时序；新增 `tocRegistrationContract` 3 项回归 |
| ✅ WMTS retry | 取消后相同 WMTS 地址重试一直等待 | 能力文档的未完成 Promise 被缓存且请求未关联任务 signal | 仅缓存成功解析文档；请求使用本任务 signal，取消项不进入缓存 |
| ✅ WMS metadata | Capabilities/CORS 失败时仍返回导入成功 | `ensureWmsServiceInfo` 返回 null 后静默跳过注册，尾部仍接受 WMS 类型 | 空元数据在任何切换前转成结构化失败，保留旧服务 |
| ✅ 3D switch | 3D 未完成导入在切回 2D 后仍向隐藏场景提交 | `v-show` 保留组件且任务只校验是否卸载 | 隐藏时注销 Cesium 导入端口以中止在途任务，显示时恢复注册 |

### 2026-12-16 V3.7.38 终审修复：`VITE_WAYBACK_RESOLVE_URL` 配置登记（已收口）

- 原症状：`python Scripts/CheckConfigRegistry.py` 报 F2：`frontend/src/config/publicRuntime.ts` 使用 `VITE_WAYBACK_RESOLVE_URL`（默认 `https://api.negiao.cn/api/wayback/resolve`），但 `deploy/.env.example` 未登记该 key；归属 V3.7.38 暂存区 Wayback 瓦片网格查询接入。
- 修复（V3.7.38 终审）：按配置登记前置流程在 `deploy/.env`、`deploy/.env.local`、`deploy/.env.example` 与 `backend/config/catalog.py` 同步登记 `VITE_WAYBACK_RESOLVE_URL=https://api.negiao.cn/api/wayback/resolve`（L1 公开常量，CF Worker negiao-api）；`python Scripts/CheckConfigRegistry.py` 已全绿（catalog 174 key · 前端 VITE 27 个）。

### 2026-12-18 配置口径与行为决策台账（八代理审计批登记，实施状态见各行）

> 来源：2026-12-18 bug 与遗留审计批次（`Docs/LLM_record/26-12/2026-12-18/2026-12-18-bug-and-legacy-audit-fixes.md`）。下表保留决策依据；行内标注「已实施」的项已按 catalog 权威/最小行为修复口径落地并通过复核，其余项仍待拍板。

| # | 决策项 | 现状（实测） | 候选口径 | 影响 |
|---|---|---|---|---|
| 1 | `GUEST_IDENTITY_RETENTION_DAYS` 7 vs 90 | **已实施 a) 统一 7**：catalog/代码兜底/任务 L2 默认值/治理方案/.env.example 全部 7；生产 `deploy/.env` 未显式配置时即按 7 | a) 统一 7（激进清理）；b) 统一 90（保守保留） | 游客身份记录（配额主体映射）保留时长 |
| 2 | `AGENT_MAX_TOKENS` 32768 vs 65536 | **已实施 b) 以 catalog 65536 为默认**：代码/文档默认 65536，`deploy/.env` / `.env.example` 的 32768 作为部署显式覆盖保留并加注释；schema 上限 131072 | a) 以 32768 为生产基线（同步 catalog）；b) 以 65536 为默认（同步 .env*） | Agent 单轮输出上限 |
| 3 | `PRESENCE_IDLE_CHALLENGE_SECONDS` 1800 vs 300 | **已定口径 b) catalog 300 为默认**：调用点默认值与 catalog 对齐（回归断言），`deploy/.env` 1800 为生产显式覆盖保留；不再把部署覆盖误当默认 | a) 1800 为长期基线（同步 catalog/.env.example 与 identity-auth-security.md）；b) 回退 300 | 在线僵尸检测触发阈值；300 更激进地踢沉默标签页 |
| 4 | `addBaseImageryLayers` 设计口径 | 仅做 remote-service 适配器/TDT 叠加/OSM 建筑/Google 3D Tiles/自定义 Ion 同步并恒返回 `true`，不直接加底图 ImageryLayer；boot 链 `basemapReady` 无判错价值 | a) 保留「启动编排钩子」语义并改返回 void/改名；b) 改为真实加载结果（需逐子项可等待） | Cesium boot 失败重试链的判据质量 |
| 5 | `/monitor/logs/stream` 日志流鉴权 | **按用户拍板撤回鉴权（2026-12-18）**：所有用户均可见/可订阅日志监控，不设管理员门槛、不做安全设置；历史 S3 鉴权方案不再适用 | a) 一次性 ticket + SSE；b) 改 fetch 流 + Authorization；c) 维持无鉴权（用户选定） | 日志 PII 暴露面（用户明确接受） |
| 6 | `coordinateFormatter` `format_1/format_2` 符号 | **已实施**：改为带符号小数输出（与 `parseCoordinate` 往返一致），同步格式文档与 7 例回归；`format_3/4` 的方向后缀保持不变 | a) 补方向后缀；b) 保留绝对值（复制面板场景自认） | 坐标复制跨半球无法还原 |
| 7 | `normalizeCoordinate` 纬度越界镜像 | **已实施 a) 输入层拒绝越界**：`parseCoordinate` 越界返回 null，`normalizeCoordinate` 不再静默镜像；顺带修复带方向小数的 dmsToDecimal 度/秒参数错位 | a) 输入层拒绝越界；b) 钳制到 ±90；c) 保留现状 | 输入 91 会静默落到对面纬度 |

> 已在代码中落地、不在本台账的配置项：`VITE_EMERGENCY_GUEST_MODE`（.env.example 已改回 0 与基线一致）、游客 TTL/限频/保留期走 L2 `get_effective_int`（行为修复，不改默认值）。

## 2026-12-17 遗留清理（V3.7.39，已收口）

- [x] 体积云画质断言对齐用户主动优化值：保留 `smooth.layer0Coverage = 0.20`、`balanced.layer1Coverage = 0.20`，`cloudRenderBudget.test.ts` 断言由 `0.28` 改为 `0.2` 并加注释说明勿改回，全量 vitest 744/744。
- [x] 贴地导出收敛：删除 `forceDataSourceClampToGround` 死导出，`renderingRegressions.test.ts` 改逐 Entity 调用 `forceEntityClampToGround`；`isTerrainEnabled` 移入 `terrainReadiness.ts` 非导出，`terrainClampService` 改经 `isTerrainReady`。
- [x] 文档治理：`frontend/README.md` 环境变量段按 §4 SSOT 重写 + 修复架构文档断链；`Docs/Guide/CHANGELOG.md` 45 条历史相对链接与 `Docs/TODO/archive/` 5 条链接修复（余 4 条目标日志不存在保留原样）；`Docs/Guide/project-structure.md` 补齐漏登记的 Architecture/TODO 条目；本文件过期复选框按代码/门禁实测勾选。
- [x] 历史遗留审计清理（Workflow 60 项，L2 可闭环项全部实施）：底图目录文案 i18n（新增 `basemapCatalog` 命名空间，`CesiumToolPanel` / `LayerControlPanel` / `useBasemapCatalogUi` 接入）；前端 7 个无引用文件删除（`importUtils.ts`、`composables/index.ts`、`planar-route/utils/map.ts`、`shpWorker.ts`、`providers/terrain/util.ts`、`api/backend/routing.ts`、`api/backend/weather.ts`）与一批死导出/死函数/兼容参数删除（`CESIUM_CSS_URL`、`httpStatusMap` 4 函数、`useRouteCalc` 2 函数、`location.ts` 3 包装、`admin.ts` 6 个访问事件包装、`useCesiumLayers.backendBaseUrl`、OL `queryRasterValueAtCoordinateRef` 等）；后端删除 BD-09 互转、`consume_stream_ticket`、`time_utils.get_local_now_str`、`metadata_to_dict`、`list_tasks_before`、`_delete_system_config_keys_sync`、`auth/constants` 4 项、`spatial/utils` 2 项、`oauth.serialize_oauth_user_payload`、`_running_in_container`、`statistics` 坐标混淆常量、`guest_token._MAX_TOKEN_AGE_SECONDS`，4 处本地 `_iso_now` 收敛为 `core.time_utils.iso_now()`；`parseFiniteNumber`/`formatZParam` 收敛至 `urlQueryReader.ts`，`stripTrailingSlash`/`withTrailingSlash` 收敛至 `publicRuntime.ts`；注销死配置键 `WEBGIS_ASSUME_IN_CONTAINER`、`VITE_TIANDITU_SEARCH_DEFAULT_BOUND`（catalog 174 → 172 key，`.env.example` / `.env` 同步）；`vite.config.ts` Vitest 期间跳过 manifest/shader 写盘；`check-basemap-catalog.mjs` `MIN_PRESET_COUNT` 174 → 292；`CheckUiConventions` 基线 714 → 712；结构树文档同步（`frontend-structure.md` 907/907，`backend-structure.md` 124/124，TODO 索引 44）。
- [ ] 仍待用户决策 / 实机 / 外部条件（本轮审计已确认但未施工）：
  - [ ] 贴地统一化实机回归、注册自检 `console.warn` 升级断言、baimo 白膜 CDN 去向、模型升降级语义（L3）。
  - [ ] 结构树门禁扩展（L3）：`CheckStructureTree.py` 现按 basename 比对，同名文件（`index.ts` 36 个、`types.ts` 11 个）可静默绕过；需解析相对路径做双向 diff 并补 fixture。
  - [ ] `CheckUiConventions.py` 的 `HEX_RE` 只匹配 6 位 hex，3 位简写色值（约 182 处 / 39 文件）未计入 `hardcoded_hex`；是否纳入指标需决策（纳入需扩展正则并重设基线，不纳入需在脚本注释记录排除范围）。
  - [ ] `deploy/.env.example` 与 catalog/运行时默认值冲突：`VITE_EMERGENCY_GUEST_MODE=1` 注释「默认 1=开」但 `publicRuntime.ts` 兜底 `0`、catalog default `0`、`deploy/.env` 为 `0`；`AGENT_MAX_TOKENS` catalog default 65536 而 `.env.example`/`.env` 为 32768。需决定统一到哪个默认值，并考虑在 `CheckConfigRegistry.py` 增加默认值一致性校验。**2026-12-18 更新**：`VITE_EMERGENCY_GUEST_MODE` 已改回 `0` 并修正注释；`AGENT_MAX_TOKENS` 见「2026-12-18 配置口径与行为决策台账」#2；默认值一致性校验仍待做。
  - [ ] 配置登记表 20+ 个已迁出 tile-proxy 的死 key（`PROXY_*`、`GCJRE_TILE_MAX_MB`、`SHIPS66_TILE_URL_TEMPLATE` 等）仍在 catalog / `.env*` / `backend/README.md`；需确认外部 tile-proxy 不依赖本仓 `deploy/.env` 后整体移除，并给 `CheckConfigRegistry.py` 增加「catalog key 无代码引用」检查与 `get_effective_int` 辅助识别。
  - [ ] `backend/pyproject.toml` 未声明 `pytest` / `pytest-asyncio` / `ruff` dev 依赖（`uv.lock` 无 pytest），需补 `[dependency-groups] dev` 并联网重生成 `uv.lock`（本地 `.venv` 为手工安装）。
  - [ ] `build:analyze` 按 `mode === 'production'` 选 env，读的是 `deploy/.env.local` 开发值，且 `isProductionLikeBuild` 又把它当生产构建；需决定 analyze 模式应读 `.env` 还是明确文档化为本地分析构建。
  - [ ] `frontend/tests/**/*.ts` 不在 `tsconfig.json` include 内，`lint` 脚本与 CI 只检查 `src`（当前本地以 `eslint src tests --max-warnings=0` 手工验证）；与用户暂存的 `.github/workflows/pre-check.yml` 耦合，待用户处理暂存区后一并调整。
  - [ ] 用户暂存区（不触碰）：`frontend/package.json` 中 `format` 脚本依赖未声明的 `prettier`、`docs:index` 脚本指向 `generate-boundary-index.mjs` 的 `src/composables/map/features`（目录不存在导致 ENOENT，`BOUNDARY_INDEX.md` 严重过期）、`protobufjs` 依赖是否仍需要；`pre-check.yml` 已删除前端 Vitest / 后端 pytest / Scripts fixture 单测且未跑 `shaders:check`（build 会自动重写 bundle 掩盖漂移）。以上均需在用户暂存区决策后处理。
  - [ ] 在线镜像 P2：`Docs/TODO/README.md` 记录的 `session_sig` 校验先于 `mark_heartbeat` 尚未实现（涉及 `backend/api/realtime_stats.py`、`auth/session_archive.py`、`session.py`、`guest_token.py`），需真机/线上会话联调。
  - [ ] `identifyPresentation.ts` 内联兜底色按绿主题写死（`#2e7d32` / `#33443a`），受 iframe 注入失败兜底路径限制，需随主题注入方案一并调整。
- 日志：[2026-12-17 遗留问题清理](../LLM_record/26-12/2026-12-17/2026-12-17-legacy-issue-cleanup.md)
