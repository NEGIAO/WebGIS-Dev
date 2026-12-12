# 遗留任务集中收口方案

> 日期：2026-12-12 · 等级：L3（跨前端、后端、CI 与文档）· 状态：🔵 本轮修复与自动化门禁已完成，实机验收及 P3 分类迁移仍待推进
> 授权：用户明确要求“全部修复吧”，据此批准本方案所列仓库内修改。
> 范围：上轮遗留盘点中仍成立的代码问题、待定策略、近期实机验收与 TODO 状态漂移；不执行 Git 写操作、不向外部平台部署。

## 一、问题分析

| 症状 | 根本原因 | 影响 |
|---|---|---|
| Dependabot 自动合并 workflow 与 Force_command 禁令冲突 | `.github/workflows/dependabot-automerge.yml` 实际运行策略与仓库行为规范分叉 | 依赖升级可绕过人工审查，规范不再可信 |
| 验证码邮件在 SMTP AUTH 前没有加密升级 | `email_service.py` 使用普通 SMTP 登录；现有端口 80 支持 STARTTLS 但代码未调用 | 凭据与验证码可在传输链路暴露 |
| PR CI 不运行项目自定义门禁 | `.github/workflows/pre-check.yml` 仅跑前端构建、类型、测试及底图检查 | 配置登记、结构树、分层、Vue 范式、UI 与版本一致性缺少 PR 保护 |
| 行政区划跨层级搜索 API 无 UI 调用方 | 面板仍只过滤已加载的本地树 | 未展开的乡镇、村不能由搜索发现 |
| 在线服务层级与卷帘带重叠 | 在线服务容量 50（100–149），卷帘起点为 120 | 同时显示时可能发生 z-index 排序冲突 |
| 自定义远程图源刷新后缺 TOC 注册状态 | 图源 URL 有持久化路径，远程服务注册表是会话态 | 刷新后图层可能存在而在线服务 TOC 项丢失 |
| TODO 索引与代码/方案现状不符 | 方案落地后未归档，旧日志结论未被后续修复记录明确覆盖 | 后续维护容易重复修复或按错误前提施工 |
| 新近栅格、下载功能只有静态或假数据验证 | 当前记录未覆盖 GPU 真机、真实瓦片源和真实配额链路 | 生产渲染及计费行为仍有验收缺口 |

## 二、方案对比与选定方案

1. **Dependabot**：保留自动合并并改规范，或回到仅跟 major、逐 PR 审核。按既有 Force_command 与“需修复规范冲突”这一目标，选择后者：删除自动合并 workflow，在 npm 与 uv 更新配置恢复忽略 minor/patch。
2. **SMTP**：只在 TLS 端口上使用隐式 SSL，或按端口协商显式 STARTTLS。选择复用现有端口契约：465 使用 `SMTP_SSL`；25/80/587 建立连接后必须 `starttls()` 成功才认证，不允许明文回退。阿里云邮件推送官方文档明确支持 80 上 STARTTLS。
3. **HF 路由**：新增默认关闭的配置闸会使已恢复的下载/坐标往返功能在生产默认不可用；保持当前挂载则需确认已有鉴权、限额与频率保护。结合功能已恢复这一事实，选择保持挂载，补充准入与验收说明；如部署方决定关闭，另立配置方案。
4. **门禁**：把所有项目门禁接入 PR workflow；先运行门禁，再执行依赖安装，降低无关环境副作用。CI 使用固定 Node/Python 版本，错误立即失败。
5. **行政区划搜索**：复用现有 API，采用防抖服务端跨层级检索、取消过期请求、清空关键词回到本地树过滤；结果复用现有区划选择入口。
6. **z-index**：避免扩大任一带并为卷帘分配独立空带；先核查所有 band 常量与调用处，再选不会与系统图层冲突的区间并加测试。
7. **远程 TOC**：比较注册表持久化和启动重建。优先从持久化的用户图源配置重建注册记录，避免复制第二份来源；若 URL 持久化格式缺少恢复注册所需字段，则明确拒绝将失效图层保留在地图上。
8. **实机验收**：按日志合并为 GeoTIFF 栅格、坐标往返、下载/配额、行政区划四组清单；代码测试通过不替代 GPU/真实服务验证。
9. **文档收口**：以当前代码和较晚维护日志为准，标记已实施、已替代和待用户实测项目；仅迁移明确完成的方案，保留历史日志不改写。

## 三、模块关系

```mermaid
flowchart LR
  U["PR changes"] --> CI["GitHub pre-check"]
  CI --> G["repo gates"]
  CI --> FE["frontend tests/build"]
  D["AdministrativeDivisionPanel"] --> C["fiveLevelDistrictClient"]
  C --> W["district Worker API"]
  D --> S["existing district select flow"]
  R["persisted remote source config"] --> B["bootstrap registry rebuild"]
  B --> T["remote service TOC"]
  M["SMTP config"] --> E["TLS-only email transport"]
  E --> A["Alibaba DirectMail"]
  Z["z-index band allocator"] --> L["remote services + basemap swipe"]
  DOC["TODO index / plans"] --> SRC["verified current source and later logs"]
```

## 四、实施顺序与验收

1. 完成安全与策略修复：Dependabot、TLS-only SMTP、HF 路由策略说明。
2. 接入 CI 门禁并验证本地与 workflow 命令一致。
3. 接行政区划服务端搜索、修复远程 TOC 刷新恢复及层级分配冲突，并添加针对性测试。
4. 对照 UI 原语现行计数推进可安全完成的 P1/P2 收尾；不做与产品行为无关的全仓机械替换。
5. 更正 TODO 索引和结构树文档，登记实施日志、README 版本与 CHANGELOG。
6. 执行前端 typecheck / lint / tests / build、后端 pytest、六项项目门禁与平台红线扫描；输出用户实机清单。

## 五、当前限制

仓库内可完成的代码、自动化测试和文档修复由本方案覆盖。真实 GPU/WebGL、真实第三方瓦片源、真实登录配额和外部 Cloudflare Worker 部署必须由具备对应资源的用户环境验收；本任务不向 HF/Cloudflare 发布，也不执行 Git 写操作。

## 六、收口记录（V3.7.30）

- 仓库内代码、Code Review 修复（乱码词条与分隔符恢复、TOC 右键菜单 Teleport 穿透、`UiPopover` 高度解耦、`UiMenu`/`ThemedSelect` 交互边界）、结构树与版本号同步已完成并经全套测试与门禁验证；完整记录见 [`2026-12-12-legacy-backlog-closeout-and-review.md`](../LLM_record/26-12/2026-12-12/2026-12-12-legacy-backlog-closeout-and-review.md)。
- 外部真机/真实服务验收仍待完成。暂存区 frontend - Shortcut.lnk 来源未确认，保留其现状，不作为本任务可删除文件；用户此前已授权的取消暂存不等于授权删除。

## 七、后续衔接

后续引擎回归、子层透明度、Turnstile、UI P3 与旧方案对账已由 [第二批方案](2026-12-12-legacy-todo-followthrough-plan.md) 承接，保留本页第一批实施记录。
