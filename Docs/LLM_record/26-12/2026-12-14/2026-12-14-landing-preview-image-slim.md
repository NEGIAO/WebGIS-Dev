# 落地页预览图资源精简：压缩、删除冗余档位与移除 srcset（V3.7.34）

- **日期与时间**：2026-12-14 10:05
- **任务等级**：L2（常规 · 静态资产删减 + 响应式图片逻辑收敛）
- **本次版本**：V3.7.33 → **V3.7.34**

---

## 一、问题分析

1. **核心症状**：
   - `frontend/public/images/` 下三张预览图职责重叠：`preview.webp`（1996×1156 / 95.1 KB）全仓零引用，属历史全尺寸遗留；`preview-540.webp`（540×313 / 22.8 KB）与 `preview-800.webp`（800×463 / 43.8 KB）由响应式 `srcset` 双档引用。
   - `georef-ai-preview.webp` 原为 1024×593 / 112.1 KB，而卡片实际显示宽度上限 490px（桌面）/ 440px（移动），分辨率超配。
2. **根本原因**：落地页历次迭代（先全尺寸图、后按 Lighthouse 优化拆 540/800 双档）留下的资产层叠，未做最终收口；用户诉求是最小分辨率、最小体积，接受牺牲高分屏精度换极致精简。
3. **受影响模块**：`frontend/public/images/`（静态资产）、`frontend/src/app/LandingView.ts`（URL 与 srcset 派生）、`frontend/src/app/LandingView.vue`（`<img>` 的 srcset/sizes 绑定与 width/height 属性）。

---

## 二、修改内容

1. **资产压缩与删除**：
   - `georef-ai-preview.webp`：1024×593 → 540×313（LANCZOS 缩放 + WEBP q75），112.1 KB → 28.2 KB。
   - `preview-540.webp`：WEBP q75 重编码，23.5 KB → 22.8 KB（尺寸不变）。
   - 删除 `frontend/public/images/preview.webp`（零引用）与 `frontend/public/images/preview-800.webp`（随 srcset 下线）；删除前均备份至仓库外 `%TEMP%/imgopt_backup/`。
2. **响应式逻辑收敛**：
   - `LandingView.ts`：移除 `previewSrcset` 字段声明、JSDoc 与构造函数赋值，更新遗留注释。
   - `LandingView.vue`：`<img>` 移除 `:srcset` / `:sizes` 绑定；`width` / `height` 由三元表达式（georef 1024×593 / 其他 540×313）统一为常量 `540` / `313`，与压缩后两张图实际尺寸一致。

---

## 三、修改原因与影响范围

- **原因**：消除零引用与超配静态资产，压缩构建与部署体积；按用户明确选择，将响应式双档收敛为单档 540，接受 2x 高分屏清晰度下降的取舍。
- **影响范围**：仅落地页 feature 卡片的非 georef 预览图加载链路；不触及后端、TOC、数据源注册与配置 key。

---

## 四、解决方案

### 候选方案对比

| 方案 | 做法 | 体积收益 | 代价 |
|:---|:---|:---|:---|
| A 保双档 | 仅删未引用 `preview.webp` | -95 KB | 保留 800w 档，未达"只留一张" |
| B 单档精简（选定） | 删 `preview.webp` + `preview-800.webp`，移除 srcset/sizes，压缩两张留存图至 540×313 | -~140 KB | 2x 高分屏预览分辨率不足，略糊 |

选定 B：用户在方案确认中明确选择"极致精简只留 540"。单档 srcset 无意义，故连同 `srcset`/`sizes` 绑定一并移除，只保留 `src`。

```mermaid
flowchart LR
    A["preview.webp 1996×1156<br/>零引用"] -->|删除| DEL["仓库瘦身"]
    B["preview-800.webp 800×463"] -->|删除| DEL
    C["georef-ai-preview.webp<br/>1024×593"] -->|压缩 540×313| KEEP1["保留单图"]
    D["preview-540.webp 540×313"] -->|重编码 q75| KEEP2["保留单图"]
    E["LandingView.ts previewSrcset"] -->|移除| F["LandingView.vue srcset/sizes 绑定移除"]
    KEEP2 --> IMG["&lt;img :src=previewUrl&gt;"]
    KEEP1 --> IMG
```

---

## 五、性能指标

| 资产 | 优化前 | 优化后 | 变化 |
|:---|:---|:---|:---|
| georef-ai-preview.webp | 112.1 KB / 1024×593 | 28.2 KB / 540×313 | -83.9 KB |
| preview-540.webp | 23.5 KB / 540×313 | 22.8 KB / 540×313 | -0.7 KB |
| preview.webp | 95.1 KB / 1996×1156 | 删除 | -95.1 KB |
| preview-800.webp | 43.8 KB / 800×463 | 删除 | -43.8 KB |

合计静态资产减少约 **223 KB**（较原始四图总计 274.5 KB）。

---

## 六、测试方案

### Agent 已执行

- `cd frontend && npx vue-tsc --noEmit`：0 错误（EXIT 0）。
- `cd frontend && npx eslint src/app/LandingView.ts src/app/LandingView.vue --max-warnings=0`：通过（EXIT 0）。
- 全仓静态扫描 `previewSrcset|preview-800|images/preview.webp`：代码目录无残留引用，仅 `LandingView.ts` 注释中提及历史文件名。
- 压缩后两张 WEBP 经 Pillow `verify()` 校验可正常解码。

### 待用户实机验证

- 本地 `npm run dev` 打开落地页，滚动到 feature 卡片区：确认两张预览图正常显示、无 404、无布局跳动（width/height 属性已与真实尺寸一致）。
- 在 2x 高分屏（或浏览器设备模拟 DPR=2）核对预览图清晰度可接受——此为方案 B 的明确取舍。

---

## 七、变更文件清单

- `frontend/public/images/georef-ai-preview.webp`：压缩至 540×313 / 28.2 KB。
- `frontend/public/images/preview-540.webp`：q75 重编码至 22.8 KB。
- `frontend/public/images/preview.webp`、`frontend/public/images/preview-800.webp`：删除（已备份至仓库外）。
- `frontend/src/app/LandingView.ts`：移除 `previewSrcset` 字段与赋值、更新注释。
- `frontend/src/app/LandingView.vue`：移除 `srcset` / `sizes` 绑定，`width` / `height` 统一为 540×313。
- `README.md`：版本号三处同步至 V3.7.34（简介行 / 版本演进表首行 / 页脚）。
- `Docs/Guide/CHANGELOG.md`：追加 V3.7.34 条目。
- 本日志：新增。

---

## 八、遗留与风险

1. 2x 高分屏下预览图为 540 宽单档放大，清晰度低于原 800w 档——用户已明确接受此取舍。若后续需要恢复高分屏精度，可从 `%TEMP%/imgopt_backup/preview-800.webp` 恢复并重建 srcset（属新任务）。
2. 本次未改结构树：`Docs/Guide/frontend-structure.md` 未列出 `public/images/` 明细，删除图片不触发结构树漂移，门禁 `CheckStructureTree.py` 应通过。
3. 删除文件均经 `%TEMP%/imgopt_backup/` 备份；确认无需回滚后可自行清理该临时目录。
