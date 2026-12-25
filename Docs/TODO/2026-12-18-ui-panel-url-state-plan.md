# UI 面板树状 ID 与 URL 压缩编码状态同步方案

> 状态：🔵 实施中（2026-12-25 一期核心、二期 `PanelPort` 与三期 `float.ol*`/`cesium.mod.*`/统一事件出口均已自动化验证；真机刷新/分享/权限降级待人工验收）  
> 起草：2026-12-18  
> 任务等级：L3 架构级（跨 `common` / `ol` / `cesium` 面板注册端口与 URL 状态协议，须用户明确批准后再施工）  
> 前置说明：本文件为 `Docs/TODO/` 中的待办设计方案，当前不改代码、不升版本、不写 CHANGELOG。

---

## 1. 背景、目标与非目标

### 1.1 背景痛点
- 系统内存在大量默认关闭的功能面板与多级子页签（如 `SidePanel` 9 个功能页签、`Toolbox` 内部标签、`MapDownloader` 配置/任务子 Tab、`FloatingAccountPanel` 个人/管理子 Tab、`CesiumToolPanel` 三级面板与功能模块卡片等）。
- 目前仅地图视图状态（`view`/`lng`/`lat`/`z`/`l`/`p`/`cs`/`cv`）会同步至 URL hash query；面板展开状态刷新即丢失，分享链接也无法精准还原到具体功能页签。

### 1.2 目标
- 为可持久化的功能面板与细粒度子 Tab 分配**树状逻辑 ID**与**稳定 Bit 槽位**。
- 将当前打开/激活的面板叶子节点压缩编码为系统专有短参数 `ui`，实时防抖同步至 URL hash query；全关（默认态）时自动从 URL 清除。
- 刷新或通过分享链接打开页面时，按三阶段恢复队列准确还原对应面板与详细子 Tab。
- 借助结构化的面板 ID 体系，为分享还原率、页面/子 Tab 热度统计提供统一数据基座。

### 1.3 非目标（明确排除范围）
- **不编码瞬时上下文浮窗**：要素属性查询浮窗（`showQueryPanel`）、要素属性表（`AttributeTable`）、数据导入弹窗、文件选择框、僵尸验证弹层（`PresenceVerificationModal`）等强依赖内存瞬时数据的容器不写入 URL。
- **不越权自动切换引擎或放行权限**：`view=ol` 时跳过 `cesium.*` 恢复；未登录或无权限账号分享打开受限管理页签时静默降级并清除对应位，不报错不卡死。
- **不编码业务隐私数据**：`ui` 参数仅包含静态功能面板 ID，不编码用户 ID、任务 ID、坐标、文件名或密钥。

---

## 2. 总体架构与数据流

遵循 `Docs/Guide/dev-conventions.md` 领域单向依赖约束（`common` 禁止 `import` `ol` / `cesium`），核心协议与注册表置于 `frontend/src/domains/common/url-state/`，`ol` 与 `cesium` 域面板通过注册式端口（`PanelPort`）双向接入：

```mermaid
flowchart LR
    subgraph Registry["common/url-state/ (SSOT)"]
        Tree["panelRegistry.ts<br/>树状逻辑 ID ↔ 稳定 bit 槽位<br/>互斥组 group + 引擎/权限约束"]
        Codec["panelCodec.ts<br/>BigInt Bitset ↔ Base62<br/>版本前缀 1.xxx + 可选校验"]
        Store["usePanelUrlStore.ts<br/>状态聚合与三阶段恢复队列"]
    end

    subgraph Writers["各域面板接入（注册式端口）"]
        Shell["HomeView / SidePanel /<br/>ControlsPanel / Account"]
        OL["OL 域面板<br/>MapDownloader / Draw / Analysis"]
        Cesium["Cesium 域面板<br/>CesiumToolPanel (scene/layers/modules)"]
    end

    Sched["querySyncScheduler.ts<br/>防抖合并写入 hash query"]
    San["urlParamSanitizer.ts<br/>空态自动移除 ui 参数"]
    Stats["统计追踪（可选）<br/>解码叶子 ID 上报/分析"]

    Shell <--> Store
    OL <-->|PanelPort| Store
    Cesium <-->|PanelPort| Store
    Store --> Tree
    Store --> Codec
    Codec --> Sched --> San
    Codec -.-> Stats
```

