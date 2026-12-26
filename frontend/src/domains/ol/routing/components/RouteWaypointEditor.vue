<template>
    <section class="panel-surface rwp-card">
        <div class="rwp-head">
            <span class="rwp-title">{{ t('routing.waypointTitle') }}</span>
            <span class="rwp-count">{{ counterText }}</span>
            <button
                v-if="items.length"
                type="button"
                class="rwp-link-btn"
                :title="t('routing.waypointClear')"
                @click="clearAll"
            >
                {{ t('routing.waypointClear') }}
            </button>
        </div>
        <div class="rwp-sub">{{ t('routing.waypointHint', { n: maxCount }) }}</div>

        <!-- 已添加的途经点列表 -->
        <ul
            v-if="items.length"
            class="rwp-list"
        >
            <li
                v-for="(item, idx) in items"
                :key="`${item.coord[0]}-${item.coord[1]}-${idx}`"
                class="rwp-item"
            >
                <span class="rwp-badge">{{ idx + 1 }}</span>
                <span class="rwp-body">
                    <span class="rwp-name">{{ itemPrimaryText(item) }}</span>
                    <span class="rwp-coord">{{ itemCoordText(item) }}</span>
                </span>
                <span class="rwp-actions">
                    <button
                        type="button"
                        class="rwp-icon-btn"
                        :disabled="idx === 0"
                        :title="t('routing.moveUp')"
                        :aria-label="t('routing.moveUp')"
                        @click="moveUp(idx)"
                    >
                        <ArrowUp :size="13" />
                    </button>
                    <button
                        type="button"
                        class="rwp-icon-btn"
                        :disabled="idx === items.length - 1"
                        :title="t('routing.moveDown')"
                        :aria-label="t('routing.moveDown')"
                        @click="moveDown(idx)"
                    >
                        <ArrowDown :size="13" />
                    </button>
                    <button
                        type="button"
                        class="rwp-icon-btn is-danger"
                        :title="t('routing.remove')"
                        :aria-label="t('routing.remove')"
                        @click="removeAt(idx)"
                    >
                        <X :size="13" />
                    </button>
                </span>
            </li>
        </ul>

        <!-- 添加区：搜索联想 + 地图点选 -->
        <div class="rwp-add-row">
            <div class="rwp-search-wrap">
                <SearchIcon
                    class="rwp-search-icon"
                    :size="13"
                    :stroke-width="2"
                />
                <input
                    v-model="keyword"
                    type="text"
                    class="rwp-input"
                    :aria-label="t('routing.waypointSearchPlaceholder')"
                    :placeholder="t('routing.waypointSearchPlaceholder')"
                    :disabled="!canAdd"
                    @input="onSearchInput"
                    @blur="onSearchBlur"
                    @keydown.down.prevent="onSearchKeyDown"
                    @keydown.up.prevent="onSearchKeyUp"
                    @keydown.enter.prevent="onSearchKeyEnter"
                />
                <ul
                    v-if="showDropdown"
                    class="rwp-dropdown"
                >
                    <li
                        v-for="(item, sIdx) in results"
                        :key="sIdx"
                        class="rwp-option"
                        :class="{ highlighted: highlightIdx === sIdx }"
                        @mousedown.prevent="selectSearchResult(item)"
                    >
                        {{ item.display_name }}
                    </li>
                    <li
                        v-if="!results.length && keyword.trim()"
                        class="rwp-option is-empty"
                    >
                        {{ t('routing.noResults') }}
                    </li>
                </ul>
            </div>
            <button
                type="button"
                class="rwp-pick-btn"
                :class="{ active: picking }"
                :disabled="!canAdd || !startPointPick || picking"
                :title="t('routing.waypointMapPick')"
                @click="addViaMapPick"
            >
                <Crosshair
                    v-if="!picking"
                    :size="14"
                />
                <MapPinPlus
                    v-else
                    :size="14"
                />
                <span>{{ picking ? t('routing.waypointPicking') : t('routing.waypointMapPick') }}</span>
            </button>
        </div>

        <div
            v-if="localError"
            class="rwp-error"
            role="alert"
        >
            {{ localError }}
        </div>
    </section>
</template>

<script lang="ts" src="./RouteWaypointEditor.ts"></script>

<style scoped>
.rwp-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    min-width: 0;
}

.rwp-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.rwp-title {
    font-size: 12px;
    font-weight: 700;
    color: var(--text-primary);
}

.rwp-count {
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-radius: 999px;
    padding: 1px 7px;
    font-variant-numeric: tabular-nums;
}

.rwp-link-btn {
    margin-left: auto;
    border: 0;
    background: transparent;
    color: var(--brand-primary-dark);
    font-size: 11px;
    cursor: pointer;
    font-family: inherit;
}

.rwp-sub {
    font-size: 11px;
    color: var(--text-secondary);
}

.rwp-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.rwp-item {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 8px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.035);
}

.rwp-badge {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
}

.rwp-body {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.rwp-name {
    font-size: 12px;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.rwp-coord {
    font-size: 10.5px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.rwp-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
}

.rwp-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
}

.rwp-icon-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
}

.rwp-icon-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
}

.rwp-add-row {
    display: flex;
    gap: 6px;
    align-items: stretch;
    min-width: 0;
}

.rwp-search-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.rwp-search-icon {
    position: absolute;
    left: 8px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-secondary);
    pointer-events: none;
}

.rwp-input {
    width: 100%;
    box-sizing: border-box;
    height: 32px;
    padding: 0 8px 0 26px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 12px;
    font-family: inherit;
}

.rwp-dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: var(--z-float);
    max-height: 180px;
    overflow-y: auto;
    border-radius: 10px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        var(--shadow-float-hover);
    list-style: none;
    margin: 0;
    padding: 4px;
}

.rwp-option {
    padding: 6px 8px;
    font-size: 12px;
    color: var(--text-primary);
    border-radius: 6px;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.rwp-option:hover,
.rwp-option.highlighted {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.rwp-option.is-empty {
    color: var(--text-secondary);
    cursor: default;
}

.rwp-pick-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    color: var(--brand-primary-dark);
    font-family: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
}

.rwp-pick-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

.rwp-pick-btn.active {
    background: var(--brand-primary);
    color: var(--text-on-brand);
}

.rwp-error {
    font-size: 11px;
    color: var(--danger-dark);
    line-height: 1.4;
}

@media (pointer: coarse) {
    .rwp-input {
        height: 40px;
    }

    .rwp-icon-btn {
        min-width: 40px;
        min-height: 40px;
    }

    .rwp-pick-btn {
        min-height: 40px;
    }
}
</style>
