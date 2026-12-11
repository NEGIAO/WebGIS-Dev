# 坐标往返反馈修复：高档位真实提清 / 提示词放宽分辨率 / 错误信息回显 / 还原后自动加载

- **日期与时间**：2026-12-11 12:15 ~ 12:35
- **任务等级**：L2（四项用户反馈：算法参数修正 + 提示词/文案 + 错误链修复 + 跨层事件接线）
- **版本**：V3.7.33 → V3.7.34

---

## 问题分析

用户提出四项问题：

1. 「高档位在低分辨率底图或大范围框选下不会插值放大；实际输出尺寸以预览为准」是废话——既然选了高档位，后端就应请求合适的瓦片层级真正输出高分辨率；
2. 给生图平台的提示词不应强制 AI 保持原始像素尺寸，只要地理范围不变，分辨率可以提高但不能降低；
3. 后端返回 `message: "图片内未找到坐标元数据，请同时上传 .georef.json"`，前端没把这段文案解析出来用 message 显示；
4. 还原处理完毕后应自动加载导入并缩放到该数据，且要注册 TOC。

### 根因与修复路径

**问题 1（档位空转）**：`plan_export()` 有两个缺陷：
- 瓦片数超过上限时逐级降 z，导致选了超清仍可能拿到低清瓦片；
- `resolution_to_zoom()` 的入参是「地面分辨率（3857 米 × cos(lat) ÷ 像素）」，旧代码却传了 3857 平面幅面 ÷ 像素，纬度 34.8° 时少算约 18%，高档位可能少请求一层瓦片。

修复：目标分辨率改为 `max(width_m, height_m) * cos(lat) / max_edge`；瓦片上限由 64 提到 256，超过上限**直接报错要求缩小范围**，不再静默降 z；`native_long_px ≥ max_edge` 后输出长边即为所选档位。

**问题 2（提示词约束错误）**：`georef.prompt` 原第 1 条要求「严格保持 {w}×{h} 像素」，与「范围守恒、分辨率只升不降」的真实几何契约冲突。改为：输出覆盖同一地理范围、四角地物不动、长宽比不变；像素数不得低于 `{w}×{h}`，允许 1.5×/2× 等比提升，禁止降低或通过裁切/加边凑尺寸。

**问题 3（后端文案丢失）**：`backend/client.ts` 的响应成功拦截器先用 `parseBlobError()` 把 blob 错误体解析成带后端文案的 `Error`，但只挂了 `originalError = { response }`。错误拦截器因 `error.response` / `error.config` 缺失进入兜底分支，`data?.detail` 对 Blob 恒为 `undefined`，最终 toast 与抛出的 Error 都退化成通用状态文案。修复：`parseBlobError()` 回挂 `response` / `config` / `isBlobError`，错误拦截器把 `error.message` 回填 `detailMsg`，401/402/429 分支也不会覆盖后端原文。

**问题 4（缺少自动加载）**：`GeorefStudio` 位于 `domains/common`，直接 import `ol` 域会被 `CheckDomainDeps.py` 拦截。采用事件上抛：`GeorefStudio` → `SidePanel` → `HomeView`，由 app 层复用既有 `mapContainerRef.addUserDataLayer()` 管线。`createManagedRasterLayer()` 内部已调用 `addManagedLayerRecord()`，会登记 TOC 并按 GeoTIFF 范围执行 `view.fit()`，无需重复实现。

### 数据流（Mermaid）

```mermaid
flowchart LR
    A["GeorefStudio 还原成功"] -->|restore-ready: Blob + filename| B["SidePanel"]
    B -->|georef-restored| C["HomeView / useHomePanels"]
    C -->|addUserDataLayer: tif ArrayBuffer| D["OL 栅格导入管线"]
    D --> E["地图缩放至范围"]
    D --> F["addManagedLayerRecord → TOC"]
```

---

## 修改内容

| 文件 | 改动 |
|---|---|
| `backend/domains/tiles/georef/georef_engine.py` | 目标分辨率改地面分辨率；`MAX_EXPORT_TILES` 64→256；超限直接报错不降级；还原检测 `downscaled`，写日志 |
| `backend/domains/tiles/georef/router.py` | 还原响应新增 `X-Georef-Downscaled-Warning: 1` |
| `frontend/src/api/backend/client.ts` | `parseBlobError()` 回挂 `response/config/isBlobError`；错误拦截器回填 `detailMsg` |
| `frontend/src/domains/common/data-import/components/GeorefStudio.ts/.vue` | 新增 `restore-ready` 事件、`downscaledWarning` 状态与警示行 |
| `frontend/src/domains/common/shell/SidePanel.ts/.vue` | 新增并透传 `georef-restored` 事件 |
| `frontend/src/app/composables/useHomePanels.ts` | `handleGeorefRestored()` 构造 File/ArrayBuffer 调 `addUserDataLayer` |
| `frontend/src/app/HomeView.ts/.vue` | 绑定 `handleGeorefRestored` |
| `frontend/src/locales/{zh-CN,en-US}/misc.ts` | 提示词、`qualityHint`、还原成功/自动加载失败/降采样警示文案 |

---

## 修改原因

