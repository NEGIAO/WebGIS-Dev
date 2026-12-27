<!--
功能名称：全站常驻琴音悬浮播放器
日    期：2026/12/27
-->
<template>
    <Teleport to="body">
        <canvas
            v-if="isTrailActive"
            ref="trailCanvasEl"
            class="music-dock-trail"
            aria-hidden="true"
        ></canvas>
    </Teleport>

    <Teleport :to="teleportTarget">
        <aside
            ref="dockRootEl"
            class="music-dock"
            :class="dockClasses"
            role="region"
            :aria-label="t('landing.musicDockAria')"
        >
            <div
                class="music-dock__body"
                :aria-hidden="isBodyHidden"
            >
                <div class="music-dock__body-inner">
                    <div class="music-dock__info">
                        <div class="music-dock__title-row">
                            <span
                                class="music-dock__eq"
                                :class="{ 'is-active': isPlaying }"
                                aria-hidden="true"
                            >
                                <i></i>
                                <i></i>
                                <i></i>
                                <i></i>
                            </span>
                            <Transition
                                name="dock-track"
                                mode="out-in"
                            >
                                <span
                                    :key="trackId"
                                    class="music-dock__title"
                                    :title="trackTitle"
                                >{{ trackTitle }}</span>
                            </Transition>
                        </div>
                        <div class="music-dock__meta">
                            <span class="music-dock__time">{{ formattedCurrentTime }} / {{ formattedTotalTime }}</span>
                            <span
                                v-if="currentSectionLabel"
                                class="music-dock__section"
                            >{{ currentSectionLabel }}</span>
                            <button
                                type="button"
                                class="music-dock__timbre"
                                :class="{ 'is-open': isTimbreOpen }"
                                :aria-label="t('landing.timbreSwitchAria')"
                                :title="t('landing.timbreSwitchAria')"
                                :aria-expanded="isTimbreOpen"
                                :tabindex="controlTabIndex"
                                @click="toggleTimbreMenu"
                            >
                                <SlidersHorizontal
                                    :size="10"
                                    aria-hidden="true"
                                />
                                <span>{{ activeTimbreLabel }}</span>
                            </button>
                        </div>
                    </div>

                    <div class="music-dock__controls">
                        <button
                            type="button"
                            class="music-dock__btn"
                            :aria-label="t('landing.musicDockPrev')"
                            :title="t('landing.musicDockPrev')"
                            :tabindex="controlTabIndex"
                            @click="handlePrevTrack"
                        >
                            <SkipBack
                                :size="14"
                                aria-hidden="true"
                            />
                        </button>
                        <button
                            type="button"
                            class="music-dock__btn music-dock__btn--play"
                            :aria-label="playButtonLabel"
                            :title="playButtonLabel"
                            :aria-pressed="isPlaying"
                            :aria-busy="isLoading || undefined"
                            :tabindex="controlTabIndex"
                            @click="handleTogglePlay"
                        >
                            <Pause
                                v-if="isPlaying"
                                :size="15"
                                aria-hidden="true"
                            />
                            <Play
                                v-else
                                :size="15"
                                aria-hidden="true"
                            />
                        </button>
                        <button
                            type="button"
                            class="music-dock__btn"
                            :aria-label="t('landing.musicDockNext')"
                            :title="t('landing.musicDockNext')"
                            :tabindex="controlTabIndex"
                            @click="handleNextTrack"
                        >
                            <SkipForward
                                :size="14"
                                aria-hidden="true"
                            />
                        </button>
                        <button
                            type="button"
                            class="music-dock__btn music-dock__btn--collapse"
                            :aria-label="t('landing.musicDockCollapse')"
                            :title="t('landing.musicDockCollapse')"
                            :tabindex="controlTabIndex"
                            @click="toggleCollapse"
                        >
                            <ChevronRight
                                :size="14"
                                aria-hidden="true"
                            />
                        </button>
                        <button
                            type="button"
                            class="music-dock__btn music-dock__btn--close"
                            :aria-label="t('landing.musicDockClose')"
                            :title="t('landing.musicDockClose')"
                            :tabindex="controlTabIndex"
                            @click="handleClose"
                        >
                            <X
                                :size="13"
                                aria-hidden="true"
                            />
                        </button>
                    </div>
                </div>
            </div>

            <Transition name="dock-popover">
                <div
                    v-if="isTimbreOpen && !isCollapsed"
                    class="music-dock__timbre-menu"
                    role="menu"
                    :aria-label="t('landing.timbreSwitchAria')"
                >
                    <button
                        v-for="opt in HERO_TIMBRE_OPTIONS"
                        :key="opt.id"
                        type="button"
                        role="menuitemradio"
                        class="music-dock__timbre-opt"
                        :class="{ 'is-active': timbreMode === opt.id }"
                        :aria-checked="timbreMode === opt.id"
                        @click="onSelectTimbre(opt.id)"
                    >
                        <span>{{ t(opt.labelKey) }}</span>
                    </button>
                </div>
            </Transition>

            <button
                ref="discBtnEl"
                type="button"
                class="music-dock__disc"
                :style="discStyle"
                :aria-expanded="!isCollapsed"
                :aria-label="discButtonLabel"
                :title="discButtonLabel"
                @click="toggleCollapse"
            >
                <span
                    class="music-dock__arrival-ring"
                    aria-hidden="true"
                ></span>
                <span
                    class="music-dock__vinyl"
                    aria-hidden="true"
                >
                    <Disc3
                        class="music-dock__vinyl-icon"
                        :size="16"
                    />
                    <span class="music-dock__spindle"></span>
                </span>
                <span
                    v-if="isCollapsed"
                    class="music-dock__orb-dot"
                    :class="{ 'is-active': isPlaying }"
                    aria-hidden="true"
                ></span>
            </button>
        </aside>
    </Teleport>
