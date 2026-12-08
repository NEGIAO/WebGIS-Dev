<template>
    <div
        class="point-picker-wrap"
        :class="themeClass"
    >
        <!-- 起点行：标记 + 标签 + 搜索框 + 地图取点钮 + 已选地址/坐标 -->
        <div
            class="pp-row"
            :class="{ 'is-picking': pickMode === 'start' }"
        >
            <div class="pp-rail">
                <span class="pp-marker is-start"></span>
            </div>
            <div class="pp-main">
                <div class="pp-label">{{ resolvedStartTitle }}</div>
                <div class="pp-input-row">
                    <div class="search-wrap">
                        <SearchIcon
                            class="pp-search-icon"
                            :size="13"
                            :stroke-width="2"
                        />
                        <input
                            v-model="startKeyword"
                            type="text"
                            class="search-input"
                            :aria-label="resolvedStartTitle"
                            :placeholder="resolvedSearchPlaceholder"
                            @input="onStartSearchInput"
                            @blur="onStartSearchBlur"
                            @keydown.down.prevent="onStartKeyDown($event)"
                            @keydown.up.prevent="onStartKeyUp"
                            @keydown.enter.prevent="onStartKeyEnter"
                        />
                        <div
                            v-if="startSearching"
                            class="search-spinner"
                        ></div>
                        <ul
                            v-if="showStartDropdown"
                            class="search-dropdown"
                        >
                            <li
                                v-for="(item, idx) in startResults"
                                :key="idx"
                                class="search-item"
                                :class="{ highlighted: startHighlightIdx === idx }"
                                @mousedown.prevent="selectStartResult(item)"
                            >
                                <span
                                    class="search-item-name"
                                    :title="item.display_name"
                                    >{{ item.display_name }}</span
                                >
                            </li>
                            <li
                                v-if="!startResults.length && startKeyword.trim()"
                                class="search-item search-item-empty"
                            >
                                {{ t('routing.noResults') }}
                            </li>
                        </ul>
                    </div>
                    <button
                        type="button"
                        class="pp-pick"
                        :class="{ active: pickMode === 'start' }"
                        :aria-label="resolvedStartLabel"
                        :title="resolvedStartLabel"
                        :aria-pressed="pickMode === 'start'"
                        @click="$emit('pick-start')"
                    >
                        <Crosshair
                            :size="15"
                            :stroke-width="2"
                        />
                    </button>
                </div>
                <div
                    v-if="pickMode === 'start'"
                    class="pp-hint"
                >
                    {{ resolvedStartPickingText }}
                </div>
                <template v-else-if="hasStart">
                    <div
                        v-if="hasStartAddress"
                        class="pp-address"
                    >
                        {{ startAddress }}
                    </div>
                    <div class="pp-coords">
                        {{ Number(startPoint.lng).toFixed(6) }}, {{ Number(startPoint.lat).toFixed(6) }}
                    </div>
                </template>
                <div
                    v-else
                    class="pp-empty"
                >
                    {{ t('routing.notSet') }}
                </div>
            </div>
        </div>

        <!-- 终点行 -->
        <div
            class="pp-row"
            :class="{ 'is-picking': pickMode === 'end' }"
        >
            <div class="pp-rail">
                <span class="pp-marker is-end"></span>
            </div>
            <div class="pp-main">
                <div class="pp-label">{{ resolvedEndTitle }}</div>
                <div class="pp-input-row">
                    <div class="search-wrap">
                        <SearchIcon
                            class="pp-search-icon"
                            :size="13"
                            :stroke-width="2"
                        />
                        <input
                            v-model="endKeyword"
                            type="text"
                            class="search-input"
                            :aria-label="resolvedEndTitle"
                            :placeholder="resolvedSearchPlaceholder"
                            @input="onEndSearchInput"
                            @blur="onEndSearchBlur"
                            @keydown.down.prevent="onEndKeyDown($event)"
                            @keydown.up.prevent="onEndKeyUp"
                            @keydown.enter.prevent="onEndKeyEnter"
                        />
                        <div
                            v-if="endSearching"
                            class="search-spinner"
                        ></div>
                        <ul
                            v-if="showEndDropdown"
                            class="search-dropdown"
                        >
                            <li
                                v-for="(item, idx) in endResults"
                                :key="idx"
                                class="search-item"
                                :class="{ highlighted: endHighlightIdx === idx }"
                                @mousedown.prevent="selectEndResult(item)"
                            >
                                <span
                                    class="search-item-name"
                                    :title="item.display_name"
                                    >{{ item.display_name }}</span
                                >
                            </li>
                            <li
                                v-if="!endResults.length && endKeyword.trim()"
                                class="search-item search-item-empty"
                            >
                                {{ t('routing.noResults') }}
                            </li>
                        </ul>
                    </div>
                    <button
                        type="button"
                        class="pp-pick"
                        :class="{ active: pickMode === 'end' }"
                        :aria-label="resolvedEndLabel"
                        :title="resolvedEndLabel"
                        :aria-pressed="pickMode === 'end'"
                        @click="$emit('pick-end')"
                    >
                        <Crosshair
                            :size="15"
                            :stroke-width="2"
                        />
                    </button>
                </div>
                <div
                    v-if="pickMode === 'end'"
                    class="pp-hint"
                >
                    {{ resolvedEndPickingText }}
                </div>
                <template v-else-if="hasEnd">
                    <div
                        v-if="hasEndAddress"
                        class="pp-address"
                    >
                        {{ endAddress }}
                    </div>
                    <div class="pp-coords">
                        {{ Number(endPoint.lng).toFixed(6) }}, {{ Number(endPoint.lat).toFixed(6) }}
                    </div>
                </template>
                <div
                    v-else
                    class="pp-empty"
                >
                    {{ t('routing.notSet') }}
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./MapPointPickerCard.ts"></script>

