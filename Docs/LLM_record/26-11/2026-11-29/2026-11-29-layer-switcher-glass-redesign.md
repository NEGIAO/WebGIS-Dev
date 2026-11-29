# 2026-11-29 底图浮层浅色玻璃化与视觉规范对齐

- **日期与时间**：2026-11-29 11:26（CST，收尾补记）
- **任务等级**：L2（单组件样式与触屏档改造，无运行逻辑/数据契约变更）
- **本次版本**：V3.7.31
- **任务来源**：用户要求优化 `layer-switcher` 与 `custom-url-wrapper` 的视觉表现；随后指出 Agent 未按项目规范施工，本日志为合规补救记录。

## 问题分析

**核心症状**：

1. 底图浮层仍是深绿底 + 白字，与全站「浅色玻璃浮层」语言（MapControlsBar、TOC 等）割裂；自定义瓦片表单在深底上呈突兀的白色横条。
2. 面板、目录弹层、分组卡使用常驻 `1px` 描边划分层次，属 dev-conventions「视觉层次规范」明令去除的「AI 生成感」三件套。
3. 新增自定义表单控件在触屏档仅 32–34px，未达移动端基线 ≥40px。
4. 面板加 `backdrop-filter` 后形成层叠上下文，目录弹层内部 `z-index` 无法越过右下角地图控件，展开时被缩放/主页按钮压盖。

**根本原因**：历史深色皮肤未随全站视觉语言迁移；新增样式未对照视觉层次与移动端基线；玻璃拟态引入的 stacking context 副作用未评估。

**受影响模块**：`frontend/src/domains/ol/layer/components/LayerControlPanel.vue`（面板、搜索区、底图选择器、自定义瓦片表单、目录弹层）。

## 修改内容

1. **面板浅色玻璃化**：`rgba(255,255,255,0.94)` + `blur(12px) saturate(160%)`，圆角 10→12px，`--toc-shadow-md` + 内高光；与 MapControlsBar 同语言。
2. **配色重映射**：「底图」标签、HD 按钮、经纬线、Cesium overlay 开关统一品牌绿系；HD 激活态由天蓝 `#38BDF8` 改为品牌绿浅底 + 环状内描边；WMS 图层标签去麦黄色。
3. **搜索区深样式**：输入框白底绿边、聚焦 3px 品牌光晕；搜索按钮改品牌渐变 CTA；过渡属性显式列举，无 `transition: all`。
4. **自定义瓦片表单**：外卡由白卡改为淡绿着色分组（去描边），输入框白底、高级参数展开态半透明白；分组头分隔线等结构性线条保留。
5. **规范修正（本次复查）**：面板与目录弹层 `border` → 环状阴影 `0 0 0 1px`；去掉分组卡描边；触屏档加载按钮 32→40px、输入壳 38→44px、高级参数控件 34→40px、底图选择触发器 30→40px（`pointer: coarse`）。
6. **层级修复**：目录展开时面板本体抬到 `--z-popover`（`.dropdown-open`），解决 `backdrop-filter` 层叠上下文导致的遮挡。

## 修改原因

统一全站浮层视觉语言，落实 dev-conventions「层次由分层投影 + 明度差 + 留白建立」与「触屏目标 ≥40px」；同时修复玻璃拟态引入的层叠副作用。

## 影响范围

仅 OL 底图浮层的模板 class 绑定与 scoped CSS；自定义底图提交载荷、OGC 探测/加载逻辑、图层注册链路零变化。

## 解决方案

- 视觉层次：浮于地图影像的面板/弹层按规范改用环状阴影而非 `border`；分组卡去描边仅靠明度差；描边仅保留于表单控件、语义态与结构性分隔线（规范明列的例外）。
- 令牌复用：投影统一走 `--toc-shadow-*` / `--brand-*` / `--z-*`，未新增投影语汇；图标全部来自 `@lucide/vue`。
- 移动端基线：新增/改动控件在 `@media (max-width: 768px), (pointer: coarse)` 内给足 ≥40px 命中区；`.ogc-advanced summary` 保持 36px 属 V3.7.30 用户明确要求瘦身的既有例外（用户指令优先级高于基线，Force_command §0）。
- 层叠修复：不改内部 `z-index`，仅在展开时抬升面板本体，关闭即回落。

## 性能指标

未实测；改动为纯样式，DOM 结构仅新增一个根元素状态 class。

## 测试方案

### Agent 已执行

