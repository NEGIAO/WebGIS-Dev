<template>
    <div class="panel-shell compass-panel">
        <!-- 头栏：共享渐变横幅 -->
        <div class="panel-header-bar">
            <span class="panel-header-icon">
                <Compass
                    :size="16"
                    :stroke-width="1.9"
                />
            </span>
            <div class="panel-header-text">
                <div class="panel-header-title">{{ t('compass.title') }}</div>
                <div class="panel-header-subtitle">{{ t('compass.subtitle') }}</div>
            </div>
            <button
                type="button"
                class="panel-header-close"
                :aria-label="t('compass.back')"
                :title="t('compass.back')"
                @click="$emit('close')"
            >
                <X :size="14" />
            </button>
        </div>

        <!-- ① 显示：总开关 + 显示模式 + 硬件朝向 -->
        <section class="panel-surface cp-surface">
            <div class="cp-surface-head">
                <span class="panel-surface-title">
                    <i class="cp-dot"></i>
                    {{ t('compass.sectionDisplay') }}
                </span>
            </div>
            <label class="cp-switch-row">
                <span class="cp-switch-label">{{ t('compass.enable') }}</span>
                <input
                    type="checkbox"
                    class="cp-switch"
                    :checked="compassStore.enabled"
                    @change="handleEnabledChange"
                />
            </label>
            <div
                class="cp-display-body"
                :class="{ 'is-off': !compassStore.enabled }"
            >
                <div
                    class="panel-tabs"
                    role="group"
                    :aria-label="t('compass.displayMode')"
                >
                    <button
                        type="button"
                        class="panel-tab"
                        :class="{ active: compassStore.mode === 'vector' }"
                        :aria-pressed="compassStore.mode === 'vector'"
                        :disabled="!compassStore.enabled"
                        :title="t('compass.modeVectorTip')"
                        @click="compassStore.setMode('vector')"
                    >
                        <MapIcon
                            :size="13"
                            :stroke-width="1.9"
                            aria-hidden="true"
                        />
                        <span>{{ t('compass.modeVector') }}</span>
                    </button>
                    <button
                        type="button"
                        class="panel-tab"
                        :class="{ active: compassStore.mode === 'hud' }"
                        :aria-pressed="compassStore.mode === 'hud'"
                        :disabled="!compassStore.enabled"
                        :title="t('compass.modeHudTip')"
                        @click="compassStore.setMode('hud')"
                    >
                        <Smartphone
                            :size="13"
                            :stroke-width="1.9"
                            aria-hidden="true"
                        />
                        <span>{{ t('compass.modeHud') }}</span>
                    </button>
                </div>
                <label class="cp-switch-row">
                    <span class="cp-switch-label">{{ t('compass.sensorSync') }}</span>
                    <input
                        type="checkbox"
                        class="cp-switch"
                        :checked="compassStore.sensorEnabled"
                        :disabled="!compassStore.enabled"
                        @change="handleSensorToggle"
                    />
                </label>
                <div
                    class="cp-sensor-status"
                    :class="`is-${compassStore.sensorPermission}`"
                >
                    <i class="cp-status-dot"></i>
                    <span>{{ sensorStatusText }}</span>
                </div>
            </div>
        </section>

        <!-- ② 主题：色板直选（色值取自各主题 line 配置，与盘面一致） -->
        <section class="panel-surface cp-surface">
            <div class="cp-surface-head">
                <span class="panel-surface-title">
                    <i class="cp-dot"></i>
                    {{ t('compass.theme') }}
                </span>
                <span
                    v-if="compassStore.isConfigLoading"
                    class="cp-loading"
                >
                    <LoaderCircle
                        class="cp-spin"
                        :size="12"
                        :stroke-width="2"
                        aria-hidden="true"
                    />
                    {{ t('compass.loading') }}
                </span>
            </div>
            <div
                class="cp-theme-grid"
                role="group"
                :aria-label="t('compass.theme')"
            >
                <button
                    v-for="item in themeChoices"
                    :key="item.cid"
                    type="button"
                    class="cp-theme-tile"
                    :class="{ active: compassStore.cid === item.cid }"
                    :aria-pressed="compassStore.cid === item.cid"
                    :disabled="compassStore.isConfigLoading"
                    @click="handleThemePick(item.cid)"
                >
                    <span
                        class="cp-theme-disc"
                        :style="{
                            '--disc-bg': item.swatch.bg,
                            '--disc-ring': item.swatch.ring,
                            '--disc-mark': item.swatch.mark,
                        }"
                        aria-hidden="true"
                    ></span>
                    <span class="cp-theme-name">{{ item.name }}</span>
                </button>
            </div>
            <div
                v-if="compassStore.configError"
                class="panel-error cp-error"
            >
                <CircleAlert
                    :size="13"
                    :stroke-width="2"
                    aria-hidden="true"
                />
                <span>{{ compassStore.configError }}</span>
            </div>
        </section>

        <!-- ③ 尺寸与外观：半径 / 透明度 / HUD 尺寸 / 渐变基色 -->
        <section
            class="panel-surface cp-surface"
            :class="{ 'is-off': !compassStore.enabled }"
        >
            <div class="cp-surface-head">
                <span class="panel-surface-title">
                    <i class="cp-dot"></i>
                    {{ t('compass.sectionAppearance') }}
                </span>
            </div>

            <!-- 半径：滑杆精调 + 手动输入（km） -->
            <div class="cp-field">
                <div class="cp-field-head">
                    <span class="cp-field-label">{{ t('compass.radius') }}</span>
                    <span class="cp-radius-input">
                        <input
                            type="number"
                            class="cp-radius-number"
                            :min="radiusMinKm"
                            :max="radiusMaxKm"
                            step="any"
                            inputmode="decimal"
                            :disabled="!compassStore.enabled"
                            :title="formatMeters(compassStore.physicalRadiusMeters)"
                            :value="radiusKmInput"
                            @focus="handleRadiusKmFocus"
                            @input="handleRadiusKmInput"
                            @change="handleRadiusKmCommit"
                            @blur="handleRadiusKmCommit"
                            @keyup.enter="handleRadiusKmCommit"
                        />
                        <span class="cp-radius-unit">km</span>
                    </span>
                </div>
                <input
                    type="range"
                    min="100"
                    max="20000000"
                    step="0.5"
                    class="cp-range"
                    :aria-label="t('compass.radius')"
                    :disabled="!compassStore.enabled"
                    :value="compassStore.physicalRadiusMeters"
                    :style="{ '--fill': `${((Number(compassStore.physicalRadiusMeters) - 100) / (20000000 - 100)) * 100}%` }"
                    @input="handleRadiusInput"
                />
            </div>

            <!-- 透明度 -->
            <div class="cp-field">
                <div class="cp-field-head">
                    <span class="cp-field-label">{{ t('compass.opacity') }}</span>
                    <span class="cp-value-pill">{{ (Number(compassStore.opacity) * 100).toFixed(0) }}%</span>
                </div>
                <input
                    type="range"
                    min="0.1"
                    max="1"
                    step="0.01"
                    class="cp-range"
                    :aria-label="t('compass.opacity')"
                    :disabled="!compassStore.enabled"
                    :value="compassStore.opacity"
                    :style="{ '--fill': `${((Number(compassStore.opacity) - 0.1) / 0.9) * 100}%` }"
                    @input="handleOpacityInput"
                />
            </div>

            <!-- HUD 尺寸 -->
            <div
                v-if="compassStore.mode === 'hud'"
                class="cp-field"
            >
                <div class="cp-field-head">
                    <span class="cp-field-label">{{ t('compass.hudSize') }}</span>
                    <span class="cp-value-pill">{{ Number(compassStore.hudSizePx).toFixed(0) }}px</span>
                </div>
                <input
                    type="range"
                    min="240"
                    max="560"
                    step="1"
                    class="cp-range"
                    :aria-label="t('compass.hudSize')"
                    :disabled="!compassStore.enabled"
                    :value="compassStore.hudSizePx"
                    :style="{ '--fill': `${((Number(compassStore.hudSizePx) - 240) / 320) * 100}%` }"
                    @input="handleHudSizeInput"
                />
            </div>

            <!-- 渐变基色 -->
            <label class="cp-color-row">
                <span class="cp-color-label">{{ t('compass.gradientBase') }}</span>
                <span class="cp-color-hex">{{ compassStore.bgColor }}</span>
                <input
                    type="color"
                    class="cp-color-swatch"
                    :disabled="!compassStore.enabled"
                    :value="compassStore.bgColor"
                    @input="handleBgColorInput"
                />
            </label>
        </section>

        <!-- ④ 位置：地图点选 + 坐标输入 + GPS -->
        <section
            class="panel-surface cp-surface"
            :class="{ 'is-off': !compassStore.enabled }"
        >
            <div class="cp-surface-head">
                <span class="panel-surface-title">
                    <i class="cp-dot"></i>
                    {{ t('compass.sectionPosition') }}
                </span>
            </div>
            <label class="cp-switch-row">
                <span class="cp-switch-label">{{ t('compass.placement') }}</span>
                <input
                    type="checkbox"
                    class="cp-switch"
                    :checked="compassStore.placementMode"
                    :disabled="!compassStore.enabled || compassStore.mode !== 'vector'"
                    @change="handlePlacementModeChange"
                />
            </label>
            <p
                v-if="compassStore.placementMode"
                class="cp-hint"
            >
                {{ t('compass.placementHint') }}
            </p>
            <div class="cp-coord-grid">
                <label class="cp-coord">
                    <span class="cp-coord-label">{{ t('compass.longitude') }}</span>
                    <input
                        v-model="lngInput"
                        type="number"
                        step="0.000001"
                        class="panel-input"
                        :disabled="!compassStore.enabled"
                    />
                </label>
                <label class="cp-coord">
                    <span class="cp-coord-label">{{ t('compass.latitude') }}</span>
                    <input
                        v-model="latInput"
                        type="number"
                        step="0.000001"
                        class="panel-input"
                        :disabled="!compassStore.enabled"
                    />
                </label>
            </div>
            <div class="cp-actions">
                <button
                    type="button"
                    class="panel-btn panel-btn-primary"
                    :disabled="!compassStore.enabled"
                    @click="applyLonLat"
                >
                    {{ t('compass.applyCoord') }}
                </button>
                <button
                    type="button"
                    class="panel-btn panel-btn-ghost"
                    :disabled="!compassStore.enabled || !getUserLocation"
                    @click="useGps"
                >
                    <Satellite
                        :size="13"
                        :stroke-width="2"
                        aria-hidden="true"
                    />
                    GPS
                </button>
            </div>
        </section>
    </div>
