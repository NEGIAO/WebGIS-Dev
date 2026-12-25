<template>
    <transition name="menu-fade">
        <div
            v-if="menuOpen"
            class="mobile-menu"
            role="dialog"
            aria-modal="true"
            :aria-label="t('landing.menuAria')"
        >
            <div class="mobile-menu__bar">
                <span class="mobile-menu__brand">
                    <span
                        class="brand-badge"
                        :style="brandBadgeStyle"
                        aria-hidden="true"
                    ></span>
                    <span class="mobile-menu__wordmark">NEGIAO's WebGIS</span>
                </span>
                <button
                    type="button"
                    class="mobile-menu__close"
                    :aria-label="t('landing.menuCloseAria')"
                    @click="emit('close-menu')"
                >
                    <X
                        :size="18"
                        :stroke-width="2"
                        aria-hidden="true"
                    />
                </button>
            </div>

            <nav class="mobile-menu__nav">
                <ul class="mobile-menu__list">
                    <li
                        v-for="(group, index) in mobileMenu"
                        :key="group.id"
                    >
                        <button
                            type="button"
                            class="mobile-menu__head"
                            :class="{ 'is-expanded': group.children.length > 0 && expandedMobileMenuGroups.has(group.id) }"
                            :aria-expanded="group.children.length > 0 ? expandedMobileMenuGroups.has(group.id) : undefined"
                            :aria-controls="group.children.length > 0 ? `mobile-menu-sub-${group.id}` : undefined"
                            @click="emit('menu-head-click', group)"
                        >
                            <span
                                class="mobile-menu__no"
                                aria-hidden="true"
                            >{{ String(index + 1).padStart(2, '0') }}</span>
                            <span class="mobile-menu__label">{{ group.label }}</span>
                            <ChevronRight
                                class="mobile-menu__arrow"
                                :size="16"
                                aria-hidden="true"
                            />
                        </button>

                        <ul
                            v-if="group.children.length && expandedMobileMenuGroups.has(group.id)"
                            :id="`mobile-menu-sub-${group.id}`"
                            class="mobile-menu__sub"
                        >
                            <li
                                v-for="child in group.children"
                                :key="child.id"
                            >
                                <button
                                    type="button"
                                    class="mobile-menu__sub-link"
                                    @click="emit('close-menu'); emit('scroll-to-section', child.id)"
                                >{{ child.label }}</button>
                            </li>
                        </ul>
                    </li>

                    <li>
                        <a
                            :href="githubPageUrl"
                            target="_blank"
                            rel="noopener"
                            class="mobile-menu__head mobile-menu__head--ext"
                            @click="emit('close-menu')"
                        >
                            <span
                                class="mobile-menu__no"
                                aria-hidden="true"
                            >
                                <BrandIcon
                                    class="icon-github"
                                    name="github"
                                    :size="15"
                                />
                            </span>
                            <span class="mobile-menu__label">GitHub</span>
                            <ExternalLink
                                class="mobile-menu__arrow"
                                :size="15"
                                aria-hidden="true"
                            />
                        </a>
                    </li>
                </ul>
            </nav>

            <router-link
                to="/register"
                class="mobile-menu__cta"
                @click="emit('close-menu')"
            >{{ t('landing.navLogin') }}</router-link>

            <a
                href="https://www.negiao.cn"
                target="_blank"
                rel="noopener"
                class="mobile-menu__contact"
            ><IdCard :size="15" /> {{ t('landing.homepage') }}</a>
        </div>
    </transition>
</template>

<script setup lang="ts">
import { ChevronRight, ExternalLink, IdCard, X } from '@lucide/vue';
import BrandIcon from '@common/ui/BrandIcon.vue';

defineProps<{
    menuOpen: boolean;
    brandBadgeStyle: Record<string, string>;
    mobileMenu: Array<{ id: string; label: string; children: Array<{ id: string; label: string }> }>;
    expandedMobileMenuGroups: Set<string>;
    githubPageUrl: string;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'close-menu'): void;
    (e: 'menu-head-click', group: { id: string; label: string; children: Array<{ id: string; label: string }> }): void;
    (e: 'scroll-to-section', id: string): void;
}>();
</script>

<style scoped>
.mobile-menu {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-float, 100) + 10);
    display: flex;
    flex-direction: column;
    padding: 0 1.5rem 2rem;
    padding-top: env(safe-area-inset-top, 0px);
    padding-bottom: calc(2rem + env(safe-area-inset-bottom, 0px));
    overflow: hidden;
    color: var(--text-primary);
    background-color: rgba(249, 249, 249, 0.8);
    backdrop-filter: blur(20px) saturate(150%);
    -webkit-backdrop-filter: blur(20px) saturate(150%);
    background-image:
        radial-gradient(
            ellipse 90% 52% at 50% -8%,
            rgba(var(--brand-primary-rgb), 0.13),
            transparent 62%
        ),
        radial-gradient(
            ellipse 70% 45% at 102% 106%,
            rgba(var(--brand-gold-rgb), 0.1),
            transparent 60%
        ),
        linear-gradient(rgba(var(--brand-primary-rgb), 0.035) 1px, transparent 1px),
        linear-gradient(90deg, rgba(var(--brand-primary-rgb), 0.035) 1px, transparent 1px);
    background-size: auto, auto, 32px 32px, 32px 32px;
    background-position: 0 0, 0 0, 0 0, 0 0;
    background-repeat: no-repeat, no-repeat, repeat, repeat;
}

