<template>
    <aside
        class="cesium-tool-shell"
        :class="{
            'is-open': isPanelOpen,
            'is-embedded': embedded,
        }"
    >
        <button
            v-if="!embedded && !isPanelOpen"
            class="tool-launcher"
            type="button"
            :title="t('cesium.openConsole')"
            @click="setPanelOpen(true)"
        >
            <SlidersHorizontal
                :size="18"
                stroke-width="2"
            />
            <span>{{ t('cesium.advancedConsole') }}</span>
            <span
                v-if="activeModuleCount"
                class="launcher-count"
            >
                {{ activeModuleCount }}
            </span>
        </button>

        <section
            v-show="embedded || isPanelOpen"
            class="cesium-tool-panel"
            :class="{ compact: compactMode }"
            :aria-label="t('cesium.title')"
        >
            <header class="ctp-header">
                <div class="panel-title-block">
                    <span class="panel-mark">
                        <Navigation
                            :size="18"
                            stroke-width="2"
                        />
                    </span>
                    <span class="panel-copy">
                        <span class="panel-title">{{ t('cesium.title') }}</span>
                        <span class="panel-subtitle">
                            {{ activeBasemapLabel }} / {{ activeTerrainLabel }}
                        </span>
                    </span>
                </div>

                <div class="panel-actions">
                    <button
                        class="icon-btn"
                        type="button"
                        :title="compactMode ? t('cesium.expandMode') : t('cesium.compactMode')"
                        @click="compactMode = !compactMode"
                    >
                        <Maximize2
                            v-if="compactMode"
                            :size="17"
                            stroke-width="2"
                        />
                        <Minimize2
                            v-else
                            :size="17"
                            stroke-width="2"
                        />
                    </button>
                    <button
                        v-if="!embedded"
                        class="icon-btn"
                        type="button"
                        :title="t('cesium.hide')"
                        @click="setPanelOpen(false)"
                    >
                        <X
                            :size="18"
                            stroke-width="2"
                        />
                    </button>
                </div>
            </header>

            <div class="ctp-tabs-bar">
                <nav
                    class="ctp-tabs"
                    :aria-label="t('cesium.tabsAria')"
                >
                    <button
                        v-for="tab in panelTabs"
                        :key="tab.id"
                        class="tab-btn"
                        :class="{ active: activeTab === tab.id }"
                        type="button"
                        :aria-pressed="activeTab === tab.id"
                        @click="activeTab = tab.id"
                    >
                        <component
                            :is="tab.icon"
                            :size="15"
                            stroke-width="2"
                        />
                        <span>{{ tab.label }}</span>
                    </button>
                </nav>
            </div>

            <div class="panel-scroll">
                <!-- 1. 场景 Tab -->
                <section
                    v-show="activeTab === 'scene'"
                    class="panel-page"
                >
                    <div class="overview-grid">
                        <button
                            type="button"
                            class="overview-tile"
                            @click="jumpToSection('layers', 'basemap')"
                        >
                            <span class="overview-label">{{ t('cesium.mapSource') }}</span>
                            <strong>{{ activeBasemapLabel }}</strong>
                        </button>
                        <button
                            type="button"
                            class="overview-tile"
                            @click="jumpToSection('layers', 'terrain')"
                        >
                            <span class="overview-label">{{ t('cesium.terrain') }}</span>
                            <strong>{{ activeTerrainLabel }}</strong>
                        </button>
                        <button
                            type="button"
                            class="overview-tile"
                            @click="jumpToSection('modules')"
                        >
                            <span class="overview-label">{{ t('cesium.modules') }}</span>
                            <strong :class="{ 'is-active': activeModuleCount > 0 }">{{ activeModuleCount }}/{{ featureModules.length }}</strong>
                        </button>
                    </div>

                    <div
                        v-if="sceneActions.length"
                        class="quick-actions"
                    >
                        <button
                            v-for="action in sceneActions"
                            :key="action.id"
                            class="tool-action"
                            :class="[action.variant || 'default', { active: action.active }]"
                            :disabled="action.disabled"
                            type="button"
                            @click="emitModuleAction(sceneModule.id, action.id)"
                        >
                            <component
                                :is="getActionIcon(sceneModule.id, action.id)"
                                :size="15"
                                stroke-width="2"
                            />
                            <span>{{ action.label }}</span>
                        </button>
                        <!-- 加载 3D 模型：样例下拉菜单 -->
                        <div
                            ref="sceneSampleDropdownRef"
                            class="scene-sample-dropdown"
                        >
                            <button
                                class="tool-action tool-action--accent"
                                type="button"
                                :aria-expanded="sceneSampleMenuOpen"
                                :title="t('cesium.sampleDataTitle')"
                                @click="sceneSampleMenuOpen = !sceneSampleMenuOpen"
                            >
                                <Box
                                    :size="15"
                                    stroke-width="2"
                                />
                                <span>{{ t('cesium.load3DModel') }}</span>
                                <ChevronDown
                                    :size="14"
                                    stroke-width="2"
                                    class="scene-sample-chevron"
                                    :class="{ open: sceneSampleMenuOpen }"
                                />
                            </button>
                            <Teleport to="body">
                                <div
                                    v-show="sceneSampleMenuOpen"
                                    ref="sceneSampleMenuRef"
                                    class="scene-sample-menu"
                                    :style="sceneSampleMenuStyle"
                                >
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'city' }); sceneSampleMenuOpen = false"
                                    >
                                        <MapPin :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleCity') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'ion' }); sceneSampleMenuOpen = false"
                                    >
                                        <Globe :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleIon') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'i3s' }); sceneSampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleI3s') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'discreteLOD' }); sceneSampleMenuOpen = false"
                                    >
                                        <Layers :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleLod') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'baimo' }); sceneSampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleBaimo') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'gxu' }); sceneSampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleGxu') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="scene-sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'henuJinming' }); sceneSampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleHenuJinming') }}</span>
                                    </button>
                                </div>
                            </Teleport>
                        </div>
                    </div>
                    <div
                        v-else
                        class="empty-state"
                    >{{ t('cesium.noSceneActions') }}</div>
                </section>

                <!-- 2. 图层 Tab (保持原样) -->
                <!-- 2. 图层 Tab (精细还原原图层样式) -->
                <section
                    v-show="activeTab === 'layers'"
                    class="panel-page"
                >
                    <!-- 底图源组 -->
                    <div
                        v-if="basemapOptions.length"
                        class="option-group"
                        :class="{ expanded: isLayerSectionExpanded('basemap') }"
                    >
                        <button
                            class="section-head section-toggle"
                            type="button"
                            :aria-expanded="isLayerSectionExpanded('basemap')"
                            @click="toggleLayerSection('basemap')"
                        >
                            <span class="section-main">
                                <span class="section-icon">
                                    <Layers
                                        :size="15"
                                        stroke-width="2"
                                    />
                                </span>
                                <span>{{ t('cesium.basemapSource') }}</span>
                            </span>
                            <span class="section-meta">
                                <span class="section-meta-pill">{{ activeBasemapLabel }}</span>
                                <ChevronDown
                                    class="section-chevron"
                                    :size="15"
                                    stroke-width="2"
                                />
                            </span>
                        </button>
                        <div
                            v-if="isLayerSectionExpanded('basemap')"
                            class="section-body"
                        >
                            <div class="catalog-search-bar">
                                <SearchIcon
                                    :size="14"
                                    stroke-width="2"
                                />
                                <input
                                    v-model="basemapQuery"
                                    class="catalog-search-input"
                                    :placeholder="t('basemapCatalog.searchPlaceholder')"
                                />
                                <button
                                    v-if="isSearchActive"
                                    type="button"
                                    class="close-search-btn"
                                    :aria-label="t('basemapCatalog.clearSearch')"
                                    @click="basemapQuery = ''"
                                >
                                    <X
                                        :size="13"
                                        stroke-width="2.2"
                                    />
                                </button>
                            </div>

                            <template v-if="isSearchActive">
                                <div v-if="!searchResults.length" class="catalog-empty">{{ t('basemapCatalog.noMatch') }}</div>
                                <div class="option-grid">
                                    <button
                                        v-for="entry in searchResults"
                                        :key="`${entry.id}:${entry.customUrl || ''}`"
                                        class="option-card catalog-result"
                                        :class="{ active: isCatalogEntryActive(entry) }"
                                        type="button"
                                        :title="entryTitle(entry)"
                                        :disabled="isCatalogEntryDisabled(entry)"
                                        @click="selectCatalogEntry(entry)"
                                    >
                                        <span class="option-card-label">
                                            <span class="preset-index">{{ entry.number || '—' }}</span>
                                            <span v-if="entry.proxied" class="entry-proxy-tag" :title="t('basemapCatalog.proxyTagTitle')">proxy</span>
                                            <span class="preset-name">{{ entry.label }}</span>
                                        </span>
                                        <span class="catalog-crumb">{{ categoryLabel(entry.category) }} / {{ entry.provider }} / {{ coordLabel(entry.coord) }}</span>
                                        <Check
                                            v-if="isCatalogEntryActive(entry)"
                                            class="option-card-check"
                                            :size="14"
                                            stroke-width="2.5"
                                        />
                                    </button>
                                </div>
                            </template>

                            <template v-else>
                                <div v-for="cat in catalogTree" :key="cat.category" class="catalog-category-group">
                                    <button
                                        type="button"
                                        class="section-head section-toggle catalog-category-toggle"
                                        :disabled="isUnsupportedCategory(cat.category)"
                                        :aria-expanded="cat.category === 'service' ? undefined : isCategoryOpen(cat.category)"
                                        @click="cat.category === 'service' ? activateCustomBasemap() : toggleCatalogCategory(cat.category)"
                                    >
                                        <span class="section-main">
                                            <span class="catalog-ordinal-l1">{{ categoryOrdinal(cat.category) }}</span>
                                            {{ categoryLabel(cat.category) }}
                                            <span v-if="cat.category !== 'service'" class="catalog-count">{{ categoryEntryCount(cat) }}</span>
                                        </span>
                                        <span v-if="isUnsupportedCategory(cat.category)" class="catalog-trigger-hint">{{ t('basemapCatalog.twoDOnly') }}</span>
                                        <ChevronDown
                                            v-else-if="cat.category !== 'service'"
                                            class="section-chevron catalog-category-chevron"
                                            :class="{ open: isCategoryOpen(cat.category) }"
                                            :size="14"
                                            stroke-width="2.2"
                                        />
                                        <span v-else class="catalog-trigger-chip">{{ t('basemapCatalog.enterUrl') }}</span>
                                    </button>
                                    <template v-if="cat.category !== 'service' && isCategoryOpen(cat.category)">
                                        <template v-if="cat.category === 'recommended'">
                                            <div class="option-grid">
                                                <button
                                                    v-for="entry in cat.entries || []"
                                                    :key="entry.id"
                                                    class="option-card catalog-entry"
                                                    :class="{ active: isCatalogEntryActive(entry) }"
                                                    type="button"
                                                    :title="entryTitle(entry)"
                                                    :disabled="isCatalogEntryDisabled(entry)"
                                                    @click="selectCatalogEntry(entry)"
                                                >
                                                    <span class="option-card-label">
                                                        <span class="preset-index">{{ entry.number }}</span>
                                                        <span v-if="entry.proxied" class="entry-proxy-tag" :title="t('basemapCatalog.proxyTagTitle')">proxy</span>
                                                        <span class="preset-name">{{ entry.label }}</span>
                                                    </span>
                                                    <span class="entry-coord-tag">{{ coordLabel(entry.coord) }}</span>
                                                    <Check
                                                        v-if="isCatalogEntryActive(entry)"
                                                        class="option-card-check"
                                                        :size="14"
                                                        stroke-width="2.5"
                                                    />
                                                </button>
                                            </div>
                                        </template>
                                        <template v-else>
                                            <div v-for="prov in cat.providers" :key="prov.provider" class="catalog-provider-group">
                                                <button
                                                    type="button"
                                                    class="section-head section-toggle catalog-provider-toggle"
                                                    :aria-expanded="isProviderOpen(cat.category, prov.provider)"
                                                    @click="toggleProvider(cat.category, prov.provider)"
                                                >
                                                    <span class="section-main"><span class="catalog-ordinal-l2">{{ providerOrdinal(cat.category, prov.provider) }}</span>{{ prov.provider }}<span class="catalog-count">{{ providerEntryCount(prov) }}</span></span>
                                                    <ChevronRight
                                                        class="section-chevron"
                                                        :class="{ open: isProviderOpen(cat.category, prov.provider) }"
                                                        :size="13"
                                                        stroke-width="2.2"
                                                    />
                                                </button>
                                                <template v-if="isProviderOpen(cat.category, prov.provider)">
                                                    <!-- V3.7.16：第三级坐标目录已整体移除，条目平铺在服务商层，坐标由条目徽标承载 -->
                                                    <div class="option-grid">
                                                        <button
                                                            v-for="entry in prov.entries"
                                                            :key="`${entry.id}:${entry.customUrl || ''}`"
                                                            class="option-card catalog-entry"
                                                            :class="{ active: isCatalogEntryActive(entry) }"
                                                            type="button"
                                                            :title="entryTitle(entry)"
                                                            :disabled="isCatalogEntryDisabled(entry)"
                                                            @click="selectCatalogEntry(entry)"
                                                        >
                                                            <span class="option-card-label">
                                                                <span class="preset-index">{{ entry.number || '—' }}</span>
                                                                <span v-if="entry.proxied" class="entry-proxy-tag" :title="t('basemapCatalog.proxyTagTitle')">proxy</span>
                                                                <span class="preset-name">{{ entry.label }}</span>
                                                            </span>
                                                            <span class="entry-coord-tag">{{ coordLabel(entry.coord) }}</span>
                                                            <Check
                                                                v-if="isCatalogEntryActive(entry)"
                                                                class="option-card-check"
                                                                :size="14"
                                                                stroke-width="2.5"
                                                            />
                                                        </button>
                                                    </div>
                                                </template>
                                            </div>
                                        </template>
                                    </template>
                                </div>

                                <!-- 官方影像服务：Cesium 原生 BaseLayerPicker 同源服务，单列一组避免与统一目录混排 -->
                                <div
                                    v-if="basemapOptions.some(option => option.source === 'official')"
                                    class="catalog-category-group"
                                >
                                    <button
                                        type="button"
                                        class="section-head section-toggle catalog-category-toggle"
                                        :aria-expanded="openOfficialServices"
                                        @click="openOfficialServices = !openOfficialServices"
                                    >
                                        <span class="section-main">
                                            {{ t('basemapCatalog.officialServices') }}
                                            <span class="catalog-count">{{ basemapOptions.filter(option => option.source === 'official').length }}</span>
                                        </span>
                                        <ChevronDown
                                            class="section-chevron catalog-category-chevron"
                                            :class="{ open: openOfficialServices }"
                                            :size="14"
                                            stroke-width="2.2"
                                        />
                                    </button>
                                    <div
                                        v-if="openOfficialServices"
                                        class="option-grid"
                                    >
                                        <button
                                            v-for="option in basemapOptions.filter(option => option.source === 'official')"
                                            :key="option.value"
                                            class="option-card catalog-entry"
                                            :class="{ active: option.value === activeBasemap }"
                                            type="button"
                                            :title="option.description || option.label"
                                            @click="selectBasemapOption(option)"
                                        >
                                            <span class="option-card-label">
                                                <span class="preset-name">{{ option.label }}</span>
                                            </span>
                                            <Check
                                                v-if="option.value === activeBasemap"
                                                class="option-card-check"
                                                :size="14"
                                                stroke-width="2.5"
                                            />
                                        </button>
                                    </div>
                                </div>
                            </template>

                            <!-- 自定义 XYZ 图层输入 -->
                            <form
                                class="custom-basemap-editor"
                                @submit.prevent="submitCustomBasemap"
                            >
                                <div class="custom-basemap-input-row">
                                    <LinkIcon
                                        class="custom-basemap-icon"
                                        :size="15"
                                        stroke-width="2"
                                    />
                                    <input
                                        v-model="customBasemapDraft"
                                        class="custom-basemap-input"
                                        type="text"
                                        inputmode="url"
                                        spellcheck="false"
                                        :placeholder="t('basemapCatalog.customUrlPlaceholder')"
                                    />
                                    <button
                                        class="custom-basemap-submit"
                                        type="submit"
                                        :disabled="!customBasemapDraft.trim()"
                                        :title="t('cesium.loadCustomXYZTitle')"
                                    >
                                        <Send
                                            :size="14"
                                            stroke-width="2"
                                        />
                                        <span>{{ t('cesium.loadCustomXYZ') }}</span>
                                    </button>
                                </div>
                                <div
                                    v-if="customBasemapUrl"
                                    class="custom-basemap-current"
                                >
                                    {{ customBasemapUrl }}
                                </div>
                                <!-- WMS 图层选择器：输入 WMS 地址后自动枚举可选图层 -->
                                <div
                                    v-if="wmsLayersLoading || wmsLayerOptions.length"
                                    class="wms-layer-picker"
                                >
                                    <label class="wms-layer-label">{{ t('basemapCatalog.wmsLayer') }}<span
                                        v-if="wmsLayersLoading"
                                        class="wms-layer-loading"
                                    >{{ t('basemapCatalog.enumerating') }}</span></label>
                                    <ThemedSelect
                                        v-if="!wmsLayersLoading && wmsLayerOptions.length"
                                        v-model="selectedWmsLayer"
                                        class="wms-layer-select"
                                        :options="wmsLayerOptions.map((option: any) => ({ value: option.name, label: option.label }))"
                                        searchable
                                        @change="onWmsLayerChange"
                                    />
                                </div>
                            </form>
                        </div>
                    </div>

                    <!-- 地形组 -->
                    <div
                        v-if="terrainOptions.length"
                        class="option-group"
                        :class="{ expanded: isLayerSectionExpanded('terrain') }"
                    >
                        <button
                            class="section-head section-toggle"
                            type="button"
                            :aria-expanded="isLayerSectionExpanded('terrain')"
                            @click="toggleLayerSection('terrain')"
                        >
                            <span class="section-main">
                                <span class="section-icon">
                                    <Mountain
                                        :size="15"
                                        stroke-width="2"
                                    />
                                </span>
                                <span>{{ t('cesium.terrainLayer') }}</span>
                            </span>
                            <span class="section-meta">
                                <span class="section-meta-pill">{{ activeTerrainLabel }}</span>
                                <ChevronDown
                                    class="section-chevron"
                                    :size="15"
                                    stroke-width="2"
                                />
                            </span>
                        </button>
                        <div
                            v-if="isLayerSectionExpanded('terrain')"
                            class="section-body"
                        >
                            <div class="option-grid">
                                <button
                                    v-for="option in terrainOptions"
                                    :key="option.value"
                                    class="option-card"
                                    :class="{ active: option.value === activeTerrain }"
                                    type="button"
                                    :aria-pressed="option.value === activeTerrain"
                                    :title="option.description || option.label"
                                    @click="$emit('update:activeTerrain', option.value)"
                                >
                                    <span class="option-card-label">{{ option.label }}</span>
                                    <Check
                                        v-if="option.value === activeTerrain"
                                        class="option-card-check"
                                        :size="14"
                                        stroke-width="2.5"
                                    />
                                </button>
                            </div>
                        </div>
                    </div>

                    <!-- 3. 叠加层组 (精细化卡片式设计) -->
                    <div
                        v-if="overlayOptions.length"
                        class="option-group"
                        :class="{ expanded: isLayerSectionExpanded('overlay') }"
                    >
                        <button
                            class="section-head section-toggle"
                            type="button"
                            :aria-expanded="isLayerSectionExpanded('overlay')"
                            @click="toggleLayerSection('overlay')"
                        >
                            <span class="section-main">
                                <span class="section-icon">
                                    <Eye
                                        :size="15"
                                        stroke-width="2"
                                    />
                                </span>
                                <span>{{ t('cesium.overlayLayers') }}</span>
                            </span>
                            <span class="section-meta">
                                <span class="section-meta-pill">{{ t('cesium.activeOverlayCount', { active: activeOverlayCount, total: overlayOptions.length }) }}</span>
                                <ChevronDown
                                    class="section-chevron"
                                    :size="15"
                                    stroke-width="2"
                                />
                            </span>
                        </button>

                        <div
                            v-if="isLayerSectionExpanded('overlay')"
                            class="section-body"
                        >
                            <div class="overlay-card-list">
                                <div
                                    v-for="overlay in overlayOptions"
                                    :key="overlay.value"
                                    class="overlay-card"
                                    :class="{ active: !!overlay.active }"
                                >
                                    <!-- 卡片主栏 -->
                                    <div class="overlay-card-header">
                                        <div class="overlay-card-main">
                                            <span
                                                class="overlay-status-dot"
                                                :class="{ active: !!overlay.active }"
                                            ></span>
                                            <div class="overlay-card-info">
                                                <span class="overlay-card-title">{{ overlay.label }}</span>
                                                <span
                                                    v-if="overlay.description"
                                                    class="overlay-card-desc"
                                                >
                                                    {{ overlay.description }}
                                                </span>
                                            </div>
                                        </div>

                                        <!-- 操作按钮组 -->
                                        <div class="overlay-card-actions">
                                            <!-- 快速定位 (如果有坐标/FlyTo逻辑) -->
                                            <button
                                                v-if="typeof overlay.flyTo === 'function'"
                                                class="overlay-action-btn flyto"
                                                type="button"
                                                :title="t('cesium.locateToOverlay')"
                                                @click.stop="emitOverlayFlyTo(overlay)"
                                            >
                                                <LocateFixed
                                                    :size="13"
                                                    stroke-width="2"
                                                />
                                            </button>

                                            <!-- 开关 Switch -->
                                            <button
                                                class="overlay-switch"
                                                :class="{ active: !!overlay.active }"
                                                type="button"
                                                :disabled="overlay.disabled"
                                                :aria-pressed="!!overlay.active"
                                                @click="emitOverlayToggle(overlay)"
                                            >
                                                <span class="switch-track">
                                                    <span class="switch-thumb"></span>
                                                </span>
                                            </button>
                                        </div>
                                    </div>

                                    <!-- 展开控制区：透明度调节（仅在激活时显示） -->
                                    <div
                                        v-if="overlay.active && typeof overlay.setOpacity === 'function'"
                                        class="overlay-card-controls"
                                    >
                                        <div class="overlay-control-row">
                                            <span class="control-label">{{ t('cesium.opacity') }}</span>
                                            <div class="slider-wrapper">
                                                <input
                                                    type="range"
                                                    min="0"
                                                    max="1"
                                                    step="0.05"
                                                    :value="overlay.opacity ?? 1"
                                                    class="overlay-slider"
                                                    @input="updateOverlayOpacity(overlay, $event)"
                                                />
                                            </div>
                                            <span class="control-value">
                                                {{ Math.round((overlay.opacity ?? 1) * 100) }}%
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- 3. 数据 Tab (卡片重构版，彻底解决拥挤) -->
                <section
                    v-show="activeTab === 'data'"
                    class="panel-page"
                >
                    <!-- 文件拖拽上传框 -->
                    <label
                        for="cesium-data-file-input"
                        class="data-upload-area"
                        :aria-label="t('cesium.importData')"
                    >
                        <input
                            id="cesium-data-file-input"
                            ref="fileInputRef"
                            class="data-file-input"
                            type="file"
                            multiple
                            :accept="supportedFormats"
                            @change="handleFileSelect"
                        />
                        <div class="data-upload-hint">
                            <span class="upload-icon-circle">
                                <Upload
                                    :size="20"
                                    stroke-width="2"
                                />
                            </span>
                            <div class="upload-title">{{ t('cesium.uploadTitle') }}</div>
                            <span class="data-formats-label">
                                {{ t('cesium.supportedFormats') }}
                            </span>
                        </div>
                    </label>

                    <!-- 3D Tiles 快捷入口区 -->
                    <div class="tileset-quick-bar">
                        <button
                            class="tool-action mini"
                            type="button"
                            :title="t('cesium.zipImportTitle')"
                            @click="emit('import-tileset-zip')"
                        >
                            <FileArchive
                                :size="14"
                                stroke-width="2"
                            />
                            <span>{{ t('cesium.zipImport') }}</span>
                        </button>
                        <button
                            class="tool-action mini"
                            type="button"
                            :title="t('cesium.folderImportTitle')"
                            @click="emit('import-tileset-folder')"
                        >
                            <FolderOpen
                                :size="14"
                                stroke-width="2"
                            />
                            <span>{{ t('cesium.folder') }}</span>
                        </button>
                        <div ref="sampleDropdownRef" class="sample-dropdown">
                            <button
                                class="tool-action mini"
                                type="button"
                                :aria-expanded="sampleMenuOpen"
                                :title="t('cesium.sampleDataTitle')"
                                @click="sampleMenuOpen = !sampleMenuOpen"
                            >
                                <Box
                                    :size="14"
                                    stroke-width="2"
                                />
                                <span>{{ t('cesium.sampleData') }}</span>
                                <ChevronDown
                                    :size="14"
                                    stroke-width="2"
                                    class="sample-chevron"
                                    :class="{ open: sampleMenuOpen }"
                                />
                            </button>
                            <Teleport to="body">
                                <div
                                    v-show="sampleMenuOpen"
                                    ref="sampleMenuRef"
                                    class="sample-menu"
                                    :style="sampleMenuStyle"
                                >
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'city' }); sampleMenuOpen = false"
                                    >
                                        <MapPin :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleCity') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'ion' }); sampleMenuOpen = false"
                                    >
                                        <Globe :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleIon') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'i3s' }); sampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleI3s') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'discreteLOD' }); sampleMenuOpen = false"
                                    >
                                        <Layers :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleLod') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'baimo' }); sampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleBaimo') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'gxu' }); sampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleGxu') }}</span>
                                    </button>
                                    <button
                                        type="button"
                                        class="sample-menu-item"
                                        @click="emit('import-tileset-sample', { type: 'henuJinming' }); sampleMenuOpen = false"
                                    >
                                        <Building :size="16" stroke-width="2" />
                                        <span>{{ t('cesium.sampleHenuJinming') }}</span>
                                    </button>
                                </div>
                            </Teleport>
                        </div>
                    </div>

                    <!-- 远程 3D 服务加载 -->
                    <div class="remote-service-card">
                        <div class="remote-service-header">
                            <Globe
                                :size="15"
                                stroke-width="2"
                            />
                            <span class="remote-service-title">{{ t('cesium.remoteService') }}</span>
                        </div>
                        <div class="remote-service-type-row">
                            <ThemedSelect
                                v-model="remoteServiceType"
                                class="remote-service-type-select"
                                :aria-label="t('cesium.remoteServiceType')"
                             :options="[{ value: 'ion', label: t('cesium.types.ion') }, { value: 'i3s', label: t('cesium.types.i3s') }, { value: '3dtiles', label: t('cesium.types.tileset') }, { value: 'glb', label: t('cesium.types.glb') }]" />
                        </div>
                        <form
                            class="remote-service-form"
                            @submit.prevent="submitRemoteService"
                        >
                            <div class="remote-service-input-row">
                                <input
                                    v-model="remoteServiceUrl"
                                    class="remote-service-input"
                                    type="text"
                                    spellcheck="false"
                                    :placeholder="t('cesium.remoteServicePlaceholder.' + remoteServiceType)"
                                />
                                <button
                                    class="remote-service-submit"
                                    type="submit"
                                    :disabled="!remoteServiceUrl.trim()"
                                    :title="t('cesium.remoteServiceHint')"
                                >
                                    <Send
                                        :size="14"
                                        stroke-width="2"
                                    />
                                    <span>{{ t('cesium.loadCustomXYZ') }}</span>
                                </button>
                            </div>
                            <div class="remote-service-hint">
                                {{ t('cesium.remoteServiceHint') }}
                            </div>
                        </form>
                    </div>

                </section>

                <!-- 4. 模块 Tab (精细化工作流卡片设计) -->
                <section
                    v-show="activeTab === 'modules'"
                    class="panel-page"
                >
                    <div
                        v-if="featureModules.length"
                        class="module-card-list"
                    >
                        <article
                            v-for="module in featureModules"
                            :key="module.id"
                            class="module-card"
                            :class="{
                                expanded: isModuleExpanded(module.id),
                                active: module.statusTone === 'success' || module.statusTone === 'info'
                            }"
                        >
                            <!-- 模块头部（可点击展开/收起） -->
                            <button
                                class="module-card-header"
                                type="button"
                                :aria-expanded="isModuleExpanded(module.id)"
                                @click="toggleModule(module.id)"
                            >
                                <div class="module-card-main">
                                    <span class="module-card-icon">
                                        <component
                                            :is="getModuleIcon(module.id)"
                                            :size="16"
                                            stroke-width="2"
                                        />
                                    </span>
                                    <div class="module-card-info">
                                        <div class="module-card-title-row">
                                            <span class="module-card-title">{{ module.title }}</span>
                                            <!-- 模块状态 Badge -->
                                            <span
                                                v-if="module.status"
                                                class="module-card-badge"
                                                :class="module.statusTone || 'neutral'"
                                            >
                                                <span class="badge-dot"></span>
                                                {{ module.status }}
                                            </span>
                                        </div>
                                        <span
                                            v-if="module.description"
                                            class="module-card-desc"
                                        >
                                            {{ module.description }}
                                        </span>
                                    </div>
                                </div>

                                <div class="module-card-actions">
                                    <span class="module-expand-btn">
                                        <ChevronDown
                                            class="chevron-icon"
                                            :size="15"
                                            stroke-width="2"
                                        />
                                    </span>
                                </div>
                            </button>

                            <!-- 模块展开内容区 -->
                            <div
                                v-if="isModuleExpanded(module.id)"
                                class="module-card-body"
                            >
                                <!-- 模块快捷操作按钮组 -->
                                <div
                                    v-if="module.actions?.length"
                                    class="module-action-grid"
                                >
                                    <button
                                        v-for="action in module.actions"
                                        :key="action.id"
                                        class="module-action-btn"
                                        :class="[action.variant || 'default', { active: action.active }]"
                                        :disabled="action.disabled"
                                        type="button"
                                        @click.stop="emitModuleAction(module.id, action.id)"
                                    >
                                        <component
                                            :is="getActionIcon(module.id, action.id)"
                                            :size="13"
                                            stroke-width="2"
                                        />
                                        <span>{{ action.label }}</span>
                                    </button>
                                </div>

                                <!-- LilGuiControls 嵌入面板 -->
                                <div
                                    v-if="module.controls?.length"
                                    class="module-controls-wrapper"
                                    :class="module.controlLayout ? `layout-${module.controlLayout}` : ''"
                                >
                                    <LilGuiControls
                                        :title="module.title"
                                        :controls="module.controls"
                                        @change="emitControlChange(module.id, $event.control, $event.value)"
                                    />
                                </div>
                            </div>
                        </article>
                    </div>

                    <!-- 空状态展示 -->
                    <div
                        v-else
                        class="empty-state"
                    >
                        <span>{{ t('cesium.noModules') }}</span>
                    </div>
                </section>
            </div>
        </section>
    </aside>