</template>

<script lang="ts" src="./GlobalMusicDock.ts"></script>

<style scoped>
.music-dock-trail {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100dvh;
    pointer-events: none;
    z-index: calc(var(--z-modal, 2000) + 10);
}

.music-dock {
    position: fixed;
    right: max(20px, env(safe-area-inset-right, 0px));
    bottom: max(20px, env(safe-area-inset-bottom, 0px));
    z-index: calc(var(--z-float, 100) + 2);
    display: inline-flex;
    align-items: center;
    padding: 5px;
    border: 0;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.88);
    backdrop-filter: saturate(1.6) blur(16px);
    -webkit-backdrop-filter: saturate(1.6) blur(16px);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.14),
        0 1px 2px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 18px 36px -18px rgba(var(--shadow-rgb, 20, 45, 25), 0.42);
    color: var(--text-primary);
    font-family: var(--font-base);
    transition:
        box-shadow 0.28s ease,
        background-color 0.25s ease,
        opacity 0.24s ease;
}

.music-dock.is-playing {
    box-shadow:
        0 0 0 1px rgba(var(--brand-gold-rgb), 0.32),
        0 2px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.07),
        0 20px 40px -18px rgba(var(--brand-primary-rgb), 0.34);
}

.music-dock.is-launching {
    opacity: 0;
    pointer-events: none;
}

.music-dock.is-collapsed {
    padding: 4px;
    background: rgba(255, 255, 255, 0.92);
}

/* 地图桌面端 TopBar 内嵌玻璃态（随主题自动切换绿/蓝基底） */
.music-dock--topbar {
    position: relative;
    right: auto;
    bottom: auto;
    z-index: var(--z-local-content);
    height: 42px;
    padding: 3px 4px 3px 10px;
    max-width: 100%;
    background: linear-gradient(
        180deg,
        rgba(255, 255, 255, 0.2) 0%,
        rgba(255, 255, 255, 0.09) 100%
    );
    backdrop-filter: saturate(1.3) blur(10px);
    -webkit-backdrop-filter: saturate(1.3) blur(10px);
    box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.28),
        0 0 0 1px rgba(255, 255, 255, 0.24),
        0 2px 8px rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
    color: var(--text-on-brand);
}

.music-dock--topbar.is-playing {
    box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.32),
        0 0 0 1px rgba(var(--brand-gold-rgb), 0.65),
        0 4px 12px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
}

.music-dock--topbar.is-collapsed {
    padding: 3px;
    background: rgba(255, 255, 255, 0.16);
}

