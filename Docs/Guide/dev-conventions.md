# 开发约定

> 📌 本文件由根 [README](../../README.md) 的「开发约定」章节拆分而来。返回 [README 首页](../../README.md)。

---

### 核心工程约束（摘要）

> ⚠️ **执行原则、硬边界与验收门禁见 [`AGENTS.md`](../../AGENTS.md) 与 [`Docs/Force_command.md`](../Force_command.md)**。
> **本文件是技术实现约定的唯一权威**（分层边界、坐标系、场景数据契约、UI/动效、移动端基线）。

1. **先落日志想清楚，再持续执行到底**：改业务代码前先读清源码并将目标、根因、选定方案与验收标准写入 `Docs/LLM_record/YY-MM/YYYY-MM-DD/YYYY-MM-DD-topic.md`（禁止边做边想）；方案落盘后直接连续完成实施、测试、自主纠错、门禁复验与日志结果回填，不在中途停下要审批（除非用户要求`仅出方案`或遇不可逆/红线/重大歧义）。
2. **Git、Worktree 与密钥边界**：**严禁 `git push`** 及合并人类 PR；允许全部本地 Git 操作与并行 `git worktree` 开发/审核（worktree 建在仓外同级目录如 `../WebGIS-Dev-wt-<topic>`，不得无保护覆盖用户既有改动，合入验绿后清理临时 worktree/分支）；L3 绝密不入库、不明文扩散。Dependabot PR 仅可随时只读核查，逐次授权后 `--squash --delete-branch` 合并（见 [`bot-pr-playbook.md`](bot-pr-playbook.md)）。
3. **单一事实来源（SSOT）**：文件增删改必须同步对应权威文档——根目录与 `Docs` 见 [`project-structure.md`](project-structure.md)，前端见 [`frontend-structure.md`](frontend-structure.md)，后端见 [`backend-structure.md`](backend-structure.md)，TODO 见 [`TODO/README.md`](../TODO/README.md)；不新建临时 `README` / `NOTES`。版本发版归档时同步根 [`README.md`](../../README.md) 三处与 [`CHANGELOG.md`](CHANGELOG.md)。
4. **不臆造、不谎报**：API 签名 / 字段 / 配置 key / 路径必须读代码确认；严格区分「自动化验证已通过」与「待真机/人工确认」。
5. **新功能封装与 TypeScript 优先**：新增逻辑代码默认 `.ts`（仅纯构建钩子/受限环境脚本可用 `.js`）；有效逻辑 >150 行的组件遵循 `X.vue` + `X.ts` 范式，不在 `MapContainer.vue` / `CesiumContainer.vue` / `LandingView.vue` 等巨型文件堆叠业务。
6. **配置 key 登记顺序**：新增 env / 配置项必须同步登记 `deploy/.env.example` + `backend/config/catalog.py`，并通过 `CheckConfigRegistry.py`（后端禁裸读 `os.getenv`，前端禁散落 `import.meta.env.VITE_*`）。**默认值以 catalog 为权威**：代码调用点兜底默认必须与 `catalog.py` 登记 `default` 一致（`get_int/get_float/get_bool` 省略默认会回退 catalog；`get_effective_int` 不会，必须显式传入 catalog 默认）；`deploy/.env` / `.env.example` 中与 catalog 不同的显式值是部署覆盖（如 `AGENT_MAX_TOKENS` catalog/代码默认 65536，部署显式覆盖 32768），不得反向改 catalog 默认，也不擅自改生产 `.env`。
7. **数据源注册前置**：任何场景数据加载必须入 TOC/数据源店（Cesium：`loadedDataSources` + `type` 契约；OL：layer-tree），并实现显隐/透明度/定位/移除等 adapter 能力；远程 URL 模型须存 `sourceUrl`。**契约细则见本文「场景数据与移动端契约」**
8. **移动端基线**：viewport 常带 `shrink-to-fit=no, viewport-fit=cover`；全局禁 iOS 自动调字与横向溢出；触屏目标按 `pointer: coarse` 给 ≥40px（新增 icon 同步跟进）；F12 拉窄≠真机，整页/合成问题须真机复验。**细则见本文「场景数据与移动端契约」**
9. **视觉层次（去「AI 生成感」）**：卡片 / 面板 / 弹层 / 按钮默认**去描边**，层次由「分层投影 + 明度差 + 留白」建立；确需硬边界时用**环状阴影** `0 0 0 1px` 而非 `border`；**表单控件与语义态（focus / error / selected / disabled）例外保留**；投影只走既有令牌，`transition` 禁 `all`。**细则见本文「视觉层次规范」**
10. **旋转装饰层的动效约束（iOS）**：纯装饰图层禁同时具备「整块透明 + 圆形/异形裁剪 + 绕圆心旋转」（iOS Safari 会渲染成黑色）；旋转只挂在有实体内容的元素上；「点绕圈」改用 SVG `stroke-dashoffset` 或 canvas。**细则见本文「动效与合成约束（iOS Safari）」**

