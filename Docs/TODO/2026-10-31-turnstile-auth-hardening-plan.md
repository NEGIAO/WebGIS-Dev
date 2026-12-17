# 登录人机校验（Cloudflare Turnstile）实施与验收

> 起草：2026-10-31 · 更新：2026-12-17 · 等级：L3
> 状态：🔵 实施中（前后端代码与自动化回归完成，真实站点配置和联调待完成；V3.7.39 起仅发码与僵尸验证使用 Turnstile）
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
| 非游客 login | **不做 Turnstile（V3.7.39）**：仅既有账号/IP 节流与凭证校验；`LoginRequest` 无 `turnstile_token` |
| 游客 login | 不做 Turnstile，保留原身份流程 |
| register | 不再二次申请/校验 Turnstile（V3.7.39）：注册安全由发码 `send_code` 挑战 + 邮箱验证码保证；前端注册提交仅提交邮箱/验证码/密码/昵称/头像 |
| 三类 send-code | 注册/换绑/重置密码均需内嵌门禁通过后申请新的 send_code token |
| 僵尸标签页验证 | 后端触发挑战后，前端弹层点击唤起 `presence_verify` 一次性 token |
| OAuth / verify-code / reset-password | 保持既有流程；发码端已受前置保护 |

组件生命周期：`TurnstileWidget` 始终内嵌，不再使用全屏 `Teleport`/overlay（V3.7.39）。发码入口使用 `auto` 门禁模式：挂载即渲染 widget 并持有令牌，`update:ready` 驱动按钮启用，`takeToken()` 消费后自动重建下一次挑战，失败/过期/超时清空令牌并可重试，卸载清理；僵尸验证弹层使用懒触发 `requestToken('presence_verify')`，每次操作新建 widget，完成、失败、过期、超时与卸载清理，不缓存复用 token，拒绝并发挑战。V3.7.39：弹层挂载即预热 Turnstile 脚本与公开配置（不渲染挑战），提交验证期间后端暂停超时回收并以提交时刻判定按时响应、前端冻结倒计时，修复 Siteverify 约 8s 超时导致的误失败。注册页增加密码规则/两次密码一致/邮箱格式实时校验，未通过或人机校验未通过时禁用发码按钮。log 档前端获取失败会显示观察模式提示并继续。off 不加载官方脚本。

## 已执行验证

- [x] 后端 test_turnstile.py 18 项：真实路由 guard 接线（仅 `send_code`）、登录/游客不请求 Turnstile、配置缺失、模式、action/hostname、网络策略及公开配置无 secret（V3.7.39 更新）；`test_online_presence.py` 新增 V3.7.39 提交未过期但 Siteverify 跨过 deadline 仍成功、超时提交不调用 Turnstile 两项回归。
- [x] 前端 turnstile.test.ts 14 项：一次性挑战生命周期、超时/销毁/并发、观察模式、发码内嵌门禁生命周期/消费重建/过期重试/卸载清理、发码载荷与注册不再携带 Turnstile 令牌（V3.7.39 更新）。
- [x] 发码 IP 窗口 7 项回归：跨邮箱/伪造展示头、独立桶、并发原子性、窗口恢复、容量限制与保留邮箱限频。
- [x] 配置登记门禁；完整前后端自动化验证见 [本批日志](../LLM_record/26-12/2026-12-12/2026-12-12-legacy-todo-followthrough.md)。

## 待用户部署与实机验收

- [ ] 创建真实站点 key/secret，设置正确站点 hostname；`deploy/.env` 已补齐 `TURNSTILE_*` L1 键位（V3.7.39，当前保持 `TURNSTILE_MODE=off`），需用户填写真实 `TURNSTILE_SITE_KEY` 并在 HF Secrets 配置 `TURNSTILE_SECRET_KEY`，再设 `TURNSTILE_MODE=log` 观察后切 `enforce`。
- [ ] 先在 log 观察真实国内/移动端脚本可达性、HF 出网与挑战交互，再决定 enforce 与异常策略。
- [ ] 桌面/触屏检查三类发码内嵌门禁（未通过不可点、通过后可点、发送后重建）、过期重试、路由离开与 OAuth/游客/邮箱登录不出现 Turnstile。
- [ ] 检查部署日志无 token/secret 明文，失败状态与界面提示符合预期。
- [ ] 排查线上 HF Space 访问 `challenges.cloudflare.com/turnstile/v0/siteverify` 的 `ConnectTimeout`（约 8s）：当前 `TURNSTILE_FAIL_CLOSED=false` 会在网络异常时 fail-open 放行；待出网链路稳定后再评估是否设 `true`（直接开启会导致发码/僵尸验证 503）。

本轮未配置真实生产密钥（仅补齐 L1 键位并保持 off）、未发送真实邮件、未发布 HF，也未完成真实挑战。关闭模式并重启服务可停用新增校验，保留既有节流。V3.7.39 日志见 [Turnstile 注册链路与僵尸检测](../LLM_record/26-12/2026-12-17/2026-12-17-turnstile-registration-and-zombie-presence.md)；V3.7.39 修复见 [HF 版本号修复与 Turnstile 内嵌门禁](../LLM_record/26-12/2026-12-17/2026-12-17-v3740-hf-version-and-turnstile-inline.md)。

## 官方参考

- [服务端验证](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [客户端显式渲染](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/)
- [组件配置](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/widget-configurations/)
