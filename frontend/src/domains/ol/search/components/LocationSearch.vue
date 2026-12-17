<template>
    <div
        ref="rootRef"
        class="location-search"
    >
        <form
            class="search-form"
            @submit.prevent="handleSubmit"
        >
            <input
                ref="searchInputRef"
                v-model.trim="keywords"
                class="search-input"
                type="text"
                :placeholder="placeholder"
                :aria-expanded="hasCachedResults ? resultsExpanded : undefined"
                @focus="handleInputFocus"
                @click="handleInputClick"
                @keydown.esc="handleCollapseShortcut"
            />
            <button
                v-if="keywords"
                class="search-clear-btn"
                type="button"
                :aria-label="t('search.clearKeywords')"
                :title="t('search.clearKeywords')"
                @click.stop="clearSearch"
            >
                <clear-icon
                    :size="14"
                    :stroke-width="2"
                />
            </button>
            <div class="search-action">
                <button
                    class="service-pill-btn"
                    type="button"
                    :aria-expanded="showServiceMenu"
                    :aria-label="t('search.switchProvider', { provider: currentServiceShortLabel })"
                    :title="t('search.switchProvider', { provider: currentServiceOption.label || currentServiceShortLabel })"
                    @click.stop="toggleServiceMenu"
                >
                    <span class="service-pill-label">{{ currentServiceShortLabel }}</span>
                    <chevron-down-icon
                        class="service-pill-arrow"
                        :class="{ 'is-open': showServiceMenu }"
                        :size="12"
                        :stroke-width="2.2"
                    />
                </button>
                <button
                    class="search-btn"
                    type="submit"
                    aria-label="搜索"
                    title="搜索"
                >
                    <span class="btn-icon">
                        <search-icon
                            :size="15"
                            :stroke-width="2.1"
                        />
                    </span>
                </button>
                <div
                    v-if="showServiceMenu"
                    class="service-menu"
                    role="menu"
                >
                    <div class="service-menu-header">{{ t('search.providerMenuTitle') }}</div>
                    <ul class="service-menu-list">
                        <li
                            v-for="item in services"
                            :key="item.value"
                            role="menuitemradio"
                            :aria-checked="item.value === service"
                            :class="{ 'is-active': item.value === service }"
                            @click="handleServicePick(item.value)"
                        >
                            <div class="service-option-copy">
                                <span class="service-option-title">{{ item.label }}</span>
                                <span
                                    v-if="item.desc"
                                    class="service-option-desc"
                                >
                                    {{ item.desc }}
                                </span>
                            </div>
                            <check-icon
                                v-if="item.value === service"
                                class="service-option-check"
                                :size="14"
                                :stroke-width="2.4"
                            />
                        </li>
                    </ul>
                </div>
            </div>
        </form>

        <!-- 搜索骨架态：与正式结果卡片同构，加载完成时高度与视觉不跳变 -->
        <div
            v-if="loading"
            class="search-results-card"
            role="status"
            aria-busy="true"
            :aria-label="t('search.searching')"
        >
            <div class="results-header results-header--skeleton">
                <span class="sk sk-pill sk-provider"></span>
                <span class="sk sk-pill sk-quota"></span>
            </div>
            <ul class="result-list result-list--skeleton">
                <li
                    v-for="i in 3"
                    :key="`sk-poi-${i}`"
                    aria-hidden="true"
                >
                    <div class="sk-row">
                        <span
                            class="sk sk-line"
                            :style="{ width: `${64 - i * 8}%` }"
                        ></span>
                        <span class="sk sk-pill poi-sk-id"></span>
                    </div>
                    <span
                        class="sk sk-line-sm"
                        :style="{ width: `${88 - i * 6}%` }"
                    ></span>
                </li>
            </ul>
        </div>

        <!-- 统一结果浮层卡片：汇聚服务源摘要、配额提示、结果清单与分页 -->
        <div
            v-else-if="showResultsPanel"
            class="search-results-card"
        >
            <div
                v-if="searched && !items.length"
                class="status empty"
            >
                <div class="empty-icon-wrap">
                    <map-pin-off-icon
                        :size="20"
                        :stroke-width="1.8"
                    />
                </div>
                <div class="empty-title">{{ t('search.noResults') }}</div>
                <div class="empty-hint">{{ t('search.emptyHint') }}</div>
            </div>

            <template v-else-if="items.length">
                <div class="results-header">
                    <div class="results-summary">
                        <span class="provider-badge">{{ currentServiceShortLabel }}</span>
                        <span class="results-count">{{ t('search.resultCount', { count: total || items.length }) }}</span>
                    </div>
                    <div class="results-header-actions">
                        <div
                            v-if="searched"
                            class="search-quota-chip"
                        >
                            <span class="quota-label">{{ t('search.lastSearch') }}</span>
                            <span class="quota-cost">{{ lastSearchCost > 0 ? `-${lastSearchCost}` : '—' }}</span>
                            <span class="quota-separator">·</span>
                            <span class="quota-label">{{ t('search.remaining') }}</span>
                            <span class="quota-remaining">{{ quotaRemaining }}</span>
                        </div>
                        <button
                            class="results-collapse-btn"
                            type="button"
                            :aria-label="t('search.collapseResults')"
                            :title="t('search.collapseResults')"
                            @click.stop="collapseResultsPanel"
                        >
                            <chevron-up-icon
                                :size="14"
                                :stroke-width="2.2"
                            />
                        </button>
                    </div>
                </div>

                <ul class="result-list">
                    <li
                        v-for="(item, index) in items"
                        :key="`${item.id || item.display_name || item.name}_${index}`"
                        :class="{ 'is-selected': isResultSelected(item, index) }"
                        @click="handleSelectResult(item, index)"
                    >
                        <div class="result-marker">
                            <check-icon
                                v-if="isResultSelected(item, index)"
                                :size="14"
                                :stroke-width="2.4"
                            />
                            <map-pin-icon
                                v-else
                                :size="14"
                                :stroke-width="2"
                            />
                        </div>
                        <div class="result-body">
                            <div class="result-head">
                                <div class="name">{{ item.name || item.display_name }}</div>
                                <span
                                    v-if="formatDistance(item)"
                                    class="distance-badge"
                                >
                                    {{ formatDistance(item) }}
                                </span>
                            </div>
                            <div class="address">{{ item.address || item.display_name || t('search.noAddress') }}</div>
                            <div
                                v-if="resolvePoiId(item)"
                                class="result-meta"
                            >
                                <span class="poi-id-chip">ID {{ resolvePoiId(item) }}</span>
                                <button
                                    class="copy-poi-btn"
                                    :class="{ 'is-copied': copiedPoiId === resolvePoiId(item) }"
                                    type="button"
                                    @click.stop="copyPoiId(item)"
                                >
                                    <check-icon
                                        v-if="copiedPoiId === resolvePoiId(item)"
                                        :size="11"
                                        :stroke-width="2.4"
                                    />
                                    <copy-icon
                                        v-else
                                        :size="11"
                                        :stroke-width="2"
                                    />
                                    <span>{{ copiedPoiId === resolvePoiId(item) ? t('chat.copied') : t('search.copyIdShort') }}</span>
                                </button>
                            </div>
                        </div>
                    </li>
                </ul>

                <div
                    v-if="totalPages > 1"
                    class="results-footer pagination"
                >
                    <button
                        class="page-btn"
                        type="button"
                        :disabled="page <= 1"
                        @click="changePage(page - 1)"
                    >
                        <chevron-left-icon
                            :size="14"
                            :stroke-width="2.2"
                        />
                        <span>{{ t('search.prevPage') }}</span>
                    </button>
                    <span class="page-text">{{ page }} / {{ totalPages }}</span>
                    <button
                        class="page-btn"
                        type="button"
                        :disabled="page >= totalPages"
                        @click="changePage(page + 1)"
                    >
                        <span>{{ t('search.nextPage') }}</span>
                        <chevron-right-icon
                            :size="14"
                            :stroke-width="2.2"
                        />
                    </button>
                </div>
            </template>
        </div>
    </div>
