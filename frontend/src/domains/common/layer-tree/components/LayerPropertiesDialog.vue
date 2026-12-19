<template>
    <UiDialog
        :open="visible"
        size="sm"
        :aria-label="t('layer.properties.title')"
        :show-close="false"
        :padded="false"
        @close="$emit('close')"
    >
        <template #header>
            <!-- 头部：与 FloatingAccountPanel 同 DNA（140° 品牌渐变 + 经纬网格纹理） -->
            <header class="lp-header">
                <div class="lp-header-icon">
                    <component
                        :is="geometryIcon"
                        :size="18"
                        :stroke-width="2"
                    />
                </div>
                <div class="lp-heading">
                    <h2 class="lp-title">{{ t('layer.properties.title') }}</h2>
                    <p class="lp-subtitle">{{ sourceTypeLabel }} · {{ geometryLabel }}</p>
                </div>
                <button
                    class="lp-close"
                    type="button"
                    :aria-label="t('layer.close')"
                    @click="$emit('close')"
                >
                    <X :size="15" :stroke-width="2.4" />
                </button>
            </header>
        </template>


        <div
            v-if="layer"
            class="lp-body"
        >
            <!-- 概要区：图层名 + 属性徽章 -->
            <section class="lp-hero">
                <div
                    class="lp-hero-name"
                    :title="layer.name"
                >
                    {{ layer.name || t('layer.unnamedLayer') }}
                </div>
                <div class="lp-chips">
                    <span class="lp-chip">
                        <component
                            :is="geometryIcon"
                            :size="11"
                            :stroke-width="2.4"
                        />
                        {{ geometryLabel }}
                    </span>
                    <span class="lp-chip">
                        <Tag :size="11" :stroke-width="2.4" />
                        {{ sourceTypeLabel }}
                    </span>
                    <span
                        v-if="layer.format"
                        class="lp-chip"
                    >
                        <FileType :size="11" :stroke-width="2.4" />
                        {{ layer.format }}
                    </span>
                </div>
            </section>

            <!-- 统计卡：要素数量 / 可见性 / 透明度 -->
            <section class="lp-stats">
                <div class="lp-stat">
                    <span class="lp-stat-label">
                        <Table :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.featureCount') }}
                    </span>
                    <span class="lp-stat-value">{{ layer.featureCount ?? '—' }}</span>
                </div>
                <div class="lp-stat">
                    <span class="lp-stat-label">
                        <component
                            :is="layer.visible !== false ? Eye : EyeOff"
                            :size="11"
                            :stroke-width="2.4"
                        />
                        {{ t('layer.properties.visibility') }}
                    </span>
                    <span
                        class="lp-badge"
                        :class="layer.visible !== false ? 'is-on' : 'is-off'"
                    >
                        <i class="lp-dot" />
                        {{ layer.visible !== false ? t('layer.properties.visible') : t('layer.properties.hidden') }}
                    </span>
                </div>
                <div class="lp-stat">
                    <span class="lp-stat-label">
                        <Percent :size="11" :stroke-width="2.4" />
                        {{ t('layer.opacity') }}
                    </span>
                    <span class="lp-stat-value">{{ opacityPercent }}%</span>
                    <span class="lp-opbar">
                        <i :style="{ width: opacityPercent + '%' }" />
                    </span>
                </div>
            </section>

            <!-- 明细区：ID / 几何 / 坐标系 / 中心点 / 范围 -->
            <section class="lp-details">
                <div class="lp-row">
                    <span class="lp-key">
                        <Hash :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.layerId') }}
                    </span>
                    <span class="lp-val mono">{{ layer.id }}</span>
                </div>
                <div class="lp-row">
                    <span class="lp-key">
                        <Shapes :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.geometryType') }}
                    </span>
                    <span class="lp-val">{{ geometryLabel }}</span>
                </div>
                <div class="lp-row">
                    <span class="lp-key">
                        <Globe :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.crs') }}
                    </span>
                    <span class="lp-val">{{ crsLabel }}</span>
                </div>
                <div
                    v-if="centerLongitude != null && centerLatitude != null"
                    class="lp-row"
                >
                    <span class="lp-key">
                        <Crosshair :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.centerLon') }}
                    </span>
                    <span class="lp-val mono">{{ Number(centerLongitude).toFixed(6) }}</span>
                </div>
                <div
                    v-if="centerLongitude != null && centerLatitude != null"
                    class="lp-row"
                >
                    <span class="lp-key">
                        <Crosshair :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.centerLat') }}
                    </span>
                    <span class="lp-val mono">{{ Number(centerLatitude).toFixed(6) }}</span>
                </div>
                <div
                    v-if="extent"
                    class="lp-row"
                >
                    <span class="lp-key">
                        <Ruler :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.extent') }}
                    </span>
                    <span class="lp-val mono">{{ extent }}</span>
                </div>
            </section>

            <!-- 重设源坐标系：只在导入期保留了原始几何时出现（见 crs/sourceSnapshot）。
                 判定错了就地改，不必重新上传 —— 补上「导入后不可逆」那半个缺口。
                 二维全类型留存快照；三维仅 GeoJSON（KML 坐标在解析期已变换、SHP 已按
                 .prj / override 走完），其余类型自然不渲染，不做基于已投影坐标的伪反推 -->
            <section
                v-if="canResetCrs"
                class="lp-crs"
            >
                <div class="lp-crs-head">
                    <span class="lp-crs-title">
                        <Globe :size="11" :stroke-width="2.4" />
                        {{ t('layer.properties.resetCrs') }}
                    </span>
                    <span class="lp-crs-tip">{{ t('layer.properties.resetCrsTip') }}</span>
                </div>
                <div class="lp-crs-body">
                    <ThemedSelect
                        v-model="crsDraft"
                        class="lp-crs-select"
                        :options="[
                            { value: '', label: t('layer.crsPresetPlaceholder') },
                            ...BASIC_CRS_PRESETS.map((preset: any) => ({ value: preset.code, label: `${preset.label} · ${preset.code.slice(5)}`, group: t('layer.crsGroupBasic') })),
                            ...cgcsPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000') })),
                            ...cgcsZonePresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000Zone') })),
                            ...cgcsSixPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupCgcs2000Six') })),
                            ...xian80Presets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupXian80') })),
                            ...beijing54Presets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupBeijing54') })),
                            ...utmPresets.map((preset: any) => ({ value: preset.code, label: `${preset.hint} · ${preset.code.slice(5)}`, group: t('layer.crsGroupUtm') })),
                        ]"
                        searchable
                    />
                    <input
                        v-model="crsCustom"
                        class="lp-crs-input"
                        type="text"
                        spellcheck="false"
                        :placeholder="t('layer.properties.crsCustomPlaceholder')"
                    />
                    <button
                        class="lp-crs-apply"
                        type="button"
                        :disabled="!crsNext"
                        @click="applyCrsReset"
                    >
                        {{ t('layer.properties.reproject') }}
                    </button>
                </div>
                <p class="lp-crs-warn">
                    {{ t('layer.properties.resetCrsWarn') }}
                </p>
            </section>
        </div>

        <div
            v-else
            class="lp-empty"
        >
            <Info :size="26" :stroke-width="1.8" />
            <p>{{ t('layer.properties.noData') }}</p>
        </div>
    </UiDialog>