/* 地图窄屏桌面（<=1119px 非触屏）：抬高至 OL（8..54px）与 Cesium（35..81px）横向坐标条上方 */
.music-dock--map-float {
    right: max(12px, env(safe-area-inset-right, 0px));
    bottom: max(92px, calc(env(safe-area-inset-bottom, 0px) + 92px));
    z-index: calc(var(--z-panel, 1000) - 50);
}

.music-dock__body {
    display: grid;
    grid-template-columns: 1fr;
    opacity: 1;
    transition:
        grid-template-columns 0.62s cubic-bezier(0.22, 1, 0.36, 1),
        opacity 0.38s ease 0.14s;
}

.music-dock.is-collapsed .music-dock__body,
.music-dock.is-launching .music-dock__body {
    grid-template-columns: 0fr;
    opacity: 0;
    pointer-events: none;
    transition:
        grid-template-columns 0.34s cubic-bezier(0.4, 0, 0.2, 1),
        opacity 0.2s ease;
}

.music-dock__body-inner {
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding-left: 11px;
    padding-right: 8px;
}

.music-dock--topbar .music-dock__body-inner {
    gap: 8px;
    padding-left: 4px;
    padding-right: 6px;
}

.music-dock.is-collapsed .music-dock__body-inner,
.music-dock.is-launching .music-dock__body-inner {
    padding-left: 0;
    padding-right: 0;
}

.music-dock__info {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    min-width: 158px;
    max-width: 224px;
}

.music-dock--topbar .music-dock__info {
    min-width: 118px;
    max-width: 178px;
    gap: 1px;
}

.music-dock__title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.music-dock__eq {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    width: 13px;
    height: 11px;
    flex-shrink: 0;
}

.music-dock__eq i {
    display: block;
    width: 2px;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(180deg, var(--brand-gold), var(--brand-primary));
    transform-origin: bottom center;
    transform: scaleY(0.28);
    transition: transform 0.2s ease;
}

.music-dock--topbar .music-dock__eq i {
    background: linear-gradient(180deg, var(--brand-gold-light), var(--text-on-brand));
}

.music-dock__eq i:nth-child(2) {
    transform: scaleY(0.5);
}

.music-dock__eq i:nth-child(3) {
    transform: scaleY(0.36);
}

.music-dock__eq i:nth-child(4) {
    transform: scaleY(0.42);
}

.music-dock__eq.is-active i:nth-child(1) {
    animation: dock-eq-bar 0.85s ease-in-out infinite alternate;
}

.music-dock__eq.is-active i:nth-child(2) {
    animation: dock-eq-bar 0.68s ease-in-out -0.22s infinite alternate;
}

.music-dock__eq.is-active i:nth-child(3) {
    animation: dock-eq-bar 0.92s ease-in-out -0.46s infinite alternate;
}

.music-dock__eq.is-active i:nth-child(4) {
    animation: dock-eq-bar 0.74s ease-in-out -0.14s infinite alternate;
}

@keyframes dock-eq-bar {
    0% {
        transform: scaleY(0.26);
    }
    100% {
        transform: scaleY(1);
    }
}

.music-dock__title {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.78rem;
    font-weight: 700;
    line-height: 1.25;
    color: var(--text-primary);
}

.music-dock--topbar .music-dock__title {
    font-size: 0.76rem;
    color: var(--text-on-brand);
}

.music-dock__meta {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
}

.music-dock__time {
    font-family: var(--font-num);
    font-size: 0.66rem;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.01em;
    color: var(--text-secondary);
    white-space: nowrap;
    flex-shrink: 0;
}

.music-dock--topbar .music-dock__time {
    font-size: 0.62rem;
    color: rgba(255, 255, 255, 0.84);
}

.music-dock__section {
    padding: 0.06rem 0.34rem;
    border-radius: 999px;
    background: rgba(var(--brand-gold-rgb), 0.14);
    color: var(--brand-primary-dark);
    font-size: 0.6rem;
    font-weight: 600;
    line-height: 1.3;
    white-space: nowrap;
    flex-shrink: 0;
}

.music-dock--topbar .music-dock__section {
    display: none;
}

