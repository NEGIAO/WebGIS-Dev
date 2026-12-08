<template>
    <div class="spatial-panel">
        <div class="panel-header">
            <span class="panel-header-lead">
                <Shapes :size="15" />
                <span class="panel-title">{{ t('spatial.title') }}</span>
            </span>
            <button
                type="button"
                class="close-btn"
                :title="t('common.close')"
                :aria-label="t('common.close')"
                @click="$emit('close')"
            >
                <X :size="14" />
            </button>
        </div>

        <!-- 工具轨：横向 4×2 瓦片。点选后参数就在正下方，不必在长列表里上下找 -->
        <div
            class="sa-tools"
            role="group"
            :aria-label="t('spatial.toolsTitle')"
        >
            <button
                v-for="tool in analysisTools"
                :key="tool.id"
                type="button"
                class="sa-tool"
                :class="{ active: activeTool === tool.id }"
                :aria-pressed="activeTool === tool.id"
                @click="selectTool(tool.id)"
            >
                <span class="sa-tool-icon">
                    <component
                        :is="tool.icon"
                        :size="16"
                    />
                </span>
                <span class="sa-tool-label">{{ tool.short }}</span>
            </button>
        </div>

        <div class="panel-scroll-body">
            <div
                v-if="!activeTool"
                class="sa-empty"
            >
                <MousePointerClick :size="14" />
                <span>{{ t('spatial.pickTool') }}</span>
            </div>

            <template v-else>
                <!-- 当前工具：全名 + 一句说明（瓦片上只放短名） -->
                <div class="sa-current">
                    <span class="sa-current-name">{{ activeToolMeta.label }}</span>
                    <span class="sa-current-desc">{{ activeToolMeta.description }}</span>
                </div>

                <!-- 参数：标签在左、控件在右，一行一项 -->
                <div class="sa-params">
                    <!-- 目标图层：缓冲区 / 凸包 / 泰森 / 聚合 / 多环 / 简化 共用 -->
                    <label
                        v-if="needsTargetLayer"
                        class="sa-field"
                    >
                        <span class="sa-field-label">
                            {{ t('spatial.targetLayer') }}
                            <span
                                v-if="pointOnly"
                                class="sa-field-sub"
                            >{{ t('spatial.pointOnly') }}</span>
                        </span>
                        <select
                            v-model="targetLayerId"
                            class="panel-select sa-control"
                        >
                            <option value="">{{ t('spatial.selectLayer') }}</option>
                            <option
                                v-for="layer in availableLayers"
                                :key="layer.id"
                                :value="layer.id"
                            >
                                {{ layer.name }}
                            </option>
                        </select>
                    </label>

                    <!-- 范围：空间聚合 / 渔网共用同一份 bbox 与同一个框选器，切换工具不必重新框选 -->
                    <div
                        v-if="needsBbox"
                        class="sa-bbox"
                    >
                        <span class="sa-bbox-title">{{
                            activeTool === 'fishnet' ? t('spatial.fishnetRange') : t('spatial.bboxRange')
                        }}</span>
                        <div class="sa-bbox-grid">
                            <label class="sa-bbox-cell">
                                <span>{{ t('spatial.minLon') }}</span>
                                <input
                                    v-model.number="bboxMinLon"
                                    type="number"
                                    class="panel-input"
                                    step="0.1"
                                />
                            </label>
                            <label class="sa-bbox-cell">
                                <span>{{ t('spatial.minLat') }}</span>
                                <input
                                    v-model.number="bboxMinLat"
                                    type="number"
                                    class="panel-input"
                                    step="0.1"
                                />
                            </label>
                            <label class="sa-bbox-cell">
                                <span>{{ t('spatial.maxLon') }}</span>
                                <input
                                    v-model.number="bboxMaxLon"
                                    type="number"
                                    class="panel-input"
                                    step="0.1"
                                />
                            </label>
                            <label class="sa-bbox-cell">
                                <span>{{ t('spatial.maxLat') }}</span>
                                <input
                                    v-model.number="bboxMaxLat"
                                    type="number"
                                    class="panel-input"
                                    step="0.1"
                                />
                            </label>
                        </div>
                        <ExtentPicker
                            @extent-change="fillBbox"
                            @extent-clear="clearBbox"
                        />
                    </div>

                    <!-- 缓冲区：半径 -->
                    <label
                        v-if="activeTool === 'buffer'"
                        class="sa-field"
                    >
                        <span class="sa-field-label">{{ t('spatial.bufferRadius') }}</span>
                        <input
                            v-model.number="bufferRadius"
                            type="number"
                            class="panel-input sa-control"
                            min="1"
                            max="100000"
                            :placeholder="t('spatial.bufferRadiusPlaceholder')"
                        />
                    </label>

                    <!-- 叠加：方式 + 图层 A / B -->
                    <template v-if="activeTool === 'overlay'">
                        <div class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.overlayMethod') }}</span>
                            <div
                                class="panel-tabs sa-control"
                                role="group"
                                :aria-label="t('spatial.overlayMethod')"
                            >
                                <button
                                    v-for="mode in overlayModes"
                                    :key="mode.id"
                                    type="button"
                                    class="panel-tab"
                                    :class="{ active: overlayMode === mode.id }"
                                    :aria-pressed="overlayMode === mode.id"
                                    @click="overlayMode = mode.id"
                                >
                                    {{ mode.label }}
                                </button>
                            </div>
                        </div>
                        <label class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.layerA') }}</span>
                            <select
                                v-model="layerA"
                                class="panel-select sa-control"
                            >
                                <option value="">{{ t('spatial.selectLayer') }}</option>
                                <option
                                    v-for="layer in availableLayers"
                                    :key="layer.id"
                                    :value="layer.id"
                                >
                                    {{ layer.name }}
                                </option>
                            </select>
                        </label>
                        <label class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.layerB') }}</span>
                            <select
                                v-model="layerB"
                                class="panel-select sa-control"
                            >
                                <option value="">{{ t('spatial.selectLayer') }}</option>
                                <option
                                    v-for="layer in availableLayers"
                                    :key="layer.id"
                                    :value="layer.id"
                                >
                                    {{ layer.name }}
                                </option>
                            </select>
                        </label>
                    </template>

                    <!-- 空间聚合：网格类型 + 网格大小 -->
                    <template v-if="activeTool === 'aggregation'">
                        <div class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.gridType') }}</span>
                            <div
                                class="panel-tabs sa-control"
                                role="group"
                                :aria-label="t('spatial.gridType')"
                            >
                                <button
                                    type="button"
                                    class="panel-tab"
                                    :class="{ active: gridType === 'grid' }"
                                    :aria-pressed="gridType === 'grid'"
                                    @click="gridType = 'grid'"
                                >
                                    {{ t('spatial.squareGrid') }}
                                </button>
                                <button
                                    type="button"
                                    class="panel-tab"
                                    :class="{ active: gridType === 'hexbin' }"
                                    :aria-pressed="gridType === 'hexbin'"
                                    @click="gridType = 'hexbin'"
                                >
                                    {{ t('spatial.hexGrid') }}
                                </button>
                            </div>
                        </div>
                        <label class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.gridSize') }}</span>
                            <input
                                v-model.number="gridSize"
                                type="number"
                                class="panel-input sa-control"
                                min="1"
                                max="1000000"
                                step="100"
                                :placeholder="t('spatial.gridSizePlaceholder')"
                            />
                        </label>
                    </template>

                    <!-- 多环缓冲区：距离序列 -->
                    <div
                        v-if="activeTool === 'multiRingBuffer'"
                        class="sa-field"
                    >
                        <span class="sa-field-label">{{ t('spatial.multiRingDistance') }}</span>
                        <div class="sa-field-control">
                            <input
                                v-model="distancesInput"
                                type="text"
                                class="panel-input sa-control"
                                :aria-label="t('spatial.multiRingDistance')"
                                :placeholder="t('spatial.multiRingPlaceholder')"
                            />
                            <span class="sa-field-hint">{{ t('spatial.multiRingHint') }}</span>
                        </div>
                    </div>

                    <!-- 几何简化：容差 -->
                    <div
                        v-if="activeTool === 'simplify'"
                        class="sa-field"
                    >
                        <span class="sa-field-label">{{ t('spatial.simplifyTolerance') }}</span>
                        <div class="sa-field-control">
                            <input
                                v-model.number="simplifyTolerance"
                                type="number"
                                class="panel-input sa-control"
                                min="0.1"
                                max="100000"
                                step="1"
                                :aria-label="t('spatial.simplifyTolerance')"
                                :placeholder="t('spatial.simplifyPlaceholder')"
                            />
                            <span class="sa-field-hint">{{ t('spatial.simplifyHint') }}</span>
                        </div>
                    </div>

                    <!-- 渔网：网格大小 + 几何类型 + 中心点 -->
                    <template v-if="activeTool === 'fishnet'">
                        <label class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.fishnetGridSize') }}<i class="sa-required">*</i></span>
                            <input
                                v-model.number="fishnetGridSize"
                                type="number"
                                class="panel-input sa-control"
                                min="1"
                                max="1000000"
                                :placeholder="t('spatial.fishnetGridSizePlaceholder')"
                            />
                        </label>
                        <div class="sa-field">
                            <span class="sa-field-label">{{ t('spatial.fishnetGeomType') }}</span>
                            <div
                                class="panel-tabs sa-control"
                                role="group"
                                :aria-label="t('spatial.fishnetGeomType')"
                            >
                                <button
                                    type="button"
                                    class="panel-tab"
                                    :class="{ active: fishnetGeometryType === 'polygon' }"
                                    :aria-pressed="fishnetGeometryType === 'polygon'"
                                    @click="fishnetGeometryType = 'polygon'"
                                >
                                    {{ t('spatial.fishnetPolygon') }}
                                </button>
                                <button
                                    type="button"
                                    class="panel-tab"
                                    :class="{ active: fishnetGeometryType === 'line' }"
                                    :aria-pressed="fishnetGeometryType === 'line'"
                                    @click="fishnetGeometryType = 'line'"
                                >
                                    {{ t('spatial.fishnetLine') }}
                                </button>
                            </div>
                        </div>
                        <label class="sa-check">
                            <input
                                v-model="fishnetCreatePoints"
                                type="checkbox"
                            />
                            <span>{{ t('spatial.fishnetCreateCenter') }}</span>
                        </label>
                    </template>
                </div>
            </template>

            <!-- 结果：紧贴主操作上方，提交后原地可见 -->
            <div
                v-if="resultMessage"
                class="sa-result"
                :class="resultType"
                role="status"
            >
                <CheckCircle2
                    v-if="resultType === 'success'"
                    :size="14"
                />
                <AlertCircle
                    v-else
                    :size="14"
                />
                <span>{{ resultMessage }}</span>
            </div>
        </div>

        <!-- 主操作恒在底部：参数怎么增减都不用找按钮 -->
        <div class="sa-footer">
            <button
                type="button"
                class="panel-btn panel-btn-primary sa-run"
                :disabled="!canRunActive"
                @click="runActive"
            >
                <Play :size="14" />
                {{ t('spatial.executeAnalysis') }}
            </button>
            <p class="sa-hint">
                <Info :size="12" />
                <span>{{ t('spatial.resultHint') }}</span>
            </p>
        </div>
    </div>
