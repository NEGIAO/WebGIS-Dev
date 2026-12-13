<template>
    <div class="legal-container">
        <!-- 页面装饰层：GIS 网格 + 角落光斑（与 LandingView hero-bg 同一视觉语言） -->
        <div
            class="legal-bg"
            aria-hidden="true"
        >
            <div class="legal-bg__grid"></div>
            <div class="legal-bg__blob legal-bg__blob--1"></div>
            <div class="legal-bg__blob legal-bg__blob--2"></div>
        </div>
        <div class="legal-card fade-in">
            <div class="legal-header">
                <h1><Shield class="legal-title-icon" :size="24" aria-hidden="true" /> 隐私政策</h1>
                <p class="legal-updated">最后更新日期：2026 年 6 月 3 日</p>
            </div>

            <div class="legal-body">
                <div class="back-link">
                    <router-link to="/">
                        <Home class="legal-link-icon" :size="14" aria-hidden="true" /> 返回首页
                    </router-link>
                    <span class="back-link-sep">|</span>
                    <router-link to="/register">
                        <ArrowLeft class="legal-link-icon" :size="14" aria-hidden="true" /> 返回登录页面
                    </router-link>
                </div>

                <section class="legal-section">
                    <h2>第一条 引言</h2>
                    <p>
                        欢迎使用 NEGIAO's WebGIS 平台（以下简称"本平台"）。我们非常重视您的个人隐私。本隐私政策旨在向您说明我们如何收集、使用、存储、共享和保护您的个人信息。
                    </p>
                    <p>
                        请在使用本平台前仔细阅读本隐私政策。使用本平台即表示您同意本隐私政策中描述的数据处理方式。
                    </p>
                </section>

                <section class="legal-section">
                    <h2>第二条 我们收集的信息</h2>
                    <h3>2.1 您主动提供的信息</h3>
                    <ul>
                        <li><strong>注册信息</strong>：用户名、密码（加密存储）、电子邮箱地址。</li>
                        <li><strong>头像选择</strong>：您在注册时选择的系统预设头像索引。</li>
                        <li><strong>邮箱验证码</strong>：用于邮箱验证和密码重置的一次性验证码。</li>
                    </ul>

                    <h3>2.2 自动收集的信息</h3>
                    <ul>
                        <li><strong>设备标识</strong>：系统生成的匿名设备 ID（UUID），用于访客身份识别，不关联任何硬件信息。</li>
                        <li><strong>访问日志</strong>：IP 地址、访问时间、请求路径，用于安全审计和服务质量优化。</li>
                        <li><strong>位置偏好</strong>：您在地图上浏览的位置坐标和缩放级别，仅存储在本地浏览器中。</li>
                    </ul>

                    <h3>2.3 我们不收集的信息</h3>
                    <ul>
                        <li>精确的地理位置（GPS）信息。</li>
                        <li>通讯录、相册或其他设备敏感数据。</li>
                        <li>第三方网站的 Cookie 或追踪数据。</li>
                    </ul>
                </section>

                <section class="legal-section">
                    <h2>第三条 信息使用目的</h2>
                    <p>我们收集的信息将用于以下目的：</p>
                    <ol>
                        <li><strong>账号管理</strong>：创建和维护您的用户账号，验证身份，提供密码重置服务。</li>
                        <li><strong>服务提供</strong>：为您加载地图数据、保存图层配置、提供空间分析功能。</li>
                        <li><strong>安全保障</strong>：检测和防范欺诈、滥用等安全风险，维护平台安全。</li>
                        <li><strong>服务优化</strong>：分析使用趋势，改进产品功能和用户体验。</li>
                        <li><strong>合规义务</strong>：遵守适用的法律法规要求。</li>
                    </ol>
                </section>

                <section class="legal-section">
                    <h2>第四条 信息存储与安全</h2>
                    <ol>
                        <li><strong>存储方式</strong>：您的账号信息存储在本平台自建的 SQLite 数据库中，部署于自有服务器。</li>
                        <li><strong>密码安全</strong>：您的密码使用 bcrypt 算法进行单向加密存储，我们无法获取您的原始密码。</li>
                        <li><strong>邮箱安全</strong>：邮箱验证码为一次性使用，有效期 5 分钟，过期自动失效。</li>
                        <li><strong>本地存储</strong>：地图浏览偏好、图层配置等数据存储在您浏览器的 LocalStorage 中，不会上传至服务器。</li>
                        <li><strong>传输安全</strong>：建议通过 HTTPS 协议访问本平台，以确保数据传输安全。</li>
                        <li><strong>数据保留</strong>：您的账号数据将在账号存续期间保留。账号注销后，我们将在合理时间内删除或匿名化处理您的个人信息。</li>
                    </ol>
                </section>

                <section class="legal-section">
                    <h2>第五条 信息共享与披露</h2>
                    <p>我们承诺严格保护您的个人信息，不会主动出售或与第三方共享。仅在以下情况下，我们可能会披露您的信息：</p>
                    <ol>
                        <li><strong>法律要求</strong>：根据法律法规、法律程序或政府主管部门的强制性要求。</li>
                        <li><strong>权利保护</strong>：为保护本平台、用户或公众的合法权益。</li>
                        <li><strong>合并或收购</strong>：在平台发生合并、收购或资产出售的情况下，您的信息可能作为资产被转让，但我们会继续受本隐私政策的约束。</li>
                    </ol>
                </section>

                <section class="legal-section">
                    <h2>第六条 第三方服务</h2>
                    <p>本平台集成了以下第三方地图瓦片服务：</p>
                    <ul>
                        <li><strong>Google Maps</strong>：地图瓦片由 Google 提供，受 Google 隐私政策约束。</li>
                        <li><strong>OpenStreetMap</strong>：开源地图数据，受 ODbL 许可协议约束。</li>
                        <li><strong>高德地图 / 天地图</strong>：国内地图服务，受各自服务条款约束。</li>
                    </ul>
                    <p>
                        当您浏览地图时，您的浏览器会直接向上述第三方服务请求瓦片图片。这些请求可能包含您的 IP 地址和浏览器信息。我们无法控制第三方的数据收集行为，建议您查阅其各自的隐私政策。
                    </p>
                </section>

                <section class="legal-section">
                    <h2>第七条 您的权利</h2>
                    <p>您对您的个人信息享有以下权利：</p>
                    <ol>
                        <li><strong>查阅权</strong>：登录后可查看您的账号信息和活动记录。</li>
                        <li><strong>更正权</strong>：可修改您的邮箱绑定信息。</li>
                        <li><strong>删除权</strong>：可申请注销账号，我们将删除您的个人信息。</li>
                        <li><strong>撤回同意</strong>：您有权撤回对本隐私政策的同意，但这可能导致无法继续使用部分或全部服务。</li>
                        <li><strong>数据导出</strong>：可申请导出您的账号数据副本。</li>
                    </ol>
                    <p>
                        如需行使上述权利，请通过平台内置反馈功能联系我们。
                    </p>
                </section>

                <section class="legal-section">
                    <h2>第八条 Cookie 与本地存储</h2>
                    <ol>
                        <li>本平台不使用传统 Cookie 进行用户追踪。</li>
                        <li>我们使用浏览器的 LocalStorage 存储以下信息：
                            <ul>
                                <li>认证令牌（JWT Token）：用于维持登录状态。</li>
                                <li>地图偏好：缩放级别、中心点、图层配置等。</li>
                                <li>设备标识：匿名 UUID，用于访客身份识别。</li>
                                <li>位置码：用于推广来源追踪，可随时清除。</li>
                            </ul>
                        </li>
                        <li>您可以通过浏览器设置清除 LocalStorage，但清除后需要重新登录并重新配置偏好设置。</li>
                    </ol>
                </section>

                <section class="legal-section">
                    <h2>第九条 未成年人保护</h2>
                    <p>
                        本平台不面向 14 岁以下未成年人提供服务。如果我们发现在未获得可验证的监护人同意的情况下收集了 14 岁以下未成年人的个人信息，我们将尽快删除相关数据。如果您认为我们可能持有未成年人的信息，请联系我们。
                    </p>
                </section>

                <section class="legal-section">
                    <h2>第十条 隐私政策变更</h2>
                    <ol>
                        <li>我们可能会不时更新本隐私政策。更新后的政策将在平台上公布，并注明生效日期。</li>
                        <li>对于重大变更，我们将通过平台通知或其他合理方式告知您。</li>
                        <li>继续使用本平台即表示您同意更新后的隐私政策。</li>
                    </ol>
                </section>

                <section class="legal-section">
                    <h2>第十一条 联系我们</h2>
                    <p>
                        如果您对本隐私政策有任何疑问、意见或建议，请通过以下方式联系我们：
                    </p>
                    <ul>
                        <li>平台反馈：登录后通过系统内置反馈功能提交</li>
                        <li>邮箱：<a href="mailto:1482918576@qq.com">1482918576@qq.com</a> / <a href="mailto:yaonaigao@gmail.com">yaonaigao@gmail.com</a></li>
                        <li>GitHub：<a href="https://github.com/negiao" target="_blank" rel="noopener">github.com/negiao</a></li>
                    </ul>
                </section>
            </div>

            <div class="legal-footer">
                <router-link to="/register">
                    <ArrowLeft class="legal-link-icon" :size="14" aria-hidden="true" /> 返回登录页面
                </router-link>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./PrivacyPolicy.ts"></script>