.music-dock__timbre {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 19px;
    padding: 0 0.4rem;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.2);
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.07);
    color: var(--brand-primary-dark);
    font-family: var(--font-base);
    font-size: 0.6rem;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    flex-shrink: 0;
    cursor: pointer;
    touch-action: manipulation;
    transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}

.music-dock__timbre:hover,
.music-dock__timbre.is-open {
    background: rgba(var(--brand-gold-rgb), 0.2);
    border-color: rgba(var(--brand-gold-rgb), 0.55);
}

.music-dock--topbar .music-dock__timbre {
    height: 17px;
    border-color: rgba(255, 255, 255, 0.28);
    background: rgba(255, 255, 255, 0.16);
    color: var(--text-on-brand);
}

.music-dock--topbar .music-dock__timbre:hover,
.music-dock--topbar .music-dock__timbre.is-open {
    background: rgba(var(--brand-gold-rgb), 0.45);
    border-color: var(--brand-gold-light);
}

.music-dock__timbre-menu {
    position: absolute;
    right: 6px;
    bottom: calc(100% + 10px);
    z-index: var(--z-local-raised);
    display: grid;
    grid-template-columns: repeat(2, minmax(84px, auto));
    gap: 4px;
    padding: 6px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.94);
    backdrop-filter: saturate(1.6) blur(16px);
    -webkit-backdrop-filter: saturate(1.6) blur(16px);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.14),
        0 14px 32px -12px rgba(var(--shadow-rgb, 20, 45, 25), 0.38);
}

.music-dock--topbar .music-dock__timbre-menu {
    top: calc(100% + 10px);
    bottom: auto;
    z-index: var(--z-modal-high);
}

.music-dock__timbre-opt {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 6px 10px;
    border: 1px solid transparent;
    border-radius: 999px;
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-base);
    font-size: 0.72rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
    transition: background-color 0.18s ease, color 0.18s ease, border-color 0.18s ease;
}

.music-dock__timbre-opt:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.music-dock__timbre-opt.is-active {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
}

.dock-popover-enter-active,
.dock-popover-leave-active {
    transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.dock-popover-enter-from,
.dock-popover-leave-to {
    opacity: 0;
    transform: translateY(6px);
}

.music-dock--topbar .dock-popover-enter-from,
.music-dock--topbar .dock-popover-leave-to {
    transform: translateY(-6px);
}

.music-dock__controls {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
}

.music-dock__btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    touch-action: manipulation;
    transition:
        background-color 0.2s ease,
        color 0.2s ease,
        transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1),
        box-shadow 0.2s ease,
        opacity 0.2s ease;
}

.music-dock__btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.music-dock--topbar .music-dock__btn {
    width: 26px;
    height: 26px;
    color: rgba(255, 255, 255, 0.9);
}

.music-dock--topbar .music-dock__btn:hover {
    background: rgba(255, 255, 255, 0.22);
    color: var(--text-on-brand);
}

.music-dock__btn:active {
    transform: scale(0.92);
}

.music-dock__btn:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 2px;
}

.music-dock--topbar .music-dock__btn:focus-visible,
.music-dock--topbar .music-dock__disc:focus-visible {
    outline-color: rgba(255, 255, 255, 0.9);
}

.music-dock__btn--play {
    width: 32px;
    height: 32px;
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    box-shadow: 0 4px 12px -4px rgba(var(--brand-primary-rgb), 0.65);
}

.music-dock__btn--play:hover {
    background: linear-gradient(135deg, var(--brand-accent-light), var(--brand-primary-dark));
    color: var(--text-on-brand);
    transform: scale(1.06);
}

.music-dock--topbar .music-dock__btn--play {
    width: 28px;
    height: 28px;
    background: rgba(255, 255, 255, 0.94);
    color: var(--brand-primary-dark);
    box-shadow: 0 2px 8px rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
}

.music-dock--topbar .music-dock__btn--play:hover {
    background: var(--text-on-brand);
    color: var(--brand-primary-dark);
}

.music-dock__btn--play[aria-busy='true'] {
    opacity: 0.72;
    cursor: wait;
}

