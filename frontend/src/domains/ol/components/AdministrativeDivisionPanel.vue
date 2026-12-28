<template>
    <transition name="eco-panel-fade">
        <section
            v-if="visible"
            class="eco-district-panel"
            :aria-label="t('panelUx.districtPanelLabel')"
        >
            <!-- 头部：鲜艳绿色背景 -->
            <header class="eco-header">
                <div class="header-left">
                    <span class="header-icon"><Globe :size="16" /></span>
                    <h3 class="eco-title">{{ t('panelUx.districtTitle') }}</h3>
                </div>
                <button
                    class="eco-close-btn"
                    type="button"
                    :aria-label="t('panelUx.closePanel')"
                    @click="emit('close')"
                >
                    <X
                        :size="13"
                        :stroke-width="2"
                    />
                </button>
            </header>

            <!-- 搜索区 -->
            <div class="eco-search-section">
                <div class="search-input-wrapper">
                    <input
                        v-model.trim="searchKeyword"
                        class="eco-input"
                        type="text"
                        :placeholder="t('panelUx.districtSearchPlaceholder')"
                        autocomplete="off"
                    />
                    <span class="search-icon"><Search :size="14" /></span>
                </div>
                <label class="eco-year-row">
                    <span>{{ t('panelUx.year') }}</span>
                    <ThemedSelect v-model="tocStore.districtYear" class="eco-year-select" :aria-label="t('panelUx.districtYearLabel')" :options="years.map((year) => ({ value: year, label: year }))" />
                </label>
            </div>

            <!-- 数据统计：浅绿色胶囊 -->
            <div class="eco-meta-bar">
                <div
                    v-if="isRemoteSearch && remoteSearchLoading"
                    class="eco-status-tag loading"
                >
                    {{ t('panelUx.districtSearchingAll') }}
                </div>
                <div
                    v-else-if="isRemoteSearch && remoteSearchError"
                    class="eco-status-tag error"
                >
                    {{ t('panelUx.districtCrossSearchFailed') }}
                </div>
                <div
                    v-else-if="isRemoteSearch"
                    class="eco-stats"
                >
                    <span class="stat-item">{{ t('panelUx.districtCrossResults', { count: matchedNodeCount }) }}</span>
                </div>
                <div
                    v-else-if="tocStore.districtTreeLoading"
                    class="eco-status-tag loading"
                >
                    {{ t('panelUx.dataLoading') }}
                </div>
                <div
                    v-else-if="tocStore.districtTreeError"
                    class="eco-status-tag error"
                >
                    {{ t('panelUx.loadFailed') }}
                </div>
                <div
                    v-else
                    class="eco-stats"
                >
                    <span class="stat-item">{{ t('panelUx.totalCount', { count: tocStore.districtTreeTotalNodeCount }) }}</span>
                    <span class="stat-divider"></span>
                    <span class="stat-item">{{ t('panelUx.matchedCount', { count: matchedNodeCount }) }}</span>
                </div>
            </div>

            <!-- 树形内容区 -->
            <div class="eco-panel-body">
                <template v-if="isRemoteSearch">
                    <div
                        v-if="remoteSearchLoading"
                        class="eco-loading"
                        role="status"
                        aria-live="polite"
                    >
                        <div class="spinner"></div>
                        <p>{{ t('panelUx.districtSearchingAllDetail') }}</p>
                    </div>
                    <div
                        v-else-if="remoteSearchError"
                        class="eco-error-box"
                        role="status"
                    >
                        <p>{{ remoteSearchError }}</p>
                    </div>
                    <ul
                        v-else-if="remoteSearchResults.length"
                        class="eco-search-results"
                        :aria-label="t('panelUx.districtCrossResultsLabel')"
                    >
                        <li
                            v-for="result in remoteSearchResults"
                            :key="result.code"
                        >
                            <button
                                type="button"
                                class="eco-search-result"
                                :class="{ selected: selectedAdcode === result.code }"
                                @click="handleRemoteResultSelect(result)"
                            >
                                <span class="result-name">{{ result.name }} <span class="result-level">{{ getDistrictResultLevel(result) }}</span></span>
                                <span class="result-path">{{ getDistrictResultPath(result) }}</span>
                                <span class="result-code">{{ result.code }}</span>
                            </button>
                        </li>
                    </ul>
                    <div
                        v-else
                        class="eco-empty-state"
                    >
                        {{ t('panelUx.districtNoCrossMatch') }}
                    </div>
                </template>
                <div v-show="!isRemoteSearch">
                    <div
                        v-if="tocStore.districtTreeLoading"
                        class="eco-loading"
                    >
                        <div class="spinner"></div>
                        <p>{{ t('panelUx.districtLoadingTree') }}</p>
                    </div>

                    <div
                        v-else-if="tocStore.districtTreeError"
                        class="eco-error-box"
                    >
                        <p>{{ tocStore.districtTreeError }}</p>
                        <button
                            type="button"
                            class="eco-retry-btn"
                            @click="tocStore.loadDistrictTree(ASSET_BASE_URL, true)"
                        >
                            {{ t('panelUx.retry') }}
                        </button>
                    </div>

                    <template v-else>
                        <ul
                            v-if="filteredTreeData.length"
                            class="eco-tree-root"
                        >
                            <AdministrativeDivisionTreeNode
                                v-for="node in filteredTreeData"
                                :key="`${node.value}_${node.label}`"
                                :node="node"
                                :level="0"
                                :auto-expand="autoExpand"
                                :selected-adcode="selectedAdcode"
                                @select="handleNodeSelect"
                                @load-children="tocStore.loadDistrictChildren"
                            />
                        </ul>
                        <div
                            v-else
                            class="eco-empty-state"
                        >
                            {{ t('panelUx.districtNoNodeMatch') }}
                        </div>
                    </template>
                </div>
            </div>
        </section>
    </transition>