<style scoped>
.legal-container {
    position: relative;
    font-family: var(--font-base, 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif);
    line-height: 1.8;
    color: var(--text-primary);
    background-color: var(--bg-secondary);
    display: flex;
    justify-content: center;
    padding: clamp(10px, 2.6vw, 20px);
    min-height: 100dvh;
    width: 100%;
    box-sizing: border-box;
    /* 裁掉装饰层溢出的光斑，避免出现无谓的滚动空间 */
    overflow: hidden;
}

/* ─── 页面装饰层：GIS 网格 + 角落光斑 ─── */
.legal-bg {
    position: absolute;
    inset: 0;
    pointer-events: none;
}

.legal-bg__grid {
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.06) 1px, transparent 1px);
    background-size: 42px 42px;
    -webkit-mask-image: radial-gradient(ellipse 90% 90% at 50% 0%, #000 20%, transparent 100%);
    mask-image: radial-gradient(ellipse 90% 90% at 50% 0%, #000 20%, transparent 100%);
}

.legal-bg__blob {
    position: absolute;
    border-radius: 50%;
    filter: blur(80px);
    opacity: 0.32;
}

.legal-bg__blob--1 {
    width: 400px;
    height: 400px;
    top: -160px;
    left: -140px;
    background: rgba(var(--brand-primary-rgb), 0.22);
}

.legal-bg__blob--2 {
    width: 360px;
    height: 360px;
    bottom: -140px;
    right: -120px;
    background: rgba(var(--brand-accent-rgb, 87, 184, 97), 0.16);
}

.legal-card {
    position: relative;
    z-index: var(--z-local-content);
    /* 框体规格对齐 LayerPropertiesDialog 模板（与注册卡同款）：
       中性发丝描边 + ≈1px 白色外缘 + 干净投影 */
    background: var(--bg-primary);
    border: var(--panel-border, 1px solid rgba(0, 0, 0, 0.06));
    border-radius: var(--panel-radius, 12px);
    box-shadow:
        0 0 0 1px #fff,
        var(--panel-shadow, 0 8px 32px rgba(0, 0, 0, 0.15));
    width: 100%;
    max-width: 860px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    max-height: calc(100dvh - 40px);
    margin: 20px 0;
}

.fade-in {
    animation: fadeIn 0.5s ease forwards;
}

@keyframes fadeIn {
    from { opacity: 0; transform: translateY(10px); }
    to { opacity: 1; transform: translateY(0); }
}

/* ─── Header ─── */
.legal-header {
    position: relative;
    z-index: var(--z-local-background);
    /* 品牌渐变 + 左上柔光：与 TopBar / 面板头部同一视觉语言 */
    background:
        radial-gradient(ellipse 55% 280% at 0% -80%,
            rgba(var(--brand-accent-light-rgb), 0.28) 0%, transparent 58%),
        linear-gradient(160deg, var(--brand-primary) 0%, var(--brand-primary-dark) 100%);
    color: var(--text-on-brand);
    padding: 28px 32px;
    text-align: center;
    /* 底部品牌亮线收边，衔接白色正文区 */
    box-shadow: inset 0 -2px 0 rgba(var(--brand-accent-light-rgb), 0.35);
}

/* 头部内嵌两级 GIS 网格（呼应 TopBar），左浓右淡渐隐 */
.legal-header::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.07) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.07) 1px, transparent 1px);
    background-size: 24px 24px;
    -webkit-mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
}

