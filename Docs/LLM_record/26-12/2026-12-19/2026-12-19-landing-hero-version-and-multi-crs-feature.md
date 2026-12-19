# 落地页首屏版本徽章与「多坐标系支持」核心功能卡 实施日志

> **版本归并说明（V3.7.43）**：本日志过程阶段按 V3.7.42 暂存批次记录，最终随暂存批次统一归并为唯一正式版本 **V3.7.43**；正式版本号以根 README 为准，归并与复审见 [V3.7.43 暂存区审查与版本归并日志](2026-12-19-v3743-staged-review-and-consolidation.md)。

> 日期：2026-12-19  
> 范围：`frontend/src/config/appVersion.ts`、`frontend/src/app/composables/useLandingGithubAndVersion.ts`、`frontend/src/app/LandingView.ts` / `LandingView.vue`、`frontend/src/locales/core/{zh-CN,en-US}.ts`、`frontend/tests/config/appVersion.test.ts`  
> 依据：暂存区（V3.7.42 批次）代码；多坐标系能力口径取自 [multi-crs-parsing-and-normalization.md](../../Architecture/multi-crs-parsing-and-normalization.md) 并逐项对照 `crsConfirm.ts` / `crsPresets.ts` / `backend/api/crs.py`。

## 1. 任务目标与验收标准

用户需求两条：

1. **首屏增加版本号**：从 README 或 URL 动态提取版本号，展示在首屏合适位置。
2. **核心功能新增「多坐标系支持」**：按暂存区多坐标系实现补一张功能卡（原话「需要再增加一个多坐标系的支持两点了吧」，按拼音输入将「两点」理解为「亮点」，即补 **一张** 功能亮点卡）。

验收标准：

- A1 首屏可见版本徽章，值与根 README「当前版本 Vx.y.z」一致（`CheckVersionConsistency.py` 通过）；`V0.0.0` 退化值不展示。
- A2 版本来源统一走「只更新、不回退」闸门：构建期 README 基线 → URL `?v=` / localStorage / Worker / 远端 README，任一来源只有**更新**时才覆盖基线。
- A3 核心功能第 13 卡「多坐标系支持」：桌面 3 列与 2 列断点网格**恰好铺满**（无空缺格），≤768px 单列纵排；移动端全屏菜单自动含该项。
- A4 中英文案齐全；不新增硬编码色值 / `transition: all` / 内联 SVG；`typecheck` / `eslint` / `vitest` / 仓库门禁全绿。

## 2. 现状与根因分析

### 2.1 版本号管线（已存在，但首屏不展示）

| 环节 | 现状 |
| --- | --- |
| 构建期 | `vite.config.ts` 用正则读 README「当前版本 Vx.y.z」→ 注入 `__APP_VERSION__`；失败回退 `V0.0.0` |
| 读取入口 | `config/appVersion.ts` → `LOCAL_APP_VERSION`；`pickNewerVersion(local, candidate)` 保证远端/缓存不把版本拉回旧值 |
| 运行时 | `useLandingGithubAndVersion.ts`：`appVersion` 初值 = 基线；`applyLocalCaches` → Worker → 远端 README，均经 `applyVersion` 闸门 |
| URL | `main.ts` 启动即 `injectAppVersionToUrl()`，把基线写进根 search `?v=3.7.42`（派生值，**从未被读回**） |
| 展示 | 仅「开源认可」一节的 `ossOriginText`（页面下部）与地图欢迎 toast；**首屏 Hero 无任何版本信息** |

结论：数据层齐备，缺的是 (a) 首屏展示位；(b) 用户点名的「URL 来源」尚未接入读取侧。

### 2.2 核心功能网格（12 卡恰好铺满，直接加第 13 张会留缺口）

`FEATURES` 顺序：主卡 1（2×2）→ 卡 2/3 → 卡 4~9 → 主卡 12（2×2）→ 卡 10/11。

- 3 列（>1024px）：2 张主卡 8 格 + 10 张普通卡 = **18 格 = 6 行**；
- 2 列（≤1024px）：主卡各占整行 4 格 + 10 张普通卡 = **14 格 = 7 行**；
- ≤768px：单列。

若追加一张普通卡：19 / 15 格，末行各留 1 格空缺；若改成三主卡，需 15 卡才能在两种断点同时整除。另外 ≤1024px 断点现存一条 `.features-grid .feature-card:last-child { grid-column: auto }` 复位规则（防历史末卡跨列回潮），任何"末卡通栏"方案都必须处理它。

### 2.3 多坐标系能力口径（暂存代码核实）

