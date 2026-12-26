<template>
    <div class="panel-shell building-panel">
        <!-- 合规确认对话框：首次抓取前弹出，会话内确认一次（写 sessionStorage） -->
        <Teleport to="body">
            <div
                v-if="complianceDialogOpen"
                class="bf-dialog-backdrop"
                role="presentation"
                @click.self="resolveComplianceDialog(false)"
            >
                <section
                    class="bf-dialog"
                    role="dialog"
                    aria-modal="true"
                    :aria-labelledby="complianceDialogTitleId"
                >
                    <h3
                        :id="complianceDialogTitleId"
                        class="bf-dialog-title"
                    >
                        {{ t('shell.buildings.complianceTitle') }}
                    </h3>
                    <p class="bf-dialog-message">
                        {{ t('shell.buildings.compliancePopup') }}
                    </p>
                    <div class="bf-dialog-actions">
                        <button
                            type="button"
                            class="panel-btn panel-btn-ghost"
                            @click="resolveComplianceDialog(false)"
                        >
                            {{ t('shell.buildings.complianceCancel') }}
                        </button>
                        <button
                            type="button"
                            class="panel-btn panel-btn-primary"
                            @click="resolveComplianceDialog(true)"
                        >
                            {{ t('shell.buildings.complianceContinue') }}
                        </button>
                    </div>
                </section>
            </div>
        </Teleport>

        <div class="panel-header-bar">
            <span class="panel-header-icon">
                <Building2 :size="16" />
            </span>
            <div class="panel-header-text">
                <div class="panel-header-title">{{ isVectorSource ? t('shell.buildings.vectorTitle') : t('shell.buildings.title') }}</div>
                <div class="panel-header-subtitle">{{ isVectorSource
                    ? t('shell.buildings.vectorSubtitle', { engine: engineLabel })
                    : t('shell.buildings.subtitle', { engine: engineLabel }) }}</div>
            </div>
            <button
                type="button"
                class="panel-header-close"
                :aria-label="t('shell.buildings.close')"
                :title="t('shell.buildings.close')"
                @click="$emit('close')"
            >
                <X :size="14" />
            </button>
        </div>

        <!-- ① 数据源：从哪抓 -->
        <section class="panel-surface bf-surface">
            <div class="bf-surface-head">
                <span class="panel-surface-title">
                    <i class="bf-dot"></i>
                    {{ t('shell.buildings.sectionSource') }}
                </span>
            </div>
            <div
                class="panel-tabs bf-source-tabs"
                role="group"
                :aria-label="t('shell.buildings.sectionSource')"
            >
                <button
                    type="button"
                    class="panel-tab"
                    data-s="tencent"
                    :class="{ active: source === 'tencent' }"
                    :aria-pressed="source === 'tencent'"
                    :disabled="isFetching"
                    @click="source = 'tencent'"
                >
                    <Building2 :size="13" />
                    {{ t('shell.buildings.sourceTencent') }}
                </button>
                <button
                    type="button"
                    class="panel-tab"
                    data-s="amap"
                    :class="{ active: source === 'amap' }"
                    :aria-pressed="source === 'amap'"
                    :disabled="isFetching"
                    @click="source = 'amap'"
                >
                    <MapIcon :size="13" />
                    {{ t('shell.buildings.sourceAmap') }}
                </button>
                <button
                    type="button"
                    class="panel-tab"
                    data-s="tianditu"
                    :class="{ active: source === 'tianditu' }"
                    :aria-pressed="source === 'tianditu'"
                    :disabled="isFetching"
                    @click="source = 'tianditu'"
                >
                    <Layers :size="13" />
                    {{ t('shell.buildings.sourceTianditu') }}
                </button>
            </div>
            <div class="panel-desc">
                {{ isAmap ? t('shell.buildings.sourceDescAmap') : (isTianditu ? t('shell.buildings.sourceDescTianditu') : t('shell.buildings.sourceDescTencent')) }}
            </div>
            <!-- 临时凭证（可选）：留空即用管理端 L2 配置。腾讯当前无需凭证，整块不渲染，避免"填了也不生效"的假字段。
                 刻意不用 type="password" —— Chrome 密码管理器对 password 字段忽略
                 autocomplete="off"，会把本 origin 保存的登录密码自动填入（凭据库按 origin
                 索引，与会话身份无关，游客态下同样会填管理员密码），该值曾以 ?key= / ?tk=
                 明文发往第三方。改用 text + CSS 遮蔽后，密码管理器不再将其识别为凭据框。 -->
            <label
                v-if="source !== 'tencent'"
                class="panel-field bf-token-field"
            >
                <span>{{ isTianditu ? t('shell.buildings.tiandituTk') : t('shell.buildings.amapKey') }}</span>
                <input
                    v-model="sourceCredential"
                    type="text"
                    class="bf-credential-input"
                    :name="`map-source-credential-${source}`"
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="off"
                    spellcheck="false"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-bwignore="true"
                    :placeholder="isTianditu
                        ? t('shell.buildings.tiandituTkPlaceholder')
                        : t('shell.buildings.amapKeyPlaceholder')"
                />
            </label>
        </section>

        <!-- ② 范围：抓哪里（地图框选优先，手工输入精修） -->
        <section class="panel-surface bf-surface">
            <div class="bf-surface-head">
                <span class="panel-surface-title">
                    <i class="bf-dot"></i>
                    {{ t('shell.buildings.range') }}
                </span>
            </div>
            <!-- 框选：OL 用 DragBox 自包含组件，Cesium 用三维拾取镜像版 -->
            <ExtentPicker
                v-if="activeEngine !== 'cesium'"
                ref="extentPickerRef"
                :active="isExtentPickerActive"
                :disabled="isFetching"
                @extent-change="onExtentPicked"
                @extent-clear="clearFormBbox"
            />
            <CesiumExtentPicker
                v-else
                ref="extentPickerRef"
                :active="isExtentPickerActive"
                :get-viewer="getCesiumViewer"
                :get-cesium="getCesium"
                :disabled="isFetching"
                @extent-change="onExtentPicked"
                @extent-clear="clearFormBbox"
            />
            <div class="panel-grid bf-bbox-grid">
                <label class="panel-field">
                    <span>{{ t('shell.buildings.minLng') }}</span>
                    <input
                        v-model="form.minLng"
                        type="number"
                        step="0.0001"
                        placeholder="112.00"
                    />
                </label>
                <label class="panel-field">
                    <span>{{ t('shell.buildings.minLat') }}</span>
                    <input
                        v-model="form.minLat"
                        type="number"
                        step="0.0001"
                        placeholder="32.00"
                    />
                </label>
                <label class="panel-field">
                    <span>{{ t('shell.buildings.maxLng') }}</span>
                    <input
                        v-model="form.maxLng"
                        type="number"
                        step="0.0001"
                        placeholder="112.05"
                    />
                </label>
                <label class="panel-field">
                    <span>{{ t('shell.buildings.maxLat') }}</span>
                    <input
                        v-model="form.maxLat"
                        type="number"
                        step="0.0001"
                        placeholder="32.05"
                    />
                </label>
            </div>
            <div class="bf-zoom-row">
                <span class="bf-row-label">{{ t('shell.buildings.zoom') }}</span>
                <div
                    v-if="!isAmap"
                    class="panel-tabs bf-zoom-tabs"
                    role="group"
                    :aria-label="t('shell.buildings.zoom')"
                >
                    <button
                        v-for="z in zoomOptions"
                        :key="z"
                        type="button"
                        class="panel-tab"
                        :class="{ active: zoom === z }"
                        :aria-pressed="zoom === z"
                        :disabled="isFetching"
                        @click="zoom = z"
                    >
                        z{{ z }}
                    </button>
                </div>
                <span
                    v-else
                    class="bf-zoom-fixed"
                >z14（{{ t('shell.buildings.zoomFixed') }}）</span>
            </div>
        </section>

        <!-- ③ 矢量图层：抓什么（天地图/高德全量源渲染） -->
        <section
            v-if="isVectorSource"
            class="panel-surface bf-surface"
        >
            <div class="bf-surface-head">
                <span class="panel-surface-title">
                    <i class="bf-dot"></i>
                    {{ vectorLayersTitle }}
                </span>
                <span class="bf-count">{{ t('shell.buildings.vectorLayersCount', { count: selectedLayerList.length, total: vectorLayerOptions.length }) }}</span>
            </div>
            <label class="bf-switch-row">
                <span class="bf-switch-label">{{ t('shell.buildings.vectorLayersAll') }}</span>
                <input
                    type="checkbox"
                    class="bf-switch"
                    :checked="allVectorLayersChecked"
                    :disabled="isFetching"
                    @change="toggleAllVectorLayers"
                />
            </label>
            <div
                class="bf-layer-grid"
                role="group"
                :aria-label="t('shell.buildings.vectorLayers')"
            >
                <label
                    v-for="opt in vectorLayerOptions"
                    :key="opt.value"
                    class="bf-layer-chip"
                    :class="{ active: selectedLayerList.includes(opt.value) }"
                    :title="`${opt.label}｜${opt.desc}`"
                >
                    <input
                        type="checkbox"
                        class="bf-layer-check"
                        :value="opt.value"
                        :checked="selectedLayerList.includes(opt.value)"
                        :disabled="isFetching"
                        @change="toggleVectorLayer(opt.value)"
                    />
                    <span class="bf-layer-code">{{ opt.value }}</span>
                    <span class="bf-layer-name">{{ vectorLayerLabel(opt.value) }}</span>
                </label>
            </div>
            <div
                v-if="!selectedLayerList.length"
                class="bf-layer-hint"
            >
                {{ vectorLayersEmptyText }}
            </div>
        </section>

        <!-- ④ 抓取：合规前置 → 估算 → 动作 → 进度 / 错误 / 结果 -->
        <section class="panel-surface bf-surface">
            <div class="bf-surface-head">
                <span class="panel-surface-title">
                    <i class="bf-dot"></i>
                    {{ t('shell.buildings.sectionFetch') }}
                </span>
            </div>
            <div class="bf-compliance">
                <label class="bf-compliance-check">
                    <input
                        v-model="complianceAccepted"
                        type="checkbox"
                    />
                    <span>{{ t('shell.buildings.complianceAgree') }}</span>
                </label>
                <ul class="bf-compliance-list">
                    <li>{{ t('shell.buildings.complianceRuleAuth') }}</li>
                    <li>{{ t('shell.buildings.complianceRuleBulk') }}</li>
                    <li>{{ t('shell.buildings.complianceRuleNoBypass') }}</li>
                    <li>{{ t('shell.buildings.complianceRuleTerms') }}</li>
                </ul>
            </div>

            <div
                v-if="estimate"
                class="bf-estimate"
            >
                {{ t('shell.buildings.estimate', { tiles: estimate.tiles, batches: estimate.batches, seconds: estimate.seconds }) }}
            </div>

            <div class="panel-actions bf-actions">
                <button
                    v-if="!isFetching"
                    type="button"
                    class="panel-btn panel-btn-primary"
                    :disabled="!canFetch"
                    @click="onFetch"
                >
                    <Building2 :size="14" />
                    {{ isVectorSource ? t('shell.buildings.vectorFetch') : t('shell.buildings.fetch') }}
                </button>
                <button
                    v-else
                    type="button"
                    class="panel-btn panel-btn-danger"
                    @click="cancel"
                >
                    <X :size="14" />
                    {{ t('shell.buildings.cancel') }}
                </button>
            </div>

            <div
                v-if="isFetching"
                class="bf-progress"
            >
                <div class="panel-progress-track">
                    <div
                        class="panel-progress-fill"
                        :style="{ width: progressPercent + '%' }"
                    ></div>
                </div>
                <div class="bf-progress-meta">
                    <span class="panel-progress-text">
                        {{ t('shell.buildings.progress', { done: progress.done, total: progress.total, count: progress.count }) }}
                    </span>
                    <span class="bf-progress-percent">{{ progressPercent }}%</span>
                </div>
            </div>

            <div
                v-if="errorText"
                class="panel-error"
            >
                <TriangleAlert :size="14" />
                <span>{{ errorText }}</span>
            </div>

            <div
                v-if="status === 'done' && result"
                class="bf-result"
            >
                <div class="bf-result-head">
                    <CircleCheck :size="14" />
                    <span class="panel-result-text">
                        {{ isVectorResult
                            ? t('shell.buildings.vectorResult', { count: result.featureCount, seconds: (result.elapsedMs / 1000).toFixed(1), layers: vectorLayerCount })
                            : t('shell.buildings.result', { count: result.featureCount, seconds: (result.elapsedMs / 1000).toFixed(1) }) }}
                    </span>
                </div>
                <!-- 全量分层明细：每层要素数（供用户核对各层产出，层数由字典决定） -->
                <ul
                    v-if="isVectorResult"
                    class="bf-layer-stats"
                >
                    <li
                        v-for="(_stat, code) in result.layerStats"
                        :key="code"
                    >
                        <span class="bf-stat-name">{{ code }} · {{ vectorLayerLabel(code) }}</span>
                        <span class="bf-stat-count">{{ layerFeatureCount(code) }}</span>
                    </li>
                </ul>
                <div
                    v-if="!result.featureCount"
                    class="bf-empty"
                >
                    {{ t('shell.buildings.empty') }}
                </div>
                <div class="panel-actions">
                    <button
                        type="button"
                        class="panel-btn panel-btn-ghost"
                        @click="downloadResult"
                    >
                        <Download :size="14" />
                        {{ t('shell.buildings.download') }}
                    </button>
                </div>
            </div>
        </section>

        <div class="panel-note">
            {{ isAmap ? t('shell.buildings.disclaimerAmap') : (isTianditu ? t('shell.buildings.disclaimerTianditu') : t('shell.buildings.disclaimer')) }}
        </div>
    </div>
