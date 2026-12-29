<template>
    <header
        class="navbar"
        :class="{ 'is-scrolled': navScrolled }"
    >
        <div class="navbar-inner">
            <div class="brand">
                <div
                    class="brand-badge"
                    :style="brandBadgeStyle"
                    aria-hidden="true"
                ></div>
                <div class="brand-text">
                    <h1 class="brand-title">NEGIAO's WebGIS</h1>
                    <p class="brand-subtitle">{{ t('auth.appPurpose') }}</p>
                </div>
            </div>
            <nav
                class="nav-links"
                :aria-label="t('landing.navAria')"
            >
                <button
                    v-for="item in navAnchors"
                    :key="item.id"
                    type="button"
                    class="nav-link"
                    :class="{ active: activeAnchor === item.id }"
                    :aria-current="activeAnchor === item.id ? 'true' : undefined"
                    @click="emit('scroll-to-section', item.id)"
                >
                    {{ t(item.labelKey) }}
                </button>
            </nav>
            <div class="nav-actions">
                <button
                    type="button"
                    class="nav-burger"
                    :class="{ active: menuOpen }"
                    :aria-expanded="menuOpen ? 'true' : 'false'"
                    :aria-label="menuOpen ? t('landing.menuCloseAria') : t('landing.menuOpenAria')"
                    @click="emit('toggle-menu')"
                >
                    <span></span>
                    <span></span>
                    <span></span>
                </button>
                <a
                    :href="githubPageUrl"
                    target="_blank"
                    rel="noopener"
                    class="nav-github"
                    :aria-label="t('landing.navGithubAria', { count: formattedStars })"
                >
                    <BrandIcon
                        class="icon-github"
                        name="github"
                        :size="15"
                    />
                    <span class="nav-github-count">{{ formattedStars }}</span>
                </a>
                <div
                    class="lang-toggle"
                    role="group"
                    :aria-label="t('landing.langToggleAria')"
                >
                    <button
                        v-for="option in languageOptions"
                        :key="option.value"
                        type="button"
                        class="lang-btn"
                        :class="{ active: language === option.value }"
                        :aria-pressed="language === option.value"
                        @click="emit('switch-language', option.value)"
                    >
                        {{ option.label }}
                    </button>
                </div>
                <a
                    href="#/register"
                    class="btn-primary"
                    :aria-label="t('landing.navLogin')"
                    @pointerenter="emit('warm-register')"
                    @focusin="emit('warm-register')"
                    @touchstart.passive="emit('warm-register')"
                    @click="emit('register-click', $event)"
                >
                    <LogIn :size="16" />
                    <span class="btn-primary-label">{{ t('landing.navLogin') }}</span>
                </a>
            </div>
        </div>
    </header>
</template>

<script setup lang="ts">
import { LogIn } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';

defineProps<{
    navScrolled: boolean;
    brandBadgeStyle: Record<string, string>;
    navAnchors: ReadonlyArray<{ id: string; labelKey: string }>;
    activeAnchor: string;
    menuOpen: boolean;
    githubPageUrl: string;
    formattedStars: string;
    languageOptions: ReadonlyArray<{ value: string; label: string }>;
    language: string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'scroll-to-section', id: string): void;
    (e: 'toggle-menu'): void;
    (e: 'switch-language', lang: string): void;
    (e: 'warm-register'): void;
    (e: 'register-click', event: MouseEvent): void;
}>();
</script>

<style scoped>
.navbar {
    position: sticky;
    top: 0;
    z-index: var(--z-float, 100);
    background: transparent;
    border-bottom: 1px solid transparent;
    transition:
        background-color 0.28s ease,
        border-color 0.28s ease,
        box-shadow 0.28s ease;
    user-select: none;
    -webkit-user-select: none;
}

.navbar.is-scrolled {
    background: rgba(252, 253, 252, 0.86);
    border-bottom-color: rgba(20, 45, 25, 0.07);
    box-shadow: 0 10px 30px -22px rgba(20, 45, 25, 0.45);
    -webkit-backdrop-filter: blur(8px);
    backdrop-filter: blur(8px);
}

@media (hover: none), (pointer: coarse) {
    .navbar.is-scrolled {
        background: rgba(252, 253, 252, 0.94);
        -webkit-backdrop-filter: none;
        backdrop-filter: none;
    }
}

.navbar-inner {
    max-width: 1200px;
    margin: 0 auto;
    height: var(--landing-navbar-h);
    padding: 0 clamp(1rem, 3vw, 2rem);
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    column-gap: 1.5rem;
}

.brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.brand-text {
    min-width: 0;
}