</template>

<script lang="ts" src="./LayerPropertiesDialog.ts"></script>

<style scoped>
/* V3.7.26：外壳（遮罩 / 尺寸 / 圆角 / 投影 / 入场动画 / 焦点与 Esc）已交给 UiDialog，
   本文件只保留内容样式。原 .lp-overlay / .lp-dialog 与两个 keyframes 一并移除。 */

/* ===== 头部：140° 品牌渐变 + 经纬网格纹理（全局主题联动） ===== */
.lp-header {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-shrink: 0;
    padding: 15px 16px;
    overflow: hidden;
    background: linear-gradient(140deg, var(--brand-primary) 0%, var(--brand-primary-dark) 100%);
    color: var(--text-on-brand);
}

.lp-header::after {
    content: '';
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.07) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.07) 1px, transparent 1px);
    background-size: 24px 24px;
    -webkit-mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, #000 30%, transparent 100%);
    pointer-events: none;
}

.lp-header > * {
    position: relative;
    z-index: var(--z-local-content);
}

.lp-header-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    background: rgba(255, 255, 255, 0.16);
    border: 1px solid rgba(255, 255, 255, 0.22);
    border-radius: 10px;
}

.lp-heading {
    flex: 1;
    min-width: 0;
}

.lp-title {
    margin: 0;
    font-size: var(--fs-lg, 16px);
    font-weight: 600;
    letter-spacing: 0.02em;
    line-height: 1.3;
}

.lp-subtitle {
    margin: 2px 0 0;
    font-size: var(--fs-xs, 11px);
    line-height: 1.3;
    opacity: 0.82;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.lp-close {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text-on-brand);
    background: rgba(255, 255, 255, 0.12);
    border: none;
    border-radius: var(--radius-full, 50%);
    cursor: pointer;
    transition: background var(--toc-transition-fast, 0.12s ease);
}

.lp-close:hover {
    background: rgba(255, 255, 255, 0.28);
}

/* ===== 主体 ===== */
.lp-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 16px 18px 18px;
    /* 滚动由 UiDialog 的内容区统一负责，此处不再嵌套滚动容器 */
}

/* 概要区 */
.lp-hero-name {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--text-brand-dark);
    word-break: break-all;
}

.lp-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
}

.lp-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 9px;
    font-size: var(--fs-xs, 11px);
    line-height: 1.4;
    color: var(--text-brand);
    background: var(--bg-brand-light);
    border: 1px solid var(--border-brand-light);
    border-radius: 999px;
}

.lp-chip svg {
    flex-shrink: 0;
    opacity: 0.75;
}

/* 统计卡 */
.lp-stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
}

.lp-stat {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding: 10px;
    background: var(--toc-hint-bg);
    border: 1px solid var(--toc-hint-border);
    border-radius: var(--panel-radius-sm, 8px);
}