</template>

<script lang="ts" src="./LocationSearch.ts"></script>

<style scoped>
.location-search {
    width: 100%;
    padding-bottom: 1%;
}

.search-form {
    display: flex;
    gap: 4px;
    align-items: center;
    flex-wrap: nowrap;
}

.search-input {
    flex: 1;
    min-width: 0;
    border: 0;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 13px;
    color: var(--text-primary);
    background: var(--bg-primary);
    transition: box-shadow 0.15s ease;
}

.search-input:focus {
    outline: none;
    box-shadow: 0 0 0 1.5px var(--brand-primary);
}

.search-clear-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    flex-shrink: 0;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;
}

.search-clear-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.search-clear-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.search-action {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
}

.service-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 28px;
    padding: 0 7px;
    border: 0;
    border-radius: 6px;
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.09);
    color: var(--brand-primary-dark);
    font-size: 11.5px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    white-space: nowrap;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;
}

.service-pill-btn:hover {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.16);
}

.service-pill-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

.service-pill-arrow {
    transition: transform 0.16s ease;
}

.service-pill-arrow.is-open {
    transform: rotate(180deg);
}

.search-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 6px;
    padding: 6px 10px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    cursor: pointer;
    font-size: 13px;
    font-weight: 500;
    box-shadow: 0 1px 2px rgba(var(--brand-primary-dark-rgb, 46, 125, 50), 0.22);
    transition:
        filter 0.15s ease,
        transform 0.12s ease;
}