</template>

<script lang="ts" src="./BuildingFetchPanel.ts"></script>

<style scoped>
/* 共享骨架见 assets/tool-panel-theme.css；此处仅保留建筑抓取特有样式 */

.building-panel {
    height: 100%;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    container-type: inline-size;
    container-name: building-panel;
    background:
        linear-gradient(
            180deg,
            rgba(var(--brand-primary-rgb), 0.07) 0%,
            rgba(var(--brand-primary-rgb), 0.025) 100%
        ),
        var(--bg-primary);
}

/* ── 表面小节 ── */
.bf-surface {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px 14px;
}

/* 纵向 flex 子项默认 min-width:auto，窄侧栏下会被内容固有宽度撑破，统一收窄 */
.bf-surface > * {
    min-width: 0;
}

.bf-surface-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.bf-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
}

/* ── 数据源 ── */
.bf-source-tabs .panel-tab {
    white-space: nowrap;
}

/* 凭证框遮蔽：用 text + CSS 文本遮蔽替代 type="password"。
   password 类型会被浏览器密码管理器强行填充（autocomplete="off" 对其无效），
   改为 text 后不再被识别为登录凭据框；Firefox 不支持该属性，退化为明文显示。 */
.bf-credential-input {
    -webkit-text-security: disc;
    letter-spacing: 1px;
}

