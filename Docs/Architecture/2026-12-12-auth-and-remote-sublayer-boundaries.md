# 认证惰性加载与远程子图层边界

> 更新：2026-12-12 · 对应方案：[遗留第二批实施](../TODO/2026-12-12-legacy-todo-followthrough-plan.md)

## 认证调用链

~~~mermaid
flowchart LR
  ENTRY[main / auth store / preferences store] --> FACADE[auth.ts 轻量类型门面]
  GUEST[guestIdentity] --> FACADE
  FACADE -->|调用时动态加载，共享 Promise| HTTP[authEndpoints.ts]
  HTTP --> CLIENT[client.ts / Axios 拦截器]
  FACADE -->|同步 OAuth 跳转| URL[publicRuntime 后端 URL]
  REGISTER[RegisterView / 发码流程] --> WIDGET[TurnstileWidget 内嵌门禁]
  WIDGET --> CONFIG[GET /api/config/public]
  WIDGET --> CF[Cloudflare 官方脚本]
  REGISTER -->|通过门禁后的 send_code token| HTTP
  LOGIN[邮箱/账号/游客登录] -->|不触发 Turnstile| HTTP
  CLIENT --> ROUTE[login / register / send-code / presence-verify]
  ROUTE -->|仅 send_code / presence_verify| VERIFY[turnstile.py]
  VERIFY --> OFFICIAL[固定官方 Siteverify]
~~~

门面保留全部公开函数签名；HTTP 模块加载失败时清空 Promise，允许下次调用重试。同步 OAuth 登录跳转无需初始化 HTTP 客户端。入口与 store 只深导入门面，不导入 API 聚合桶。此边界不能消除其他业务模块自身对 Axios 的正常依赖，也不等于全站首屏大小已优化完成。

Turnstile 默认 off；公开配置只含 mode/site_key。V3.7.39 起仅发码（`send_code`）与后端僵尸标签页验证（`presence_verify`）触发挑战，登录不再触发或校验 Turnstile。发码挑战内嵌在发送验证码按钮上方并持续持有令牌，按钮按 `ready` 状态启用，`takeToken` 消费后自动重建；僵尸验证弹层按点击懒触发一次性挑战。完成、失败、超时或卸载都清理实例；并发请求拒绝，旧 token 不缓存复用。发码先经独立 IP 原子窗口（默认 5 次/60 秒），再进行挑战与邮箱级限频；后端验证 action 与可选 hostname 后才执行业务副作用。详细策略见 [Turnstile 方案](../TODO/2026-10-31-turnstile-auth-hardening-plan.md)。

## 远程子图层调用链

~~~mermaid
flowchart TB
  TOC[服务节点 + 稳定子层 id] --> REG[一服务一条 RemoteServiceRecord]
  REG --> STATE[selectedIds / layerOrder / sublayerOpacities]
  STATE --> OL[OL 每子层一个 TileLayer]
  STATE --> CE[Cesium 每子层一个 ImageryLayer]
  REG --> QUERY[服务级 identify 注册]
  PARENT[服务 opacity] --> PRODUCT[有效 opacity = 服务 × 子层]
  STATE --> PRODUCT
  PRODUCT --> OL
  PRODUCT --> CE
~~~

WMS、WMTS、ArcGIS 动态服务在有子层声明时拆分渲染；WMS 在注册时按初始请求 LAYERS 建立按名样式快照，子集/重排/删除不会导致样式错位；样式变更进入渲染签名。独立透明度不进入渲染签名，因此只更新现有句柄，不重建图源。删除子层及重新注册服务时裁剪失效透明度元数据，最后一层删除时注销服务。identify 仍按服务登记，避免多次查同一个服务。

无子层元数据的旧 ArcGIS 记录保留整服务路径；MVT source-layer、ArcGIS 缓存服务与 XYZ 不宣称具备逐子层独立透明度。WMS 拆分增加请求数，真实图源在同一视域下的吞吐与服务端混合样式效果仍需实测。

发码 IP 使用现有身份地址提取器，不采信展示用途 X-Client-IP，也不按 UA/邮箱拆桶；其有效性要求受控代理追加真实 XFF 链路。进程内窗口适用于当前单 worker，未来多 worker 需共享计数。