.search-btn:hover {
    filter: brightness(1.06);
}

.search-btn:active {
    transform: scale(0.95);
}

.btn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
}

.service-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    min-width: 210px;
    padding: 6px;
    background: var(--bg-primary);
    border: 0;
    border-radius: 10px;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07),
        0 12px 28px -8px rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
    z-index: var(--z-local-search);
}

.service-menu-header {
    padding: 4px 8px 6px;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
    letter-spacing: 0.02em;
}

.service-menu-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.service-menu-list li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-radius: 7px;
    padding: 7px 9px;
    color: var(--text-brand-dark);
    cursor: pointer;
    transition: background-color 0.14s ease;
}

.service-menu-list li:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.service-menu-list li.is-active {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.1);
}

.service-option-copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.service-option-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-brand-dark);
}

.service-option-desc {
    font-size: 11px;
    color: var(--text-secondary);
}

.service-option-check {
    color: var(--brand-primary-dark);
    flex-shrink: 0;
}

/* ===== 统一搜索结果浮层卡片 ===== */
.search-results-card {
    margin-top: 6px;
    border: 0;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.97);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07),
        0 14px 30px -12px rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
    overflow: hidden;
}

.results-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 7px 10px;
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.055);
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.results-header--skeleton {
    padding: 9px 10px;
}

.sk-provider {
    width: 72px;
    height: 16px;
    border-radius: 6px;
}

.sk-quota {
    width: 96px;
    height: 16px;
    border-radius: 6px;
}

.results-summary {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.provider-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.14);
    color: var(--brand-primary-dark);
    font-size: 10.5px;
    font-weight: 700;
    line-height: 1.2;
    white-space: nowrap;
}

.results-count {
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}

.results-header-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.search-quota-chip {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10.5px;
    color: var(--text-secondary);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}

.quota-label {
    color: var(--text-secondary);
}

.quota-cost {
    color: var(--danger-dark);
    font-weight: 700;
}

.quota-separator {
    color: rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
}

.quota-remaining {
    color: var(--text-brand-dark);
    font-weight: 700;
}

.results-collapse-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    flex-shrink: 0;
    transition:
        background-color 0.14s ease,
        color 0.14s ease;
}

.results-collapse-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.status.empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 4px;
    padding: 18px 14px;
    color: var(--text-secondary);
}

.empty-icon-wrap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    color: var(--text-secondary);
    margin-bottom: 2px;
}

.empty-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-brand-dark);
}

.empty-hint {
    font-size: 11.5px;
    color: var(--text-secondary);
}

.result-list {
    list-style: none;
    margin: 0;
    padding: 4px;
    max-height: 236px;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.18) transparent;
}