.lp-stat-label {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-xs, 11px);
    color: var(--text-secondary, #666);
    white-space: nowrap;
}

.lp-stat-label svg {
    flex-shrink: 0;
    color: var(--text-muted, #999);
}

.lp-stat-value {
    font-size: 16px;
    font-weight: 650;
    line-height: 1.2;
    color: var(--text-brand-dark);
    font-variant-numeric: tabular-nums;
}

.lp-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    align-self: flex-start;
    padding: 2px 9px;
    font-size: var(--fs-xs, 11px);
    font-weight: 600;
    line-height: 1.5;
    border-radius: 999px;
}

.lp-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
}

.lp-badge.is-on {
    color: var(--brand-primary-dark);
    background: var(--bg-brand-light);
}

.lp-badge.is-on .lp-dot {
    background: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(34, 163, 79, 0.15);
}

.lp-badge.is-off {
    color: var(--text-muted);
    background: var(--bg-secondary);
}

.lp-badge.is-off .lp-dot {
    background: var(--text-disabled);
}

.lp-opbar {
    display: block;
    height: 4px;
    overflow: hidden;
    background: rgba(0, 0, 0, 0.08);
    border-radius: 2px;
}

.lp-opbar i {
    display: block;
    height: 100%;
    background: var(--brand-gradient, linear-gradient(135deg, var(--brand-primary-light) 0%, var(--brand-primary-dark) 100%));
    border-radius: 2px;
    transition: width var(--toc-transition-normal, 0.16s) ease-out;
}

/* 明细区 */
.lp-details {
    overflow: hidden;
    border: 1px solid var(--toc-hint-border);
    border-radius: var(--panel-radius-sm, 8px);
}

.lp-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 12px;
}

.lp-row + .lp-row {
    border-top: 1px dashed var(--toc-table-separator);
}

.lp-row:nth-child(even) {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.03);
}

.lp-key {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    font-size: var(--fs-sm, 12px);
    color: var(--text-secondary, #666);
    white-space: nowrap;
}

.lp-val {
    min-width: 0;
    font-size: var(--fs-sm, 12px);
    color: var(--text-brand-dark);
    text-align: right;
    word-break: break-all;
}

.lp-val.mono {
    font-family: var(--font-mono, monospace);
    font-size: var(--fs-xs, 11px);
    letter-spacing: 0.01em;
}

/* 空态 */
.lp-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 40px 0;
    color: var(--text-muted, #999);
}

.lp-empty p {
    margin: 0;
    font-size: var(--fs-sm, 12px);
}

/* 重设源坐标系：与 lp-details 同一边框语汇，但底色略深以示「可操作」 */
.lp-crs {
    margin-top: 10px;
    padding: 10px;
    background: var(--toc-hint-bg);
    border: 1px solid var(--toc-hint-border);
    border-radius: var(--panel-radius-sm, 8px);
}

.lp-crs-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 8px;
}

.lp-crs-title {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--fs-xs, 11px);
    font-weight: 600;
    color: var(--text-secondary, #666);
}

.lp-crs-title svg {
    flex-shrink: 0;
    color: var(--text-muted, #999);
}

.lp-crs-tip {
    font-size: 10px;
    color: var(--text-muted, #999);
}

.lp-crs-body {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.lp-crs-select {
    flex: 1 1 150px;
    min-width: 0;
}

.lp-crs-select :deep(.themed-select-trigger) {
    height: 32px;
    min-height: 32px;
    padding: 0 8px;
    font-size: 12px;
    color: var(--text-primary, #333);
    background: var(--bg-primary);
    border: 1px solid var(--toc-hint-border);
    border-radius: 6px;
}

.lp-crs-input {
    min-width: 0;
    height: 32px;
    padding: 0 8px;
    font-size: 12px;
    color: var(--text-primary, #333);
    background: var(--bg-primary);
    border: 1px solid var(--toc-hint-border);
    border-radius: 6px;
    flex: 0 1 150px;
}

.lp-crs-apply {
    flex: 0 0 auto;
    height: 32px;
    padding: 0 12px;
    font-size: 12px;
    font-weight: 600;
    color: #fff;
    background: var(--brand-primary);
    border: none;
    border-radius: 6px;
    cursor: pointer;
}

.lp-crs-apply:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.lp-crs-warn {
    margin: 8px 0 0;
    font-size: 10px;
    line-height: 1.6;
    color: var(--text-muted, #999);
}

/* 触屏：控件抬高到 40px，与上传区选择器一致 */
@media (pointer: coarse) {
    .lp-close {
        width: 40px;
        height: 40px;
    }

    .lp-crs-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
    }

    .lp-crs-input,
    .lp-crs-apply {
        height: 40px;
    }
}

/* 窄屏适配（遮罩内边距由 UiDialog 的 520px 断点接管） */
@media (max-width: 480px) {
    .lp-stats {
        grid-template-columns: 1fr 1fr;
    }

    .lp-stat:last-child {
        grid-column: span 2;
    }
}
</style>