</template>

<script lang="ts" src="./AdministrativeDivisionPanel.ts"></script>

<style scoped>
/* 整个面板：DrawPanel 标准风格 */
.eco-district-panel {
    position: absolute;
    left: 80px;
    top: 100px;
    bottom: 40px;
    width: 320px;
    box-sizing: border-box;
    background: var(--panel-bg);
    border-radius: var(--panel-radius);
    box-shadow: var(--panel-shadow);
    backdrop-filter: blur(12px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.12);
    z-index: calc(var(--z-panel) + 60);
}

/* 头部：DrawPanel 标准渐变顶栏 */
.eco-header {
    flex-shrink: 0;
    background: var(--brand-gradient-header);
    padding: 10px 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: white;
}

.header-icon {
    display: flex;
    align-items: center;
}

.header-icon svg {
    color: white;
}

.header-left {
    display: flex;
    align-items: center;
    gap: 8px;
}

.eco-title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.5px;
}

.eco-close-btn {
    flex-shrink: 0;
    width: 22px;
    height: 22px;
    border: none;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.2);
    color: white;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition:
        background 0.2s,
        transform 0.15s ease;
}

.eco-close-btn:hover {
    background: rgba(255, 255, 255, 0.4);
    transform: rotate(90deg);
}

/* 搜索框：圆润、浅绿色背景 */
.eco-search-section {
    flex-shrink: 0;
    padding: 16px 16px 8px;
}

.search-input-wrapper {
    position: relative;
    display: flex;
    align-items: center;
}

.eco-input {
    width: 100%;
    height: 38px;
    background: var(--bg-brand-light);
    border: 1px solid var(--border-brand-light);
    border-radius: var(--panel-radius);
    padding: 0 35px 0 12px;
    color: var(--text-brand-dark);
    font-size: 13px;
    outline: none;

    transition: background 0.2s, border-radius 0.2s, color 0.2s, font-size 0.2s, height 0.2s, padding 0.2s, width 0.2s;
}

.eco-input:focus {
    background: #ffffff;
    border-color: var(--brand-accent);
    box-shadow: 0 0 0 3px rgba(var(--brand-accent-rgb), 0.15);
}

.search-icon {
    position: absolute;
    right: 12px;
    font-size: 14px;
    pointer-events: none;
    opacity: 1;
    color: var(--text-muted, #999);
}

/* 年份选择：五级数据按年份切换，触屏档保证 40px 触达区 */
.eco-year-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
    color: var(--text-brand);
    font-size: 12px;
}

.eco-year-row > span {
    flex-shrink: 0;
    white-space: nowrap;
}

.eco-year-select {
    flex: 1;
    min-width: 0;
}

.eco-year-select :deep(.themed-select-trigger) {
    height: 32px;
    min-height: 32px;
    padding: 0 10px;
    border: 1px solid var(--border-brand-light);
    border-radius: var(--panel-radius);
    background: var(--bg-brand-light);
    color: var(--text-brand-dark);
    font-size: 12px;
}

@media (pointer: coarse) {
    .eco-year-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 13px;
    }
}

/* 统计条：浅绿色胶囊样式 */
.eco-meta-bar {
    flex-shrink: 0;
    padding: 4px 16px 12px;
}

.eco-stats {
    background: var(--bg-brand-light);
    padding: 6px 14px;
    border-radius: 20px;
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    max-width: 100%;
    color: var(--text-brand);
    font-size: 11px;
    font-weight: bold;
}

.stat-divider {
    width: 1px;
    height: 10px;
    background: var(--border-brand-light);
}

/* 列表主体 */
.eco-panel-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    padding: 0 12px 16px;
}

/* 自定义滚动条 */
.eco-panel-body::-webkit-scrollbar {
    width: 4px;
}