</template>

<script lang="ts" src="./CompassControlPanel.ts"></script>

<style scoped>
/* 共享骨架见 assets/tool-panel-theme.css；此处仅保留罗盘特有控件样式 */
.compass-panel {
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    container-type: inline-size;
    container-name: compass-panel;
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb), 0.07) 0%,
            rgba(var(--brand-primary-rgb), 0.025) 100%
        ),
        var(--bg-primary);
}

/* ── 表面小节 ── */
.cp-surface {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 14px;
}

.cp-surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.cp-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

/* 分区未启用：整体降透明度，避免逐控件重复变淡 */
.cp-surface.is-off,
.cp-display-body.is-off {
    opacity: 0.5;
}

.is-off .panel-tab:disabled,
.is-off .panel-btn:disabled,
.is-off .cp-switch:disabled {
    opacity: 1;
}

.cp-display-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

/* ── 开关行 ── */
.cp-switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 28px;
    cursor: pointer;
}

.cp-switch-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-primary);
}

.cp-switch {
    appearance: none;
    position: relative;
    flex-shrink: 0;
    width: 36px;
    height: 20px;
    margin: 0;
    border: none;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.24);
    cursor: pointer;
    transition: background 0.18s ease;
}

.cp-switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 3px rgba(var(--shadow-rgb), 0.28);
    transition: left 0.18s cubic-bezier(0.34, 1.4, 0.44, 1);
}