### 分层边界

| 层 | 职责 | 禁止 |
|----|------|------|
| `components/` | UI 渲染 + 事件 | 业务逻辑 |
| `X.ts`（组件实例层，与 `X.vue` 同名同级） | 单组件私有编排：生命周期、事件、UI 局部态、调度 composable | 承载跨组件复用逻辑（应下沉 `composables/`）、实现业务规则（应进 `stores/` / `services/`） |
| `composables/` | 编排流程 + 地图动作 | 直接操作 store state |
| `stores/` | 状态维护 + 派生 | 依赖 OL / Cesium 类 |
| `utils/` | 纯函数 + 解析 | 副作用 |
| `services/` | 外部 SDK 集成 | UI 逻辑 |

**组件范式化（视图/样式 vs 逻辑二元分离）**：有效逻辑行 > 150 的复杂组件采用「视图与样式（`X.vue`）/ 逻辑实例（`X.ts`）」物理分离——`X.vue` 完整承担 DOM 结构（`<template>`）与组件样式（内联 `<style scoped>`）的组织，外加单行 `<script lang="ts" src="./X.ts"></script>` 代理；**严禁将 `<style>` 剥离为外部 `.scss` 文件**（若连样式也剥离则退化为裸 HTML，失去 Vue 单文件组件聚合视图与样式的意义）。`X.ts` 用 `defineComponent` 桥接 `class Instance`。`X.ts` 单文件目标 **500–600 行（软上限，非硬性）**，超限按**功能逻辑**（请求 / 派生 / 手势 / 渲染副作用 / 持久化）拆为多个 composable，禁止按行数机械对半切。判据、模板与批次见 [`2026-11-13-vue-component-refactor-plan.md`](../TODO/2026-11-13-vue-component-refactor-plan.md)。

**领域单向依赖门禁（V3.6.57 起）**：`common` 不得 import `ol` / `cesium`，`ol` 与 `cesium` 互不 import。
跨引擎互通必须经 `common` 的协议层——已落地的四个接缝：
`common/layer-tree/engineTreePort.ts`（引擎树注册式端口）、
`common/basemap/catalogProjection.ts`（底图目录只读投影）、
`common/layer-tree/protocol.ts`（节点前缀等协议常量单一真相源）、
`common/data-protocol/`。门禁由 ESLint `no-restricted-imports`（按域 glob）与
`python Scripts/CheckDomainDeps.py frontend/src` 双重执行。

**视图层范式完整性**：`python Scripts/CheckVueParadigm.py frontend/src` 校验已范式化组件
（`.vue` 内不得有第二段 `<script>`、编译宏、`import`；模板调用的符号必须在 `.ts` 中存在）。
`tsc` 不解析 `.vue` 模板，这一类遗漏只能靠该脚本捕获。

### 坐标系统约定

本项目涉及国内地图服务（高德/天地图）与全球标准（OpenLayers/Cesium/Nominatim），遵循以下统一规则：