</template>


<script lang="ts" src="./CesiumToolPanel.ts"></script>

<style scoped>
/* ==========================================================================
   1. 基础容器与外层 Shell (Shell & Launcher)
   ========================================================================== */
.cesium-tool-shell {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: var(--z-popover);
    /* 与 .cesium-tool-panel 的 520px 展开宽度对齐：外壳若仍按 390px 收口，
       面板会溢出外壳盒子（当前无 overflow:hidden 才没被裁掉，属侥幸） */
    max-width: min(520px, calc(100% - 24px));
    color: var(--text-primary);
    pointer-events: none;
}

.cesium-tool-shell.is-embedded {
    position: relative;
    inset: auto;
    z-index: auto;
    width: 100%;
    max-width: none;
    color: var(--text-primary);
    pointer-events: auto;
}

.tool-launcher,
.cesium-tool-panel {
    pointer-events: auto;
    height: auto;
}

/* 收起态外框：参照 OL 图层选择胶囊（外绿/蓝半透壳 + 内白胶囊 + 主题色文字） */
.cesium-tool-shell:not(.is-open):not(.is-embedded) {
    pointer-events: auto;
    padding: 4px;
    border-radius: 999px;
    background: linear-gradient(
        155deg,
        rgba(var(--brand-primary-dark-rgb), 0.88) 0%,
        color-mix(in srgb, rgba(var(--brand-primary-dark-rgb), 0.94) 76%, rgba(var(--shadow-rgb, 20, 45, 25), 0.94)) 100%
    );
    box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.16),
        0 10px 26px -8px rgba(var(--shadow-rgb, 20, 45, 25), 0.42),
        inset 0 1px 0 rgba(255, 255, 255, 0.22);
    backdrop-filter: blur(14px) saturate(150%);
    -webkit-backdrop-filter: blur(14px) saturate(150%);
}

