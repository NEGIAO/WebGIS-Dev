# 全站音乐运行时缺陷修复（键盘双触发 / 关闭回收 / 菜单与轨迹竞态）

- 日期：2026-12-27
- 触发：对暂存区 `domains/common/music` 重构的 code review 复查（并行会话结束后再次确认）

## 背景与已确认缺陷

复查暂存区 + 工作区（并行会话已修复 effectScope 与 Message 门控）后，以下缺陷仍然存在：

1. **全局模式下按 1–6 键被双监听重复触发（P1）**
   - `frontend/src/app/composables/useHeroStatSequencer.ts`：`onMounted` 无条件 `window.addEventListener('keydown', onEarlyKeydown)`；`onEarlyKeydown` 在 runtime 已存在时仍会 `ensureActiveRuntime({autoStart:false}).then(rt => rt.onKeydown(event))`。
   - `frontend/src/domains/common/music/services/musicSequencerRuntime.ts`：`mount()` 同样 `window.addEventListener('keydown', onKeydown)`。
   - 结果：落地页激活「完整演奏」后按键，`triggerUserPad` / `playNoteTone` 各执行两次（双音叠加、脉冲计数 +2）。非全局路径原本靠 `ensureRuntime()` 中的 `removeEarlyKeydown()` 规避，全局路径缺失该步骤。

2. **`closeGlobalMusic()` 未回收 runtime，关闭后落地页预览永久失效（P1）**
   - `frontend/src/domains/common/music/composables/useGlobalMusicEngine.ts`：关闭只 `stopSequencer()` + `active=false`，`engine.runtime` / `engine.runtimePromise` 仍为真值 → `useHeroStatSequencer.canRunPreview()` 恒为 `false`，15s 纯视觉预览无法恢复；runtime 的 `visibilitychange` 在切回标签页时仍会重新 `startSequencer(420)`；关闭后点「切换曲谱」也会再次 `startSequencer(180)`。
   - 附加问题：runtime 重建时 `trackIndex` 归零（canon），但 `engine.currentTrack` 仍是上次曲目，`mount()` 未回写 `currentTrack.value` → 重新开启后标题与实际演奏曲目不一致。
   - 关闭期间若 runtime 动态导入仍在途，`.then` 只检查 `disposed`，会在关闭后挂载僵尸 runtime。

3. **音色菜单无外部点击 / Esc 关闭（P3）**
   - `useMusicDockController.ts` 仅在选择音色、折叠、模式切换时置 `isTimbreOpen=false`；`role="menu"` 但用户点击外部或按 Esc 无法关闭，且 Esc 会穿透到 runtime 的 `onKeydown` 触发 `resumeAutoMelody()`。

4. **`playTrajectory` 未清理上一轮 `arriveTimer`（P3）**
   - 快速连续切换 `dockMode` 时旧 760ms 定时器可能在新一轮 `launching` 阶段把 `phase` 置回 `settled`。

5. **上行贝塞尔只夹持 y，未夹持 x（P3）**
   - `musicDockTrailRenderer.ts` 的 `computeFlightControlPoints` 上行分支 `cp1.x / cp2.x` 可越出视口（文档称“控制点全部夹持在视口内”）。

6. **中文 aria 文案过期（P3）**
   - `zh-CN.ts` 的 `musicDockAria` 仍写「落地页琴音悬浮播放器」，播放器已全站/地图页常驻。

不属本次修复范围（非 bug，记录备查）：`useHeroStatSequencer.ts` 遗留的非全局分支死代码、控制器双模式死 API、合成器 buffer 缓存无上限、`#topbar-music-slot` 空容器约束注释。

## 修复方案

1. **`useHeroStatSequencer.ts`**
   - `onEarlyKeydown`：在 `STAT_KEY_BINDINGS` 校验后增加 `if (getActiveRuntime()) return;` —— runtime 已挂载时由其自身监听处理，未挂载（含动态导入在途）时保持原有提前接管逻辑。
   - 新增 `stopActivatedWatch`：全局模式下 `watch(hasActivatedAudio, active => { if (!active && canRunPreview()) startPreview(280); })`，关闭播放器后自动恢复 15s 静默预览；`onBeforeUnmount` 中释放。
2. **`useGlobalMusicEngine.ts`**
   - `EngineSingleton` 增加 `runtimeEpoch`；`ensureGlobalRuntime` 捕获 epoch，在 `.then` / `.catch` / `.finally` 中校验，关闭后到期的旧导入直接丢弃且不污染新一轮 loading 状态。
   - `closeGlobalMusic`：`runtimeEpoch += 1` → `runtime?.dispose()` → `runtime=null` → `runtimePromise=null` → `isLoadingFull=false` → 重置 `progress/currentTimeMs/currentSectionKey`。
3. **`musicSequencerRuntime.ts`**：`mount()` 起始处 `currentTrack.value = getActiveSpec()`，保证重建后曲目元数据与 `trackIndex=0` 一致。
4. **`useMusicDockController.ts` + `GlobalMusicDock.ts/.vue`**
   - 新增 `dockRootEl`（`<aside ref="dockRootEl">`），`watch(isTimbreOpen)` 在展开时注册 `document` 捕获阶段 `pointerdown`（点击 root 外部即关闭）与冒泡阶段 `keydown`（Esc 关闭并 `stopPropagation()` 防止穿透到 runtime）；关闭/卸载时移除。
   - 抽出 `clearArriveTimer()`，在 `clearTimers`、`playTrajectory` 起始、`watch(dockMode)` 模式切换时调用并复位 `isArrivalPulse`。