```
前端 UI/组件/Composable —— 始终使用 WGS-84
         ↓
  前端 API 包装层 (frontend/src/api/)
    ├─ geocoding.js              —— WGS-84 in, WGS-84 out（内部 wgs84ToGcj02 → AMap → gcj02ToWgs84）
    ├─ backend/location.js       —— WGS-84 in, WGS-84 out（同上）
    ├─ locationSearch.js         —— 高德 POI 搜索结果的 GCJ-02 坐标自动转 WGS-84
    └─ map.js / amapAoiParser / universalAmapParser —— AOI/详情 GCJ-02 自动转 WGS-84
         ↓
  后端代理 (external_proxy.py) —— 透传，不转换
         ↓
  后端服务端点 (location.py)    —— 调用高德前做 wgs2gcj 转换
         ↓
  高德 API                    —— 始终接收/返回 GCJ-02
```

**核心原则**：
1. 前端所有组件、Composable、Store 统一使用 **WGS-84**（OpenLayers `toLonLat`/`fromLonLat` 产出/消费的就是 WGS-84）
2. WGS-84 ↔ GCJ-02 转换仅发生在 **调用高德 API 的前一刻**（前端 API 包装层或后端服务端点），对上层代码完全透明
3. 天地图接受 WGS-84、Nominatim 使用 WGS-84，无需转换
4. 用户手动输入坐标时可通过 `crsType` 参数指定输入坐标系（wgs84/gcj02），系统自动转换后以 WGS-84 进入内部管线
5. 瓦片纠偏不在本仓库内：前端定义层只存原始 URL + `correction` 声明，由 `common/basemap/definitions/resolveTileUrl.ts` 按 `VITE_TILE_PROXY_BASE_URL` 拼装 `/proxy/{gcj2wgs|wgs2gcj|bd2wgs|wgs2bd}/{上游URL}`，请求发往外部 `tile-proxy`（线上 `https://vpn.negiao.cn/proxy/*`）；本仓不挂载 `/proxy/*`、`/tiles/*`

### 场景数据与移动端契约

> 本节是以下两类技术细节的**唯一权威**。`Force_command.md` §3 只保留行为级要求（「必须入 TOC」「必须写真机基线」）并链接至此。

#### 一、数据源注册（TOC / 统一图层管理）

任何「能把可交互对象加进三维/二维场景」的功能（远程服务、URL 模型、文件导入、模块工作集…），**必须先走数据源注册**，再谈业务交互。

**Cesium 标准契约**（权威实现：`stores/cesiumLayers.ts` + `composables/dataImport/`）：

1. 写入 `loadedDataSources` 记录：至少 `{ id, name, type, entity, ...业务字段 }`；远程 URL 模型另存 `sourceUrl`（**禁止只留 `blobUrl`**）。
2. `type` 必须落在 TOC 已知集合（`geojson|kml|kmz|czml|shp|tif|gltf|3dtiles|wayline|imagery…`）；新增类型须同步 `TYPE_LABELS` / `OPACITY_SUPPORTED_TYPES` / `cesiumLayerNodeBuilder` 动作位。
3. 场景操作经 adapter 闭环：**显隐 / 透明度 / flyTo / remove** 必须可用；`gltf` 另需 **reposition**（取 `sourceUrl || blobUrl`）；`3dtiles` 需 **setBaseHeight / setMaterialMode**。
4. 优先复用 `dataImport.load*` / `loadRemoteGlb` / `registerExternalDataSource`，**禁止在 layers / components 里手写第二套 id 与入列逻辑**。

**OL 侧**：对齐 `layer-tree` / layer store 注册，不得只加 map 却不进图层树。

**外部数据导入统一入口**：UI 使用 `common/data-import/importIntake.ts`，引擎实现注册 `ImportPort` 并返回真实 `ImportResult`；获取/解析/初始化/注册失败统一反馈，资源分配即 `defer`，管理回执后才 `commit`。禁止组件直调原生 loader、直接修改 `loadedDataSources` 或 emit 后立即宣告导入成功。流式瓦片错误使用 owner 健康事件，完整契约见[统一导入架构](../Architecture/unified-data-import-pipeline.md)。

**验收**：新增加载路径后，在 TOC 里对新条目**实测**上述能力；缺一项即视为未完成。

#### 二、移动端基线（F12 模拟 ≠ 真机，高频复发区）