.tool-launcher {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    border: 0;
    border-radius: 999px;
    padding: 0 12px;
    background: var(--bg-primary);
    color: var(--brand-accent-dark);
    box-shadow: 0 2px 8px rgba(var(--brand-primary-dark-rgb), 0.22);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    transition: filter 0.15s ease, transform 0.12s ease;
}

.tool-launcher:hover {
    filter: brightness(0.97);
}

.tool-launcher:active {
    transform: scale(0.97);
}

.tool-launcher:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.launcher-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.14);
    color: var(--brand-accent-dark);
    font-size: 11px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

/* 主面板容器：白底灰面轻浮层（对齐 ui-panel-theme.css，去常驻描边） */
.cesium-tool-panel {
    width: min(520px, calc(100vw - 24px));
    max-height: calc(100vh - 116px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border: 0;
    border-radius: 16px;
    background: var(--bg-secondary);
    box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.24),
        0 18px 44px -10px rgba(var(--shadow-rgb, 20, 45, 25), 0.38);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
}

.cesium-tool-panel.compact {
    width: min(380px, calc(100vw - 24px));
}

.cesium-tool-shell.is-embedded .cesium-tool-panel {
    width: 100%;
    max-height: none;
    border-radius: 12px;
    background: var(--bg-secondary);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

/* 面板头部横幅（品牌渐变 + 24px 经纬网格纹理） */
.ctp-header {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    overflow: hidden;
    flex-shrink: 0;
    background: linear-gradient(135deg, var(--brand-primary) 0%, var(--brand-primary-dark) 100%);
    color: var(--text-on-brand);
}

.ctp-header::after {
    content: '';
    position: absolute;
    inset: 0;
    background-image:
        linear-gradient(rgba(255, 255, 255, 0.07) 1px, transparent 1px),
        linear-gradient(90deg, rgba(255, 255, 255, 0.07) 1px, transparent 1px);
    background-size: 24px 24px;
    -webkit-mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, rgba(0, 0, 0, 1) 30%, transparent 100%);
    mask-image: radial-gradient(ellipse 95% 120% at 50% 0%, rgba(0, 0, 0, 1) 30%, transparent 100%);
    pointer-events: none;
}