---

## 3. 树状逻辑 ID 与稳定 Bit 槽位表

### 3.1 编码与兼容规则
1. **仅编叶节点，自动展开祖先**：如写入 `side.toolbox.download.tasks`（占用 1 个 bit），恢复时沿 `parent` 链自动打开 `SidePanel` → 切至 `toolbox` → 打开 `download` → 切至 `tasks`，消除父节点冗余位。
2. **互斥组（`group`）约束**：同一单选容器下的同级节点声明相同 `group`（如 `side-main`、`toolbox-sub`、`account-tab`、`cesium-tab`），写入新节点时自动清除同组其它 bit，避免出现互斥页签同时置位。
3. **槽位只增不复用**：废弃节点标记 `deprecated: true`，永不回收或重排 `bit` 编号，保证任意历史版本分享链接长期兼容。

### 3.2 初步槽位段规划（正式立项时按实际组件 Tab 逐项定稿）

| 槽位段 | 树状逻辑 ID（示例） | 互斥组 | 引擎 / 权限约束 |
|---|---|---|---|
| `0..9` | `side.info` / `side.chat` / `side.bus` / `side.drive` / `side.compass` / `side.buildings` / `side.georef` / `side.weather` | `side-main` | `common` |
| `10..19` | `side.toolbox.layers` / `side.toolbox.download.config` / `side.toolbox.download.tasks` / `side.toolbox.draw` / `side.toolbox.measure` / `side.toolbox.analysis` / `side.toolbox.district` | `side-main` + `toolbox-sub` + `download-tab` | 部分限 `ol` |
| `20..29` | `account.overview` / `account.security` / `account.preferences` / `account.admin.overview` / `account.admin.system` / `account.admin.agent` / `account.admin.database` / `account.api.*` | `account-tab` | `auth: user / admin` |
| `30..39` | `float.weatherBoard` / `float.logMonitor` / `float.olDraw` / `float.olMeasure` / `float.olSpatial` / `float.olDistrict` | 独立或 `ol-float` | 按需约束 `ol` |
| `40..59` | `cesium.console.scene` / `cesium.console.layers` / `cesium.console.modules` + 子模块展开态（`cesium.mod.cloud` / `cesium.mod.player` / `cesium.mod.wind` 等） | `cesium-tab` | `engine: cesium` |

---

## 4. URL 编码压缩规范

- **查询参数键名**：`ui`（简短，避免与现有 `v`、`view`、`lng`、`lat`、`z`、`l`、`p`、`cs`、`cv`、`s`、`loc` 冲突）。
- **位图打包与编码**：
  1. 对当前所有已开启叶节点计算 `BigInt` 位掩码：`mask |= (1n << BigInt(node.bit))`。
  2. 若 `mask === 0n`（全部处于默认关闭态），返回空串，由 `urlParamSanitizer.ts` 从 hash query 中删除 `ui` 键。
  3. 复用 `frontend/src/domains/common/url-state/codec/positions.ts` 的 `encodeBase62(mask)`（沿用系统打乱字符表 `BASE62_ALPHABET`）并加版本前缀 **`1.`**（示例：`ui=1.k9A`，通常 4~8 字符即可覆盖多面板组合）。
  4. **可选轻校验**：可在低位追加 4~6 bit CRC/XOR 校验；解码校验失败或遇到未知前缀时整串忽略并安全回退默认态，防止手改 URL 误触异常面板。

---

## 5. 双向同步与三阶段懒恢复生命周期