- 门禁脚本：`python Scripts/CheckStructureTree.py`（文档 770 / 磁盘 770，0 漏登记，exit 0）；`python Scripts/CheckConfigRegistry.py`（七项全通过，exit 0）；`python Scripts/CheckVueParadigm.py frontend/src`（73 组件全通过，exit 0）。
- 红线自查（Force_command §11.2）：扫描命中仅为 `maxRayDistance` / `raymarch` 既有假阳性（已逐条核对来源）；`deploy/.env` 生产基线三项无违规。
- `npx eslint src/domains/ol/layer/components/LayerControlPanel.vue`：0 错误。
- `npx vue-tsc --noEmit`：exit 0。
- chrome-devtools 实页验证（桌面 1024×900 / 触屏模拟 390×844 `mobile,touch`）：
  - 计算样式核对：面板 `border-width: 0px` + `0 0 0 1px rgba(76,175,80,.22)` 环影；目录弹层同款环影；分组卡 `border-width: 0px`。
  - 触屏命中区实测：加载按钮 40px、输入壳 44px、高级参数控件 40px、选择触发器 40px、summary 36px（既有例外）。
  - 展开态截图核对：表单、双列高级参数、目录分类视图渲染正常；展开目录已位于地图控件之上。
- 未执行真机复验（Not verified）。

### 待用户实机验证

1. 真机触屏（iOS/Android）下各控件 40px 命中区可用、无明显拥挤。
2. iOS Safari 下玻璃面板 `backdrop-filter` 渲染与滚动表现正常（F12 设备模拟不覆盖）。
3. 桌面/触屏展开底图目录时不被右下角地图控件遮挡；关闭后地图控件恢复在最上层。

## 变更文件清单

- `frontend/src/domains/ol/layer/components/LayerControlPanel.vue`——面板玻璃化、配色映射、搜索区深样式、分组卡去描边、环影替换描边、触屏 40px、层叠修复
- `README.md`——版本三处（简介 / 版本表首行 / 页脚）
- `Docs/Guide/CHANGELOG.md`——V3.7.31 条目
- `Docs/TODO/bugfix-optimization-plan.md`——顺带发现（`layer-manager-panel` 存量描边）
- 本日志

## 遗留与风险

1. `.layer-manager-panel` 仍为存量 `1px` 描边（非本次改造范围，已记入 TODO，未越权修改）。
2. `.ogc-advanced summary` 触屏 36px < 40px 基线，属 V3.7.30 用户明确要求瘦身的例外；若后续放宽该要求可恢复 44px。
3. README 版本表此前已漂移为 4 行，本次按 §5 收敛回恒定 3 行。
4. 触屏命中区与玻璃渲染仍需真机复验；F12 设备模拟通过不等同真机通过。

## 迭代二（11:40–11:48，用户反馈「不太行，继续优化」）

**诊断**：① 搜索输入与按钮仍是两块分离控件；② 面板宽度随底图名伸缩（实测 281px），主行挤压；③ 图层面板按钮图标模板写死 `color: white`，浅色底上不可见；④ HD 按钮孤立在「底图」标签旁，语义归组错误；⑤ 字号 14/13/12 混排；⑥ 目录搜索无自带样式约束，选中态偏弱；⑦ 窄屏面板左右边距不对称（右 5 / 左 11）。

**改动**：

1. 模板：HD 按钮从标签行移入 `.controls-row`（图层管理后、经纬线前）；`<Layers>` 移除写死的白色，图标继承 `currentColor`。
2. 尺寸：面板固定 `320px`（`max-width: calc(100vw - 16px)`），移动端 `width/max-width` 同为 `calc(100vw - 10px)`，左右各 5px 对称。
3. 搜索一体化：`.search-form` 改为白色圆角外壳（表单控件描边例外），输入框去边框透明底，30px 品牌渐变图标按钮，`focus-within` 3px 光晕。
4. 字号层级：标签 12 / 触发器 12 / 目录搜索 12；开关器编号改 16px 高品牌浅底 chip；`.preset-label-text` 改 flex 对齐。
5. 目录弹层：`.catalog-search-bar` 纯白吸顶 + 0.10 透明度分隔线，输入框 12px/7px 圆角；选中项加 `inset 2px 0 0` 品牌色左标。
6. 自定义卡：padding 10 / gap 8 / 圆角 10；「自动识别」徽标改白底内环影 + 品牌圆点；输入壳 32px 桌面。
7. 触屏档（`max-width: 768px), (pointer: coarse)`）：图标钮 30→40px（glyph 20）、搜索输入 40px/14px、搜索按钮 40×40、`.layer-switcher` 对称边距。

**验证（迭代二）**：

