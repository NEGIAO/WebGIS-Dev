# 落地页首屏版本徽章与「多坐标系支持」核心功能卡 实施日志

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

（验证后回填）

## 5. 实测验证结果

（验证后回填）

## 6. 遗留与风险

（验证后回填）