### 5.1 写入链路（状态 → URL）
1. 各面板状态变化（展开/关闭/切 Tab）调用 `panelUrlStore.setNodeActive(id, active)`。
2. `panelUrlStore` 内部执行互斥组清零、重新计算 `ui` 编码，经 `querySyncScheduler.ts`（防抖 ~200ms）仅增量写回 hash query 中的 `ui` 键，不扰动地图坐标与相机参数。
3. **恢复锁保护**：初始化恢复期间置 `isRestoring = true`，禁止子组件挂载初始默认值反向覆盖 URL 中的 `ui`。

### 5.2 三阶段消费恢复队列（URL → 面板状态）
针对项目大量面板采用 `defineAsyncComponent` / `registerDomainPanelLoader` 懒加载，且涉及引擎切换与异步鉴权的特点，采用三阶段消费：
- **Stage 1（壳层立即恢复）**：`HomeView` 挂载时解析 `ui` 为待恢复集合 `pendingIds`，立即恢复无外部前置约束的壳层状态（如展开 `SidePanel`、设定 `activeSidePanelTab` / `toolboxTab` / `weatherBoard` / `logMonitor`），并触发对应异步 chunk 加载。
- **Stage 2（子面板与引擎就绪按需认领）**：`MapDownloader`、`CesiumToolPanel` 等懒加载组件挂载后通过注册端口向 `panelUrlStore` 认领属于自身前缀的 `pendingIds`（如 `side.toolbox.download.*`、`cesium.console.*`），切换至精确子 Tab 并标记已消费；若当前为 `view=ol`，则直接跳过并清理 `cesium.*` 节点。
- **Stage 3（鉴权就绪后校验消费）**：`account.*` 类节点等待 `auth` 初始化完成后校验登录态与管理员角色；满足权限则打开 `FloatingAccountPanel` 并跳至目标子 Tab，不满足则静默丢弃并从 URL 清洗对应 bit。
- 所有节点认领完成或到达兜底超时（如 3s）后释放 `isRestoring`，进入正常双向同步。

---

## 6. 统计追踪扩展

1. **分享还原统计**：落地读取到有效 `ui`（尤其同时存在 `s=1`）时，提取解码后的静态叶节点 ID 列表上报一次“分享视图还原事件”，统计高价值分享面板组合。
2. **站内功能热力**：在 `panelUrlStore.setNodeActive()` 出口统一派发节流事件，即可精准统计全站各功能页签与详细子 Tab 的打开频次与共现情况，无需在业务组件内分散埋点。

---

## 7. 分期实施路线与验收标准

### 7.1 分期实施
- **第一期（基础设施 + 核心壳层）**：落地 `panelRegistry.ts`、`panelCodec.ts`、`usePanelUrlStore.ts`、`urlParamSanitizer.ts` 规则扩展与编解码/互斥/恢复锁单元测试；接通 `HomeView` 侧栏 9 个主 Tab、工具箱子 Tab、`MapDownloader` 子 Tab 及非管理类用户中心页签。
- **第二期（引擎端口 + 权限页签）**：通过注册式 `PanelPort` 接入 `CesiumToolPanel`（主 Tab + 模块展开态）与 OL 浮动面板；接入用户中心管理后台权限降级恢复。
- **第三期（统计对接）**：对接后端统计事件或聚合分析面板。

### 7.2 验收标准
- `panelCodec` 往返编解码、互斥组排他、废弃槽位兼容、畸形输入容错、恢复锁防覆盖 100% 单测通过。
- `CheckDomainDeps.py`、`CheckStructureTree.py`、`CheckVueParadigm.py` 与 `vue-tsc --noEmit` 全绿。
- 实机验证：打开多层子 Tab 刷新页面与复制 URL 新开标签页，均精准还原到对应子 Tab；全关面板后地址栏不再保留 `ui` 参数；未登录打开含管理页签的分享链接能静默降级而不卡死。