- 识别优先级：人工指定 → 文件声明（`.prj` / GeoKeys / `crs` / `srsName` / `SRID=`）→ 坐标量级推断（含重叠带与带号候选提示）→ 兜底 4326；
- 覆盖：CGCS2000 / 西安 1980 / 北京 1954（3°、6° 带）、UTM 南北半球、HK80 / TWD97，经后端本地 pyproj 可解析绝大多数标准 EPSG；定义格式支持 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / `+proj=`；
- 导入前：非 4326/3857 数据在 `GlobalLoading` 遮罩确认（`crsConfirm.ts`，展示带号 / 中央经线 / 椭球 / 基准风险）；
- 转换：矢量 `reprojectGeoJSON` → EPSG:4326；GeoTIFF 经 `POST /api/geo/raster/reproject`（rasterio）重投影。

## 3. 方案对比与选定方案

### 3.1 首屏版本展示位

| 候选 | 取舍 |
| --- | --- |
| 导航品牌名旁小标 | 导航在 ≤768px 已挤（汉堡 + 语言 + 登录），再加徽章会把品牌名压成省略号；否决 |
| **Hero eyebrow 胶囊内嵌徽章（选定）** | eyebrow 是首屏第一元素、居中、语义即「平台身份」；已有淡底胶囊，内嵌白底小徽章与 OSS 区 `.oss-date`「胶囊内徽章」同语汇；一行内追加不改变首屏竖向节奏（`.hero-bg__rings` 的 −146px 环心对齐公式不受影响） |
| GitHub 认可行加第三枚 pill | 该行语义是社区指标，版本不属此类；否决 |

展示值：`heroVersion = appVersion` 去掉退化值（`V0.0.0` → 空串不渲染）。eyebrow 允许 `flex-wrap`：极窄屏 + 长英文标语时徽章落到第二行，而不是被 `overflow:hidden` 裁掉。

### 3.2 版本来源与 URL `?v=` 的定位

- 选定：URL `?v=` 作为**候选来源**之一，与缓存 / Worker / 远端 README 同走 `applyVersion` → `pickNewerVersion` 闸门（只更新不回退），且**不写回 localStorage**（派生值、用户可改，不污染缓存）。
- 不选「URL 覆盖基线」：`?v=` 由 `injectAppVersionToUrl` 从同一常量派生且用户可改，覆盖基线会放大篡改影响。
- 与 `useAppVersionCheck.ts`「比对不用 URL `?v=`」不冲突：那是**过期 bundle 判定**（会触发刷新提示），本处是纯展示，篡改只影响当前标签页的显示。
- URL 读取放在 composable 创建时同步执行（此时 `main.ts` 已完成 `injectAppVersionToUrl`），避免退化构建下徽章先隐藏后闪现。

### 3.3 第 13 卡版式：末尾通栏「宽卡」

- 追加 `feature13`（`wide: true`）到 `FEATURES` 末尾：3 列下占 3 格 → **21 格 = 7 行**；2 列下占整行 2 格 → **16 格 = 8 行**；两种断点恰好铺满。
- 置于末尾的理由：不打乱既有 01~12 序号与「首尾双主卡」呼应；与第 11 卡「非标准瓦片在线纠偏」、第 12 卡「AI 影像地理重建」同属「数据坐标对齐」主题，收束自然。
- 3 列（>1024px）内部用 grid 分区 `icon / title / desc` 一行 + `tags` 通栏一行（左身份、右说明、下能力标签）；≤1024px 回到普通卡的纵向流（图标 → 标题 → 描述 → 标签）。
- 样式沿用现有语汇：卡片本体同 `.feature-card`；标签同 `.tech-badge` 的淡底胶囊缩小一档；入场由下方升起（区别于普通卡的左右滑入）。
- 替换 ≤1024px 的 `:last-child` 复位规则为 `.feature-card--wide` 整行规则（复位规则会抵消宽卡跨列）。

### 3.4 不做的事

- 不改版本号（同属 V3.7.42 暂存批次，仅在 README 版本表首行与 CHANGELOG 顶部条目补一句说明）。
- 不改 `injectAppVersionToUrl` 写入语义、不新增配置 key、不动后端。

## 4. 改动文件清单

| 文件 | 改动 |
| --- | --- |
| `frontend/src/config/appVersion.ts` | 新增 `FALLBACK_APP_VERSION` / `isFallbackVersion()` / `readUrlAppVersion()`（纯函数，不触碰 window）；头注释同步 |
| `frontend/src/app/composables/useLandingGithubAndVersion.ts` | 创建时读取 URL `?v=` 候选（经 `applyVersion` 闸门，不写回 localStorage）；新增 `heroVersion`；`ossOriginText` 改用 `heroVersion`（退化时走无版本号兜底文案） |
| `frontend/src/app/LandingView.ts` | 新增 `FeatureConfig` 接口；`FEATURES` 追加 `feature13`（`wide` + `tagsKey`）；`features` 计算属性把 ' · ' 短语串拆成 `tags`；注册 `Compass`；暴露 `heroVersion` |
| `frontend/src/app/LandingView.vue` | eyebrow 内嵌版本徽章（`.hero-eyebrow__version`，eyebrow 允许换行）；功能卡新增 `feature-card--wide` 与 `.feature-tags`；>1024px 通栏宽卡 grid 分区；宽卡入场改为下方升起；移除 ≤1024px 的末卡跨列复位规则；网格注释更新为 13 卡 |
| `frontend/src/locales/core/zh-CN.ts` / `en-US.ts` | `heroVersionTitle`、`feature13Title` / `feature13Desc` / `feature13Tags` |
| `frontend/tests/config/appVersion.test.ts` | 新增 2 个 describe、8 个用例（URL 读取 / 退化判定 / composable 闸门与隐藏） |
| `README.md`、`Docs/Guide/CHANGELOG.md` | V3.7.42 条目补一句说明（版本号不变） |
| `Docs/Guide/frontend-structure.md` | 版本基线测试说明补充 URL `?v=` 与 `heroVersion` |