/* ── 范围 ── */
.bf-bbox-grid {
    gap: 8px;
}

/* 栅格列默认 min-width:auto，数字输入框的固有宽度会把窄侧栏撑破，这里显式收窄 */
.bf-bbox-grid .panel-field {
    min-width: 0;
}

.bf-bbox-grid input {
    width: 100%;
    min-width: 0;
}

.bf-zoom-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}

.bf-row-label {
    flex-shrink: 0;
    color: var(--text-secondary);
    font-size: 11px;
}

.bf-zoom-tabs {
    flex: 1;
    max-width: 220px;
}

.bf-zoom-tabs .panel-tab {
    padding: 5px 4px;
    font-variant-numeric: tabular-nums;
}

.bf-zoom-fixed {
    flex: 1;
    max-width: 220px;
    padding: 5px 10px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--text-brand-dark);
    font-size: 11px;
    line-height: 1.5;
    text-align: center;
}

/* 框选子组件是共享组件（空间分析 / 底图下载也在用），只在本面板内对齐视觉，不改其全局样式 */
.bf-surface :deep(.extent-btn) {
    height: 30px;
    padding: 0 10px;
    border: none;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-accent-dark);
    font-size: 12px;
    transition: background-color 0.18s ease, color 0.18s ease;
}

.bf-surface :deep(.extent-btn:hover:not(:disabled)) {
    background: rgba(var(--brand-primary-rgb), 0.18);
    color: var(--brand-accent-dark);
}