.legal-header h1 {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin: 0 0 8px;
    font-size: 26px;
    font-weight: 700;
}

.legal-title-icon,
.legal-link-icon {
    flex-shrink: 0;
}

.legal-updated {
    margin: 0;
    font-size: 14px;
    opacity: 0.85;
}

/* ─── Body ─── */
.legal-body {
    padding: 28px 32px;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
}

.back-link {
    margin-bottom: 20px;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
}

.back-link-sep {
    color: var(--border-light, #d6e2d8);
}

.back-link a {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border: 1px solid transparent;
    border-radius: 999px;
    color: var(--brand-primary);
    text-decoration: none;
    font-size: 14px;
    transition: color 0.2s, background 0.2s, border-color 0.2s;
}

.back-link a:hover {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.07);
    border-color: rgba(var(--brand-primary-rgb), 0.25);
}

.back-link svg {
    flex-shrink: 0;
}

/* ─── Sections ─── */
.legal-section {
    margin-bottom: 28px;
}

.legal-section h2 {
    font-size: 18px;
    font-weight: 600;
    color: var(--brand-primary-dark);
    margin: 0 0 12px;
    padding-bottom: 8px;
    border-bottom: 2px solid var(--brand-primary-lighter);
}

/* 条目标题前的品牌渐变小方块，分隔线之外的层级点缀 */
.legal-section h2::before {
    content: '';
    display: inline-block;
    width: 9px;
    height: 9px;
    margin-right: 9px;
    border-radius: 3px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    vertical-align: 1px;
}