- 档位语义必须兑现：用户选择「超清」即期望更精细瓦片，而不是被静默降级；超限应由用户缩小范围，而非系统偷偷牺牲清晰度。
- 坐标往返的唯一几何不变量是**地理范围守恒**，像素分辨率只升不降；原提示词把「像素数不变」写进硬约束，会逼 AI 降采样。
- 错误文案必须端到端透传，否则用户只能看到「请求失败 [400]」，无法知道缺少 sidecar。
- 自动加载必须走既有栅格导入管线，才能同时获得 fitView 与 TOC 登记，避免另造一套地图写入逻辑。

## 影响范围

- `MAX_EXPORT_TILES` 64→256：更大范围的高档位导出现在可行，单请求最多下载 256 片瓦片；不再自动降级意味着极端大范围会返回 400 而非低清图。
- 共享 `backendAPI` 错误拦截器：所有 blob 类响应的错误文案透传更完整；带 `silent` 的请求现在不会被全局 toast 重复提示。
- 还原后会自动新增一个 TOC 图层并移动地图视野；下载行为保持不变。

## 解决方案

**选型对比（自动加载）**：① 在 `GeorefStudio` 直接 import OL 并操作 map（违反域依赖门禁）；② 在 common 域建全局地图桥 store 并由 OL 订阅（多一层单例状态）；③ 事件上抛至 app 层，复用已有 `mapContainerRef`（采用，零新增全局状态、零重复逻辑）。

## 性能指标

未做性能基准。用户真实范围（约 1.16 km × 1.44 km，中心纬度 34.8°）实测：

| 档位 | z | 瓦片数 | 输出像素 | 地面分辨率 |
|---|---:|---:|---:|---:|
| 标准 1024 | 17 | 30 | 824×1024 | 1.151 m/px |
| 高清 1536 | 18 | 88 | 1236×1536 | 0.767 m/px |
| 超清 2048 | 18 | 88 | 1648×2048 | 0.576 m/px |

相比修复前 1536/2048 共用 z17、输出被压回 824×1024，高清/超清现在分别达到 1.5× / 2× 长边。

## 测试方案

**Agent 已执行**：
- 后端 `py_compile` 通过；用户真实 `.georef.json` 的 bbox 跑三档 estimate 均 200，瓦片数 30/88/88，输出尺寸逐级提升。
- 用户真实 PNG（1312×1632）+ sidecar 还原 200，GeoTIFF 6,414,935 字节；编辑图高于原始 824×1024，故降采样警示头未触发（符合预期）。
- `vue-tsc --noEmit` 0 错误；`eslint` 覆盖 10 个改动文件，0 问题。

**待用户实机验证**：
- 硬刷新后选高清/超清，确认 estimate 显示 z18 与更大输出像素；
- 复制提示词确认「不得低于原始像素、允许更高、范围不变」；
- 故意不传 sidecar 且用无内嵌元数据的图，确认面板 toast 显示后端原文；
- 还原后确认地图自动缩放且 TOC 出现新图层。

## 变更文件清单

**后端 2**：`backend/domains/tiles/georef/georef_engine.py`、`backend/domains/tiles/georef/router.py`

**前端 10**：`frontend/src/api/backend/client.ts`、`frontend/src/domains/common/data-import/components/GeorefStudio.ts/.vue`、`frontend/src/domains/common/shell/SidePanel.ts/.vue`、`frontend/src/app/composables/useHomePanels.ts`、`frontend/src/app/HomeView.ts/.vue`、`frontend/src/locales/zh-CN/misc.ts`、`frontend/src/locales/en-US/misc.ts`

**文档 3**：`README.md`、`Docs/Guide/CHANGELOG.md`、本篇日志

## 遗留与风险

- 256 片瓦片上限仍可能被极大范围触发；此时报错要求缩小框选，这是刻意行为。
- 自动加载依赖 `mapContainerRef` 已挂载且处于 2D；坐标往返面板打开时已强制切回 OL，正常情况下成立。
- AI 输出分辨率低于原始 PNG 时仍可还原（范围正确），但会显示降采样警示。
- UI 棘轮既有硬编码色值基线漂移未处理，本次未新增色值或内联 SVG。

---

## 交接块

- **本次版本**：V3.7.34（2026-12-11）
- **任务等级**：L2
- **一句话结论**：高档位改为按地面分辨率选层并在超限时报错，提示词改为范围守恒且分辨率只升不降，后端错误文案端到端回显，还原后自动加载到地图并登记 TOC。
- **改动文件**：见「变更文件清单」
- **日志路径**：`Docs/LLM_record/26-12/2026-12-11/2026-12-11-georef-tier-zoom-and-autoload.md`
- **门禁结果**：`py_compile` ✅ / 三档 estimate + 真实文件还原 ✅ / `vue-tsc` ✅ / `eslint` ✅
- **待用户操作**：硬刷新后按测试方案实机验证；确认后自行 git add/commit（Agent 未执行 Git 写操作）
- **遗留与风险**：极端大范围会返回 400 要求缩小范围；旧 bundle 需刷新
- **下一步建议**：若用户需要自定义保存目录，另开任务评估 File System Access API

```
V3.7.34

summary:
坐标往返四项反馈修复（L2）

1、- plan_export 按地面分辨率选层，瓦片上限 64→256 且超限直接报错，高清/超清真正输出 1536/2048 长边
2、- 提示词改为地理范围守恒、分辨率不得低于原图且允许等比提升；qualityHint 与双语警示同步
3、- parseBlobError 回挂 response/config，后端 message 不再退化为通用状态文案并在面板 toast 显示
4、- 还原成功后上抛 restore-ready → SidePanel → HomeView，复用 addUserDataLayer 自动缩放视野并登记 TOC
```