.cp-switch:checked {
    background: var(--brand-gradient);
}

.cp-switch:checked::after {
    left: 18px;
}

.cp-switch:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.cp-switch:focus-visible,
.cp-theme-tile:focus-visible,
.cp-range:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

/* ── 显示模式分段：补键盘焦点环 ── */
.cp-display-body .panel-tab:focus-visible,
.compass-panel .panel-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

/* ── 传感器权限：跟随开关的说明行 ── */
.cp-sensor-status {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: -4px;
    font-size: 11px;
    color: var(--text-secondary);
}

.cp-status-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--text-muted);
}

.cp-sensor-status.is-granted .cp-status-dot {
    background: var(--brand-primary);
}

.cp-sensor-status.is-denied .cp-status-dot {
    background: var(--danger);
}

.cp-sensor-status.is-unknown .cp-status-dot {
    background: var(--brand-gold-dark);
}

/* ── 主题色板 ── */
.cp-theme-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 84px));
    justify-content: start;
    gap: 6px;
}

.cp-theme-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 8px 2px 7px;
    border: none;
    border-radius: 12px;
    background: transparent;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 11px;
    cursor: pointer;
    transition:
        background-color 0.16s ease,
        box-shadow 0.16s ease;
}

.cp-theme-tile:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.cp-theme-tile.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
    color: var(--brand-accent-dark);
    font-weight: 600;
}