- chrome-devtools 实测：桌面 1440×900 面板 320×97，搜索条 38px/按钮 30px 渐变、chip 20×16、触发器 32px、图标 30px；下拉展开宽 320 与面板对齐，选中项 `inset 2px` 生效；自定义卡 304×197、徽标白底内环影。
- 触屏 390×844：面板 380 宽左右各 5px 对称，输入 40px/14px、按钮 40×40、图标 40px、触发器 40px、输入壳 44px；下拉 374×335 完整落在视口内，吸顶搜索正常。
- 截图核对桌面（默认/目录展开/自定义卡）与触屏（自定义卡/目录展开）五态。
- 重跑门禁：CheckStructureTree 770/770、CheckConfigRegistry 七项通过、CheckVueParadigm 73 组件通过；eslint 0 错误；`vue-tsc --noEmit` exit 0。
- 红线自查（Force_command §11.2）：命中仅 `maxRayDistance` / `raymarch` 既有假阳性；`deploy/.env` 生产基线干净。
- 未执行真机复验（Not verified）。

**遗留**：自定义服务激活时触发器沿用目录标签「WMS/WMTS/MVT/XYZ」，窄宽度下截断为「WMS/WMT…」；改为「自定义服务」需动父级传值链路，超出本次纯样式范围，暂记观察。

## 零散修补（12:13，L1）

- 用户指定搜索条外壳背景改为 `#DDDDDD`：`.layer-switcher :deep(.search-form)` 的 `background` 由 `#ffffff` 改为 `#dddddd`，其余（边框、聚焦光晕、渐变按钮、透明输入框）不变。
- chrome-devtools 实测 computed `background-color: rgb(221, 221, 221)`，截图确认搜索条与白面板、渐变按钮层次正常。L1 不升版本。

## 移动端面板避让鹰眼图（12:17）

**症状**：移动端面板宽度为 `100vw - 10px`，完全盖住左上角 120×120 的鹰眼图（OverviewMap，`left/top: 5px`）。

**改动**（`@media (max-width: 768px)`，置于样式表末尾以避免被同权重基础规则覆盖）：

1. 面板宽度 `min(280px, calc(100vw - 148px))`、`max-width: calc(100vw - 148px)`、`min-width: 180px`，为左侧 120px 鹰眼图 + 间距预留 148px。
2. 隐藏「底图」标签，`.main-row` 允许换行：选择器独占首行（`flex: 1 1 100%`），控制钮整行右对齐（40px 触屏目标保持不变）。
3. 桌面端规则不受影响。

**实测（390×844 mobile,touch）**：面板 242×160，left 141 / 鹰眼右缘 132，间距 9px；选择器 226×40 占满首行，控制钮行 226×40；底图目录 242×450 正常展开与滚动；自定义卡 226×231、输入壳 206×44、加载按钮 70×40。360px 宽下按 `calc(100vw - 148px)`=212px 仍成立。

**备注**：核对期间组件 `.layer-switcher` 的 `background` 已由外部会话改为 `#2E7D32`（非本次改动，未触碰）；截图时曾临时注入白色背景覆盖以核对布局，注入样式已移除。

ESLint 通过（CSS-only 改动，未重跑 vue-tsc）。

## 主题底色适配（12:20–12:26，用户指令）

**背景**：外部会话将面板底色硬编码 `#2E7D32`、搜索条回改为白色；深绿底上「底图」标签与 HD/图层/经纬线图标沿用浅色系品牌色，几乎不可见（用户截图指出）。用户要求：背景色随主题改变、仍用主题变量；其余颜色适配深底（白图标等）。

**改动**（`LayerControlPanel.vue`，纯样式）：

1. `.layer-switcher`：`background: #2E7D32` → `var(--brand-primary-dark)`（绿 `#2e7d32` / 蓝 `#0d47a1` 自动联动）；首行注释改为「主题色浮层」。
2. `.layer-label`：`var(--brand-accent-dark)` → `#f0f0f0`（对齐 HEAD 原值）。
3. `.icon-toggle`：默认 `#f0f0f0`；hover 白色 + `rgba(255,255,255,0.14)`；激活/hd-on 白色 + `rgba(255,255,255,0.20)` + `inset 0 0 0 1px rgba(255,255,255,0.28)`；`.danger` 保持语义红不变。
4. `.cesium-overlay-item`：`var(--brand-accent-dark)` → `var(--bg-brand-light)`（HEAD 原值，随主题）。
5. `.custom-url-wrapper`：`rgba(--brand-primary-rgb,0.05)` → `var(--bg-brand-light)`，深底上恢复浅色卡与深色文字对比。
6. 搜索条恢复用户指定的 `#DDDDDD`（工作区两度被外部会话回改为白，均按用户指令恢复，最终实测 `rgb(221,221,221)`）；`:focus-within` 由品牌绿环改为白色描边 + `0 0 0 3px rgba(255,255,255,0.22)` 光环，深底可见。