@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .mobile-menu {
        background-color: rgba(249, 249, 249, 0.97);
    }
}

.mobile-menu__bar {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: var(--landing-navbar-h, 64px);
}

.mobile-menu__brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.mobile-menu__wordmark {
    font-size: 1.02rem;
    font-weight: 700;
    letter-spacing: 0.3px;
    color: var(--brand-primary-dark);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.mobile-menu__close {
    flex: none;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: rgba(20, 45, 25, 0.05);
    color: var(--text-secondary);
    font-size: 0;
    line-height: 0;
    cursor: pointer;
    transition: color 0.2s ease, background-color 0.2s ease, transform 0.2s ease;
}

.mobile-menu__close svg {
    display: block;
    width: 18px;
    height: 18px;
    flex: none;
}

.mobile-menu__close:active {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__close:hover {
        color: var(--brand-primary-dark);
        background: rgba(var(--brand-primary-rgb), 0.09);
        transform: rotate(90deg);
    }
}

.mobile-menu__nav {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: safe center;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    width: 100%;
    max-width: 24rem;
    margin: 0 auto;
    padding: 0.75rem 0;
}

.mobile-menu__list {
    margin: 0;
    padding: 0;
    list-style: none;
    width: 100%;
}

.mobile-menu__list > li + li {
    margin-top: 0.35rem;
}

.mobile-menu__head {
    appearance: none;
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 0.72rem 0.5rem;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    border-radius: 10px;
    font-family: var(--font-serif);
    font-size: 1.08rem;
    font-weight: 700;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    transition: color 0.2s ease, background-color 0.2s ease;
}

.mobile-menu__label {
    min-width: 0;
}

.mobile-menu__arrow {
    width: 16px;
    height: 16px;
    flex: none;
    margin-left: auto;
    color: var(--text-muted);
    transition: transform 0.2s ease, color 0.2s ease;
}

.mobile-menu__head:focus-visible {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.06);
}

.mobile-menu__head:active {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.mobile-menu__head.is-expanded .mobile-menu__arrow {
    color: var(--brand-primary-dark);
    transform: rotate(90deg);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__head:hover {
        color: var(--brand-primary-dark);
        background: rgba(var(--brand-primary-rgb), 0.05);
    }
}

.mobile-menu__head:focus-visible .mobile-menu__arrow {
    color: var(--brand-primary-dark);
    transform: translateX(3px);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__head:hover .mobile-menu__arrow {
        color: var(--brand-primary-dark);
        transform: translateX(3px);
    }
}

.mobile-menu__sub {
    margin: 0;
    padding: 0.2rem 0 0.55rem 38px;
    list-style: none;
}

.mobile-menu__sub-link {
    appearance: none;
    display: block;
    width: 100%;
    padding: 0.24rem 0;
    border: 0;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.86rem;
    line-height: 1.4;
    text-align: left;
    cursor: pointer;
    transition: color 0.2s ease, transform 0.2s ease;
}

.mobile-menu__sub-link:focus-visible {
    color: var(--brand-primary-dark);
    transform: translateX(3px);
}

.mobile-menu__sub-link:active {
    color: var(--brand-primary-dark);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__sub-link:hover {
        color: var(--brand-primary-dark);
        transform: translateX(3px);
    }
}

.mobile-menu__no {
    flex: none;
    width: 26px;
    text-align: center;
    font-family: var(--font-num);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    color: var(--brand-gold-dark);
}

.mobile-menu__head--ext .mobile-menu__no {
    font-size: 0.95rem;
}

.mobile-menu__cta {
    display: flex;
    align-items: center;
    justify-content: center;
    align-self: center;
    flex: none;
    width: 100%;
    max-width: 24rem;
    margin-top: 0.75rem;
    padding: 0.78rem 1.5rem;
    border-radius: 999px;
    background: var(--brand-primary);
    color: #fff;
    font-size: 1rem;
    font-weight: 700;
    text-decoration: none;
    box-shadow: 0 8px 20px -14px rgba(var(--brand-primary-rgb), 0.7);
    transition: background-color 0.2s ease, transform 0.2s ease;
}

.mobile-menu__cta:active {
    background: var(--brand-primary-dark);
    transform: translateY(1px);
    box-shadow: 0 4px 12px -10px rgba(var(--brand-primary-rgb), 0.7);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__cta:hover {
        background: var(--brand-primary-dark);
        transform: translateY(-2px);
        box-shadow: 0 12px 26px -16px rgba(var(--brand-primary-rgb), 0.75);
    }
}

.mobile-menu__contact svg {
    width: 15px;
    height: 15px;
    flex: none;
}

.mobile-menu__contact {
    align-self: center;
    flex: none;
    margin-top: 0.85rem;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
    font-size: 0.85rem;
    text-decoration: none;
    transition: color 0.2s ease;
}

.mobile-menu__contact:active {
    color: var(--brand-primary-dark);
}

@media (hover: hover) and (pointer: fine) {
    .mobile-menu__contact:hover {
        color: var(--brand-primary-dark);
    }
}

.menu-fade-enter-active,
.menu-fade-leave-active {
    transition: opacity 0.3s ease, transform 0.35s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.menu-fade-enter-from,
.menu-fade-leave-to {
    opacity: 0;
    transform: translateY(-100%);
}

@media (pointer: coarse) {
    .mobile-menu__sub-link {
        padding: 0.75rem 0;
    }

    .mobile-menu__close {
        width: 44px;
        height: 44px;
    }

    .mobile-menu__close svg {
        width: 20px;
        height: 20px;
    }
}
</style>