.ctp-header > * {
    position: relative;
    z-index: var(--z-local-content);
}

.panel-title-block {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
}

.panel-mark {
    width: 36px;
    height: 36px;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    background: rgba(255, 255, 255, 0.16);
    color: var(--text-on-brand);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26);
}

.panel-copy {
    min-width: 0;
    display: grid;
    gap: 2px;
}

.panel-title {
    color: var(--text-on-brand);
    font-size: 14px;
    font-weight: 700;
    line-height: 1.2;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
}

.panel-subtitle {
    max-width: 210px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: rgba(255, 255, 255, 0.82);
    font-size: 11px;
}

.panel-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
}

.icon-btn {
    width: 30px;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.16);
    color: var(--text-on-brand);
    cursor: pointer;
    transition: background-color 0.15s ease, transform 0.12s ease;
}

.icon-btn:hover {
    background: rgba(255, 255, 255, 0.28);
}

.icon-btn:active {
    transform: scale(0.95);
}

.icon-btn:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.92);
    outline-offset: 2px;
}

/* 顶部 Tab 分段导航栏（独立命名 .ctp-tabs，避免与 tool-panel-theme.css 同名冲突） */
.ctp-tabs-bar {
    padding: 8px 12px;
    background: var(--bg-primary);
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    flex-shrink: 0;
}