**验证（chrome-devtools，桌面 1440×900 / 触屏 390×844）**：

- 计算样式：面板 `rgb(46,125,50)`、标签 `rgb(240,240,240)`、图标钮 `rgb(255,255,255)`、搜索条 `rgb(221,221,221)`、自定义卡 `rgb(232,245,233)`。
- 临时切 `[data-theme="blue"]`：面板 `rgb(13,71,161)`、卡片 `rgb(227,242,253)`，浅字白图标不变；核对后已还原绿主题（`data-theme` 恢复为无属性）。
- hover 首个图标钮：`#fff` + `rgba(255,255,255,0.14)`；HD 激活态白底 + 白色内环（现场 HD 处于激活）；搜索聚焦终态：白描边 + 3px 白光环（首次读取撞 transition 起始帧，延时后确认）。
- 自定义卡：切「一 WMS/WMTS/MVT/XYZ」展开表单实测卡 304×197、浅绿底、白输入壳 32px、深色标题/标签清晰；随后恢复 29 China Blender2（URL `l=29` 与底图标签复核）。
- 触屏 390×844：面板 242×160、x=141，鹰眼右缘 129（间距 12px）；搜索输入/按钮/触发器/图标均 40px；标签行隐藏。
- ESLint 0 错误；CheckStructureTree 770/770（0 漏登记）；CheckConfigRegistry 七项通过；CheckVueParadigm 73 组件通过；红线扫描仅 `maxRayDistance` / `raymarch` 既有假阳性，`deploy/.env` 生产基线干净。
- 未执行真机复验（Not verified）。

**遗留**：无新增；真机配色与触屏命中区仍待用户复验。

## 文档同步（12:28）

- `README.md` 版本表 V3.7.31 摘要与 `Docs/Guide/CHANGELOG.md` V3.7.31 条目改为「主题色面板」最终口径（原「浅色玻璃化」描述已随本次回退失效）。版本号保持 V3.7.31 不变。

## 零散修补（12:52，L1）

- 用户反馈 location-search 与 main-row 间距过大。原间距 = 面板 flex `gap: 8px` + `LocationSearch` 根节点 `padding-bottom: 1%`（约 3px）。
- 改动（`LayerControlPanel.vue` 纯 CSS）：面板 `gap: 8px → 4px`；新增 `.layer-switcher :deep(.location-search) { padding-bottom: 0; }` 抵消子组件底座（窄屏原有归零规则保持不变）。
- 影响：桌面间距约 11px → 4px；触屏/窄屏因既有 `gap: 0` 规则不受影响。L1 不升版本，未执行实机复验。
- 微调（12:56，用户反馈「太窄」）：面板 `gap: 4px → 6px`；搜索根节点 `padding-bottom: 0` 保持不变，桌面最终间距约 6px。
## 移动端面板等高与内部紧凑（补记，用户指令）

**诉求**：移动端面板高度与左侧鹰眼图一致，内部 UI 与间隔收紧。

**改动**（`LayerControlPanel.vue`，`@media (max-width: 768px)` 块）：

1. 面板固定 `height: 125px`（内层鹰眼 120 + 描边/内距）、`padding: 4px`、`gap: 2px`（后改为 0，见白卡一体化）、宽度 `min(280px, calc(100vw - 148px))` 不变。
2. 行高在触屏 40px 基础上收紧到 36px：搜索输入 32 / 触发器 36 / 图标钮 36；搜索按钮 34。
3. `:has(.custom-url-wrapper)` / `:has(.cesium-overlay-toggles)` 解除固定高度，展开态自适应。

**实测（390×844）**：面板 242.4×125 @y=67，鹰眼 124.6 @y=67；scrollHeight=125 无溢出；搜索 39.6 / 触发器 36 / HD 36 / 控制行 104；展开自定义卡时面板自动 358.9、卡 231。桌面无变化（320×96.6、图标 30）。

## HD 激活色与字号恢复（补记，用户指令）

- `.icon-toggle.hd-on/.active` 恢复 `color:#38bdf8; background:#38bff836`（用户指定 #38BDF8），保留深底可见投影。
- 撤销上一轮 12px/chip 化：`.layer-label` 去掉 font-size/weight/letter-spacing 继承 14px；触发器去掉 font-size；`.preset-index` 恢复纯品牌绿粗体、去底片。
- 实测：标签/触发器/名称 14px，图标白 `rgb(255,255,255)`，编号 `rgb(76,175,80)` 无背景，HD 激活 `rgb(56,189,248)`。