.music-dock__btn--collapse,
.music-dock__btn--close {
    width: 24px;
    height: 24px;
    color: var(--text-secondary);
}

.music-dock__btn--close:hover {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger-dark);
}

.music-dock--topbar .music-dock__btn--close:hover {
    background: rgba(var(--danger-rgb), 0.35);
    color: var(--text-on-brand);
}

.music-dock__disc {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 3px;
    border: 0;
    border-radius: 50%;
    flex-shrink: 0;
    cursor: pointer;
    touch-action: manipulation;
    background: conic-gradient(
        var(--brand-gold) var(--dock-progress-deg, 0deg),
        rgba(var(--brand-primary-rgb), 0.16) 0deg
    );
    box-shadow: 0 2px 10px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.45);
    transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.24s ease;
}

.music-dock--topbar .music-dock__disc {
    width: 36px;
    height: 36px;
    padding: 2.5px;
    background: conic-gradient(
        var(--brand-gold-light) var(--dock-progress-deg, 0deg),
        rgba(255, 255, 255, 0.26) 0deg
    );
}

.music-dock__disc:hover {
    transform: scale(1.06);
    box-shadow: 0 6px 16px -6px rgba(var(--brand-gold-rgb), 0.55);
}

.music-dock__disc:active {
    transform: scale(0.95);
}

.music-dock__disc:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 3px;
}

.music-dock__arrival-ring {
    position: absolute;
    inset: -3px;
    border-radius: 50%;
    border: 2px solid rgba(var(--brand-gold-rgb), 0.78);
    opacity: 0;
    pointer-events: none;
}

.music-dock.is-arriving .music-dock__disc {
    animation: dock-disc-arrive 0.68s cubic-bezier(0.22, 1.28, 0.36, 1);
}

.music-dock.is-arrival-pulse .music-dock__arrival-ring,
.music-dock.is-track-flash .music-dock__arrival-ring {
    animation: dock-arrival-ring 0.72s cubic-bezier(0.22, 0.61, 0.36, 1) forwards;
}

@keyframes dock-disc-arrive {
    0% {
        transform: scale(0.62);
    }
    55% {
        transform: scale(1.12);
    }
    100% {
        transform: scale(1);
    }
}

@keyframes dock-arrival-ring {
    0% {
        opacity: 0.9;
        transform: scale(0.92);
    }
    100% {
        opacity: 0;
        transform: scale(1.48);
    }
}

/* 实心深底圆盘承载旋转（各向异性反光 + 唱片纹路 + 金色偏心标点），规避 iOS Safari 透明圆旋转变黑缺陷 */
.music-dock__vinyl {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background:
        conic-gradient(
            from 20deg,
            transparent 0deg 34deg,
            rgba(255, 255, 255, 0.34) 56deg 76deg,
            transparent 104deg 214deg,
            rgba(var(--brand-gold-rgb), 0.42) 236deg 256deg,
            transparent 284deg 360deg
        ),
        repeating-radial-gradient(
            circle at 50% 50%,
            rgba(255, 255, 255, 0.08) 0 1px,
            transparent 1px 3.5px
        ),
        linear-gradient(135deg, var(--brand-primary-dark), var(--text-brand-dark));
    color: var(--text-on-brand);
    animation: dock-vinyl-spin 3.4s linear infinite;
    animation-play-state: paused;
}

.music-dock__vinyl::before {
    content: '';
    position: absolute;
    top: 4px;
    left: 50%;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    transform: translateX(-50%);
    background: var(--brand-gold-light);
    box-shadow: 0 0 6px rgba(var(--brand-gold-rgb), 0.92);
    pointer-events: none;
}

.music-dock__vinyl::after {
    content: '';
    position: absolute;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1.5px solid rgba(var(--brand-gold-rgb), 0.72);
    border-top-color: var(--brand-gold-light);
    background: rgba(var(--brand-primary-dark-rgb), 0.88);
    pointer-events: none;
}

.music-dock--topbar .music-dock__vinyl::before {
    top: 3px;
    width: 4px;
    height: 4px;
}

.music-dock--topbar .music-dock__vinyl::after {
    width: 16px;
    height: 16px;
}