## 5. 实测验证结果

### Automated Verified（最终一次编辑之后运行）

- `cd frontend && npm run typecheck` → exit 0。
- `cd frontend && npx eslint src --max-warnings=0` → exit 0（首次定向运行报 `appVersion.ts` 1 处 `no-useless-assignment`，改为无初值声明后通过）。
- `cd frontend && npx vitest run` → 894 用例中 893 通过；`tests/config/appVersion.test.ts` **11/11 通过**。唯一失败 `tests/config/analyticsHashMode.test.ts` 为 **HEAD 既有失败**（`public/min-enhanced.js` 第 26 行 `hashMode: true`，本次未触碰；CHANGELOG V3.7.42「已知遗留」已登记，待用户裁决统计口径）。
- `cd frontend && npm run build` → exit 0（8.77s）；产物含版本串 `V3.7.42`、`feature-card--wide`、`hero-eyebrow__version` 与第 13 卡中英文案；`frontend/dist` 已被 `.gitignore` 忽略，构建未改动任何受跟踪文件。
- 仓库门禁全部 exit 0：`CheckStructureTree.py`（916/916）、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`（TOTAL 0）、`CheckVueParadigm.py`（88 个范式化组件）、`CheckUiConventions.py`（硬编码色值 672 ≤ 基线 703，本次未新增）、`CheckVersionConsistency.py`（V3.7.42，README 三处 + CHANGELOG 一致）。

### 浏览器实测（ZCode 内置浏览器 + `vite` dev @ `127.0.0.1:5199`）

| 视口 | 语言 | 结果 |
| --- | --- | --- |
| 1440×900 | en / zh | eyebrow 单行「◎ 标语 + `V3.7.42` 徽章」；13 卡共 7 行，逐行填充率 100%；宽卡 `x=0`、宽 1144 = 网格宽，高 153（en）/ 140（zh）；10 枚能力标签单行；序号 13 与说明文字无重叠 |
| 1024×800 | zh | 2 列共 8 行，逐行填充率 100%；宽卡 954 = 网格宽（整行），纵向流排布 |
| 768×900 | zh | 单列 13 行；宽卡整行；eyebrow 241px 未换行 |
| 375×812 | zh / en | eyebrow 241 / 315px，均单行、无横向溢出；宽卡纵向流，标签折 3 行 |
| 320×640 | en | eyebrow 278px，徽章折到第二行居中，无横向溢出（预期的优雅降级） |

- 徽章字号由 `0.72rem`（实测 10.08px）上调为 `0.78rem`（10.92px），能力标签同步上调。
- **篡改 URL 实测**：分别以 `?v=3.7.43`、`?v=3.7.41`、`?v=9.9.9` 进入，入口 `injectAppVersionToUrl()` 均把地址改写回 `?v=3.7.42`，徽章恒为 `V3.7.42`——URL 参数不会污染展示。
- 截图采集的裁剪模式（`clip`）在本机内置浏览器出现拼接伪影，已改用整视口截图复核，非页面问题。

### Needs Real-Device / Manual Verification

- 真机 iOS Safari / Android 内核上的首屏徽章与通栏卡（本次为桌面内核模拟视口）。
- 蓝色主题下徽章白底与标签淡底的观感（本次仅在默认绿色主题下目视）。
- 线上构建产物的首屏：构建期 README 注入 + 远端 README「较新覆盖」的真实链路。

## 6. 遗留与风险

1. **URL `?v=` 不是独立来源**：入口启动即把 `v` 同步为构建版本（见上方实测），因此正常运行时 URL 读取与基线恒等，只在「URL 同步被环境拦截 / 外部预先写入且基线退化」时兜底。README 仍是版本号唯一 SSOT，这与 `useAppVersionCheck.ts`「过期 bundle 判定不用 URL `?v=`」的既有结论一致。
2. `tests/config/analyticsHashMode.test.ts` 既有失败未处理，不在本次范围。
3. ≤320px 且为英文长标语时 eyebrow 折为两行，属预期降级；若后续要单行，可在 ≤380px 断点再收一档字号。