1. `index.html` viewport 恒带 `shrink-to-fit=no, viewport-fit=cover` —— 禁 iOS 溢出整页缩小（**F12 不复现该行为**）。
2. 全局 `html { text-size-adjust: 100% }` + `html, body { overflow-x: clip }` —— 禁 iOS 自动调字与横向溢出链。
3. 新增 icon / 按钮默认给桌面尺寸，**必须同步写 `@media (pointer: coarse)` 一档**：可点击目标 ≥40px、图标 glyph 同步放大、悬停浮现元素在触屏隐藏或常显。**判据用触屏能力，不用宽度断点。**
4. 抽屉 / 面板类容器在移动端媒体查询内 `min-width` 必须清零（`min-width: 300px` 类基准值是窄屏溢出的典型元凶）。
5. 验证要求：触屏目标可用 F12 设备模式（选具体机型，`pointer: coarse` 生效）验证；**整页缩小类问题必须真机复验，F12 通过不算通过**。

### 视觉层次规范

> **触发场景**：新增或改造任何卡片、面板、弹层、按钮、列表项等**表面类 UI**。
> **核心原则**：层次由「**分层投影 + 明度差 + 留白**」建立，**不由常驻描边建立**。
> **参考实现**：[`app/LandingView.vue`](../../frontend/src/app/LandingView.vue) 的 `.feature-card`（去描边 + 双层投影的已落地样板）。

`白底 + 1px 灰边 + 统一圆角` 是 AI 批量生成界面最典型的三件套。单张看合理，同一屏 10 张以上同款卡叠加时会退化成一排贴纸——**这是“机器味”的首要来源，且与配色、字体无关，纯由层次手法决定。**

#### 一、卡片 / 面板 / 弹层：去描边，改双层投影

`border: 0`，投影分两层：第 1 层是 **1px 接触阴影**（静态几乎不可见，替代描边定边界），第 2 层是**大扩散负扩散**（只负责“浮起”，`hover` 才明显）。

```css
/* 卡片静态：边界靠接触层，浮起层几乎为零 */
box-shadow:
    0 1px 2px rgba(var(--shadow-rgb), 0.04),
    0 12px 28px -24px rgba(var(--shadow-rgb), 0.5);

/* hover：只加深，不改几何 */
box-shadow:
    0 1px 2px rgba(var(--shadow-rgb), 0.05),
    0 22px 40px -26px rgba(var(--shadow-rgb), 0.55);
```

**静态克制、状态才显影** —— 层次靠交互变化建立，不靠常驻描边。这样一屏多卡不会互相“贴纸化”。

#### 二、必须保留硬边界时：用环状阴影，不用 `border`

浮于地图影像、深色底、半透明背景之上的面板，边界不可省，但应写 `box-shadow: 0 0 0 1px rgba(...)` 而非 `border`。三个理由：

1. `box-sizing: border-box` 下 `border` 占布局宽度，改 `0` 会让内容区**变宽 2px**，密集网格里可见文字位移；环状阴影不参与布局。
2. 环状阴影**跟随 `border-radius`**，且可与投影层合并成一条 `box-shadow`，便于统一调节。
3. `hover` 时只改环的颜色，不触发几何重算。

#### 三、按钮：默认不用「白底 + 1px 灰边」

| 类型 | 常态 | hover |
|---|---|---|
| 主按钮 | 品牌实底 / 渐变 + 投影 | 抬升 1–2px + 投影加深 |
| 次按钮 | 浅色填充（`--bg-hover` 或品牌色 8% 透明） | 填充加深一档 |
| `ghost` 按钮 | 无底无边，仅文字色 | 出浅底，不出描边 |
| 需边界的按钮 | 环状阴影 `0 0 0 1px` | 环色加深 |

**「白底 + 1px 灰边」的中性描边按钮不得作为默认样式**——它既无品牌指向，也无层级信息，是模板化界面的标志性产物。

#### 四、例外：以下描边必须保留（不受本条约束）

