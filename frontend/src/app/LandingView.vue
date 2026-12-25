<template>
    <div
        ref="landingEl"
        class="landing-container"
    >
        <LandingNavbar
            :nav-scrolled="navScrolled"
            :brand-badge-style="brandBadgeStyle"
            :nav-anchors="navAnchors"
            :active-anchor="activeAnchor"
            :menu-open="menuOpen"
            :github-page-url="githubPageUrl"
            :formatted-stars="formattedStars"
            :language-options="languageOptions"
            :language="language"
            :t="t"
            @scroll-to-section="scrollToSection"
            @toggle-menu="toggleMenu"
            @switch-language="switchLanguage"
            @warm-register="warmRegisterOnIntent"
            @register-click="onRegisterClick"
        />

        <main class="content">
            <LandingHeroSection
                ref="heroSectionRef"
                :hero-version="heroVersion"
                :hero-stats="heroStats"
                :stat-display="statDisplay"
                :github-page-url="githubPageUrl"
                :formatted-stars="formattedStars"
                :formatted-forks="formattedForks"
                :github-is-live="githubIsLive"
                :t="t"
                @spin-start="heroSpin.start()"
                @spin-stop="heroSpin.stop()"
                @warm-register="warmRegisterOnIntent"
                @register-click="onRegisterClick"
            />

            <LandingFeaturesSection
                ref="featuresSectionRef"
                :features="features"
                :preview-url="previewUrl"
                :georef-preview-url="georefPreviewUrl"
                :t="t"
            />

            <LandingTechSection
                :tech-layers="techLayers"
                :tech-stack="TECH_STACK"
                :t="t"
            />

            <LandingOssSection
                :oss-origin-text="ossOriginText"
                :github-page-url="githubPageUrl"
                :star-history-page-url="starHistoryPageUrl"
                :formatted-stars="formattedStars"
                :formatted-forks="formattedForks"
                :github-is-live="githubIsLive"
                :github-updated-parts="githubUpdatedParts"
                :chart-dead="chartDead"
                :star-chart-src="starChartSrc"
                :t="t"
                @chart-error="onChartError"
            />

            <LandingCtaSection
                ref="ctaSectionRef"
                :hf-logo-url="hfLogoUrl"
                :t="t"
                @spin-start="ctaSpin.start()"
                @spin-stop="ctaSpin.stop()"
                @warm-register="warmRegisterOnIntent"
                @register-click="onRegisterClick"
            />
        </main>

        <LandingFooter
            :github-page-url="githubPageUrl"
            :stats-report-url="statsReportUrl"
            :mote-url="moteUrl"
            :visitor-stats="visitorStats"
            :visitor-updated-at="visitorUpdatedAt"
            :cjk-break="cjkBreak"
            :t="t"
        />

        <!-- 右侧轨道式区块导航 -->
        <nav
            class="section-orbit"
            :aria-label="t('landing.orbitAria')"
        >
            <button
                v-for="item in navAnchors"
                :key="item.id"
                type="button"
                class="orbit-dot"
                :class="{ active: activeAnchor === item.id }"
                :aria-label="t(item.labelKey)"
                :aria-current="activeAnchor === item.id ? 'true' : undefined"
                @click="scrollToSection(item.id)"
            ></button>
        </nav>

        <LandingMobileMenu
            :menu-open="menuOpen"
            :brand-badge-style="brandBadgeStyle"
            :mobile-menu="MOBILE_MENU"
            :expanded-mobile-menu-groups="expandedMobileMenuGroups"
            :github-page-url="githubPageUrl"
            :t="t"
            @close-menu="closeMenu"
            @menu-head-click="handleMobileMenuHead"
            @scroll-to-section="scrollToSection"
        />
    </div>
</template>

<script lang="ts" src="./LandingView.ts"></script>