.bf-surface :deep(.view-btn) {
    background: rgba(var(--shadow-rgb), 0.06);
    color: var(--text-secondary);
}

.bf-surface :deep(.view-btn:hover:not(:disabled)) {
    background: rgba(var(--shadow-rgb), 0.1);
    color: var(--text-primary);
}

.bf-surface :deep(.clear-btn) {
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger);
}

.bf-surface :deep(.clear-btn:hover:not(:disabled)) {
    background: rgba(var(--danger-rgb), 0.16);
    color: var(--danger);
}

.bf-surface :deep(.hint-picking) {
    color: var(--danger);
}

.bf-surface :deep(.hint-success) {
    color: var(--brand-accent-dark);
    font-size: 11px;
}

/* ── 矢量图层 ── */
.bf-count {
    flex-shrink: 0;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-accent-dark);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
}

.bf-switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 28px;
    cursor: pointer;
}

.bf-switch-label {
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 500;
}

.bf-switch {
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
    transition: background-color 0.18s ease;
}

.bf-switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 3px rgba(var(--shadow-rgb), 0.28);
    transition: left 0.18s ease;
}

.bf-switch:checked {
    background: var(--brand-gradient);
}

.bf-switch:checked::after {
    left: 18px;
}

.bf-switch:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.bf-layer-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
    gap: 6px;
}

