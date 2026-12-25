<template>
    <div class="layer-panel-container">
        <!-- 图层目录 -->
        <div class="layer-tree-wrap card">
            <div class="card-head">
                <div class="head-left">
                    <span
                        class="title-badge"
                        aria-hidden="true"
                    >
                        <FolderTree :size="13" />
                    </span>
                    <span class="card-title">{{ t('panelUx.layerCatalog') }}</span>
                </div>
                <span
                    v-if="matchedCount"
                    class="count-pill"
                >{{ matchedCount }}</span>
            </div>
            <div
                class="layer-search-wrap"
                :class="{ focused: isSearchFocused }"
            >
                <Search
                    class="search-icon"
                    :size="14"
                />
                <input
                    v-model="searchQuery"
                    class="layer-search-input"
                    type="text"
                    :placeholder="t('panelUx.searchLayersPlaceholder')"
                    @focus="isSearchFocused = true"
                    @blur="isSearchFocused = false"
                />
                <Transition name="clear-pop">
                    <button
                        v-if="searchQuery"
                        class="search-clear"
                        type="button"
                        :aria-label="t('panelUx.clearSearch')"
                        @click="clearSearch"
                    >
                        <X :size="14" />
                    </button>
                </Transition>
            </div>
            <div
                v-if="filteredLayerTree.length"
                class="layer-tree-root"
            >
                <TOCTreeItem
                    v-for="node in filteredLayerTree"
                    :key="node.id"
                    :node="node"
                    :active-layer-id="activeLayerId"
                    :selected-layer-ids="selectedLayerIds"
                    :search-active="!!searchQuery.trim()"
                    @action="handleTreeAction"
                />
            </div>
            <div
                v-else
                class="empty"
            >
                <component
                    :is="searchQuery ? SearchX : Inbox"
                    :size="26"
                    stroke-width="1.5"
                />
                <span>{{ searchQuery ? t('panelUx.noMatchingLayers') : t('panelUx.noLayers') }}</span>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./LayerPanel.ts"></script>

<style scoped>
.layer-panel-container {
    display: flex;
    flex-direction: column;
    gap: 0;
}

.layer-tree-wrap {
    padding: var(--toc-spacing-lg);
}

.layer-tree-root {
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.card {
    border: 1px solid var(--toc-border-light);
    border-radius: var(--toc-radius-lg);
    background: var(--toc-bg-card);
    backdrop-filter: blur(8px);
    box-shadow: var(--toc-shadow-md), inset 0 1px 0 rgba(255, 255, 255, 0.3);
}

.card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--toc-spacing-md);
}

.head-left {
    display: flex;
    align-items: center;
    gap: 7px;
}

.title-badge {
    width: 22px;
    height: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    background: var(--brand-gradient);
    color: #ffffff;
    box-shadow:
        0 3px 8px rgba(var(--brand-primary-dark-rgb), 0.28),
        inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.card-title {
    font-size: var(--toc-font-md);
    font-weight: 700;
    color: var(--toc-card-title);
    letter-spacing: 0.3px;
}

.count-pill {
    font-size: var(--toc-font-xs);
    font-weight: 600;
    line-height: 15px;
    color: var(--toc-primary);
    background: var(--toc-primary-bg);
    border: 1px solid var(--toc-border-light);
    padding: 1px 8px;
    border-radius: 999px;
    font-variant-numeric: tabular-nums;
}

.layer-search-wrap {
    position: relative;
    margin-bottom: var(--toc-spacing-md);
}

.layer-search-input {
    width: 100%;
    padding: 7px 30px 7px 32px;
    border: 1px solid var(--toc-border-light);
    border-radius: 999px;
    font-size: var(--toc-font-sm);
    color: var(--toc-text-primary);
    background: var(--toc-bg-white);
    outline: none;
    transition:
        border-color var(--toc-transition-slow),
        box-shadow var(--toc-transition-slow),
        background var(--toc-transition-slow);
    box-sizing: border-box;
}

.layer-search-input:focus {
    border-color: var(--toc-primary-light);
    background: rgba(255, 255, 255, 0.95);
    box-shadow: 0 0 0 3px var(--toc-primary-bg-hover);
}

.layer-search-input::placeholder {
    color: var(--toc-text-light);
}

.search-icon {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--toc-text-light);
    pointer-events: none;
    transition: color var(--toc-transition-normal);
}

.layer-search-wrap.focused .search-icon {
    color: var(--toc-primary);
}

.search-clear {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    width: 17px;
    height: 17px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: none;
    cursor: pointer;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--toc-text-secondary);
    transition:
        background var(--toc-transition-fast),
        color var(--toc-transition-fast),
        transform var(--toc-transition-fast);
}

.search-clear:hover {
    background: rgba(var(--brand-primary-dark-rgb), 0.22);
    color: var(--toc-text-dark);
    transform: translateY(-50%) scale(1.08);
}

.clear-pop-enter-active,
.clear-pop-leave-active {
    transition:
        opacity 0.15s ease,
        transform 0.15s ease;
}

.clear-pop-enter-from,
.clear-pop-leave-to {
    opacity: 0;
    transform: translateY(-50%) scale(0.6);
}

.empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    color: var(--toc-text-muted);
    font-size: var(--toc-font-sm);
    padding: 22px var(--toc-spacing-md) 16px;
    text-align: center;
}

.empty svg {
    opacity: 0.45;
}

@media (pointer: coarse) {
    .search-clear,
    .layer-panel button {
        min-height: 40px;
        min-width: 40px;
    }
}
</style>