<style scoped>
:deep(a:focus-visible),
:deep(button:focus-visible) {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.landing-container {
    --landing-navbar-h: 64px;
    height: 100vh;
    height: 100dvh;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
    font-family: var(--font-base, 'PingFang SC', 'Microsoft YaHei', sans-serif);
    color: var(--text-primary);
    background-color: var(--bg-secondary);
    background-image:
        radial-gradient(ellipse 70% 55% at 10% -5%, rgba(var(--brand-primary-rgb), 0.08), transparent 60%),
        radial-gradient(ellipse 55% 45% at 105% 105%, rgba(var(--brand-primary-rgb), 0.06), transparent 60%);
    scroll-behavior: smooth;
}

.landing-container::-webkit-scrollbar {
    width: 14px;
}

.landing-container::-webkit-scrollbar-button {
    display: none;
}

.landing-container::-webkit-scrollbar-track {
    background: transparent;
}

.landing-container::-webkit-scrollbar-thumb {
    border-radius: 999px;
    border: 4px solid transparent;
    background-clip: content-box;
    background-color: rgba(var(--brand-primary-rgb), 0.16);
    transition: background-color 0.25s ease;
}

.landing-container:hover::-webkit-scrollbar-thumb {
    background-color: rgba(var(--brand-primary-rgb), 0.4);
}

.landing-container::-webkit-scrollbar-thumb:hover {
    background-color: rgba(var(--brand-primary-rgb), 0.62);
}

.landing-container::-webkit-scrollbar-thumb:active {
    background-color: var(--brand-primary-dark);
}

.content {
    flex: 1;
    width: 100%;
    padding: 0;
    display: flex;
    flex-direction: column;
}

.content > section,
.content :deep(.feature-card),
.content :deep(.tech-layer) {
    scroll-margin-top: calc(var(--landing-navbar-h) + 12px);
}

/* 跨子组件共享原子类（原在单文件 LandingView.vue 内直接生效） */
:deep(.brand-badge) {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    background-color: var(--brand-primary-dark);
    -webkit-mask-position: center;
    mask-position: center;
    -webkit-mask-repeat: no-repeat;
    mask-repeat: no-repeat;
    -webkit-mask-size: contain;
    mask-size: contain;
    transition: background-color 0.25s ease;
}

:deep(.brand-badge:active) {
    background-color: var(--brand-primary);
}

@media (hover: hover) and (pointer: fine) {
    :deep(.brand-badge:hover) {
        background-color: var(--brand-primary);
    }
}

:deep(.icon-github) {
    width: 15px;
    height: 15px;
    fill: currentColor;
    flex-shrink: 0;
}

:deep(.live-dot) {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--border-light);
    flex-shrink: 0;
}

:deep(.live-dot.on) {
    background: var(--success);
    box-shadow: 0 0 0 4px rgba(var(--success-rgb), 0.18);
    animation: live-pulse 2s ease-in-out infinite;
}

@keyframes live-pulse {
    0%,
    100% {
        box-shadow: 0 0 0 3px rgba(var(--success-rgb), 0.18);
    }
    50% {
        box-shadow: 0 0 0 6px rgba(var(--success-rgb), 0.08);
    }
}

:deep(.section-bg) {
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    background:
        radial-gradient(ellipse 60% 50% at 15% 0%, rgba(var(--brand-primary-rgb), 0.06), transparent 60%),
        radial-gradient(ellipse 55% 45% at 90% 100%, rgba(var(--brand-gold-rgb), 0.05), transparent 62%),
        linear-gradient(rgba(var(--brand-primary-rgb), 0.03) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.03) 1px, transparent 1px);
    background-size: auto, auto, 36px 36px, 36px 36px;
    -webkit-mask-image: radial-gradient(ellipse 80% 80% at 50% 50%, #000 40%, transparent 100%);
    mask-image: radial-gradient(ellipse 80% 80% at 50% 50%, #000 40%, transparent 100%);
}

@media (prefers-reduced-motion: no-preference) {
    :deep(.reveal-pending) {
        opacity: 0;
        transform: translateY(18px);
        transition: opacity 0.7s ease, transform 0.7s cubic-bezier(0.22, 0.61, 0.36, 1);
    }

    :deep(.reveal-pending.reveal-in) {
        opacity: 1;
        transform: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .landing-container {
        scroll-behavior: auto;
    }

    :deep(.live-dot.on) {
        animation: none;
    }

    .landing-container::-webkit-scrollbar-thumb {
        transition: none;
    }

    :deep(.brand-badge) {
        transition: none;
    }
}

/* 右侧轨道式区块导航 */
.section-orbit {
    position: fixed;
    right: 22px;
    top: 50%;
    transform: translateY(-50%);
    z-index: calc(var(--z-float, 100) - 1);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
}

.orbit-dot {
    width: 9px;
    height: 9px;
    padding: 0;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.45);
    border-radius: 999px;
    background: transparent;
    cursor: pointer;
    transition: height 0.3s ease, background 0.3s ease, border-color 0.3s ease;
}

.orbit-dot:hover {
    background: rgba(var(--brand-primary-rgb), 0.4);
}

.orbit-dot.active {
    height: 24px;
    background: var(--brand-gold);
    border-color: var(--brand-gold);
}

@media (max-width: 1024px) {
    .section-orbit {
        display: none;
    }
}

@media (max-width: 768px) {
    .landing-container {
        --landing-navbar-h: 56px;
    }

    :deep(.brand-badge) {
        width: 30px;
        height: 30px;
    }
}

@media (pointer: coarse) {
    .orbit-dot {
        width: 13px;
        height: 13px;
    }

    .orbit-dot.active {
        height: 30px;
    }
}
</style>