.bf-layer-chip {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 4px 8px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb), 0.045);
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.3;
    cursor: pointer;
    transition: background-color 0.16s ease, color 0.16s ease;
}

.bf-layer-chip:hover {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.bf-layer-chip.active {
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--text-brand-dark);
}

.bf-layer-chip:focus-within {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

/* 勾选框保留在 DOM 里（label 激活 + 键盘可达），仅视觉隐藏，状态由 chip 自身表达 */
.bf-layer-check {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    opacity: 0;
    pointer-events: none;
}

.bf-layer-code {
    flex-shrink: 0;
    min-width: 26px;
    padding: 1px 4px;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb), 0.08);
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 700;
    text-align: center;
}

.bf-layer-chip.active .bf-layer-code {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.bf-layer-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.bf-layer-hint {
    color: var(--danger);
    font-size: 11px;
    line-height: 1.5;
}

/* ── 合规与抓取 ── */
.bf-compliance {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 12px;
    background: rgba(var(--shadow-rgb), 0.04);
}

.bf-compliance-check {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    color: var(--text-primary);
    font-size: 12px;
    line-height: 1.5;
    cursor: pointer;
}

.bf-compliance-check input {
    flex-shrink: 0;
    margin: 2px 0 0;
    accent-color: var(--brand-primary);
}

.bf-compliance-list {
    margin: 0;
    padding-left: 18px;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.6;
}

.bf-estimate {
    padding: 6px 10px;
    border-radius: 10px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--text-brand-dark);
    font-size: 11px;
    line-height: 1.5;
}

.bf-actions .panel-btn {
    flex: 1;
    min-height: 36px;
}

.bf-progress {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.bf-progress-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
}

.bf-progress-meta .panel-progress-text {
    margin-top: 0;
}

.bf-progress-percent {
    flex-shrink: 0;
    color: var(--brand-accent-dark);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

/* ── 结果 ── */
.bf-result {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 12px;
    background: rgba(var(--brand-primary-rgb), 0.06);
}

.bf-result-head {
    display: flex;
    align-items: flex-start;
    gap: 6px;
}

.bf-result-head svg {
    flex-shrink: 0;
    margin-top: 2px;
    color: var(--brand-accent-dark);
}

.bf-layer-stats {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 2px 12px;
    margin: 0;
    padding: 0;
    list-style: none;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.5;
}

.bf-layer-stats li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
}

.bf-stat-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.bf-stat-count {
    flex-shrink: 0;
    color: var(--text-brand-dark);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
}

.bf-empty {
    color: var(--text-secondary);
    font-size: 11px;
}

/* ── 合规对话框 ── */
.bf-dialog-backdrop {
    position: fixed;
    z-index: var(--z-modal-high);
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(var(--shadow-rgb), 0.46);
}

.bf-dialog {
    width: min(440px, 100%);
    border: 0;
    border-radius: 16px;
    background: var(--toc-bg-dialog);
    box-shadow: var(--toc-shadow-dialog);
    padding: 18px;
}

.bf-dialog-title {
    margin: 0 0 10px;
    color: var(--toc-text-primary);
    font-size: 16px;
}

.bf-dialog-message {
    margin: 0;
    color: var(--toc-text-secondary);
    font-size: 12px;
    line-height: 1.7;
    white-space: pre-line;
}

.bf-dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 18px;
}

/* ── 窄侧栏：数据源分段隐藏图标，三等分更从容 ── */
@container building-panel (max-width: 280px) {
    .bf-source-tabs svg {
        display: none;
    }
}

/* ── 触屏：可点击目标 ≥40px ── */
@media (pointer: coarse) {
    .bf-source-tabs .panel-tab,
    .bf-zoom-tabs .panel-tab {
        min-height: 40px;
    }

    .bf-layer-chip {
        min-height: 40px;
    }

    .bf-switch-row {
        min-height: 40px;
    }

    .bf-actions .panel-btn {
        min-height: 44px;
    }

    .bf-surface :deep(.extent-btn) {
        height: 40px;
        padding: 0 12px;
    }
}

/* ── 动效降级 ── */
@media (prefers-reduced-motion: reduce) {
    .building-panel .panel-tab,
    .building-panel .panel-btn,
    .building-panel .panel-progress-fill,
    .bf-layer-chip,
    .bf-switch,
    .bf-switch::after,
    .bf-surface :deep(.extent-btn) {
        transition: none;
    }

    .bf-surface :deep(.hint-picking) {
        animation: none;
    }
}
</style>