.cp-theme-tile:disabled {
    opacity: 0.6;
    cursor: progress;
}

.cp-theme-name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 迷你盘面：底色 = 主题边框色，内环 = 刻度色，指针 = 高亮色 */
.cp-theme-disc {
    position: relative;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: var(--disc-bg);
    box-shadow: inset 0 0 0 2px var(--disc-ring);
}

.cp-theme-disc::before {
    content: '';
    position: absolute;
    inset: 7px;
    border: 1.5px solid var(--disc-ring);
    border-radius: 50%;
    opacity: 0.8;
}

.cp-theme-disc::after {
    content: '';
    position: absolute;
    top: 5px;
    left: 50%;
    width: 2px;
    height: 10px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--disc-mark);
}

.cp-loading {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--text-secondary);
}

.cp-spin {
    animation: cp-spin 0.9s linear infinite;
}

@keyframes cp-spin {
    to {
        transform: rotate(360deg);
    }
}

.cp-error {
    word-break: break-word;
}

/* ── 滑杆字段 ── */
.cp-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.cp-field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.cp-field-label {
    font-size: 12px;
    color: var(--text-primary);
}

.cp-value-pill {
    padding: 0 8px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-accent-dark);
    font-size: 11px;
    font-weight: 600;
    line-height: 18px;
    font-variant-numeric: tabular-nums;
}

.cp-range {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    margin: 4px 0;
    border-radius: 999px;
    cursor: pointer;
    background: linear-gradient(
        90deg,
        var(--brand-primary-light) var(--fill, 50%),
        rgba(var(--brand-primary-rgb), 0.16) var(--fill, 50%)
    );
}

.cp-range::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border: 2px solid var(--brand-primary);
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.32);
    transition: transform 0.15s ease;
}

.cp-range::-webkit-slider-thumb:hover {
    transform: scale(1.15);
}

.cp-range::-moz-range-thumb {
    width: 12px;
    height: 12px;
    border: 2px solid var(--brand-primary);
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 4px rgba(var(--brand-primary-dark-rgb), 0.32);
}

.cp-range:disabled {
    cursor: not-allowed;
}

/* ── 半径手动输入（km）── */
.cp-radius-input {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 8px 0 2px;
    border: 1px solid transparent;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    transition:
        border-color 0.15s ease,
        background-color 0.15s ease;
}

