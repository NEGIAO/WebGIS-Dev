# 登录人机校验（Cloudflare Turnstile）实施与验收

> 起草：2026-10-31 · 更新：2026-12-12 · 等级：L3
> 状态：🔵 实施中（前后端代码与自动化回归完成，真实站点配置和联调待完成）
> 授权：用户“全部修复吧”“修复里代办，更新文档”；实施方案见 [遗留第二批](2026-12-12-legacy-todo-followthrough-plan.md)。

## 问题与选型

敏感入口需要可配置的人机校验，同时保留站点可用性策略。采用 off/log/enforce，默认 off。现行 routes.py 已使用 throttle.py 的登录账号/IP 节流，send-code 原先只有邮箱级限频，本轮补齐独立 IP 请求窗口（默认 5 次/60 秒）；原稿“登录完全无节流”的结论已失效，不再重复施工。Turnstile 不能替代这些限频。IP 窗口使用现有身份 IP 提取器，不依赖 X-Client-IP 或 UA；需要受控代理追加真实 XFF 链路，裸直连/不可信代理环境不能据此宣称客户端地址不可伪造。原邮箱级限频保持。

## 实际架构与原稿差异

[模块关系与数据流](../Architecture/2026-12-12-auth-and-remote-sublayer-boundaries.md)。

1. 配置先登记在 [catalog.py](../../backend/config/catalog.py) 与 [.env.example](../../deploy/.env.example)，键清单以这两个文件为唯一来源。
2. 前端通过 /api/config/public 获取 mode/site_key，未增加重复的 VITE 构建期 key。secret 仅后端读取，不进公开配置与日志。
3. 后端固定请求 Cloudflare 官方 Siteverify，不提供任意校验 URL 或中转配置；原稿 VERIFY_URL 设计已取消。
4. 新增可选的 hostname 精确白名单；成功响应必须为 success === true，且 action 精确匹配。
5. log 缺 token 或校验失败只告警；enforce 缺 token/无效 token/action 或 hostname 不匹配返回 400。缺 secret 返回 503，非法 mode 返回 503。
6. 网络、HTTP 或 JSON 异常按明确的 FAIL_CLOSED 策略处理：默认放行并告警，开启后返回 503。enforce 因此不代表网络不可达时一定拒绝；上线前须评估该可用性取舍。
7. 不记录 token、secret 或第三方响应正文，只记录 action、原因与异常类型。

## 入口与生命周期

| 入口 | 行为 |
|---|---|
| 非游客 login | 先取得新 login token，再调用后端 guard 与既有节流/鉴权 |
| 游客 login | 豁免挑战，保留原身份流程 |
| register | 新 register token，后端业务副作用前校验 |
| 三类 send-code | 注册/换绑/重置密码均申请新的 send_code token |
| OAuth / verify-code / reset-password | 保持既有流程；发码端已受前置保护 |

组件按每次操作创建新 widget，完成、失败、过期、超时与卸载清理，不缓存复用 token；拒绝并发挑战。log 档前端获取失败会显示观察模式提示并继续。off 不加载官方脚本。

## 已执行验证

- [x] 后端 test_turnstile.py 18 项：真实路由 guard 接线、游客豁免、配置缺失、模式、action/hostname、网络策略及公开配置无 secret。
- [x] 前端 turnstile.test.ts 9 项：生命周期、超时/销毁/并发、观察模式、注册与发码载荷。
- [x] 发码 IP 窗口 7 项回归：跨邮箱/伪造展示头、独立桶、并发原子性、窗口恢复、容量限制与保留邮箱限频。
- [x] 配置登记门禁；完整前后端自动化验证见 [本批日志](../LLM_record/26-12/2026-12-12/2026-12-12-legacy-todo-followthrough.md)。

## 待用户部署与实机验收

- [ ] 创建真实站点 key/secret，设置正确站点 hostname；secret 仅存部署平台 Secrets。
- [ ] 先在 log 观察真实国内/移动端脚本可达性、HF 出网与挑战交互，再决定 enforce 与异常策略。
- [ ] 桌面/触屏检查登录、注册、三类发码、过期重试、路由离开与 OAuth/游客豁免。
- [ ] 检查部署日志无 token/secret 明文，失败状态与界面提示符合预期。

本轮未配置生产密钥、未修改生产 env、未发送真实邮件、未发布 HF，也未完成真实挑战。关闭模式并重启服务可停用新增校验，保留既有节流。

## 官方参考

- [服务端验证](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [客户端显式渲染](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/)
- [组件配置](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/)