</template>

<script lang="ts" src="./SpatialAnalysisPanel.ts"></script>

<style scoped>
.spatial-panel {
    /* 宿主把面板定位在左侧控件轨右侧（left: 68px），故可用宽度要扣掉这段偏移 */
    width: min(320px, calc(100vw - 80px));
    max-height: calc(100vh - 120px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid rgba(var(--shadow-rgb), 0.08);
    border-radius: 16px;
    background: var(--bg-primary);
    box-shadow: var(--shadow-float);
    container-type: inline-size;
    container-name: spatial-panel;
    animation: slideIn 0.2s ease-out;
}

@keyframes slideIn {
    from {
        opacity: 0;
        transform: translateX(-8px);
    }
    to {
        opacity: 1;
        transform: translateX(0);
    }
}

/* ── 头栏 ── */
.panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 10px 10px 12px;
    background: var(--brand-gradient-header);
    color: var(--text-on-brand);
    flex-shrink: 0;
}

.panel-header-lead {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.panel-title {
    font-size: 13px;
    font-weight: 600;
}

.close-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: color-mix(in srgb, var(--text-on-brand) 18%, transparent);
    color: inherit;
    cursor: pointer;
    transition: background-color 0.2s ease;
}

.close-btn:hover {
    background: color-mix(in srgb, var(--text-on-brand) 32%, transparent);
}