5. **`musicDockTrailRenderer.ts`**：新增 `clampViewportX()`（`typeof window === 'undefined'` 时原样返回），上行/下行控制点 `cp1.x`、`cp2.x` 均夹持在 `[12, innerWidth - 12]`。
6. **`locales/core/zh-CN.ts`**：`musicDockAria` 改为「全站琴音悬浮播放器」。
7. **`TopBar.vue`**：给 `#topbar-music-slot` 加注释，声明该 div 必须保持无子节点（GlobalMusicDock Teleport 目标，避免被 Vue patch 清空）。

## 验收标准

- 新增单测：
  - 全局 runtime 已挂载时模拟同时触发早/晚两个 keydown 监听，`userPulseSeqs` 仅 +1（修复前为 +2）。
  - `closeGlobalMusic()` 后 `engine.runtime === null`、`runtimePromise === null`、`hasActivatedAudio === false`，且 15s 预览自动恢复（`djBeatMap` 出现节拍）。
  - 音色菜单在 Esc / 外部 pointerdown 下关闭，root 内部 pointerdown 不关闭。
  - `computeFlightControlPoints` 在 `window.innerWidth=1280` 下控制点 x ∈ [12, 1268]。
- `npm run typecheck`、`npx eslint src --max-warnings=0`、`npx vitest run tests/ui/landingStatItems.test.ts` 与全量 `npx vitest run` 通过。
- 仓库静态门禁（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency` / `CheckArchGuardrails`）通过。

## 验证结果

### Automated Verified（自动化验证已通过）

- **回归用例有效性验证**：临时把 `onEarlyKeydown` 的 `getActiveRuntime()` 守卫改为 `false &&` 后运行新用例，失败信息 `expected 2 to be 1`（证实修复前确为双触发）；随后恢复守卫并复跑通过。
- **前端类型与规范**：
  - `npm run typecheck`（`vue-tsc --noEmit`）：通过（0 错误）
  - `npx eslint src --max-warnings=0`：通过（0 错误 / 0 警告）
- **单元测试**：
  - `npx vitest run tests/ui/landingStatItems.test.ts`：22/22 通过（新增 4 条：全局按键不双触发、关闭回收 runtime + 重建曲目元数据 + 15s 预览恢复、音色菜单 Esc/外部点击关闭、贝塞尔控制点 x 夹持）
  - 全量 `npx vitest run`：197 个测试文件 / 1,355 条测试全部通过
- **8 项仓库静态门禁**：
  - `CheckStructureTree.py --quiet`：通过（文档 1,083 / 磁盘 1,083，漏登记 0，幽灵 0）
  - `CheckDocumentation.py --quiet`：通过（后端 205/205，TODO 46/46）
  - `CheckConfigRegistry.py -q`：通过
  - `CheckDomainDeps.py frontend/src`：通过（0 违规）
  - `CheckVueParadigm.py frontend/src`：通过（92/92）
  - `CheckUiConventions.py`：通过（z-index 0 / select 0 / 内联 svg 12 / 十六进制 169）
  - `CheckVersionConsistency.py`：通过（V3.7.59）
  - `CheckArchGuardrails.py --quiet`：通过（FE SCC=0 · BE SCC=0 · barrels=7/7 · inlineVue>150=0 · **TS>700=23/23** · PY>850=2/2）；`useHeroStatSequencer.ts` 修复中一度达到 701 行触发门禁，已压缩到 699 行
- **生产构建与包体积**（`npx vite build --outDir <临时目录>`，避免清空仓库内 `dist/assets` 被沙箱拦截）：
  - 构建成功；`CheckBundleBudget.py --dist <临时目录>` 测得：`cesium_container` 188.66、`entry_closure` 87.59、`entry_js` 24.11、`home_view` 208.84、`landing_view` 22.02（修复前 19:03 构建为 21.92，本修复 +0.10 kB）
  - ⚠️ `CheckBundleBudget.py` 当前报 FAIL（`entry_closure 87.59 > 83.13`、`landing_view 22.02 > 19.49`），原因**不是**本次修复：并行/外部操作在 19:07 将 HEAD 从 `6bfded10a`（自动更新访问统计 PR，其 CI 按 CI 构建重定了基线）reset 回 `b09f7e737`，把 `.github/traffic.json` 与 `Scripts/bundle-budget-baseline.json`（CI 实测值：entry_js 82.50 / home_view 363.91）留在了暂存区；本地与 CI 的 chunk 切分不同导致本地必然超出该基线。提交前需恢复 V3.7.59 基线或按本地构建重新定基线（本修复未改动该文件）。

### Needs Real-Device / Manual Verification（待真机 / 人工确认）

- 桌面/移动浏览器：落地页开启「完整演奏」后按 1–6，确认单音（不再叠音）；点击播放器 × 关闭后确认 15s 静默预览自动恢复、切回标签页不再出现静默节拍；关闭后重新开启确认曲名从《Are You Lost（节选）》开始。
- 音色菜单：桌面点击菜单外部、按 Esc 均可关闭；移动端触控外部点击关闭正常。
- 轨迹：从右下角贴边位置飞向顶栏时弧线不再冲出右侧视口。