## 移动端 HD 独立占行修复（补记）

**症状**：外部会话把 HD 钮从 `.controls-row` 移为 `.main-row` 独立子元素后，窄屏上 HD 独占一行、面板 scrollHeight 160 > 125，内容溢出。

**修复**：移动端 `.main-row` 允许换行，`.custom-select-container` 占首行（order 1），`.main-row > .icon-toggle`（HD）order 2 + `margin-left:auto`，`.controls-row` order 3 不收缩，压回 2 行；实测 scrollHeight=125 无溢出。

## 比例尺移动端纵向间距修复（补记，用户反馈）

**症状**（390×844 截图）：`1：5,000` 文字距卡片顶部空白过多（约 12.8px），底部色条距卡片底缘过近（约 8.8px）。

**改动**（`MapContainer.vue`，`@media (max-width: 768px)` 比例尺块）：`padding: 22px 28px 8px 10px → 16px 28px 12px 10px`；`.ol-scale-text` `top: -10px → -11px`。

**实测**：bar 51.6 高，文字距顶 5.8（原 12.8），色条距底 12.8（原 8.8），文字与刻度错开 0.2px；截图确认上下留白均衡。

## 移动端白色卡片一体化与图标行分置（补记，用户反馈「这一坨太丑」）

**症状**：移动端「白色搜索条 + 白色选择器」叠成两块同款白砖，中间透一条绿色缝；图标行全部挤在右侧，左侧大片留空。

**改动**（`LayerControlPanel.vue`，仅 `@media (max-width: 768px)`）：

1. 面板 `gap: 0`、`justify-content: center`；搜索条改 `border-radius: 9px 9px 0 0`、下边框降为 `rgba(--brand-primary-rgb,0.16)` 分隔线；触发器 `border-top: 0`、`border-radius: 0 0 9px 9px`——两者拼成一张白色卡片（搜索上、选择器下）。
2. 聚焦态搜索条独立浮起：完整 9px 圆角 + 品牌色描边 0.45 + 2px 光环 0.2，避免拼接出怪角。
3. 图标行 `justify-content: space-between`：HD 在左，图层/经纬线控制组在右，填满整行。
4. 面板 gap 归零后，展开态 `.custom-url-wrapper` / `.cesium-overlay-toggles` 补 `margin-top: 6px`。
5. 搜索根节点 `padding-bottom: 1%`（拼接缝 2.4px）已由 12:52 全局规则归零，本轮删除重复的窄屏规则。

**实测（390×844）**：面板 242.4×125 @y=67，scrollHeight=125；搜索 39.6 + 触发器 36 无缝拼接（y=112.3 无缝隙），图标行 36（HD x=145 / 控制组右缘 379.4），上下留白各 5.7px；聚焦态计算样式 `border-color rgba(76,175,80,0.45)`、`box-shadow 0 0 0 2px rgba(76,175,80,0.2)`。截图确认；桌面端规则未改动。

## 观察与遗留（补记）

- 搜索条底色为外部会话回改的 `#ffffff`（用户此前曾指定 `#DDDDDD`），本轮未再回改以避免并发 ping-pong；当前以白卡一体化效果呈现，如仍需灰底再切换。
- 并发外部会话持续改写同一文件（模板折行、基础 gap 4→6、搜索底色），本轮改动均以工作区现状为基线，未触碰他人改动。
- 本轮均为样式改动，ESLint 通过；真机复验待用户执行（Not verified）。
- 下拉展开态复查：目录卡 242.4×334.8 @y=197 正常渲染；触发器与搜索条拼接处无异常，关闭后布局复原。

## 窄屏选择器回显「底图」前缀（补记，用户反馈）

**症状**：移动端隐藏桌面「底图」标签后，选择器只剩「9 谷歌影像原版」，缺少语义说明。

**改动**（`LayerControlPanel.vue`）：

1. 模板 `.custom-select-trigger` 内新增 `.preset-prefix`（底图）与 1px `.preset-divider`；桌面默认 `display: none`，不与桌面独立标签重复。
2. 窄屏媒体块回显：前缀 13px 次级色 `var(--toc-text-secondary)`、分隔线 1×14 `rgba(0,0,0,0.12)`；选择器仍保持与搜索条拼接的白色卡片。

**实测**：390px 前缀 26px 宽，触发器 234.4px 无溢出；360px（面板 212px）触发器 204px 无溢出、面板 scrollHeight=125；截图确认「底图 | 29 China Blender2」层级清晰。