.result-list--skeleton {
    padding: 6px;
}

.result-list--skeleton li {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px 10px;
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.result-list--skeleton li:last-child {
    border-bottom: none;
}

/* ID 胶囊占位：对齐 .poi-id-chip 宽度 */
.poi-sk-id {
    width: 58px;
    height: 14px;
    margin-left: auto;
    border-radius: 4px;
}

.result-list:not(.result-list--skeleton) li {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 9px;
    border-radius: 8px;
    cursor: pointer;
    transition:
        background-color 0.14s ease,
        box-shadow 0.14s ease;
}

.result-list:not(.result-list--skeleton) li + li {
    margin-top: 2px;
}

.result-list:not(.result-list--skeleton) li:hover {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.08);
}

.result-list:not(.result-list--skeleton) li.is-selected {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.1);
    box-shadow: inset 3px 0 0 var(--brand-primary);
}

.result-list:not(.result-list--skeleton) li.is-selected:hover {
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.15);
}

.result-marker {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin-top: 1px;
    border-radius: 7px;
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.1);
    color: var(--brand-primary-dark);
    flex-shrink: 0;
}

.result-list li.is-selected .result-marker {
    background: var(--brand-primary);
    color: var(--text-on-brand);
}

.result-body {
    flex: 1;
    min-width: 0;
}

.result-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
}

.name {
    font-size: 13px;
    line-height: 1.35;
    color: var(--text-brand-dark);
    font-weight: 600;
    word-break: break-word;
}

.distance-badge {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.09);
    padding: 1px 6px;
    border-radius: 999px;
    white-space: nowrap;
    flex-shrink: 0;
    font-variant-numeric: tabular-nums;
}

.address {
    margin-top: 2px;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--text-secondary);
    word-break: break-word;
}

.result-meta {
    margin-top: 5px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
}

.poi-id-chip {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    padding: 1px 6px;
    border-radius: 4px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
    color: var(--text-secondary);
    font-size: 10.5px;
    font-family: var(--font-mono);
    word-break: break-all;
}

.copy-poi-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 0;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    background: var(--bg-primary);
    color: var(--text-brand-dark);
    border-radius: 5px;
    padding: 2px 7px;
    font-size: 10.5px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition:
        background-color 0.14s ease,
        color 0.14s ease,
        box-shadow 0.14s ease;
}

.copy-poi-btn:hover {
    box-shadow: 0 0 0 1px var(--border-brand);
    background: var(--bg-brand-light);
    color: var(--brand-primary-dark);
}

.copy-poi-btn.is-copied {
    box-shadow: 0 0 0 1px var(--brand-primary);
    background: rgba(var(--brand-primary-rgb, 76, 175, 80), 0.12);
    color: var(--brand-primary-dark);
}

.results-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.025);
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.page-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 0;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    background: var(--bg-primary);
    color: var(--text-brand-dark);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition:
        background-color 0.14s ease,
        color 0.14s ease,
        box-shadow 0.14s ease;
}

.page-btn:hover:not(:disabled) {
    background: var(--bg-brand-light);
    box-shadow: 0 0 0 1px var(--border-brand);
    color: var(--brand-primary-dark);
}

.page-btn:disabled {
    opacity: 0.42;
    cursor: not-allowed;
}

.page-text {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

/* 移动端：独立使用时补齐 ≥40px 触屏目标，同时收口列表高度避免顶出视口 */
@media (max-width: 768px), (pointer: coarse) {
    .search-clear-btn,
    .service-pill-btn,
    .results-collapse-btn {
        min-height: 40px;
    }

    .search-clear-btn,
    .results-collapse-btn {
        min-width: 40px;
    }

    .result-list {
        max-height: min(236px, 34vh);
    }

    .page-btn {
        min-height: 40px;
        min-width: 68px;
        padding: 8px 12px;
        font-size: 12.5px;
        justify-content: center;
    }

    .copy-poi-btn {
        min-height: 32px;
        padding: 4px 9px;
        font-size: 11px;
    }

    .page-text {
        font-size: 12.5px;
    }

    .search-quota-chip {
        display: none;
    }
}
</style>