.legal-section h3 {
    font-size: 16px;
    font-weight: 600;
    color: var(--text-primary);
    margin: 16px 0 8px;
}

.legal-section p {
    margin: 0 0 12px;
    font-size: 15px;
    color: var(--text-secondary);
    text-indent: 2em;
}

.legal-section ol,
.legal-section ul {
    margin: 0 0 12px;
    padding-left: 2em;
    font-size: 15px;
    color: var(--text-secondary);
}

.legal-section li {
    margin-bottom: 8px;
}

.legal-section ul {
    list-style-type: disc;
    margin-top: 8px;
}

.legal-section ul li {
    margin-bottom: 4px;
}

.legal-section strong {
    color: var(--text-primary);
}

.legal-section code {
    background: var(--bg-brand-light);
    color: var(--brand-primary-dark);
    padding: 2px 6px;
    border-radius: 4px;
    font-size: 14px;
    font-family: 'Consolas', 'Monaco', monospace;
}

.legal-section a {
    color: var(--brand-primary);
    text-decoration: none;
}

.legal-section a:hover {
    text-decoration: underline;
}

/* ─── Footer ─── */
.legal-footer {
    padding: 16px 32px;
    text-align: center;
    /* 与用户中心 panel-footer 同款：白底 + 细分隔线 */
    background: var(--bg-primary);
    border-top: 1px solid var(--border-light);
}

.legal-footer a {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--brand-primary);
    text-decoration: none;
    font-size: 14px;
    transition: color 0.2s;
}

.legal-footer a:hover {
    color: var(--brand-primary-dark);
    text-decoration: underline;
}

/* ─── Responsive ─── */
@media (max-width: 768px) {
    .legal-container {
        padding: 8px;
    }

    .legal-card {
        border-radius: 8px;
        margin: 8px 0;
        max-height: calc(100dvh - 16px);
    }

    .legal-header {
        padding: 20px 16px;
    }

    .legal-header h1 {
        font-size: 22px;
    }

    .legal-body {
        padding: 20px 16px;
    }

    .legal-footer {
        padding: 12px 16px;
    }
}
</style>