.ctp-tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 3px;
    padding: 3px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
}

.tab-btn {
    min-width: 0;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.tab-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--brand-primary-dark);
}

.tab-btn.active {
    background: var(--bg-primary);
    color: var(--brand-accent-dark);
    font-weight: 700;
    box-shadow:
        0 1px 3px rgba(var(--shadow-rgb, 20, 45, 25), 0.14),
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
}

.tab-btn.active svg {
    color: var(--brand-primary);
}

.tab-btn:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 1px;
}

/* 面板主体滚动区域 */
.panel-scroll {
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-gutter: stable;
    scrollbar-width: thin;
    scrollbar-color: rgba(var(--brand-primary-rgb), 0.28) transparent;
}

.panel-scroll::-webkit-scrollbar {
    width: 5px;
}

.panel-scroll::-webkit-scrollbar-track {
    background: transparent;
}

.panel-scroll::-webkit-scrollbar-thumb {
    background: rgba(var(--brand-primary-rgb), 0.26);
    border-radius: 999px;
}

.panel-page {
    display: grid;
    gap: 10px;
    padding: 12px;
    min-width: 0;
}


/* ==========================================================================
   2. 场景 Tab 与通用工具样式 (Scene & General)
   ========================================================================== */
.overview-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0;
    overflow: hidden;
    border: 0;
    border-radius: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 2px 8px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
}

.overview-tile {
    min-width: 0;
    display: grid;
    gap: 3px;
    border: 0;
    border-radius: 0;
    padding: 10px 11px;
    background: transparent;
    /* 由 <div> 转 <button> 后 UA 样式不再继承字体，显式 inherit 保持与面板一致 */
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s ease;
}

.overview-tile + .overview-tile {
    border-left: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.overview-tile:hover {
    background: rgba(var(--brand-primary-rgb), 0.05);
}

.overview-tile:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: -2px;
}

.overview-label {
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 500;
}

.overview-tile strong {
    overflow: hidden;
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.overview-tile strong.is-active {
    color: var(--brand-accent-dark);
}

/* 场景 Tab 快捷操作：三个按钮强制单行（回初始视角 / 飞越珠峰 / 加载3D） */
.quick-actions {
    display: flex;
    flex-wrap: nowrap;
    gap: 7px;
}

.module-actions {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
    gap: 7px;
}

/* 子项等宽填满单行，过长标签自动省略，避免换行 */
.quick-actions > .tool-action,
.quick-actions > .scene-sample-dropdown {
    flex: 1 1 0;
    min-width: 0;
}

.quick-actions .tool-action {
    padding: 0 8px;
}

.quick-actions .tool-action > span:not(.scene-sample-chevron) {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.scene-sample-dropdown .tool-action {
    width: 100%;
}

.empty-state {
    min-height: 54px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px dashed rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    border-radius: 12px;
    background: var(--bg-primary);
    color: var(--text-secondary);
    font-size: 12px;
}

.tool-action {
    min-width: 0;
    min-height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border: 0;
    border-radius: 10px;
    padding: 0 10px;
    background: var(--bg-primary);
    color: var(--text-primary);
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07),
        0 2px 6px -2px rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
}

.tool-action svg {
    flex-shrink: 0;
    color: var(--brand-primary);
}

.tool-action:hover:not(:disabled) {
    transform: translateY(-1px);
    color: var(--brand-accent-dark);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.32),
        0 6px 14px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.tool-action:active:not(:disabled) {
    transform: scale(0.97);
}

.tool-action:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.tool-action--accent {
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-accent-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.22);
}