1. **表单控件**：`input` / `select` / `textarea` / `checkbox` / `radio` —— 描边是**可交互性提示**，属可用性而非装饰。
2. **语义态**：`focus` / `error` / `selected` / `disabled` / 拖拽落点 —— 此时描边承载**状态**，不是层级。
3. **结构性线条**：表格单元格分隔线、时间轴轴线、分栏线。

**判断口径（一句话）**：这条线是在告诉用户「**这里能操作 / 这里是什么状态**」→ 保留；只是在说「**这是一张卡**」→ 去掉。

#### 五、投影令牌：复用三套，禁开第四套

现存三套阴影语汇，新增一律复用，**禁止硬编码 `rgba(0, 0, 0, ...)` 中性黑**：

| 令牌 | 位置 | 用途 |
|---|---|---|
| `--shadow-sm/md/lg` | `assets/theme.css` | 通用层级 |
| `--panel-shadow` | `assets/theme.css`（面板规范段） | 面板 / 弹层 |
| `--toc-shadow-sm/md/lg/dialog` | `assets/toc-theme.css` | 图层树 / 面板内卡片 |

令牌本身应升级为**带品牌冷调的双层形态**，并抽出 `--shadow-rgb` 随 `[data-theme]` 切换（绿主题 `20, 45, 25`、蓝主题 `12, 35, 64`）——**直接用绿色调阴影，切到蓝主题会“脏”。**

#### 六、`transition` 禁用 `all`

一律显式列出属性：`box-shadow` / `transform` / `background-color` / `color` / `border-color`。
`all` 会把 `width` / `height` 一并纳入过渡，触发不必要的重排，且是模板化代码的显著指纹。存量约 115 处 / 41 个文件，**随改动逐步收敛，不为收敛而单独重构**。

#### 七、实测取值基线（源自 V3.6.42 `LandingView.vue`）

下列数值是已验证的成品配方，新页面直接套用，**不要再自行调参**（`--shadow-rgb` 见第五条，绿主题 `20, 45, 25`）：

| 场合 | 静态 | `hover` |
|---|---|---|
| 功能卡（16px 圆角） | `0 1px 2px rgba(var(--shadow-rgb), .03), 0 12px 28px -24px rgba(var(--shadow-rgb), .5)` | `0 1px 2px …(.04), 0 22px 40px -26px …(.55)` + `translateY(-3px)` |
| 次级按钮（白面） | `0 1px 2px …(.05), 0 10px 22px -18px …(.55)` | `0 2px 4px …(.06), 0 18px 30px -20px …(.6)` |
| 图表容器 | `0 1px 2px …(.03), 0 16px 32px -26px …(.5)` | 同上加深一档 |
| 大面板（20px 圆角，全页唯一） | `0 1px 2px …(.03), 0 30px 60px -40px …(.5)` | — |
| 导航玻璃底（滚动后） | `0 10px 30px -22px rgba(var(--shadow-rgb), .45)` + `backdrop-filter: saturate(1.5) blur(14px)`，底 `rgba(252,253,252,.82)`，下沿 `rgba(var(--shadow-rgb), .07)` | — |

**底色档位**（替代「白底 + 灰边」）：

| 用途 | 常态 | `hover` |
|---|---|---|
| 弱信息徽标 / 幽灵控件底 | `rgba(var(--brand-primary-rgb), 0.055)` | `0.1` |
| 导航项 / 文字链 | 透明 | `rgba(var(--shadow-rgb), 0.045)` |
| 图标钮 | 透明 | `0.08`，`active` 为 `0.05` |

**圆角只允许两档**：幽灵 / 次级控件 `6px`，主按钮 `999px`；功能卡 `16px`、大面板 `20px` 属容器层级，不参与控件圆角混排。

#### 八、布局与渲染约束（非视觉偏好，属正确性）

1. **精确居中必须用 grid 三列**：`grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)`。**禁用两侧 `flex: 1` 平分** —— 两侧内容宽度不等时中列必然偏心（实测 1440 下右偏约 180px）。
   **隐藏中列时必须同步把三列模板改成两列**，否则 `.nav-actions` 会被自动排进第 2 列，右侧控件跑到正中。