.eco-panel-body::-webkit-scrollbar-thumb {
    background: var(--brand-accent);
    border-radius: 10px;
}

.eco-tree-root {
    list-style: none;
    margin: 0;
    padding: 0;
}

.eco-search-results {
    list-style: none;
    margin: 0;
    padding: 0;
}

.eco-search-result {
    display: flex;
    width: 100%;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    padding: 9px 10px;
    border: 0;
    border-radius: var(--toc-radius-md);
    background: transparent;
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
}

.eco-search-result:hover,
.eco-search-result.selected {
    background: var(--toc-bg-active);
}

.result-level { color: var(--text-brand); font-size: 10px; font-weight: 400; }

.result-name {
    font-size: 13px;
    font-weight: 600;
}

.result-path,
.result-code {
    color: var(--text-secondary);
    font-size: 11px;
}

@media (pointer: coarse) {
    .eco-search-result {
        min-height: 44px;
    }
}

/* 加载与{{ t('panelUx.retry') }}样式 */
.eco-loading {
    padding: 40px 0;
    text-align: center;
    color: var(--text-muted);
}

.eco-retry-btn {
    background: var(--brand-accent);
    color: white;
    border: none;
    padding: 6px 16px;
    border-radius: 8px;
    cursor: pointer;
    margin-top: 8px;
}

.eco-empty-state {
    text-align: center;
    color: var(--text-muted);
    padding: 40px 0;
    font-size: 13px;
}

/* 动画效果：平滑上浮 */
.eco-panel-fade-enter-active,
.eco-panel-fade-leave-active {
    transition: opacity 0.3s cubic-bezier(0.4, 0, 0.2, 1), transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
}

.eco-panel-fade-enter-from,
.eco-panel-fade-leave-to {
    opacity: 0;
    transform: translateY(20px) scale(0.98);
}

@media (pointer: coarse) {
    .eco-close-btn {
        width: 40px;
        height: 40px;
    }

    .eco-input {
        min-height: 40px;
        height: 40px;
        font-size: 14px;
    }

    .eco-retry-btn {
        min-height: 40px;
    }
}

/* 769px–900px（含多数手机横屏与窄平板）：父级 .sidebar-shell 仅 60px 宽，
   必须改为 fixed 并基于视口宽度计算，避免 width: calc(100% - 20px) 塌陷成 40px。 */
@media (max-width: 900px) {
    .eco-district-panel {
        position: fixed;
        left: calc(68px + env(safe-area-inset-left));
        top: calc(68px + env(safe-area-inset-top));
        bottom: calc(12px + env(safe-area-inset-bottom));
        width: min(340px, calc(100vw - 80px - env(safe-area-inset-left) - env(safe-area-inset-right)));
        max-width: calc(100vw - 80px - env(safe-area-inset-left) - env(safe-area-inset-right));
        max-height: calc(100dvh - 80px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    }
}

/* 手机横屏 / 短高触控视口：收紧头部与内边距，搜索与年份并排，保留充足列表滚动高度。
   限定 pointer: coarse，避免短高的桌面浏览器窗口（无侧栏）也被切到 fixed + 400px 布局。 */
@media (max-height: 560px) and (pointer: coarse) {
    .eco-district-panel {
        position: fixed;
        left: calc(68px + env(safe-area-inset-left));
        top: calc(68px + env(safe-area-inset-top));
        bottom: calc(8px + env(safe-area-inset-bottom));
        width: min(400px, calc(100vw - 80px - env(safe-area-inset-left) - env(safe-area-inset-right)));
        max-width: calc(100vw - 80px - env(safe-area-inset-left) - env(safe-area-inset-right));
        max-height: calc(100dvh - 76px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    }

    .eco-header {
        padding: 4px 8px 4px 10px;
    }

    .eco-search-section {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px 6px;
    }

    .search-input-wrapper {
        flex: 1;
        min-width: 0;
    }

    .eco-year-row {
        flex: none;
        margin-top: 0;
        width: 132px;
        gap: 4px;
    }

    .eco-meta-bar {
        padding: 0 10px 6px;
    }

    .eco-stats {
        padding: 4px 10px;
    }

    .eco-panel-body {
        padding: 0 8px 8px;
    }

    .eco-loading,
    .eco-empty-state {
        padding: 16px 0;
    }
}

/* 窄屏无侧边栏时左右各留 10px + 安全区，占满可用宽度。 */
@media (max-width: 768px) {
    .eco-district-panel {
        position: fixed;
        left: calc(10px + env(safe-area-inset-left));
        right: calc(10px + env(safe-area-inset-right));
        top: calc(68px + env(safe-area-inset-top));
        bottom: calc(10px + env(safe-area-inset-bottom));
        width: auto;
        max-width: none;
    }
}
</style>