/* ── 工具轨：横向瓦片 ── */
.sa-tools {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    padding: 10px 12px;
    border-bottom: 1px solid rgba(var(--shadow-rgb), 0.06);
    flex-shrink: 0;
}

.sa-tool {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    min-width: 0;
    padding: 7px 4px 6px;
    border: none;
    border-radius: 12px;
    background: rgba(var(--shadow-rgb), 0.045);
    color: var(--text-secondary);
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.sa-tool:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--text-brand-dark);
}

.sa-tool.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-primary-dark);
}

.sa-tool-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 9px;
    background: var(--bg-primary);
    color: inherit;
    transition: background-color 0.2s ease, color 0.2s ease;
}

.sa-tool.active .sa-tool-icon {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.sa-tool-label {
    max-width: 100%;
    overflow: hidden;
    font-size: 11px;
    font-weight: 500;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ── 滚动主体 ── */
.panel-scroll-body {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
}

.panel-scroll-body::-webkit-scrollbar {
    width: 4px;
}

.panel-scroll-body::-webkit-scrollbar-thumb {
    background: var(--border-brand-light);
    border-radius: 4px;
}

.sa-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 16px 8px;
    color: var(--text-muted);
    font-size: 12px;
}

.sa-current {
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.sa-current-name {
    color: var(--text-primary);
    font-size: 13px;
    font-weight: 700;
}

.sa-current-desc {
    color: var(--text-muted);
    font-size: 11px;
    line-height: 1.45;
}

/* ── 参数：标签在左、控件在右 ── */
.sa-params {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.sa-field {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.sa-field-label {
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.3;
}

.sa-field-sub {
    display: block;
    color: var(--text-muted);
    font-size: 10px;
    font-weight: 500;
}

.sa-field-control {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.sa-control {
    width: 100%;
    min-width: 0;
}

.sa-field-hint {
    color: var(--text-muted);
    font-size: 11px;
    line-height: 1.4;
}

.sa-required {
    margin-left: 2px;
    color: var(--danger);
    font-style: normal;
}

.sa-check {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-left: 98px;
    color: var(--text-secondary);
    font-size: 12px;
    cursor: pointer;
}

.sa-check input {
    width: 14px;
    height: 14px;
    margin: 0;
    accent-color: var(--brand-primary);
    cursor: pointer;
}

/* ── 范围：2×2 带标签输入 + 共享框选器 ── */
.sa-bbox {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border-radius: 12px;
    background: rgba(var(--shadow-rgb), 0.035);
}

.sa-bbox-title {
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.sa-bbox-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
}

.sa-bbox-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.sa-bbox-cell span {
    color: var(--text-muted);
    font-size: 10px;
    line-height: 1.3;
}

.sa-bbox-cell .panel-input {
    width: 100%;
    min-width: 0;
}

/* 框选子组件是共享组件（建筑抓取 / 底图下载也在用），只在本面板内对齐视觉，不改其全局样式 */
.sa-bbox :deep(.extent-btn) {
    height: 28px;
    padding: 0 10px;
    border: none;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-accent-dark);
    font-size: 12px;
    transition: background-color 0.18s ease, color 0.18s ease;
}

.sa-bbox :deep(.extent-btn:hover:not(:disabled)) {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--brand-accent-dark);
}

.sa-bbox :deep(.view-btn) {
    background: rgba(var(--shadow-rgb), 0.06);
    color: var(--text-secondary);
}

.sa-bbox :deep(.view-btn:hover:not(:disabled)) {
    background: rgba(var(--shadow-rgb), 0.1);
    color: var(--text-primary);
}

.sa-bbox :deep(.clear-btn) {
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger);
}

.sa-bbox :deep(.clear-btn:hover:not(:disabled)) {
    background: rgba(var(--danger-rgb), 0.16);
    color: var(--danger);
}

.sa-bbox :deep(.hint-picking) {
    color: var(--danger);
}

.sa-bbox :deep(.hint-success) {
    color: var(--brand-accent-dark);
    font-size: 11px;
}

/* ── 结果 ── */
.sa-result {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 7px 9px;
    border-radius: 10px;
    font-size: 11px;
    font-weight: 500;
    line-height: 1.45;
}

.sa-result svg {
    flex: none;
    margin-top: 1px;
}

.sa-result.success {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.sa-result.error {
    background: rgba(var(--danger-rgb), 0.08);
    color: var(--danger);
}

/* ── 底部动作栏 ── */
.sa-footer {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-top: 1px solid rgba(var(--shadow-rgb), 0.06);
    flex-shrink: 0;
}

.sa-run {
    width: 100%;
    min-height: 34px;
    font-size: 13px;
    font-weight: 600;
}

.sa-hint {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: 0;
    color: var(--text-muted);
    font-size: 11px;
    line-height: 1.4;
}

.sa-hint svg {
    flex: none;
}

/* ── 键盘焦点环 ── */
.sa-tool:focus-visible,
.sa-run:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.close-btn:focus-visible {
    outline: 2px solid var(--text-on-brand);
    outline-offset: 2px;
}

/* ── 窄宽度档：面板自身是容器，列数随实际宽度收 ── */
@container spatial-panel (max-width: 280px) {
    .sa-tools {
        grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .sa-field {
        grid-template-columns: 76px minmax(0, 1fr);
        gap: 8px;
    }

    .sa-check {
        padding-left: 84px;
    }
}

@container spatial-panel (max-width: 220px) {
    .sa-tools {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .sa-field {
        grid-template-columns: minmax(0, 1fr);
        gap: 3px;
    }

    .sa-check {
        padding-left: 0;
    }
}

/* ── 触屏档：命中区 ≥40px ── */
@media (pointer: coarse) {
    .sa-tool {
        min-height: 56px;
    }

    .sa-run {
        min-height: 42px;
    }

    .close-btn {
        width: 32px;
        height: 32px;
    }

    .sa-bbox :deep(.extent-btn) {
        height: 40px;
        padding: 0 12px;
    }
}

/* ── 动效降级 ── */
@media (prefers-reduced-motion: reduce) {
    .spatial-panel {
        animation: none;
    }

    .sa-tool,
    .sa-tool-icon,
    .close-btn,
    .sa-run,
    .sa-bbox :deep(.extent-btn) {
        transition: none;
    }

    .sa-bbox :deep(.hint-picking) {
        animation: none;
    }
}
</style>
