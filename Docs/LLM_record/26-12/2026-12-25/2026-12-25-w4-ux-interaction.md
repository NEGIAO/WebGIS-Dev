# W4 交互与体验优化（URL 面板状态 / 移动端触控 / i18n / 主题令牌）

## W4-A：UI 面板树状 ID 与 URL 压缩编码状态同步（已获批方案 `2026-12-18-ui-panel-url-state-plan.md`）
- **目标**：落地一期基础设施与核心壳层 + 二期 `PanelPort` 端口接入（`SidePanel`、工具箱、`MapDownloader`、`FloatingAccountPanel`、`CesiumToolPanel`），全部置于 `common/url-state/` 并保持零 `ol`/`cesium` 依赖。
- **方案**：
  - `panelRegistry.ts`：稳定 bit `0..42`、祖先链与互斥组（`side-main`/`toolbox-sub`/`download-tab`/`account-tab`/`cesium-tab`）、引擎与权限约束。
  - `panelCodec.ts`：复用 `codec/positions.ts` 的 `encodeBase62`/`decodeBase62`，前缀 `1.` + 低位 4-bit XOR 校验，空态返回 `''`。
  - `panelPort.ts`：引擎无关注册端口（`ol`/`cesium` 面板按前缀认领待恢复 ID）。
  - `stores/usePanelUrlStore.ts`：三阶段懒恢复（壳层立即恢复 → 懒加载面板/引擎按需认领且 `view=ol` 跳过 `cesium.*` → 鉴权就绪后静默剥离无权 `account.*`），`isRestoring` 锁 + 3s 兜底释放，经 `createQuerySyncScheduler` 仅增量写入 `ui` 键。
  - `urlParamSanitizer.ts`：新增空 `ui` 剥离规则。
- **验收**：`frontend/tests/url-state/panelUrlState.test.ts`（≥15 用例）全绿，9/9 门禁与前后端校验全绿；真机刷新/分享/无权降级标为待人工验证。
- **改后数据与结果（Automated Verified）**：
  - 新增 `panelRegistry.ts`（bit 0..43）、`panelCodec.ts`（`1.` 前缀 + 4-bit XOR 校验 + Base62）、`panelPort.ts`（含懒挂载暂存补发）、`stores/usePanelUrlStore.ts`、`useHomePanelUrlSync.ts` 与 `urlParamSanitizer.ts` 空 `ui` 清洗规则；接通 `HomeView`、`MapDownloader`、`FloatingAccountPanel`、`AdminControlPanel`、`CesiumToolPanel`。
  - 包体积隔离验证：`entry_js_gzip_kb` `23.48 kB` (`+0.00`)、`entry_closure_gzip_kb` `84.37 kB` (`+0.00`)、`landing_view_gzip_kb` `13.77 kB` (`+0.00`)；因已获批新功能本身逻辑，`home_view_gzip_kb` `274.61 → 276.52 kB`（仍较 W1-A 基线 `276.71` 低 `0.19 kB`）、`cesium_container_gzip_kb` `208.90 → 209.11 kB`（`+0.21 kB`），已更新棘轮基线。
  - 验证：9/9 仓库门禁全绿（`frontend-structure` 1022/958 唯一、`CheckDomainDeps` TOTAL: 0、`CheckArchGuardrails` 全绿）；FE `typecheck`/`eslint --max-warnings=0`/`build`/`check:layer-definitions`/`check:basemap-catalog` 全绿，`vitest` `152 files / 1086 passed`（`panelUrlState.test.ts` 16/16）。
  - **Needs Real-Device / Manual Verification**：真机/多浏览器打开多层子 Tab 刷新还原、复制分享链接新开标签页还原、全关后地址栏剔除 `ui`、未登录/普通账号打开含 `account.admin.*` 分享链接静默降级。
  - **补丁修复（工具箱 4 页签双向同步）**：`TOCPanel.ts` 新增 `tab-change` emit 经 `SidePanel`（`toolbox-tab-change`）回写 `HomeView`/`useHomePanels.handleSwitchToolboxTab`；`panelRegistry.ts` 补齐 `side.toolbox.style`（`bit: 17`），`useHomePanelUrlSync.ts` `TOOLBOX_SUB_TABS` 纳入 `'style'`。

## W4-B：移动端 `pointer: coarse` ≥40px、高频面板 i18n 与主题令牌棘轮
- **目标**：
  1. 为 11 个高频面板补齐 `@media (pointer: coarse)` 触控目标 `min-height/min-width ≥ 40px`（无 `transition: all`）；
  2. 清理 12 个高频运维/图层面板模板中的硬编码中文可见文案至对称 `zh-CN`/`en-US` 语言包；
  3. 替换 `LogMonitor`/`NavTargetPicker`/`NavGuideHUD`/`PalaceExplanationPanel`/`CesiumDataImportDialog`/`PreferencesTab` 的硬编码 6 位 hex 为主题令牌，使 `CheckUiConventions` 的 `hardcoded_hex` 从 `435` 棘轮收紧至 `≤ 335`；
  4. 新增 `frontend/tests/ui/uxInteractionClosure.test.ts`（语言包键对称、11 面板 coarse-pointer 断言、已清理面板无硬编码中文模板文本断言）。
- **改后数据与结果（Automated Verified）**：
  - 主题令牌棘轮：`theme.css` 新增 `--console-*`、`--hud-*`、`--compass-*`（含 Sass `rgba()` 所需的 `-rgb`）、`--dialog-text-*`、`--swatch-blue-*`；清理 6 个重灾文件共 116 处硬编码 6 位 hex（`LogMonitor` 54 / `NavTargetPicker` 27 / `NavGuideHUD` 17 / `PalaceExplanationPanel` 8 / `CesiumDataImportDialog` 6 / `PreferencesTab` 4），`hardcoded_hex` **`435 → 319`（`-116`, `-26.7%`）**，`CheckUiConventions.py --update` 已收紧基线。
  - 移动端触控目标：10 个高频面板补齐 `@media (pointer: coarse)`（`min-height/min-width: 40px` + 主面板 safe-area），叠加既有 `AttributeTable.vue` 实现 **11/11** 全覆盖。
  - i18n 与模板：在 `zh-CN`/`en-US` 的 `ui.ts`（`panelUx` 84 键）与 `admin.ts`（`admin.*` 20 键）对称补齐，清理全部 12 个高频运维/图层面板模板硬编码中文（`remaining_cjk = 0`），并为 7 个 `.ts` 实例层补齐 `useLocale().t` 暴露（通过 `CheckVueParadigm` 与 `vue-tsc`）。
  - 验证：9/9 仓库门禁全绿（`CheckUiConventions` `hardcoded_hex=319`、`CheckVueParadigm` 89/89）；FE `typecheck`/`eslint --max-warnings=0`/`build`/`check:layer-definitions`/`check:basemap-catalog` 全绿，`vitest` `153 files / 1089 passed`（`uxInteractionClosure.test.ts` 3/3 单跑通过，其余 152/152 在全量中通过）；`CheckBundleBudget` 收紧 `cesium_container` `209.11 → 208.95 kB`、`home_view` `276.52 → 276.51 kB`（`entry_js` 稳居 `23.48 kB`）。
  - **Needs Real-Device / Manual Verification**：iOS Safari/微信与 Android 触屏下的 40px 触控命中率、刘海安全区边距、`en-US` 下 12 个运维面板视觉排版与长文案换行。