.tool-action--accent svg {
    color: var(--brand-primary-dark);
}

.tool-action--accent:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.16);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.36),
        0 6px 14px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.tool-action.mini {
    min-height: 32px;
    padding: 0 8px;
    border-radius: 9px;
    font-size: 11px;
    font-weight: 600;
}


/* ==========================================================================
   3. 图层 Tab 专属样式 (Layers Tab)
   ========================================================================== */
.option-group {
    overflow: hidden;
    display: flex;
    flex-direction: column;
    border: 0;
    border-radius: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 2px 8px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
    transition: box-shadow 0.2s ease;
}

.option-group.expanded {
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.24),
        0 8px 20px -10px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.option-group.expanded .section-head {
    color: var(--brand-primary-dark);
}

.section-head {
    display: flex;
    align-items: center;
    color: var(--text-primary);
    font-size: 12.5px;
    font-weight: 700;
}

.section-icon {
    width: 26px;
    height: 26px;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-primary-dark);
    transition: background-color 0.2s ease, color 0.2s ease;
}

.option-group.expanded .section-icon {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.section-main svg {
    color: currentColor;
}

.catalog-category-toggle .section-main svg,
.catalog-provider-toggle .section-main svg {
    color: var(--brand-primary);
}

.section-toggle {
    width: 100%;
    min-height: 42px;
    justify-content: space-between;
    gap: 10px;
    border: 0;
    padding: 8px 12px;
    background: transparent;
    cursor: pointer;
    text-align: left;
    transition: background-color 0.15s ease;
}

.section-toggle:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.03);
}

.section-main {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.section-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-secondary);
    font-size: 11px;
    flex-shrink: 0;
}

.section-meta-pill {
    max-width: 144px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.055);
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 500;
}

.section-chevron {
    transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

/* 仅顶层底图组随组展开旋转；目录树内部箭头由各自状态控制 */
.option-group.expanded > .section-head .section-chevron {
    transform: rotate(180deg);
}

.catalog-category-chevron {
    transform: rotate(0deg);
}

.catalog-category-chevron.open {
    transform: rotate(180deg);
}

.catalog-nested-chevron,
.catalog-provider-group .section-chevron {
    transform: rotate(0deg);
}

.catalog-nested-chevron.open,
.catalog-provider-group .section-chevron.open {
    transform: rotate(90deg);
}

.catalog-category-group + .catalog-category-group {
    margin-top: 2px;
    padding-top: 2px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.catalog-category-toggle,
.catalog-provider-toggle {
    min-height: 36px;
    padding: 6px 8px;
    border-radius: 8px;
    font-size: 12px;
}

.catalog-category-toggle:disabled {
    cursor: not-allowed;
    opacity: 0.55;
}

.catalog-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 16px;
    padding: 0 5px;
    border-radius: 8px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
}

.catalog-ordinal-l1,
.catalog-ordinal-l2 {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    font-variant-numeric: tabular-nums;
}

.catalog-ordinal-l1 {
    min-width: 18px;
    height: 18px;
    border-radius: 5px;
    background: var(--brand-primary);
    color: var(--text-on-brand);
    font-size: 11px;
}

.catalog-ordinal-l2 {
    min-width: 16px;
    color: var(--text-secondary);
    font-size: 11px;
}

.entry-coord-tag {
    flex: 0 0 auto;
    margin-left: auto;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--text-secondary);
    font-size: 10px;
    line-height: 15px;
}

/* V3.7.16：纠偏/代理标识——与 OL 下拉同款（镜像），置于编号后、名称前 */
.entry-proxy-tag {
    flex: 0 0 auto;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(var(--brand-accent-rgb, var(--brand-primary-rgb)), 0.14);
    color: var(--brand-accent);
    font-size: 10px;
    line-height: 15px;
    letter-spacing: 0.02em;
}

/* V3.7.16：二级服务商行「节标题」淡底（section-head 已是 700 字重，加底色块后
 * 与卡片网格条目分层）；hover 仅加深不改几何 */
.catalog-provider-toggle {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04);
    border-radius: 8px;
    margin: 2px 0;
}

.catalog-provider-toggle:hover {
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.catalog-search-bar {
    position: sticky;
    top: 0;
    z-index: var(--z-local-raised);
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
    border-radius: 8px;
    background: var(--bg-primary);
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.catalog-search-bar:focus-within {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.14);
}

.catalog-search-bar > svg {
    flex: 0 0 auto;
    color: var(--brand-primary);
}

.catalog-search-input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: transparent;
    font-size: 11px;
    color: var(--text-primary);
}

.catalog-search-input::placeholder {
    color: var(--text-secondary);
}

.close-search-btn {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: background 0.2s ease, color 0.2s ease;
}

.close-search-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.catalog-empty {
    padding: 10px;
    color: var(--text-secondary);
    font-size: 11px;
    text-align: center;
}

.catalog-trigger-hint {
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: normal;
}

/* V3.7.16：服务入口行（WMS/WMTS/MVT/XYZ）的动作胶囊——与 OL 下拉同款（镜像） */
.catalog-trigger-chip {
    margin-left: auto;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-accent);
    font-size: 10px;
    font-weight: 600;
    white-space: nowrap;
    transition: background 0.15s ease, color 0.15s ease;
}

.section-toggle:hover .catalog-trigger-chip {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.catalog-result {
    position: relative;
    min-height: 46px;
    align-items: flex-start;
    flex-wrap: wrap;
}

.catalog-result .option-card-check {
    position: absolute;
    top: 4px;
    right: 6px;
}

.catalog-crumb {
    flex: 1 0 100%;
    padding-left: 30px;
    color: var(--text-secondary);
    font-size: 10px;
    line-height: 1.2;
}

.catalog-entry .preset-index {
    min-width: 26px;
    text-align: right;
}

.section-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.025);
}

.option-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
}

.option-card {
    min-width: 0;
    height: 34px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    border: 0;
    border-radius: 8px;
    padding: 0 10px;
    background: var(--bg-primary);
    color: var(--text-primary);
    cursor: pointer;
    font-size: 11px;
    font-weight: 600;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    transition: background-color 0.15s ease, box-shadow 0.15s ease, color 0.15s ease;
}

.option-card:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.06);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.30);
}

.option-card.active {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: 0 2px 8px rgba(var(--brand-primary-dark-rgb), 0.26);
}

.option-card-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.option-card .preset-index {
    color: var(--brand-primary);
    font-weight: 700;
    margin-right: 4px;
}

.option-card.active .preset-index {
    color: var(--text-on-brand);
}

.option-card-check {
    flex: 0 0 auto;
    color: var(--brand-primary);
}

.option-card.active .option-card-check {
    color: var(--text-on-brand);
}

.custom-basemap-editor {
    display: grid;
    gap: 6px;
    border: 0;
    border-radius: 10px;
    padding: 8px;
    background: var(--bg-primary);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.custom-basemap-input-row {
    display: grid;
    grid-template-columns: 24px minmax(0, 1fr) auto;
    align-items: center;
    gap: 7px;
}

.custom-basemap-icon {
    justify-self: center;
    color: var(--brand-primary);
}

.custom-basemap-input {
    height: 30px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    border-radius: 7px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    padding: 0 8px;
    font-size: 11px;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
}

.custom-basemap-input:focus {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.14);
}

.custom-basemap-submit {
    height: 30px;
    padding: 0 10px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    border-radius: 7px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    cursor: pointer;
    font-size: 11px;
    font-weight: 700;
    transition: filter 0.15s ease, transform 0.12s ease;
}

.custom-basemap-submit:hover:not(:disabled) {
    filter: brightness(1.06);
}