2. **断点由内容实测宽度决定**：先量「左簇 + 中列 + 右簇」的实际像素和，再取断点（例：826px → 取 900px）。**不得按设备名（1024 / 768）拍脑袋**。改断点后必须复查中列居中、有无空档或重叠。
3. **`-webkit-mask` 图层永不参与 `transform`**：iOS Safari 会把被遮罩图层整块栅格化成**纯黑**。已两次踩坑——品牌徽牌 `rotate(-10deg) scale(1.1)`、首屏光晕 96s 自转（表现为黑圆盘）。交互反馈改用**背景色深浅**，完全不碰合成路径。同类结论见 `composables/useRingPatternStyle.ts`。
4. **去描边后必须复查对比度**：小于 14px 的文字禁用 `--text-muted`（`#999`，11px 下约 2.6:1，不达 WCAG AA）；用 `--text-secondary`（`#666`，约 5.7:1）。典型翻车：汉堡三线在去掉边框后仍用 `--text-secondary`，看起来像禁用态，须改用 `--text-primary`。
5. **无框控件靠内边距撑触达区**：删掉 `border` 后必须补 `padding`，否则可点击区域缩水；移动端仍需满足 `pointer: coarse` 下 ≥40px。

#### 九、实施顺序（先补令牌，再改表面）

**`--shadow-rgb` 已在 `theme.css` 的 `:root`（`20, 45, 25`）与 `[data-theme="blue"]`（`12, 35, 64`）定义**，可直接消费；仍须带兜底写法 `rgba(var(--shadow-rgb, 20, 45, 25), α)` —— 令牌被误删或样式分片加载顺序异常时，`var()` 无兜底会让整条 `box-shadow` / `background` 声明解析失败（表现为**阴影全部消失**，比保留描边更糟）。新增视觉改造的顺序恒为：确认令牌存在 → 改共享卡片（`.ui-card` / `.ui-panel`）→ 改页面级卡片 → 逐页收敛 `transition: all`。

### UI 原语约定（不引入组件库）

> **触发场景**：新增或改造任何弹层、下拉、确认框、选择器。
> **权威实现**：`frontend/src/domains/common/ui/`（组件原语）+ `frontend/src/domains/common/composables/ui/`（行为 hook）。
> **门禁**：`python Scripts/CheckUiConventions.py`（硬错误 + 四项棘轮指标，基线见 `Scripts/ui-conventions-baseline.json`）。

项目**不引入视觉组件库**（评估结论见 [UI 原语层建设方案](../TODO/2026-12-08-ui-primitives-plan.md)）：视觉层自持（令牌 + 去描边 + 分层投影），只把「焦点 / 键盘 / 定位 / 关闭策略」外包给自建原语。因此：

1. **弹层一律用 `UiDialog`**（后续 `UiPopover`）。禁止再手写 `position: fixed` 遮罩 + 自己监听 Esc —— 这类实现 19 处里有 18 处没有焦点管理。
2. **确认框一律用 `confirm()`**（`@common/ui/confirm`），禁止 `window.confirm` / `window.alert`。
   确需同步阻塞时（如确认后立刻 `window.open`，异步会丢失用户手势被拦截），在调用行前加
   `// ui-confirm-exempt: <原因>`，门禁据此放行；**全项目只允许这一种豁免理由**。
3. **行为只从 hook 取**：`useFocusTrap` / `useScrollLock` / `useDismissable`。业务组件内不得再复制一份 Tab 循环、body 锁滚或层级判断。
4. **`z-index` 只用 `--z-*` 令牌**（`--z-float` / `--z-panel` / `--z-popover` / `--z-modal` / `--z-modal-high` / `--z-overlay-top` / `--z-toast`）。新增数字魔数会被棘轮门禁拦下。
5. **原生 `<select>` 只减不增**（当前 0 处，已全部迁移到 `ThemedSelect`，基线见 `Scripts/ui-conventions-baseline.json`）；新增选择器直接用 `ThemedSelect`。
6. **每个交互组件必须定义 8 态**：`default / hover / active / focus-visible / disabled / loading / error / selected`；触屏 `pointer: coarse` 下可点目标 ≥40px；`prefers-reduced-motion` 下动效降级。
7. **棘轮机制**：门禁把 `z-index` 魔数、原生 `<select>`、内联 `<svg>`、硬编码十六进制色值四项计数与基线比对，**只降不增**。降低后运行 `python Scripts/CheckUiConventions.py --update` 收紧基线，并在日志中记录新值。