.music-dock.is-playing .music-dock__vinyl {
    animation-play-state: running;
}

@keyframes dock-vinyl-spin {
    from {
        transform: rotate(0deg);
    }
    to {
        transform: rotate(360deg);
    }
}

.music-dock__vinyl-icon {
    position: relative;
    z-index: var(--z-local-content);
    opacity: 0.92;
}

.music-dock__spindle {
    position: absolute;
    z-index: var(--z-local-raised);
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-gold-light);
    box-shadow: 0 0 0 1.5px var(--brand-primary-dark);
}

.music-dock__orb-dot {
    position: absolute;
    right: 1px;
    bottom: 1px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--border-light);
    box-shadow: 0 0 0 2px var(--bg-primary);
}

.music-dock__orb-dot.is-active {
    background: var(--brand-gold);
}

.dock-track-enter-active,
.dock-track-leave-active {
    transition: opacity 0.18s ease, transform 0.18s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.dock-track-enter-from {
    opacity: 0;
    transform: translateY(5px);
}

.dock-track-leave-to {
    opacity: 0;
    transform: translateY(-5px);
}

@media (max-width: 640px) {
    .music-dock:not(.music-dock--topbar) {
        left: max(10px, env(safe-area-inset-left, 0px));
        right: max(10px, env(safe-area-inset-right, 0px));
        max-width: 380px;
        margin: 0 auto;
        padding: 4px;
        justify-content: space-between;
    }

    .music-dock--landing-float {
        bottom: max(10px, env(safe-area-inset-bottom, 0px));
    }

    .music-dock.is-collapsed:not(.music-dock--topbar) {
        left: auto;
        margin: 0;
    }

    .music-dock__body {
        flex: 1 1 auto;
        min-width: 0;
    }

    .music-dock__body-inner {
        justify-content: space-between;
        gap: 6px;
        padding-left: 10px;
        padding-right: 4px;
    }

    .music-dock__info {
        min-width: 0;
        max-width: none;
        flex: 1 1 auto;
        gap: 3px;
    }

    .music-dock__title {
        font-size: 0.76rem;
    }

    .music-dock__section,
    .music-dock__btn--collapse {
        display: none;
    }

    .music-dock__controls {
        gap: 0;
    }

    .music-dock__timbre {
        max-width: 82px;
    }

    .music-dock__timbre span {
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .music-dock__timbre-menu {
        left: 0;
        right: 0;
        bottom: calc(100% + 8px);
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 5px;
        padding: 8px;
        border-radius: 16px;
    }

    .music-dock__timbre-opt {
        flex: 0 1 auto;
        padding: 6px 12px;
        min-height: 36px;
        font-size: 0.72rem;
    }
}

@media (pointer: coarse) {
    /* 触屏 2D/3D 地图右下角控件变为竖列胶囊（bottom: 30px..165px），琴音球与展开态均锚定于其正上方避让 */
    .music-dock.music-dock--map-float {
        right: max(10px, env(safe-area-inset-right, 0px));
        bottom: max(180px, calc(env(safe-area-inset-bottom, 0px) + 178px));
    }

    .music-dock__btn,
    .music-dock__btn--play,
    .music-dock__btn--collapse,
    .music-dock__btn--close {
        min-width: 40px;
        min-height: 40px;
        width: 40px;
        height: 40px;
    }

    .music-dock__disc {
        min-width: 44px;
        min-height: 44px;
    }

    .music-dock__timbre::after {
        content: '';
        position: absolute;
        inset: -11px -6px;
    }

    .music-dock__timbre-opt {
        min-height: 40px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .music-dock,
    .music-dock__body,
    .music-dock__btn,
    .music-dock__disc,
    .music-dock__eq i,
    .dock-track-enter-active,
    .dock-track-leave-active,
    .dock-popover-enter-active,
    .dock-popover-leave-active {
        transition: none;
    }

    .music-dock__vinyl,
    .music-dock__eq.is-active i,
    .music-dock.is-arriving .music-dock__disc,
    .music-dock.is-arrival-pulse .music-dock__arrival-ring,
    .music-dock.is-track-flash .music-dock__arrival-ring {
        animation: none;
    }
}
</style>