.custom-basemap-submit:active:not(:disabled) {
    transform: scale(0.96);
}

.custom-basemap-submit:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.custom-basemap-current {
    font-size: 10px;
    color: var(--text-secondary);
    word-break: break-all;
}

/* ===== WMS 图层选择器 ===== */
.wms-layer-picker {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.wms-layer-label {
    color: var(--text-secondary);
    font-size: 10px;
    font-weight: 700;
}

.wms-layer-loading {
    font-weight: 400;
    opacity: 0.7;
}

.wms-layer-select {
    width: 100%;
    min-width: 0;
}

.wms-layer-select :deep(.themed-select-trigger) {
    height: 28px;
    min-height: 28px;
    padding: 0 8px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    border-radius: 7px;
    background: var(--bg-secondary);
    color: inherit;
    font-size: 11px;
}

.wms-layer-select.open :deep(.themed-select-trigger),
.wms-layer-select :deep(.themed-select-trigger:hover:not(:disabled)),
.wms-layer-select :deep(.themed-select-trigger:focus-visible) {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
}

/* ========== 远程 3D 服务加载 ========== */
.remote-service-card {
    display: grid;
    gap: 8px;
    border: 0;
    border-radius: 12px;
    padding: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 2px 8px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
}

.remote-service-header {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--text-primary);
}

.remote-service-header svg {
    color: var(--brand-primary);
}

.remote-service-title {
    font-size: 12px;
    font-weight: 700;
}

.remote-service-type-row {
    display: flex;
    gap: 6px;
}

.remote-service-type-select {
    flex: 1;
    min-width: 0;
}

.remote-service-type-select :deep(.themed-select-trigger) {
    height: 30px;
    min-height: 30px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    border-radius: 7px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    padding: 0 8px;
    font-size: 11.5px;
}

.remote-service-type-select.open :deep(.themed-select-trigger),
.remote-service-type-select :deep(.themed-select-trigger:hover:not(:disabled)),
.remote-service-type-select :deep(.themed-select-trigger:focus-visible) {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
}

.is-embedded .wms-layer-select :deep(.themed-select-trigger),
.is-embedded .remote-service-type-select :deep(.themed-select-trigger) {
    background: var(--bg-primary);
    color: var(--text-primary);
}

.remote-service-form {
    display: grid;
    gap: 6px;
}

.remote-service-input-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 7px;
}

.remote-service-input {
    height: 32px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
    border-radius: 7px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    padding: 0 9px;
    font-size: 11.5px;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
}

.remote-service-input:focus {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.14);
}

.remote-service-input::placeholder {
    color: var(--text-muted);
}

.remote-service-submit {
    height: 32px;
    padding: 0 11px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    border-radius: 7px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    cursor: pointer;
    font-size: 11px;
    font-weight: 700;
    transition: filter 0.15s ease, transform 0.12s ease;
}

.remote-service-submit:hover:not(:disabled) {
    filter: brightness(1.06);
}

.remote-service-submit:active:not(:disabled) {
    transform: scale(0.96);
}

.remote-service-submit:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.remote-service-hint {
    font-size: 11px;
    color: var(--text-secondary);
    line-height: 1.45;
}

/* 叠加层 (Overlay Card) */
.overlay-card-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.overlay-card {
    border: 0;
    border-radius: 10px;
    background: var(--bg-primary);
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    overflow: hidden;
    transition: background-color 0.2s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.overlay-card:hover {
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.26);
}

.overlay-card.active {
    background: var(--bg-primary);
    box-shadow:
        inset 3px 0 0 var(--brand-primary),
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.22);
}

.overlay-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    min-height: 40px;
}

.overlay-card-main {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
}

.overlay-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.20);
    flex-shrink: 0;
    transition: background-color 0.2s ease, box-shadow 0.2s ease;
}

.overlay-status-dot.active {
    background: var(--brand-primary);
    box-shadow: 0 0 6px rgba(var(--brand-primary-rgb), 0.55);
}

.overlay-card-info {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.overlay-card-title {
    color: var(--text-primary);
    font-size: 12px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.overlay-card-desc {
    color: var(--text-secondary);
    font-size: 10.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.overlay-card-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
}

.overlay-action-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 6px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.05);
    color: var(--text-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
}

.overlay-action-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.overlay-switch {
    border: none;
    background: transparent;
    padding: 0;
    cursor: pointer;
    display: flex;
    align-items: center;
}

.switch-track {
    width: 34px;
    height: 20px;
    border-radius: 999px;
    padding: 2px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
    display: flex;
    align-items: center;
    transition: background-color 0.2s ease;
}

.switch-thumb {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--bg-primary);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
    transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.overlay-switch.active .switch-track {
    background: var(--brand-primary);
}

.overlay-switch.active .switch-thumb {
    transform: translateX(14px);
    background: var(--bg-primary);
}

.overlay-card-controls {
    padding: 7px 10px 8px 22px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.025);
}

.overlay-control-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.overlay-control-row .control-label {
    font-size: 10.5px;
    color: var(--text-secondary);
    flex: 0 0 auto;
}

.overlay-control-row .slider-wrapper {
    flex: 1;
    display: flex;
    align-items: center;
}

.overlay-slider {
    width: 100%;
    height: 4px;
    -webkit-appearance: none;
    appearance: none;
    background: rgba(var(--brand-primary-rgb), 0.18);
    border-radius: 999px;
    outline: none;
}

.overlay-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 13px;
    height: 13px;
    border-radius: 50%;
    background: var(--brand-primary);
    border: 2px solid var(--bg-primary);
    box-shadow: 0 1px 4px rgba(var(--shadow-rgb, 20, 45, 25), 0.25);
    cursor: pointer;
    transition: transform 0.12s ease;
}

.overlay-slider::-webkit-slider-thumb:hover {
    transform: scale(1.2);
}

.overlay-control-row .control-value {
    font-size: 10.5px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    flex: 0 0 30px;
    text-align: right;
}


/* ==========================================================================
   4. 数据 Tab 专属样式 (Data Tab)
   ========================================================================== */
.data-upload-area {
    position: relative;
    border: 1.5px dashed rgba(var(--brand-primary-rgb), 0.36);
    border-radius: 12px;
    background: linear-gradient(180deg, var(--bg-primary) 0%, rgba(var(--brand-primary-rgb), 0.04) 100%);
    box-shadow: 0 2px 8px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    cursor: pointer;
    transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
}

.data-upload-area:hover {
    border-color: var(--brand-primary);
    background: rgba(var(--brand-primary-rgb), 0.06);
    box-shadow: 0 4px 14px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
}

.data-file-input {
    position: absolute;
    inset: 0;
    z-index: var(--z-local-raised);
    opacity: 0;
    cursor: pointer;
}

.data-upload-hint {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 16px 14px;
    color: var(--text-secondary);
    text-align: center;
    pointer-events: none;
}

.upload-icon-circle {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
}

.upload-title {
    font-size: 12.5px;
    font-weight: 700;
    color: var(--text-primary);
}

.data-formats-label {
    font-size: 11px;
    line-height: 1.45;
    color: var(--text-secondary);
}

.tileset-quick-bar {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
}

/* 样例数据下拉菜单 */
.sample-dropdown {
    position: relative;
}

.sample-dropdown .tool-action {
    width: 100%;
}

.sample-chevron {
    margin-left: auto;
    opacity: 0.65;
    transition: transform 0.18s cubic-bezier(0.4, 0, 0.2, 1);
}

.sample-chevron.open {
    transform: rotate(180deg);
    opacity: 1;
}

.sample-menu,
.scene-sample-menu {
    position: fixed;
    z-index: var(--z-toast);
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 248px;
    max-width: calc(100vw - 16px);
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 5px;
    border: 0;
    border-radius: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        var(--shadow-lg);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    animation: scene-sample-fade-in 0.16s cubic-bezier(0.4, 0, 0.2, 1);
}

.sample-menu-item,
.scene-sample-menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    box-sizing: border-box;
    min-height: 36px;
    padding: 7px 10px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--text-primary);
    font-size: 11.5px;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease;
}