### 动效与合成约束（iOS Safari）

> **触发场景**：给首屏 / 认证页这类「持续旋转的装饰层」增加任何新图层（点、光斑、描边、文本、图片）。
> **硬约束**：真机（iOS Safari）复验，**F12 设备模拟不算通过** —— 它不还原合成行为。
> **完整判据与排查手册**：[`Architecture/ios-safari-rendering-pitfalls.md`](../Architecture/ios-safari-rendering-pitfalls.md)。

三条速记：

1. **纯装饰图层别三件套全占** —— 整块透明 + 圆形裁剪（`border-radius`）+ 绕圆心旋转，三者同时出现时 iOS 会把该层整块渲染成黑色；
2. **旋转挂在有实体内容的元素上** —— 边框、位图、文字都安全；空的渐变层不安全；
3. **"点绕圈"改用非旋转画法** —— SVG `circle` + `stroke-dashoffset`，或 canvas，不要走 CSS 图层旋转。

排查方法（**先做减法，别先换写法**）：列出该区域所有图层 → 一次只删一个 → 删到不黑为止 → 再逐项加回来确认。

### 提交前检查（门禁）

**全仓 7 项静态门禁与构建/测试套件为自动化验收基线**（`LocalDev.bat` 与 `.github/workflows/pre-check.yml` 均会执行）：

```bash
python Scripts/CheckStructureTree.py     # 结构树漂移：磁盘文件 vs frontend-structure.md 双向 diff
python Scripts/CheckDocumentation.py     # 后端结构树与 TODO 索引覆盖
python Scripts/CheckConfigRegistry.py    # 配置登记：禁裸读 env / key 必须登记 catalog + .env.example
python Scripts/CheckDomainDeps.py frontend/src  # 前端领域单向依赖
python Scripts/CheckVueParadigm.py frontend/src # Vue 视图/实例分离范式完整性
python Scripts/CheckUiConventions.py     # UI 硬约定与四项棘轮指标
python Scripts/CheckVersionConsistency.py # README 三处与 CHANGELOG 版本一致性
python Scripts/CheckArchGuardrails.py --quiet # 架构防腐化：前后端零环、禁遗留桶/纯通配垫片、Vue 内联上限、大文件棘轮
python Scripts/CheckBundleBudget.py      # 前端包体积棘轮门禁（npm ci + npm run build 后执行；硬指标为入口/路由静态闭包，entry_js 仅告警，基线仅 CI workflow 可更新）
```

脚本非零退出即视为未通过，**必须修到通过或明确说明原因**。完整验收口径见 [`Force_command.md` 第 4 节](../Force_command.md)。

```bash
# 本地启动 —— Windows: 双击 LocalDev.bat
#   自动：生成 deploy/.env → 跑上述门禁 → docker compose -f deploy/docker-compose.yml up（api+web 双服务）

# 或手动启动
docker compose -f deploy/docker-compose.yml up -d --build
# 单容器生产仿真（与 HF 同构）：加 --profile prod，映射 http://localhost:8080
```

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [`AGENTS.md`](../../AGENTS.md) | 仓库自动加载入口：默认执行策略、核心硬边界与验收命令 |
| [`Docs/Force_command.md`](../Force_command.md) | **Agent 执行规范**（权威版）：目标/交付/验收原则、冲突优先级、HF 红线、机器人 PR |
| [`Docs/Example_prompt.md`](../Example_prompt.md) | 任务启动提示词模板（Bug / 功能 / 重构 / 审计四类） |
| [`handover.md`](handover.md) | 接手必读：文档地图、架构速览、代码坐标、坑清单 |
| [`dev-guide.md`](dev-guide.md) | 新增页面 / API 的标准流程与代码风格 |