.brand-title {
    font-family: 'Cinzel', 'Times New Roman', serif;
    margin: 0;
    font-size: 1.2625rem;
    font-weight: 650;
    color: var(--text-primary);
    letter-spacing: -0.01em;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.brand-subtitle {
    margin: 1px 0 0;
    font-size: 0.6875rem;
    display: none;
    color: var(--text-secondary);
    letter-spacing: 0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

@media (min-width: 1200px) {
    .brand-subtitle {
        display: block;
    }
}

.nav-links {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    justify-self: center;
}

.nav-link {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.875rem;
    font-weight: 500;
    line-height: 1.4;
    padding: 0.5rem 0.75rem;
    border-radius: 6px;
    cursor: pointer;
    white-space: nowrap;
    position: relative;
    transition: color 0.16s ease, background-color 0.16s ease;
}

@media (hover: hover) and (pointer: fine) {
    .nav-link:hover {
        background: rgba(20, 45, 25, 0.045);
        color: var(--text-primary);
    }
}

.nav-link:active {
    background: rgba(20, 45, 25, 0.07);
}

.nav-link.active {
    color: var(--brand-primary-dark);
}

.nav-link::after {
    content: '';
    position: absolute;
    left: 0.75rem;
    right: 0.75rem;
    bottom: 1px;
    height: 2px;
    border-radius: 2px;
    background: var(--brand-gold);
    transform: scaleX(0);
    transform-origin: center;
    transition: transform 0.24s cubic-bezier(0.22, 0.7, 0.3, 1);
    pointer-events: none;
}

.nav-link.active::after {
    transform: scaleX(1);
}

.nav-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    justify-self: end;
    min-width: 0;
}

.nav-burger {
    display: inline-flex;
    flex-direction: column;
    justify-content: center;
    align-items: stretch;
    gap: 4px;
    width: 36px;
    height: 36px;
    padding: 0 9px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.16s ease;
}

@media (min-width: 901px) {
    .nav-burger {
        display: none;
    }
}

.nav-burger:active {
    background: rgba(20, 45, 25, 0.08);
}

@media (hover: hover) and (pointer: fine) {
    .nav-burger:hover {
        background: rgba(20, 45, 25, 0.05);
    }
}

.nav-burger span {
    display: block;
    width: 100%;
    height: 2px;
    flex: none;
    border-radius: 1px;
    background: var(--text-primary);
    transition: transform 0.25s ease, opacity 0.2s ease;
}

.nav-burger.active span:nth-child(1) {
    transform: translateY(6px) rotate(45deg);
}

.nav-burger.active span:nth-child(2) {
    opacity: 0;
}

.nav-burger.active span:nth-child(3) {
    transform: translateY(-6px) rotate(-45deg);
}

.nav-github {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 8px;
    border-radius: 6px;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    text-decoration: none;
    font-size: 0.8125rem;
    font-weight: 600;
    line-height: 1;
    flex-shrink: 0;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.nav-github:active {
    background: rgba(20, 45, 25, 0.08);
    color: var(--text-primary);
}

@media (hover: hover) and (pointer: fine) {
    .nav-github:hover {
        background: rgba(20, 45, 25, 0.05);
        color: var(--text-primary);
    }
}

.navbar svg {
    flex: none;
}

.nav-github-count {
    font-variant-numeric: tabular-nums;
}

.lang-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0;
    padding: 0;
    border-radius: 0;
    background: transparent;
    border: 0;
    flex-shrink: 0;
}

.lang-btn {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1;
    padding: 9px 7px;
    border-radius: 6px;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.lang-btn:active {
    background: rgba(20, 45, 25, 0.08);
    color: var(--text-primary);
}

@media (hover: hover) and (pointer: fine) {
    .lang-btn:hover {
        background: rgba(20, 45, 25, 0.05);
        color: var(--text-primary);
    }
}

.lang-btn.active {
    background: transparent;
    color: var(--brand-primary-dark);
    box-shadow: none;
}

.lang-btn:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.5);
    outline-offset: 1px;
}

.btn-primary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    background: var(--brand-primary);
    color: #fff;
    height: 36px;
    padding: 0 1.125rem;
    border-radius: 999px;
    text-decoration: none;
    font-weight: 600;
    font-size: 0.8125rem;
    letter-spacing: 0.01em;
    margin-left: 6px;
    transition: background-color 0.18s ease, transform 0.18s ease;
    white-space: nowrap;
    flex-shrink: 0;
}

.btn-primary-label {
    display: inline-block;
}

.btn-primary:active {
    background: var(--brand-primary-dark);
    transform: translateY(1px);
}

@media (hover: hover) and (pointer: fine) {
    .btn-primary:hover {
        background: var(--brand-primary-dark);
    }
}

.btn-primary svg {
    width: 16px;
    height: 16px;
    flex: none;
}

.btn-primary:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

@media (max-width: 900px) {
    .nav-links {
        display: none;
    }

    .navbar-inner {
        grid-template-columns: minmax(0, 1fr) auto;
    }

    .nav-actions {
        min-width: 0;
    }

    .btn-primary {
        order: 1;
    }

    .nav-burger {
        order: 2;
    }
}

@media (max-width: 768px) {
    .navbar-inner {
        padding: 0 1rem;
        column-gap: 0.75rem;
    }

    .nav-actions {
        gap: 2px;
    }

    .nav-github {
        display: none;
    }

    .brand-title {
        font-size: 1rem;
    }

    .lang-btn {
        padding: 9px 6px;
        font-size: 0.6875rem;
    }

    .btn-primary {
        height: 34px;
        padding: 0 0.9rem;
        gap: 6px;
        font-size: 0.8125rem;
    }
}

@media (max-width: 480px) {
    .btn-primary {
        width: 34px;
        padding: 0;
        gap: 0;
        justify-content: center;
    }

    .btn-primary-label {
        display: none;
    }
}

@media (max-width: 380px) {
    .brand-title {
        font-size: 1.1375rem;
        letter-spacing: -0.015em;
    }

    .navbar-inner {
        column-gap: 8px;
        padding: 0 0.75rem;
    }
}

@media (pointer: coarse) {
    .nav-burger {
        width: 40px;
        height: 40px;
        padding: 0 10px;
    }

    .nav-github {
        height: 40px;
        padding: 0 10px;
    }

    .btn-primary {
        height: 40px;
        padding: 0 1rem;
    }

    .lang-toggle {
        height: 40px;
        padding: 0;
    }

    .lang-btn {
        align-self: stretch;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 34px;
        padding: 0 8px;
        font-size: 0.75rem;
    }

    .nav-link {
        padding: 0.9rem 1rem;
    }
}

@media (pointer: coarse) and (max-width: 480px) {
    .btn-primary {
        width: 40px;
        height: 40px;
        padding: 0;
    }

    .lang-btn {
        align-self: stretch;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 30px;
        padding: 0 7px;
        font-size: 0.6875rem;
    }
}
</style>