.sample-menu-item span,
.scene-sample-menu-item span {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}
.sample-menu-item:focus-visible,
.scene-sample-menu-item:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: -2px; }
.sample-menu-item:disabled,
.scene-sample-menu-item:disabled { opacity: .5; cursor: default; }

.sample-menu-item svg,
.scene-sample-menu-item svg {
    color: var(--brand-primary);
    flex-shrink: 0;
}

.sample-menu-item:hover,
.scene-sample-menu-item:hover {
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-accent-dark);
}

.sample-menu-item:active,
.scene-sample-menu-item:active {
    transform: scale(0.98);
}

/* 场景 Tab：加载 3D 模型下拉箭头 */
.scene-sample-dropdown {
    position: relative;
}

.scene-sample-chevron {
    margin-left: auto;
    opacity: 0.72;
    transition: transform 0.18s cubic-bezier(0.4, 0, 0.2, 1);
}

.scene-sample-chevron.open {
    transform: rotate(180deg);
    opacity: 1;
}

@keyframes scene-sample-fade-in {
    from {
        opacity: 0;
        transform: translateY(-4px) scale(0.98);
    }
    to {
        opacity: 1;
        transform: translateY(0) scale(1);
    }
}


.control-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
}

.control-label {
    flex: 0 0 28px;
    color: var(--text-secondary);
    font-size: 10px;
}

.slider-wrapper {
    flex: 1;
    display: flex;
    align-items: center;
}

.control-value {
    flex: 0 0 32px;
    text-align: right;
    color: var(--text-secondary);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}




/* ==========================================================================
   5. 模块 Tab 专属样式 (Modules Tab：去描边分层投影 + 清理双层套盒)
   ========================================================================== */
.module-card-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 0;
    min-width: 0;
    width: 100%;
}

/* 模块卡片根容器 */
.module-card {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    width: 100%;
    border: 0;
    border-radius: 12px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06),
        0 2px 8px -4px rgba(var(--shadow-rgb, 20, 45, 25), 0.10);
    overflow: hidden;
    transition: box-shadow 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

.module-card:hover {
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.24),
        0 6px 16px -8px rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
}

/* 激活运行态左标（纯色标，去霓虹发光） */
.module-card.active::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 3px;
    background: var(--brand-primary);
    z-index: var(--z-local-raised);
}

.module-card.expanded {
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.26),
        0 8px 20px -10px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

/* 点击展开或激活后：页头图标与标题同步点亮 */
.module-card.expanded .module-card-icon,
.module-card.active .module-card-icon {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
}

.module-card.expanded .module-card-title {
    color: var(--brand-primary-dark);
}

.module-card.expanded .module-expand-btn {
    color: var(--brand-primary-dark);
}

/* Header 头部 */
.module-card-header {
    flex-shrink: 0;
    min-width: 0;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: none;
    outline: none;
    background: transparent;
    cursor: pointer;
    text-align: left;
    user-select: none;
    transition: background-color 0.15s ease;
}

.module-card-header:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.025);
}

.module-card-header:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: -2px;
}

.module-card-main {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
}

.module-card-icon {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-primary-dark);
    transition: background-color 0.2s ease, color 0.2s ease;
}

.module-card-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
}

.module-card-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    width: 100%;
}

.module-card-title {
    flex: 1;
    min-width: 0;
    color: var(--text-primary);
    font-size: 13px;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.module-card-desc {
    color: var(--text-secondary);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.module-card-badge {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 600;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    color: var(--text-secondary);
    border: 0;
}

.module-card-badge .badge-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
}

.module-card-badge.success,
.module-card-badge.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-accent-dark);
}

.module-expand-btn {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
}

.chevron-icon {
    transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.module-card.expanded .chevron-icon {
    transform: rotate(180deg);
}

/* 展开内容区 Body（轻量中性凹槽，与上方白卡明确分层） */
.module-card-body {
    padding: 10px 12px 12px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.025);
    display: flex;
    flex-direction: column;
    gap: 10px;
}

/* 模块操作按钮网格 */
.module-action-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
    gap: 6px;
    flex-shrink: 0;
}

.module-action-btn {
    min-height: 30px;
    padding: 4px 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border: 0;
    border-radius: 8px;
    background: var(--bg-primary);
    color: var(--text-primary);
    cursor: pointer;
    font-size: 11px;
    font-weight: 600;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.module-action-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.30);
}

.module-action-btn.active {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: 0 2px 6px rgba(var(--brand-primary-dark-rgb), 0.24);
}

/* LilGuiControls 嵌入面板容器 */
.module-controls-wrapper {
    border-radius: 9px;
    background: var(--bg-primary);
    border: 0;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
    padding: 4px 6px;
    width: 100%;
    overflow-x: hidden;
}

/* 修复 LilGui 在小面板中的默认拉伸样式 */
.module-controls-wrapper :deep(.lil-gui) {
    width: 100% !important;
    max-width: 100% !important;
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
}

.module-controls-wrapper :deep(.lil-gui .controller) {
    font-size: 11px !important;
}

/* 移动端与触屏基线：可点击目标 ≥40px */
@media (max-width: 700px), (pointer: coarse) {
    .tool-launcher {
        min-height: 40px;
        padding: 0 14px;
        font-size: 13px;
    }

    .panel-actions {
        gap: 6px;
    }

    .icon-btn {
        width: 40px;
        height: 40px;
        border-radius: 9px;
        padding: 0;
    }

    .icon-btn :deep(svg) {
        width: 18px;
        height: 18px;
    }

    .tab-btn {
        min-height: 38px;
    }

    .overview-tile {
        min-height: 44px;
    }

    .tool-action,
    .tool-action.mini {
        min-height: 40px;
    }

    .module-card-header {
        min-height: 48px;
    }

    .module-action-btn {
        min-height: 40px;
    }

    .overlay-action-btn {
        width: 36px;
        height: 36px;
    }

    .overlay-switch {
        min-height: 40px;
        padding: 0 4px;
    }

    .custom-basemap-input,
    .custom-basemap-submit,
    .remote-service-input,
    .remote-service-submit {
        min-height: 40px;
    }

    /* Teleport 到 body 的场景样例菜单：菜单项图标/字号/行高放宽 */
    .scene-sample-menu,
    .sample-menu {
        gap: 4px;
        padding: 8px;
        min-width: 0;
    }

    .scene-sample-menu-item,
    .sample-menu-item {
        min-height: 40px;
        gap: 10px;
        padding: 10px 12px;
        font-size: 13px;
    }

    .scene-sample-menu-item :deep(svg),
    .sample-menu-item :deep(svg) {
        width: 16px;
        height: 16px;
        flex-shrink: 0;
    }

    .close-search-btn { width: 40px; height: 40px; }
    .close-search-btn svg { width: 16px; height: 16px; }
    .catalog-search-input { min-height: 40px; font-size: 14px; }
    .section-toggle { min-height: 40px; }
    .option-card { height: 40px; }
    .wms-layer-select :deep(.themed-select-trigger),
    .remote-service-type-select :deep(.themed-select-trigger) { height: auto; min-height: 40px; }
    .entry-coord-tag, .entry-proxy-tag { font-size: 11px; padding: 2px 7px; }
}

@media (max-width: 420px) {
    .panel-page {
        padding: 10px;
    }

    .quick-actions {
        flex-wrap: wrap;
        gap: 6px;
    }

    .quick-actions > .tool-action {
        flex: 1 1 calc(50% - 3px);
    }

    .quick-actions > .scene-sample-dropdown {
        flex: 1 1 100%;
    }
}

@media (prefers-reduced-motion: reduce) {
    .tool-launcher,
    .icon-btn,
    .tab-btn,
    .tool-action,
    .option-group,
    .option-card,
    .section-chevron,
    .chevron-icon,
    .switch-thumb,
    .scene-sample-menu,
    .sample-menu {
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
    }

    .tool-action:hover:not(:disabled),
    .tool-launcher:active,
    .icon-btn:active {
        transform: none;
    }
}
</style>