.cp-radius-input:focus-within {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.cp-radius-number {
    width: 62px;
    height: 20px;
    padding: 0 4px;
    border: none;
    background: transparent;
    outline: none;
    color: var(--brand-accent-dark);
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    text-align: right;
    font-variant-numeric: tabular-nums;
    -moz-appearance: textfield;
    appearance: textfield;
}

.cp-radius-number:disabled {
    cursor: not-allowed;
}

/* 去掉原生数字步进箭头：窄胶囊内会挤压数值 */
.cp-radius-number::-webkit-outer-spin-button,
.cp-radius-number::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
}

.cp-radius-unit {
    font-size: 11px;
    color: var(--text-secondary);
}

/* ── 渐变基色 ── */
.cp-color-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    cursor: pointer;
}

.cp-color-label {
    flex: 1;
    font-size: 12px;
    color: var(--text-primary);
}

.cp-color-hex {
    font-family: monospace;
    font-size: 11px;
    text-transform: uppercase;
    color: var(--text-secondary);
}

.cp-color-swatch {
    -webkit-appearance: none;
    appearance: none;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    background: none;
    cursor: pointer;
}

.cp-color-swatch:disabled {
    cursor: not-allowed;
}

.cp-color-swatch::-webkit-color-swatch-wrapper {
    padding: 0;
}

.cp-color-swatch::-webkit-color-swatch {
    border: none;
    border-radius: 8px;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb), 0.22),
        0 1px 3px rgba(var(--shadow-rgb), 0.18);
}

.cp-color-swatch::-moz-color-swatch {
    border: none;
    border-radius: 8px;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb), 0.22),
        0 1px 3px rgba(var(--shadow-rgb), 0.18);
}

/* ── 位置 ── */
.cp-hint {
    margin: -4px 0 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
}

.cp-coord-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
}

.cp-coord {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.cp-coord-label {
    font-size: 11px;
    color: var(--text-secondary);
}

.cp-coord .panel-input {
    width: 100%;
    font-variant-numeric: tabular-nums;
    -moz-appearance: textfield;
    appearance: textfield;
}

.cp-coord .panel-input::-webkit-outer-spin-button,
.cp-coord .panel-input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
}

.compass-panel .panel-input:focus-visible {
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.18);
}

.cp-actions {
    display: flex;
    gap: 8px;
}

.cp-actions .panel-btn {
    flex: 1;
}

/* ── 窄侧栏：主题色板改 3 列 ── */
@container compass-panel (max-width: 370px) {
    .cp-theme-grid {
        grid-template-columns: repeat(3, minmax(0, 84px));
    }
}

/* ── 触屏：可点击目标 ≥40px，字号与 glyph 同步放大 ── */
@media (pointer: coarse) {
    .cp-switch-row {
        min-height: 40px;
    }

    .cp-switch {
        width: 44px;
        height: 26px;
    }

    .cp-switch::after {
        width: 22px;
        height: 22px;
    }

    .cp-switch:checked::after {
        left: 20px;
    }

    .cp-theme-tile {
        min-height: 64px;
        padding: 10px 4px;
        font-size: 12px;
    }

    .cp-actions .panel-btn {
        min-height: 40px;
        font-size: 13px;
    }

    .cp-range {
        height: 6px;
    }

    .cp-range::-webkit-slider-thumb {
        width: 20px;
        height: 20px;
    }

    .cp-range::-moz-range-thumb {
        width: 18px;
        height: 18px;
    }

    .cp-radius-number {
        width: 76px;
        height: 32px;
        font-size: 13px;
    }

    .cp-radius-unit {
        font-size: 12px;
    }
}

/* ── 动效降级 ── */
@media (prefers-reduced-motion: reduce) {
    .cp-switch,
    .cp-switch::after,
    .cp-theme-tile,
    .cp-radius-input,
    .cp-range::-webkit-slider-thumb {
        transition: none;
    }

    .cp-spin {
        animation: none;
    }
}
</style>