<style scoped>
/* 地图取点卡片：单列两行（起点 / 终点），由左侧轨线串成一条「路线」。
   侧栏默认仅约 430–580px，原「双按钮 + 双列坐标卡」四块并排会把输入框压到
   不足 190px；改为每行一条完整宽度后，窄侧栏下搜索框与取点钮都有稳定命中区。
   颜色一律走 theme.css 令牌（bus / drive 共用品牌色，由头栏图标与标题区分模式）。 */
.point-picker-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
}

.pp-row {
    display: grid;
    grid-template-columns: 12px minmax(0, 1fr);
    gap: 10px;
    min-width: 0;
}

/* ── 左侧轨：起点实心点 / 终点空心点 + 连接线（结构性线条，规范第四节例外）── */
.pp-rail {
    position: relative;
    display: flex;
    justify-content: center;
    padding-top: 2px;
}

/* 连接线用 ::before 而非 ::after：伪元素按「生成盒在子节点前/后」参与绘制顺序，
   ::before 先于 .pp-marker 绘制，圆点天然压住线头，无需 z-index 魔数
   （CheckUiConventions 的 z-index 棘轮基线不允许再增）。 */
.pp-row:first-child .pp-rail::before,
.pp-row:last-child .pp-rail::before {
    content: '';
    position: absolute;
    left: 50%;
    width: 2px;
    margin-left: -1px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

/* 起点行：自起点圆心向下延伸并跨过行间距；终点行：自上方延伸至终点圆心 */
.pp-row:first-child .pp-rail::before {
    top: 7px;
    bottom: -12px;
}

.pp-row:last-child .pp-rail::before {
    top: -12px;
    bottom: calc(100% - 7px);
}

.pp-marker {
    position: relative;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: inset 0 0 0 2px var(--brand-primary-dark);
}

.pp-marker.is-start {
    background: var(--brand-primary-dark);
}

/* ── 行主体 ── */
.pp-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.pp-label {
    font-size: 11px;
    font-weight: 700;
    line-height: 14px;
    color: var(--text-secondary);
}

.pp-input-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.search-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
}

.pp-search-icon {
    position: absolute;
    left: 9px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-muted);
    pointer-events: none;
}

/* 输入框描边属「表单控件」例外（视觉层次规范第四节），保留 */
.search-input {
    width: 100%;
    height: 32px;
    padding: 0 28px 0 28px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.22);
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 12px;
    outline: none;
    transition:
        border-color 0.2s ease,
        box-shadow 0.2s ease;
}

.search-input::placeholder {
    color: var(--text-muted);
}

.search-input:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.14);
}

/* 取点中：该行进入语义态描边（规范第四节「语义态」例外） */
.pp-row.is-picking .search-input {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.14);
}

.search-spinner {
    position: absolute;
    right: 9px;
    top: 50%;
    transform: translateY(-50%);
    width: 14px;
    height: 14px;
    border: 2px solid rgba(var(--brand-primary-rgb), 0.2);
    border-top-color: var(--brand-primary);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
}

@keyframes spin {
    to {
        transform: translateY(-50%) rotate(360deg);
    }
}

.search-dropdown {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    right: 0;
    z-index: var(--z-float);
    max-height: 200px;
    overflow-y: auto;
    border: 0;
    border-radius: 10px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        var(--shadow-float-hover);
    list-style: none;
    margin: 0;
    padding: 4px;
}

.search-item {
    padding: 7px 8px;
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
    display: flex;
    justify-content: space-between;
    gap: 6px;
    transition: background-color 0.15s ease;
}

.search-item:hover,
.search-item.highlighted {
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.search-item-name {
    color: var(--text-primary);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
}

.search-item-empty {
    color: var(--text-secondary);
    justify-content: center;
}

/* 地图取点钮：次级控件用浅色填充 + 同色系内嵌环定位命中区，不走「白底 + 灰边」 */
.pp-pick {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.1);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.22);
    color: var(--brand-primary-dark);
    cursor: pointer;
    transition:
        background-color 0.2s ease,
        box-shadow 0.2s ease,
        color 0.2s ease;
}

.pp-pick:hover {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.pp-pick.active {
    background: var(--brand-primary-dark);
    box-shadow: none;
    color: var(--text-on-brand);
}

/* 键盘焦点：仅 :focus-visible 出现，不占鼠标点击态 */
.pp-pick:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.55);
    outline-offset: 1px;
}

/* 取点中提示：呼吸点只做状态提示，减少动态效果时关闭 */
.pp-hint {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    line-height: 1.4;
    color: var(--brand-primary-dark);
}

.pp-hint::before {
    content: '';
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--brand-primary);
    animation: pp-pulse 1.2s ease-out infinite;
}

@keyframes pp-pulse {
    0%,
    100% {
        box-shadow: 0 0 0 0 rgba(var(--brand-primary-rgb), 0.5);
    }

    50% {
        box-shadow: 0 0 0 5px rgba(var(--brand-primary-rgb), 0);
    }
}

.pp-address {
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-primary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.pp-coords {
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    word-break: break-all;
}

.pp-empty {
    font-size: 11px;
    color: var(--text-secondary);
}

/* 触屏基线：可点击目标 ≥40px（判据用触屏能力，不用宽度断点） */
@media (pointer: coarse) {
    .search-input {
        height: 40px;
        font-size: 14px;
    }

    .pp-pick {
        width: 40px;
        height: 40px;
    }
}

@media (prefers-reduced-motion: reduce) {
    .pp-hint::before,
    .search-spinner {
        animation: none;
    }
}
</style>
