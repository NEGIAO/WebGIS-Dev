<template>
    <div
        class="layer-switcher"
        :class="{
            'dropdown-open': isSelectDropdownOpen,
            'is-collapsed': isPanelCollapsed,
            'is-expanding': isPanelExpanding,
        }"
    >
        <!-- V3.7.19 折叠态：整面板缩为胶囊，保留当前底图名供识别，点击任意处展开 -->
        <button
            v-if="isPanelCollapsed"
            type="button"
            class="collapsed-chip"
            :title="t('layer.expandPanel')"
            :aria-label="t('layer.expandPanel')"
            :aria-expanded="false"
            @pointerdown.passive="prefetchLocationSearch"
            @click.stop="togglePanelCollapse"
        >
            <Layers
                :size="15"
                :stroke-width="2"
            />
            <span class="collapsed-chip-label">{{ currentLayerLabel }}</span>
            <ChevronsLeft
                :size="14"
                :stroke-width="2.2"
            />
        </button>

        <!-- 展开过渡骨架屏：点击折叠胶囊后先渲染与真实面板等高的轻量占位，下一帧再挂载重子树 -->
        <div
            v-else-if="isPanelExpanding"
            class="layer-switcher-skeleton"
            role="status"
            aria-busy="true"
            :aria-label="t('layer.expandingPanel')"
        >
            <div
                class="sk-ls-card"
                aria-hidden="true"
            >
                <div class="sk-ls-row">
                    <span class="sk sk-pill sk-ls-pill"></span>
                    <span class="sk sk-line sk-w-60"></span>
                    <span class="sk sk-square sk-ls-btn"></span>
                </div>
                <div class="sk-ls-divider"></div>
                <div class="sk-ls-row">
                    <span class="sk sk-line sk-ls-prefix"></span>
                    <span class="sk sk-line sk-w-50"></span>
                    <span class="sk sk-line sk-ls-arrow"></span>
                </div>
            </div>
            <div
                class="sk-ls-toolbar"
                aria-hidden="true"
            >
                <span class="sk sk-square sk-ls-tool"></span>
                <span class="sk sk-square sk-ls-tool"></span>
                <span class="sk sk-square sk-ls-tool"></span>
                <span class="sk sk-square sk-ls-tool"></span>
                <span class="sk sk-square sk-ls-tool sk-ls-tool-end"></span>
            </div>
        </div>

        <template v-else>
            <!-- 顶部一体化白卡：地名检索 + 通栏底图选择器（不设 position/overflow，保证下拉与服务菜单自由锚定） -->
            <div class="switcher-card-stack">
                <LocationSearch
                    :fetcher="fetchLocationResults"
                    :services="serviceOptions"
                    :default-service="defaultSearchService"
                    storage-key="map_search_selected_service"
                    @select-result="handleSearchJump"
                />

                <div
                    ref="customSelectRef"
                    class="custom-select-container"
                >
                    <button
                        type="button"
                        class="custom-select-trigger"
                        :aria-expanded="isSelectDropdownOpen"
                        :aria-controls="isSelectDropdownOpen ? 'basemap-select-dropdown' : undefined"
                        @click.stop="toggleSelectDropdown"
                    >
                        <span class="preset-prefix">{{ t('layer.basemap') }}</span>
                        <span
                            class="preset-divider"
                            aria-hidden="true"
                        ></span>
                        <span class="preset-label-text">
                            <span
                                v-if="currentLayerLabel.includes(' ')"
                                class="preset-index"
                            >{{ currentLayerLabel.split(' ')[0] }}</span>
                            <span class="preset-name">{{ currentLayerLabel.includes(' ') ?
                                currentLayerLabel.slice(currentLayerLabel.indexOf(' ') + 1) : currentLayerLabel
                                }}</span>
                        </span>
                        <ChevronDown
                            class="dropdown-arrow"
                            :class="{ 'arrow-up': isSelectDropdownOpen }"
                            :size="14"
                            :stroke-width="2.2"
                        />
                    </button>
                    <div
                        v-if="isSelectDropdownOpen"
                        id="basemap-select-dropdown"
                        class="custom-select-dropdown"
                    >
                        <!-- V3.7.16 修复：搜索栏整块阻断点击冒泡——容器上的 toggleSelectDropdown
                 * 会把「点击输入框」误判为开关下拉，导致输入框一点就收起、来不及输入 -->
                        <div
                            class="catalog-search-bar"
                            @click.stop
                            @mousedown.stop
                        >
                            <SearchIcon
                                :size="14"
                                :stroke-width="2"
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
                                @click.stop="basemapQuery = ''"
                            >
                                <X
                                    :size="13"
                                    :stroke-width="2.2"
                                />
                            </button>
                        </div>

                        <template v-if="isSearchActive">
                            <div
                                v-if="!searchResults.length"
                                class="history-empty"
                            >{{ t('basemapCatalog.noMatch') }}</div>
                            <div
                                v-for="entry in searchResults"
                                :key="`${entry.id}:${entry.customUrl || ''}`"
                                class="custom-select-option catalog-result"
                                :class="{ selected: entry.customUrl ? entry.customUrl === customMapUrl : entry.id === selectedLayer }"
                                :title="entryTitle(entry)"
                                @click.stop="selectCatalogEntry(entry)"
                            >
                                <span class="preset-index">{{ entry.number || '—' }}</span>
                                <span
                                    v-if="entry.proxied"
                                    class="entry-proxy-tag"
                                    :title="t('basemapCatalog.proxyTagTitle')"
                                >proxy</span>
                                <span class="preset-name">{{ entry.label }}</span>
                                <span class="catalog-crumb">{{ categoryLabel(entry.category) }} / {{ entry.provider }} /
                                    {{
                                        coordLabel(entry.coord) }}</span>
                            </div>
                        </template>

                        <template v-else>
                            <div
                                v-for="cat in catalogTree"
                                :key="cat.category"
                                class="catalog-category-group"
                            >
                                <button
                                    type="button"
                                    class="history-year-toggle catalog-category-toggle"
                                    @click.stop="cat.category === 'service' ? activateCustomBasemap() : toggleCategory(cat.category)"
                                >
                                    <span class="catalog-heading"><span class="catalog-ordinal-l1">{{
                                        categoryOrdinal(cat.category) }}</span>{{ categoryLabel(cat.category)
                                        }}<span
                                            v-if="cat.category !== 'service'"
                                            class="catalog-count"
                                        >{{ categoryEntryCount(cat) }}</span></span>
                                    <ChevronRight
                                        v-if="cat.category !== 'service'"
                                        class="year-chevron"
                                        :class="{ open: isCategoryOpen(cat.category) }"
                                        :size="14"
                                        :stroke-width="2.2"
                                    />
                                    <span
                                        v-else
                                        class="catalog-trigger-chip"
                                    >{{ t('basemapCatalog.enterUrl') }}</span>
                                </button>
                                <template v-if="cat.category !== 'service' && isCategoryOpen(cat.category)">
                                    <template v-if="cat.category === 'recommended'">
                                        <div
                                            v-for="entry in cat.entries || []"
                                            :key="entry.id"
                                            class="custom-select-option history-option catalog-entry"
                                            :class="{ selected: entry.id === selectedLayer }"
                                            :title="entryTitle(entry)"
                                            @click.stop="selectCatalogEntry(entry)"
                                        >
                                            <span class="preset-index">{{ entry.number }}</span>
                                            <span
                                                v-if="entry.proxied"
                                                class="entry-proxy-tag"
                                                :title="t('basemapCatalog.proxyTagTitle')"
                                            >proxy</span>
                                            <span
                                                v-if="entry.serviceType"
                                                class="entry-service-tag"
                                                :title="t('layer.serviceTypeInline', { type: entry.serviceType })"
                                            >{{ entry.serviceType.toUpperCase() }}</span>
                                            <span class="preset-name">{{ entry.label }}</span>
                                            <span class="entry-coord-tag">{{ coordLabel(entry.coord) }}</span>
                                        </div>
                                    </template>
                                    <template v-else>
                                        <div
                                            v-for="prov in cat.providers"
                                            :key="prov.provider"
                                            class="combo-provider-group"
                                        >
                                            <button
                                                type="button"
                                                class="history-year-toggle combo-provider-toggle"
                                                @click.stop="toggleProvider(cat.category, prov.provider)"
                                            >
                                                <span class="catalog-heading"><span class="catalog-ordinal-l2">{{
                                                    providerOrdinal(cat.category, prov.provider) }}</span>{{
                                                            prov.provider }}<span class="catalog-count">{{
                                                        providerEntryCount(prov)
                                                        }}</span></span>
                                                <ChevronRight
                                                    class="year-chevron"
                                                    :class="{ open: isProviderOpen(cat.category, prov.provider) }"
                                                    :size="13"
                                                    :stroke-width="2.2"
                                                />
                                            </button>
                                            <template v-if="isProviderOpen(cat.category, prov.provider)">
                                                <div
                                                    v-if="engine === 'ol' && cat.category === 'historical' && prov.provider === 'ESRI Wayback'"
                                                    class="wayback-filter-bar"
                                                    @click.stop
                                                    @mousedown.stop
                                                >
                                                    <div class="wayback-filter-actions">
                                                        <button
                                                            type="button"
                                                            class="wayback-filter-btn"
                                                            :class="{ active: waybackFilterActive }"
                                                            :disabled="waybackFilterLoading"
                                                            @click.stop="filterWaybackByView"
                                                        >
                                                            <LoaderCircle
                                                                v-if="waybackFilterLoading"
                                                                class="wayback-spin"
                                                                :size="12"
                                                                :stroke-width="2.2"
                                                            />
                                                            <FilterIcon
                                                                v-else
                                                                :size="12"
                                                                :stroke-width="2.2"
                                                            />
                                                            <span>{{ waybackFilterLoading ? t('basemapCatalog.waybackFiltering') : t('basemapCatalog.waybackFilterView') }}</span>
                                                        </button>
                                                        <button
                                                            v-if="waybackFilterActive"
                                                            type="button"
                                                            class="wayback-filter-reset"
                                                            @click.stop="clearWaybackFilter"
                                                        >
                                                            <RotateCcw
                                                                :size="11"
                                                                :stroke-width="2.2"
                                                            />
                                                            <span>{{ t('basemapCatalog.waybackFilterReset') }}</span>
                                                        </button>
                                                    </div>
                                                    <div
                                                        v-if="waybackFilterError"
                                                        class="wayback-filter-hint is-error"
                                                    >{{ t('basemapCatalog.waybackFilterFailed') }}</div>
                                                    <div
                                                        v-else-if="waybackFilterActive && waybackFilterSummary"
                                                        class="wayback-filter-hint"
                                                    >{{ waybackFilterSummary.changedCount > 0
                                                        ? t('basemapCatalog.waybackFilterSummary', {
                                                            changed: waybackFilterSummary.changedCount,
                                                            total: waybackFilterSummary.totalReleases,
                                                            zoom: waybackFilterSummary.zoom,
                                                        })
                                                        : t('basemapCatalog.waybackFilterEmpty')
                                                    }}</div>
                                                </div>
                                                <!-- V3.7.16：第三级坐标目录已整体移除，条目平铺在服务商层，坐标由条目徽标承载 -->
                                                <div
                                                    v-for="entry in prov.entries"
                                                    :key="`${entry.id}:${entry.customUrl || ''}`"
                                                    class="custom-select-option history-option catalog-entry"
                                                    :class="{ selected: entry.customUrl ? entry.customUrl === customMapUrl : entry.id === selectedLayer }"
                                                    :title="entryTitle(entry)"
                                                    @click.stop="selectCatalogEntry(entry)"
                                                >
                                                    <span class="preset-index">{{ entry.number || '—' }}</span>
                                                    <span
                                                        v-if="entry.proxied"
                                                        class="entry-proxy-tag"
                                                        :title="t('basemapCatalog.proxyTagTitle')"
                                                    >proxy</span>
                                                    <span class="preset-name">{{ entry.label }}</span>
                                                    <span class="entry-coord-tag">{{ coordLabel(entry.coord) }}</span>
                                                </div>
                                            </template>
                                        </div>
                                    </template>
                                </template>
                            </div>
                        </template>
                    </div>
                </div>
            </div>

            <!-- 底部独立工具条：桌面与移动端同构，按「渲染与排序 | 辅助网格 | 收起」语义分组 -->
            <div class="switcher-toolbar">
                <button
                    type="button"
                    class="icon-toggle has-hover-label icon-hd"
                    :data-label="t('layer.hdRender')"
                    :class="{ 'hd-on': tileHDRendering }"
                    :title="t('layer.hdRenderTitle')"
                    :aria-label="t('layer.hdRender')"
                    :aria-pressed="tileHDRendering"
                    @click.stop="onToggleHD"
                >
                    <span
                        class="hd-badge"
                        aria-hidden="true"
                    >HD</span>
                </button>

                <template v-if="engine === 'ol'">
                    <button
                        ref="layerManageButtonRef"
                        type="button"
                        class="icon-toggle has-hover-label icon-layers"
                        :class="{ active: showLayerManager }"
                        :data-label="t('layer.basemapOrderShort')"
                        :title="t('layer.basemapOrder')"
                        :aria-label="t('layer.basemapOrder')"
                        :aria-expanded="showLayerManager"
                        @click="toggleLayerManager"
                    >
                        <Layers
                            :size="15"
                            :stroke-width="1.85"
                        />
                    </button>

                    <span
                        class="toolbar-divider"
                        aria-hidden="true"
                    ></span>

                    <button
                        type="button"
                        class="icon-toggle has-hover-label icon-graticule"
                        :data-label="t('layer.graticuleShort')"
                        :class="{ active: activeGraticule }"
                        :title="t('layer.graticule')"
                        :aria-label="t('layer.graticule')"
                        :aria-pressed="activeGraticule"
                        @click="emit('toggle-graticule')"
                    >
                        <Globe
                            :size="15"
                            :stroke-width="1.85"
                        />
                    </button>
                    <button
                        type="button"
                        class="icon-toggle has-hover-label icon-tile-grid"
                        :data-label="t('layer.tileGrid')"
                        :class="{ active: activeTileGrid }"
                        :title="t('layer.tileGridTitle')"
                        :aria-label="t('layer.tileGrid')"
                        :aria-pressed="activeTileGrid"
                        @click="emit('toggle-tile-grid')"
                    >
                        <Grid2X2
                            :size="15"
                            :stroke-width="1.85"
                        />
                    </button>
                    <button
                        v-if="basemapCircuitOpen"
                        type="button"
                        class="icon-toggle danger has-hover-label icon-reset"
                        :data-label="t('layer.resetLinkShort')"
                        :title="t('layer.networkErrorReset')"
                        :aria-label="t('layer.resetLink')"
                        @click="emit('reset-basemap-chain')"
                    >
                        <RotateCcw
                            :size="14"
                            :stroke-width="1.9"
                        />
                    </button>
                </template>

                <button
                    type="button"
                    class="icon-toggle has-hover-label icon-collapse"
                    :data-label="t('layer.collapsePanelShort')"
                    :title="t('layer.collapsePanel')"
                    :aria-label="t('layer.collapsePanel')"
                    :aria-expanded="true"
                    @click.stop="togglePanelCollapse"
                >
                    <ChevronsRight
                        :size="15"
                        :stroke-width="1.95"
                    />
                </button>
            </div>

            <!-- Cesium 引擎：3D overlay 开关 -->
            <div
                v-if="engine === 'cesium' && cesiumOverlays.length"
                class="cesium-overlay-toggles"
            >
                <label
                    v-for="overlay in cesiumOverlays"
                    :key="overlay.value"
                    class="cesium-overlay-item"
                >
                    <span class="switch-label-text">{{ overlay.label }}</span>
                    <input
                        type="checkbox"
                        class="mini-switch"
                        :checked="overlay.active"
                        @change="onCesiumOverlayToggle($event, overlay.value)"
                    />
                </label>
            </div>

            <div
                v-if="selectedLayer === 'custom'"
                class="custom-url-wrapper"
                :class="{ 'is-collapsed': isCustomPanelCollapsed }"
            >
                <button
                    type="button"
                    class="custom-url-head"
                    :aria-expanded="!isCustomPanelCollapsed"
                    aria-controls="custom-basemap-body"
                    :title="isCustomPanelCollapsed ? t('layer.expandCustomService') : t('layer.collapseCustomService')"
                    @click.stop="toggleCustomPanelCollapse"
                >
                    <span class="custom-url-head-title">
                        <Link2
                            :size="12"
                            :stroke-width="2.2"
                        />
                        <span>{{ t('layer.customService') }}</span>
                    </span>
                    <span class="custom-url-head-badge">{{ detectedServiceInfo?.name || t('layer.autoDetect') }}</span>
                    <ChevronDown
                        class="custom-url-chevron"
                        :class="{ open: !isCustomPanelCollapsed }"
                        :size="14"
                        :stroke-width="2.2"
                    />
                </button>

                <div
                    v-show="!isCustomPanelCollapsed"
                    id="custom-basemap-body"
                    class="custom-url-body"
                >

                <div class="custom-url-field">
                    <label
                        class="custom-field-label"
                        for="custom-tile-url"
                    >{{ t('layer.tileUrl') }}</label>
                    <div class="custom-input-shell">
                        <Globe2
                            class="custom-input-icon"
                            :size="13"
                            :stroke-width="2"
                        />
                        <input
                            id="custom-tile-url"
                            v-model="customUrlInput"
                            class="custom-url-input"
                            type="text"
                            inputmode="url"
                            spellcheck="false"
                            :placeholder="t('layer.serviceUrlPlaceholder')"
                            @keyup.enter="submitCustomUrl"
                        />
                        <button
                            class="custom-url-btn"
                            type="button"
                            :title="t('layer.loadServiceTitle')"
                            @click="submitCustomUrl"
                        >
                            <Check
                                :size="13"
                                :stroke-width="2.6"
                            />
                            <span>{{ t('layer.load') }}</span>
                        </button>
                    </div>
                </div>

                <div class="custom-url-field">
                    <label
                        class="custom-field-label"
                        for="custom-style-url"
                    >
                        {{ t('layer.styleUrl') }}
                        <span class="custom-field-hint">{{ t('layer.optionalVectorTile') }}</span>
                    </label>
                    <div class="custom-input-shell">
                        <Palette
                            class="custom-input-icon"
                            :size="13"
                            :stroke-width="2"
                        />
                        <input
                            id="custom-style-url"
                            v-model="customStyleUrlInput"
                            class="custom-url-input"
                            type="text"
                            inputmode="url"
                            spellcheck="false"
                            placeholder="MapLibre / Mapbox style.json"
                        />
                    </div>
                </div>

                <details class="ogc-advanced">
                    <summary :title="t('layer.advancedOnlySpecial')">
                        <SlidersHorizontal
                            class="ogc-advanced-icon"
                            :size="12"
                            :stroke-width="2"
                        />
                        <span class="ogc-advanced-title">{{ t('layer.advancedParams') }}</span>
                        <span class="ogc-advanced-hint">{{ t('layer.advancedOnlySpecialShort') }}</span>
                        <ChevronDown
                            class="ogc-advanced-arrow"
                            :size="12"
                            :stroke-width="2"
                        />
                    </summary>
                    <div class="ogc-options-grid">
                        <label class="ogc-field">
                            <span class="ogc-field-label">{{ t('layer.serviceType') }}</span>
                            <ThemedSelect
                                v-model="ogcServiceType"
                                class="ogc-control"
                                :title="t('layer.serviceTypeTitle')"
                                :options="[{ value: 'auto', label: t('layer.autoDetect') }, { value: 'xyz', label: 'XYZ' }, { value: 'wms', label: 'WMS 1.1.1 / 1.3.0' }, { value: 'wmts', label: 'WMTS 1.0.0' }, { value: 'mvt', label: 'MVT / Vector Tile' }]"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">{{ t('layer.xyzOrder') }}</span>
                            <ThemedSelect
                                v-model="ogcYScheme"
                                class="ogc-control"
                                :title="t('layer.xyzOrderTitle')"
                                :options="[{ value: 'auto', label: t('layer.auto') }, { value: 'zxy', label: t('layer.xyzSchemeZxy') }, { value: 'zyx', label: t('layer.xyzSchemeZyx') }, { value: 'tms', label: t('layer.xyzSchemeTms') }]"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">WMS STYLES</span>
                            <input
                                v-model="ogcStyles"
                                class="ogc-control"
                                :placeholder="t('layer.optional')"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">WMTS Style</span>
                            <input
                                v-model="ogcStyle"
                                class="ogc-control"
                                :placeholder="t('layer.optional')"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">VERSION</span>
                            <input
                                v-model="ogcVersion"
                                class="ogc-control"
                                :placeholder="t('layer.versionPlaceholder')"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">CRS / SRS</span>
                            <input
                                v-model="ogcCrs"
                                class="ogc-control"
                                :placeholder="t('layer.crsPlaceholder')"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">GetFeatureInfo</span>
                            <input
                                v-model="ogcInfoFormat"
                                class="ogc-control"
                                :placeholder="t('layer.infoFormatPlaceholder')"
                            />
                        </label>
                        <label class="ogc-field">
                            <span class="ogc-field-label">TileMatrixSet</span>
                            <input
                                v-model="ogcMatrixSet"
                                class="ogc-control"
                                :placeholder="t('layer.matrixSetPlaceholder')"
                            />
                        </label>
                        <label class="ogc-field ogc-field--wide">
                            <span class="ogc-field-label">{{ t('layer.tileFormat') }}</span>
                            <input
                                v-model="ogcFormat"
                                class="ogc-control"
                                placeholder="image/png"
                            />
                        </label>
                    </div>
                </details>

                <div
                    v-if="detectedServiceInfo"
                    class="detected-format-hint"
                >
                    <span class="detected-format-text">{{ t('layer.detectedService', { name: detectedServiceInfo.name })
                        }}</span>
                </div>

                <!-- WMS / WMTS 图层选择器：输入服务地址后自动枚举可选图层 -->
                <div
                    v-if="wmsLayersLoading || wmsLayerOptions.length"
                    class="wms-layer-picker"
                >
                    <label class="wms-layer-label">{{ detectedServiceInfo?.kind === 'wmts' ?
                        t('basemapCatalog.wmtsLayer') :
                        t('basemapCatalog.wmsLayer') }}<span
                            v-if="wmsLayersLoading"
                            class="wms-layer-loading"
                        >{{
                            t('basemapCatalog.enumerating') }}</span></label>
                    <ThemedSelect
                        v-if="!wmsLayersLoading && wmsLayerOptions.length"
                        v-model="selectedWmsLayer"
                        class="wms-layer-select"
                        :options="wmsLayerOptions.map((option: any) => ({ value: option.name, label: option.label }))"
                        searchable
                        @change="onWmsLayerChange"
                    />
                </div>
                </div>
            </div>

            <Teleport
                v-if="engine === 'ol'"
                defer
                to="#map-container"
            >
                <div
                    v-if="showLayerManager"
                    class="layer-manager-panel"
                    :style="layerManagerPanelStyle"
                >
                    <div class="panel-header">
                        <Layers
                            :size="16"
                            :stroke-width="2"
                        />
                        <span class="panel-header-title">{{ t('layer.layerOrder') }}</span>
                        <button
                            v-if="!isLayerSearchOpen"
                            type="button"
                            class="panel-search-toggle"
                            :title="t('layer.searchLayersTitle')"
                            @click="toggleLayerSearch"
                        >
                            <SearchIcon
                                :size="14"
                                :stroke-width="2"
                            />
                        </button>
                        <template v-else>
                            <input
                                ref="layerSearchInputRef"
                                v-model="layerSearchQuery"
                                class="layer-search-input"
                                :placeholder="t('layer.searchLayersTitle')"
                                @keydown.esc="closeLayerSearch"
                            />
                            <button
                                type="button"
                                class="close-search-btn"
                                :aria-label="t('layer.closeSearch')"
                                @click="closeLayerSearch"
                            >
                                <X
                                    :size="13"
                                    :stroke-width="2.2"
                                />
                            </button>
                        </template>
                        <button
                            type="button"
                            class="close-panel-btn"
                            :aria-label="t('layer.close')"
                            @click="showLayerManager = false"
                        >
                            <X
                                :size="16"
                                :stroke-width="2.2"
                            />
                        </button>
                    </div>
                    <div
                        ref="layerListRef"
                        class="layer-list"
                    >
                        <div
                            v-for="(layer, index) in layerList"
                            v-show="layerMatchesSearch(layer)"
                            :key="layer.id"
                            class="layer-item"
                            :draggable="!isTouchDevice && !layerSearchQuery.trim()"
                            :class="{ dragging: draggingIndex === index, 'is-off': !layer.visible, 'touch-drop-target': touchDragActive && touchDropIndex === index && touchDragIndex !== index }"
                            @dragstart="onDragStart($event, index)"
                            @dragend="onDragEnd"
                            @dragover.prevent
                            @drop="onDrop($event, index)"
                            @contextmenu.prevent="onLayerContextMenu(layer, index, $event)"
                            @touchstart="onLayerTouchStart(layer, index, $event)"
                            @touchmove="onLayerTouchMove"
                            @touchend="onLayerTouchEnd"
                            @touchcancel="onLayerTouchCancel"
                        >
                            <span
                                class="drag-handle"
                                :title="t('layer.dragSort')"
                            >
                                <GripVertical
                                    :size="14"
                                    :stroke-width="2"
                                />
                            </span>
                            <button
                                type="button"
                                class="visibility-btn"
                                :class="{ off: !layer.visible }"
                                :aria-label="layer.visible ? t('layer.hideLayer') : t('layer.showLayer')"
                                :title="layer.visible ? t('layer.hideLayer') : t('layer.showLayer')"
                                @click.stop="updateLayerVisibility(layer)"
                            >
                                <EyeOff
                                    v-if="!layer.visible"
                                    :size="16"
                                    :stroke-width="2"
                                />
                                <Eye
                                    v-else
                                    :size="16"
                                    :stroke-width="2"
                                />
                            </button>
                            <span class="layer-name">{{ layer.name }}</span>
                        </div>
                    </div>
                </div>
            </Teleport>

            <Teleport
                v-if="engine === 'ol'"
                defer
                to="#map-container"
            >
                <UiMenu
                    v-if="showLayerContextMenu"
                    :active="showLayerContextMenu"
                    :aria-label="t('layer.layerActions')"
                    class="layer-context-menu"
                    :style="layerContextMenuStyle"
                    @contextmenu.prevent
                >
                    <div
                        class="context-menu-item context-has-submenu"
                        @mouseenter="openUrlSubmenu"
                        @mouseleave="scheduleUrlSubmenuClose"
                    >
                        <span>{{ t('layer.urlOps') }}</span>
                        <ChevronRight
                            class="submenu-arrow"
                            :size="14"
                            :stroke-width="2.2"
                        />
                        <div
                            v-if="showUrlSubmenu"
                            class="context-submenu"
                            :style="layerContextSubmenuStyle"
                            @mouseenter="cancelUrlSubmenuClose"
                        >
                            <button
                                type="button"
                                class="context-menu-item"
                                @click="triggerLayerContextAction('copy-url')"
                            >
                                {{ t('layer.copyUrl') }}
                            </button>
                            <button
                                type="button"
                                class="context-menu-item"
                                @click="triggerLayerContextAction('view-url')"
                            >
                                {{ t('layer.viewUrl') }}
                            </button>
                        </div>
                    </div>

                    <!-- 透明度控制 -->
                    <div class="context-menu-item context-opacity-control">
                        <span class="opacity-label">{{ t('layer.opacity') }}</span>
                        <input
                            type="range"
                            min="0"
                            max="100"
                            :value="Math.round((layerOpacityMap.get(contextMenuLayer?.id) ?? 1) * 100)"
                            class="opacity-slider"
                            :title="t('layer.opacityTitle')"
                            @input="updateLayerOpacity($event)"
                        />
                        <span class="opacity-value">{{
                            Math.round((layerOpacityMap.get(contextMenuLayer?.id) ?? 1) * 100)
                            }}%</span>
                    </div>

                    <button
                        type="button"
                        class="context-menu-item"
                        @click="moveContextLayerToTop"
                    >
                        {{ t('layer.bringToFront') }}
                    </button>
                    <button
                        type="button"
                        class="context-menu-item"
                        @click="moveContextLayerToBottom"
                    >
                        {{ t('layer.sendToBack') }}
                    </button>
                </UiMenu>
            </Teleport>
        </template>
    </div>
</template>

<script lang="ts" src="./LayerControlPanel.ts"></script>

<style scoped>
/* 主题色半透玻璃浮层：背景随绿/蓝主题自动联动，内部白卡一体化 + 深底弱透明工具条 */
.layer-switcher {
    --ls-pad: 7px;
    --ls-gap: 6px;
    --ls-panel-radius: 16px;
    --ls-card-radius: 9px;
    --ls-toolbar-radius: 9px;
    position: absolute;
    top: 8px;
    right: 8px;
    display: flex;
    flex-direction: column;
    gap: var(--ls-gap);
    width: 320px;
    max-width: calc(100vw - 16px);
    background: linear-gradient(155deg,
            rgba(var(--brand-primary-dark-rgb), 0.88) 0%,
            color-mix(in srgb, rgba(var(--brand-primary-dark-rgb), 0.94) 76%, rgba(var(--shadow-rgb, 20, 45, 25), 0.94)) 100%);
    backdrop-filter: blur(16px) saturate(150%);
    -webkit-backdrop-filter: blur(16px) saturate(150%);
    border: 0;
    padding: var(--ls-pad);
    border-radius: var(--ls-panel-radius);
    box-shadow:
        0 0 0 1px rgba(255, 255, 255, 0.16),
        0 12px 30px -10px rgba(var(--shadow-rgb, 20, 45, 25), 0.42),
        inset 0 1px 0 rgba(255, 255, 255, 0.22);
    z-index: var(--z-local-overlay);
}

/* 展开过渡态：临时关闭 backdrop-filter，避免移动端胶囊→方形首帧重算模糊层导致纯绿底先行、白色骨架卡延后上屏 */
.layer-switcher.is-expanding {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
}

/* 展开目录时整面板上浮到弹层档：backdrop-filter 形成层叠上下文，
 * 内部 dropdown 的 z-index 无法越过地图控件，故由面板本体抬层 */
.layer-switcher.dropdown-open {
    z-index: var(--z-popover);
}

/* 移动端面板尺寸与自适应规则统一放在样式表末尾（须晚于基础规则，避免被同权重覆盖） */

/* ===== 顶部一体化白卡（地名搜索 + 底图选择器） ===== */
.switcher-card-stack {
    display: flex;
    flex-direction: column;
    gap: 0;
    border-radius: var(--ls-card-radius);
    box-shadow: 0 2px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
}

/* 搜索条与主行间距：抵消 LocationSearch 根节点的百分比底座，仅保留面板排版 */
.layer-switcher :deep(.location-search) {
    padding-bottom: 0;
}

/* LocationSearch 弱网超时兜底占位：收束为单行白底搜索栏骨架，避免透明 5 行列表压在深绿底上几乎不可见且撑高面板 */
.switcher-card-stack :deep(.async-skeleton) {
    height: 35px !important;
    min-height: 35px !important;
    border-radius: var(--ls-card-radius) var(--ls-card-radius) 0 0 !important;
    background: var(--bg-primary);
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.14);
    justify-content: center;
    overflow: hidden;
}

.switcher-card-stack :deep(.async-skeleton > div) {
    padding: 0 8px !important;
    gap: 0 !important;
    height: 100%;
    justify-content: center;
}

.switcher-card-stack :deep(.async-skeleton > div > :nth-child(n + 2)) {
    display: none !important;
}

.switcher-card-stack :deep(.async-skeleton > div > :first-child) {
    padding: 0 !important;
    align-items: center !important;
}

.switcher-card-stack :deep(.async-skeleton > div > :first-child > div) {
    flex-direction: row !important;
    align-items: center;
    gap: 8px !important;
}

.switcher-card-stack :deep(.async-skeleton > div > :first-child > div > :nth-child(2)) {
    display: none !important;
}

.switcher-card-stack :deep(.async-placeholder--failed) {
    height: 35px !important;
    min-height: 35px !important;
    border-radius: var(--ls-card-radius) var(--ls-card-radius) 0 0 !important;
    background: var(--bg-primary) !important;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.14);
}

/* 分页已整合进浅色 .search-results-card 底部栏，保留子组件深色文字以保对比度 */
.layer-switcher :deep(.page-text) {
    color: var(--text-secondary);
}

/* 搜索区：作为一体化白卡上半段，底部分隔线衔接底图选择器 */
.layer-switcher :deep(.search-form) {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 0;
    height: 35px;
    padding: 3px 3px 3px 0;
    border: 0;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.14);
    border-radius: var(--ls-card-radius) var(--ls-card-radius) 0 0;
    background: var(--bg-primary);
    transition: box-shadow var(--toc-transition-slow);
}

.layer-switcher :deep(.search-form:focus-within) {
    position: relative;
    z-index: var(--z-local-content);
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.layer-switcher :deep(.search-form .search-input) {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0 6px 0 10px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    box-shadow: none;
    color: var(--toc-text-primary);
    font-size: 13px;
}

.layer-switcher :deep(.search-form .search-input:focus) {
    outline: none;
    box-shadow: none;
}

.layer-switcher :deep(.search-form .search-clear-btn) {
    width: 22px;
    height: 22px;
    min-width: 22px;
    min-height: 22px;
    margin-right: 3px;
    border-radius: 6px;
}

.layer-switcher :deep(.search-form .service-pill-btn) {
    height: 26px;
    min-height: 26px;
    padding: 0 6px;
    font-size: 11px;
    border-radius: 6px;
}

.layer-switcher :deep(.search-action) {
    flex-shrink: 0;
}

.layer-switcher :deep(.search-form .search-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 6px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    box-shadow: 0 1px 2px rgba(var(--brand-primary-dark-rgb), 0.22);
    transition:
        filter 0.15s ease,
        transform 0.12s ease;
}

.layer-switcher :deep(.search-form .search-btn:hover) {
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    filter: brightness(1.06);
}

.layer-switcher :deep(.search-form .search-btn:active) {
    transform: scale(0.94);
}

/* 搜索出结果 / 骨架 / 空态时自动拆开白卡，避免结果列表与选择器直角硬拼 */
.switcher-card-stack :deep(.search-form:not(:last-child)) {
    border-bottom: 0;
    border-radius: var(--ls-card-radius);
    box-shadow: 0 2px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.switcher-card-stack :deep(.location-search > :last-child:not(.search-form)) {
    margin-bottom: var(--ls-gap);
}

.switcher-card-stack:has(:deep(.search-form:not(:last-child))) {
    box-shadow: none;
}

.switcher-card-stack:has(:deep(.search-form:not(:last-child))) .custom-select-trigger {
    border-radius: var(--ls-card-radius);
    box-shadow: 0 2px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

/* ===== 底部独立工具条（桌面与移动端同构） ===== */
.switcher-toolbar {
    display: flex;
    align-items: center;
    gap: 3px;
    height: 32px;
    padding: 0 4px;
    border-radius: var(--ls-toolbar-radius);
    background: rgba(255, 255, 255, 0.12);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10);
}

.toolbar-divider {
    width: 1px;
    height: 14px;
    margin: 0 2px;
    flex-shrink: 0;
    background: rgba(255, 255, 255, 0.22);
}

/* 图标钮（HD 徽标 / 图层管理 / 经纬线 / 瓦片网格 / 重置 / 收起） */
.icon-toggle {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 28px;
    height: 26px;
    padding: 0 6px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: rgba(255, 255, 255, 0.90);
    cursor: pointer;
    font-size: 11px;
    transition:
        color var(--toc-transition-fast),
        background-color var(--toc-transition-fast),
        box-shadow var(--toc-transition-fast),
        transform var(--toc-transition-fast);
}

.hd-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px 4px;
    border: 1.5px solid currentColor;
    border-radius: 4px;
    font-size: 10px;
    font-weight: 800;
    line-height: 1;
    letter-spacing: -0.02em;
}

/* 图标按钮文字仅在 hover / 键盘聚焦时浮现，常态不占工具条宽度 */
.icon-toggle.has-hover-label::after {
    content: attr(data-label);
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    z-index: var(--z-local-search);
    padding: 3px 7px;
    border-radius: 6px;
    background: rgba(9, 24, 38, 0.92);
    color: var(--text-on-brand);
    font-size: 11px;
    line-height: 1.4;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
    transform: translateX(-50%);
    transition:
        opacity var(--toc-transition-fast),
        visibility var(--toc-transition-fast);
}

.icon-collapse.has-hover-label::after {
    left: auto;
    right: 0;
    transform: none;
}

.icon-toggle.has-hover-label:hover::after,
.icon-toggle.has-hover-label:focus-visible::after {
    opacity: 1;
    visibility: visible;
}

.icon-toggle:hover {
    color: var(--text-on-brand);
    background: rgba(255, 255, 255, 0.16);
}

.icon-toggle:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.95);
    outline-offset: 2px;
}

.icon-toggle:active {
    transform: scale(0.95);
}

/* 激活态改为白色实底胶囊 + 主题深色图标，跨绿/蓝主题均清晰协调 */
.icon-toggle.hd-on,
.icon-toggle.active {
    color: var(--brand-accent-dark);
    background: rgba(255, 255, 255, 0.94);
    box-shadow: 0 1px 4px rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.icon-toggle.hd-on:hover,
.icon-toggle.active:hover {
    color: var(--brand-accent-dark);
    background: var(--bg-primary);
}

.icon-toggle.text-toggle span {
    white-space: nowrap;
}

.icon-toggle.danger {
    color: var(--danger-light);
    background: rgba(var(--danger-rgb), 0.22);
}

.icon-toggle.danger:hover {
    color: var(--text-on-brand);
    background: rgba(var(--danger-rgb), 0.36);
}

.icon-collapse {
    margin-left: auto;
    color: rgba(255, 255, 255, 0.82);
}

/* 图标尺寸单源（全部）：桌面基线由 CSS 锁定，模板 :size 仅为无样式兜底 */
.icon-toggle svg {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
}

.dropdown-arrow {
    width: 14px;
    height: 14px;
}

.year-chevron {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

.submenu-arrow {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

.custom-url-btn svg {
    width: 13px;
    height: 13px;
}

.drag-handle {
    display: inline-flex;
    align-items: center;
    /* 仅锁手柄自身：按住手柄滑动=拖拽，行内其余区域照常滚动 */
    touch-action: none;
}

.drag-handle svg {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
}

/* ===== 底图选择器（一体化白卡下半段，全宽不截断） ===== */
.custom-select-container {
    /* V3.7.16：去掉 position:relative——dropdown 的定位锚需要上浮到 .layer-switcher
     * 整个面板（左贴面板左缘、右不超面板右缘）。
     * 容器内无其他绝对定位子元素，移除后不影响布局；外部点击判定
     * （closest('.custom-select-container')）不受影响，dropdown 仍是其 DOM 子节点。 */
    width: 100%;
    min-width: 0;
    user-select: none;
}

.custom-select-trigger {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 34px;
    min-height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 0 0 var(--ls-card-radius) var(--ls-card-radius);
    background: var(--bg-primary);
    color: var(--toc-text-primary);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    text-align: left;
    transition:
        background-color var(--toc-transition-fast),
        color var(--toc-transition-fast),
        box-shadow var(--toc-transition-fast);
}

.custom-select-trigger:hover {
    background: color-mix(in srgb, var(--bg-primary) 94%, var(--brand-primary) 6%);
    color: var(--brand-accent-dark);
}

.custom-select-trigger:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--brand-primary);
}

.preset-label-text {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.preset-prefix {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--toc-text-secondary);
    font-size: 11px;
    font-weight: 600;
}

.preset-divider {
    display: block;
    flex-shrink: 0;
    width: 1px;
    height: 12px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
}

/* 折叠态胶囊：收起后只保留一行，宽度随内容收缩，绝不挤占鹰眼图 */
.collapsed-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
    height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 999px;
    background: var(--bg-primary);
    color: var(--brand-accent-dark);
    cursor: pointer;
    font-size: 12px;
    box-shadow: 0 2px 8px rgba(var(--brand-primary-dark-rgb), 0.22);
    transition:
        filter var(--toc-transition-fast),
        transform var(--toc-transition-fast);
}

.collapsed-chip:hover {
    filter: brightness(0.97);
}

.collapsed-chip:active {
    transform: scale(0.97);
}

.collapsed-chip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
}

.collapsed-chip svg {
    flex-shrink: 0;
}

.layer-switcher.is-collapsed {
    right: 8px;
    width: auto;
    min-width: 0;
    height: auto;
    padding: 4px;
    gap: 0;
    border-radius: 999px;
}

.dropdown-arrow {
    flex-shrink: 0;
    margin-left: auto;
    color: var(--toc-text-secondary);

    transition: transform 0.25s ease;
}

.dropdown-arrow.arrow-up {
    transform: rotate(180deg);
}

.custom-select-dropdown {
    position: absolute;
    top: calc(100% + 5px);
    /* V3.7.16 溢出修复 + V3.7.16 对齐：原 left:0/right:0 双锚被 width:max-content 覆盖
     * （显式宽度使 right 失效），超宽内容自左锚向右延伸，开关器贴屏幕右上角时直接
     * 溢出屏幕右缘。现改为宽度完全跟随面板容器（left:0/right:0 双锚 + width:auto）：
     * 左缘贴 LayerControlPanel 左缘，右缘不超其右缘；超宽内容靠行内 ellipsis 收缩
     * （catalog-heading / preset-name），calc(100vw) 护栏仅作极窄屏兜底。 */
    left: 0;
    right: 0;
    width: auto;
    max-width: calc(100vw - 16px);
    max-height: 450px;
    background: rgba(255, 255, 255, 0.98);
    border: 0;
    border-radius: 11px;
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.2),
        var(--toc-shadow-lg);
    z-index: var(--z-modal-high);
    /* V3.7.16：纵向为主、横向仅作兜底；原生横向滚动条默认约 15px，与目录行高相比过重 */
    overflow-x: auto;
    overflow-y: auto;
    animation: fadeIn 0.15s ease-out;
}

.custom-select-dropdown::-webkit-scrollbar {
    width: 6px;
    height: 4px;
}

.custom-select-dropdown::-webkit-scrollbar-track {
    background: transparent;
}

.custom-select-dropdown::-webkit-scrollbar-thumb {
    background: rgba(var(--brand-primary-rgb), 0.35);
    border-radius: 4px;
}

.custom-select-dropdown::-webkit-scrollbar-thumb:hover {
    background: rgba(var(--brand-primary-rgb), 0.55);
}

.custom-select-dropdown::-webkit-scrollbar-corner {
    background: transparent;
}

.custom-select-option {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 5px 10px;
    color: var(--toc-text-primary);
    cursor: pointer;
    font-size: 12px;

    transition: background var(--toc-transition-fast);
}

.preset-index {
    color: var(--brand-primary);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.custom-select-trigger .preset-index {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 1px 6px;
    border-radius: 5px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-accent-dark);
    font-size: 11px;
    line-height: 1.35;
    flex-shrink: 0;
}

.preset-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.custom-select-trigger .preset-name {
    font-weight: 500;
}

.custom-select-option:hover {
    background: var(--toc-primary-bg-hover);
}

.custom-select-option.selected {
    background: var(--toc-primary-bg-hover);
    color: var(--brand-accent-dark);
    font-weight: 600;
    box-shadow: inset 2px 0 0 var(--brand-primary);
}

.custom-select-option.selected .preset-index {
    color: var(--brand-accent-dark);
}

/* 历史影像区 */
.history-section-divider {
    height: 1px;
    margin: 5px 8px;
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.history-section-title {
    padding: 6px 11px 4px;
    color: var(--brand-accent-dark);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
}

.history-tabs {
    display: flex;
    gap: 3px;
    margin: 0 8px 6px;
    padding: 3px;
    border-radius: 9px;
    background: rgba(var(--brand-primary-rgb), 0.08);
}

.history-tab {
    flex: 1;
    padding: 4px 6px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
    font-size: 11px;
    transition:
        background var(--toc-transition-fast),
        color var(--toc-transition-fast);
}

.history-tab.active {
    background: var(--bg-primary);
    color: var(--brand-accent-dark);
    font-weight: 600;
    box-shadow: 0 1px 3px rgba(var(--brand-primary-dark-rgb), 0.18);
}

.history-option .preset-name {
    white-space: nowrap;
}

.history-year-group+.history-year-group {
    border-top: 1px solid rgba(var(--brand-primary-rgb), 0.09);
}

.history-year-toggle {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px;
    border: 0;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
    font-size: 12px;
    font-weight: 700;

    transition: background var(--toc-transition-fast);
}

.history-year-toggle:hover {
    background: var(--toc-primary-bg);
}

.catalog-search-bar {
    position: sticky;
    top: 0;
    z-index: var(--z-local-raised);
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 7px 8px;
    background: var(--bg-primary);
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-accent-muted);
}

.catalog-search-input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.16);
    border-radius: 7px;
    background: var(--bg-primary);
    color: var(--toc-text-primary);
    font-size: 12px;
    outline: none;
    transition:
        border-color var(--toc-transition-slow),
        box-shadow var(--toc-transition-slow);
}

.catalog-search-input:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.12);
}

.catalog-category-toggle {
    color: var(--brand-accent-dark);
    font-size: 12px;
}

.catalog-heading {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    /* V3.7.16：长标签（如 WMS/WMTS/MVT/XYZ）可收缩省略，防止撑破 dropdown 宽度上限 */
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
    color: var(--brand-accent-dark);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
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
    border-radius: 4px;
    background: var(--brand-primary);
    color: #fff;
    font-size: 11px;
}

.catalog-ordinal-l2 {
    min-width: 16px;
    color: var(--toc-text-light);
    font-size: 11px;
}

/* 精选条目的服务类型徽标：不能复用 entry-coord-tag（其 margin-left:auto 会把名称挤到中间） */
.entry-service-tag {
    flex: 0 0 auto;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--toc-text-light);
    font-size: 10px;
    line-height: 15px;
}

.entry-coord-tag {
    flex: 0 0 auto;
    margin-left: auto;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--toc-text-light);
    font-size: 10px;
    line-height: 15px;
}

/* V3.7.16：纠偏/代理标识——该图源经 VPS 瓦片代理（correction≠none 或 proxy='proxy'）；
 * 置于编号后、名称前，与右侧坐标徽标形成「前因后果」的阅读顺序 */
.entry-proxy-tag {
    flex: 0 0 auto;
    padding: 0 4px;
    border-radius: 3px;
    background: rgba(var(--brand-accent-rgb, var(--brand-primary-rgb)), 0.14);
    color: var(--brand-accent-dark);
    font-size: 10px;
    line-height: 15px;
    letter-spacing: 0.02em;
}

/* V3.7.16：二级服务商行升级为「节标题」——加粗 + 淡底色块 + 圆角，与平铺条目行
 * （无底色、常规字重、靠编号徽标辨识）明确分层；hover 仅加深不改几何 */
.combo-provider-toggle {
    /* V3.7.16：继承 .history-year-toggle 的 width:100% 时会叠加左右 4px margin，
     * 导致 dropdown 恒定横向溢出 8px 并触发过高的原生横向滚动条；此处扣除 margin */
    width: calc(100% - 8px);
    font-weight: 700;
    color: var(--toc-text-primary);
    background: rgba(var(--brand-primary-rgb), 0.06);
    border-radius: 6px;
    margin: 2px 4px;
    padding: 6px 10px;
}

.combo-provider-toggle:hover {
    background: rgba(var(--brand-primary-rgb), 0.11);
}

.catalog-trigger-hint {
    color: var(--toc-text-light);
    font-size: 10px;
    font-weight: normal;
}

/* V3.7.16：服务入口行（WMS/WMTS/MVT/XYZ）的动作胶囊——该行是「触发自定义 URL 输入」
 * 的入口而非折叠分组，用右对齐胶囊明示动作，替代紧贴长标签的裸提示文本 */
.catalog-trigger-chip {
    margin-left: auto;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-accent-dark);
    font-size: 10px;
    font-weight: 600;
    white-space: nowrap;
    transition: background 0.15s ease, color 0.15s ease;
}

.custom-select-option:hover .catalog-trigger-chip,
.history-year-toggle:hover .catalog-trigger-chip {
    background: rgba(var(--brand-primary-rgb), 0.16);
}

.catalog-result {
    align-items: flex-start;
    flex-wrap: wrap;
}

.catalog-crumb {
    flex: 1 0 100%;
    padding-left: 30px;
    color: var(--toc-text-light);
    font-size: 10px;
    line-height: 1.2;
}

.catalog-entry .preset-index {
    min-width: 26px;
    text-align: right;
}

.year-chevron {
    color: var(--toc-text-light);

    transition: transform var(--toc-transition-normal);
}

.wayback-filter-bar {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px 10px 6px 22px;
    border-bottom: 1px dashed var(--toc-border-light);
}

.wayback-filter-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
}

.wayback-filter-btn,
.wayback-filter-reset {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid var(--toc-border-light);
    background: var(--toc-primary-bg);
    color: var(--toc-text-secondary);
    font-size: 11px;
    line-height: 1.3;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.wayback-filter-btn:hover:not(:disabled),
.wayback-filter-reset:hover:not(:disabled) {
    border-color: var(--brand-primary);
    color: var(--brand-primary);
}

.wayback-filter-btn.active {
    background: rgba(var(--brand-primary-rgb), 0.12);
    border-color: rgba(var(--brand-primary-rgb), 0.45);
    color: var(--brand-primary);
    font-weight: 600;
}

.wayback-filter-btn:disabled {
    opacity: 0.7;
    cursor: wait;
}

.wayback-filter-hint {
    font-size: 10px;
    color: var(--toc-text-light);
    line-height: 1.3;
}

.wayback-filter-hint.is-error {
    color: var(--danger);
}

.wayback-spin {
    animation: wayback-spin-anim 0.9s linear infinite;
}

@keyframes wayback-spin-anim {
    from {
        transform: rotate(0deg);
    }

    to {
        transform: rotate(360deg);
    }
}

.year-chevron.open {
    transform: rotate(90deg);
}

.history-empty,
.history-updated {
    padding: 6px 12px;
    color: var(--toc-text-muted);
    font-size: 11px;
}

.history-updated {
    border-top: 1px solid rgba(var(--brand-primary-rgb), 0.12);
    color: var(--toc-text-light);
}

@keyframes fadeIn {
    from {
        opacity: 0;
        transform: translateY(-4px);
    }

    to {
        opacity: 1;
        transform: translateY(0);
    }
}

/* ===== 自定义瓦片服务（浅绿分组表单） ===== */
.custom-url-wrapper {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px 10px;
    min-width: 0;
    border-radius: 10px;
    background: var(--bg-brand-light);
    box-sizing: border-box;
}

.custom-url-wrapper.is-collapsed {
    gap: 0;
    padding: 4px 10px;
}

.custom-url-head {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 1px 6px;
    border: none;
    border-bottom: 1px solid rgba(var(--brand-primary-rgb), 0.12);
    background: transparent;
    text-align: left;
    cursor: pointer;
    min-width: 0;
    border-radius: 6px;
    transition: background-color 0.15s ease;
}

.custom-url-head:hover {
    background: rgba(var(--brand-primary-rgb), 0.06);
}

.custom-url-head:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.45);
    outline-offset: 1px;
}

.custom-url-wrapper.is-collapsed .custom-url-head {
    padding: 2px 1px;
    border-bottom-color: transparent;
}

.custom-url-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
}

.custom-url-chevron {
    flex-shrink: 0;
    color: var(--toc-text-light);
    transition: transform 0.18s ease;
}

.custom-url-chevron.open {
    transform: rotate(180deg);
}

.custom-url-head-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--toc-text-dark);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
}

.custom-url-head-title svg {
    color: var(--brand-primary-dark);
}

.custom-url-head-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    margin-left: auto;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--bg-primary);
    box-shadow: inset 0 0 0 1px rgba(var(--brand-primary-rgb), 0.16);
    color: var(--brand-accent-muted);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.02em;
}

.custom-url-head-badge::before {
    content: '';
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--brand-primary);
}

.custom-url-field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
}

.custom-field-label {
    display: flex;
    align-items: baseline;
    gap: 5px;
    min-width: 0;
    padding-left: 1px;
    color: var(--toc-text-secondary);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.02em;
}

.custom-field-hint {
    overflow: hidden;
    color: var(--toc-text-muted);
    font-size: 10px;
    font-weight: 400;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.custom-input-shell {
    display: flex;
    align-items: center;
    height: 32px;
    padding: 2px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.20);
    border-radius: 8px;
    background: var(--bg-primary);
    transition:
        border-color var(--toc-transition-slow),
        background-color var(--toc-transition-slow),
        box-shadow var(--toc-transition-slow);
}

.custom-url-field:focus-within .custom-input-shell {
    border-color: var(--brand-primary);
    background: var(--bg-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.custom-input-icon {
    flex: 0 0 auto;
    margin: 0 1px 0 6px;
    color: var(--toc-text-muted);
}

.custom-url-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--toc-text-dark);
    font-size: 12px;
    outline: none;
}

.custom-url-input::placeholder {
    color: var(--toc-text-light);
}

.custom-url-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 26px;
    padding: 0 9px;
    border: none;
    border-radius: 6px;
    background: var(--brand-gradient);
    color: var(--text-on-brand);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 1px 2px rgba(var(--brand-primary-dark-rgb), 0.25);
    transition:
        filter 0.12s ease,
        transform 0.12s ease;
}

.custom-url-btn:hover {
    filter: brightness(1.06);
}

.custom-url-btn:active {
    transform: scale(0.96);
}

/* 高级参数：折叠时是一条轻量工具行，展开后是浅绿参数面板 */
.ogc-advanced {
    margin-top: 1px;
    border: 1px solid transparent;
    border-radius: 8px;
    transition:
        border-color var(--toc-transition-slow),
        background-color var(--toc-transition-slow);
}

.ogc-advanced[open] {
    border-color: rgba(var(--brand-primary-rgb), 0.16);
    background: rgba(255, 255, 255, 0.72);
}

.ogc-advanced summary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 26px;
    padding: 2px 4px;
    border-radius: 7px;
    cursor: pointer;
    list-style: none;
    color: var(--toc-text-secondary);
    font-size: 11px;
    transition:
        color var(--toc-transition-fast),
        background-color var(--toc-transition-fast);
}

.ogc-advanced summary::-webkit-details-marker {
    display: none;
}

.ogc-advanced summary:hover {
    color: var(--brand-accent-dark);
    background: rgba(255, 255, 255, 0.7);
}

.ogc-advanced summary:focus-visible {
    outline: 2px solid rgba(var(--brand-primary-rgb), 0.5);
    outline-offset: 1px;
}

.ogc-advanced-icon {
    flex-shrink: 0;
    color: var(--toc-text-secondary);
}

.ogc-advanced-title {
    flex-shrink: 0;
    font-weight: 600;
}

.ogc-advanced-hint {
    overflow: hidden;
    color: var(--toc-text-light);
    font-size: 10px;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.ogc-advanced-arrow {
    flex-shrink: 0;
    margin-left: auto;
    color: var(--toc-text-muted);
    transition: transform 0.18s ease;
}

.ogc-advanced[open] .ogc-advanced-arrow {
    transform: rotate(180deg);
}

.ogc-advanced summary:active .ogc-advanced-arrow {
    scale: 0.94;
}

.ogc-options-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    margin-top: 2px;
    padding: 6px;
    border-top: 1px solid rgba(var(--brand-primary-rgb), 0.10);
}

.ogc-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.ogc-field--wide {
    grid-column: span 2;
}

.ogc-field-label {
    padding-left: 1px;
    overflow: hidden;
    color: var(--toc-text-secondary);
    font-size: 10px;
    font-weight: 600;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.ogc-control {
    width: 100%;
    min-width: 0;
    height: 26px;
    padding: 0 7px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.20);
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--toc-text-dark);
    font-size: 11px;
    outline: none;
    transition:
        border-color var(--toc-transition-fast),
        box-shadow var(--toc-transition-fast);
}

.ogc-control::placeholder {
    color: var(--toc-text-light);
}

.ogc-control:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.12);
}

.themed-select.ogc-control {
    border: 0;
    padding: 0;
    background: transparent;
    height: auto;
    box-shadow: none;
}

.themed-select.ogc-control :deep(.themed-select-trigger) {
    height: 26px;
    min-height: 26px;
    padding: 0 7px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.20);
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 11px;
    transition:
        border-color var(--toc-transition-fast),
        box-shadow var(--toc-transition-fast);
}

.themed-select.ogc-control.open :deep(.themed-select-trigger),
.themed-select.ogc-control :deep(.themed-select-trigger:hover:not(:disabled)),
.themed-select.ogc-control :deep(.themed-select-trigger:focus-visible) {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.12);
}

.detected-format-hint {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 3px 7px;
    border-radius: 6px;
    background: var(--bg-brand-light);
    color: var(--brand-accent-dark);
    font-size: 10px;
    font-weight: 500;
}

.detected-format-hint::before {
    content: '';
    flex: 0 0 auto;
    width: 5px;
    height: 5px;
    border-radius: 999px;
    background: var(--brand-primary);
}

.detected-format-text {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

/* ===== WMS 图层选择器 ===== */
.wms-layer-picker {
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.wms-layer-label {
    padding-left: 1px;
    color: var(--toc-text-secondary);
    font-size: 10px;
    font-weight: 600;
}

.wms-layer-loading {
    font-weight: 400;
    color: var(--toc-text-light);
}

.wms-layer-select {
    width: 100%;
    min-width: 0;
}

.wms-layer-select :deep(.themed-select-trigger) {
    height: 26px;
    min-height: 26px;
    padding: 0 7px;
    border: 1px solid rgba(var(--brand-primary-rgb), 0.20);
    border-radius: 6px;
    background: var(--bg-primary);
    color: var(--text-primary);
    font-size: 11px;
    transition:
        border-color var(--toc-transition-fast),
        box-shadow var(--toc-transition-fast);
}

.wms-layer-select.open :deep(.themed-select-trigger),
.wms-layer-select :deep(.themed-select-trigger:hover:not(:disabled)),
.wms-layer-select :deep(.themed-select-trigger:focus-visible) {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.12);
}

/* ===== 图层管理浮层 ===== */
.layer-manager-panel {
    position: absolute;
    /* V3.7.16：宽度由 inline style 同步 .layer-switcher 面板宽度（左右缘精确对齐），
     * 此处 216px 仅作锚点计算前的兜底；超窄屏护栏与面板同规 */
    width: 216px;
    max-width: calc(100vw - 16px);
    background: rgba(255, 255, 255, 0.97);
    /* 视觉层次规范：浮层去常驻描边，硬边界改环状阴影（不参与布局，跟随圆角） */
    border: 0;
    border-radius: 12px;
    box-shadow:
        0 0 0 1px rgba(var(--brand-primary-rgb), 0.18),
        var(--toc-shadow-lg);
    padding: 0;
    max-height: 300px;
    overflow-y: auto;
    z-index: var(--z-modal);
}

.layer-manager-panel::-webkit-scrollbar {
    width: 8px;
}

.layer-manager-panel::-webkit-scrollbar-track {
    background: rgba(240, 245, 240, 0.8);
}

.layer-manager-panel::-webkit-scrollbar-thumb {
    background: var(--brand-primary-light);
    border-radius: 4px;
}

.layer-manager-panel::-webkit-scrollbar-thumb:hover {
    background: var(--brand-primary-light);
}

.panel-header {
    position: sticky;
    top: 0;
    z-index: var(--z-local-overlay);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 8px 10px;
    background: var(--bg-brand-light);
    border-bottom: 1px solid var(--brand-primary-lighter);
    border-radius: 4px 4px 0 0;
    font-size: 13px;
    font-weight: bold;
    color: var(--brand-accent-dark);
}

.panel-header-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.panel-search-toggle {
    /* V3.7.16：搜索改为独立图标钮（标题回归纯文本），圆形触达区 + hover 淡底 */
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
}

.panel-search-toggle:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-accent-dark);
}

.panel-search-toggle:hover {
    color: var(--brand-accent);
}

.layer-search-input {
    flex: 1;
    min-width: 0;
    padding: 4px 6px;
    border: 1px solid var(--brand-primary-lighter);
    border-radius: 4px;
    background: var(--bg-primary);
    color: var(--toc-text-primary);
    font-size: 12px;
    font-weight: normal;
    outline: none;
}

.layer-search-input:focus {
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.12);
}

.close-search-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
}

.close-search-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
}

.close-search-btn svg {
    width: 13px;
    height: 13px;
}

/* 图标尺寸单源落在 CSS：模板 :size 仅为无样式兜底 */
.panel-header svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
}

.close-panel-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--toc-text-secondary);
    cursor: pointer;
    transition:
        background 0.12s ease,
        color 0.12s ease,
        transform 0.12s ease;
}

.close-panel-btn:hover {
    background: rgba(var(--danger-rgb), 0.12);
    color: var(--danger);
    transform: scale(1.06);
}

.close-panel-btn:active {
    transform: scale(0.96);
}

.layer-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
}

.layer-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px;
    background: var(--bg-secondary);
    border: 1px solid var(--border-light);
    border-radius: 4px;
    cursor: move;
    font-size: 13px;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
}

.layer-item:hover {
    background: var(--bg-secondary);
}

.layer-item.dragging {
    opacity: 0.5;
    background: var(--border-light);
}

/* 触摸拖拽落点：目标行顶部插入线 */
.layer-item.touch-drop-target {
    box-shadow: 0 -2px 0 var(--brand-primary);
}

/* 隐藏图层整行淡化 */
.layer-item.is-off {
    background: rgba(0, 0, 0, 0.03);
}

.layer-item.is-off .layer-name {
    opacity: 0.55;
}

.drag-handle {
    cursor: grab;
    color: var(--text-muted);
    font-weight: bold;
    padding-right: 4px;
}

.drag-handle.mobile-hint {
    cursor: pointer;
    color: var(--brand-primary);
    font-weight: bold;
    padding-right: 4px;
    font-size: 16px;
}

/* 眼睛显隐开关 */
.visibility-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--brand-primary);
    cursor: pointer;
    transition:
        color var(--toc-transition-fast),
        background var(--toc-transition-fast),
        transform var(--toc-transition-fast);
}

.visibility-btn:hover {
    background: rgba(var(--brand-primary-rgb), 0.12);
    transform: scale(1.05);
}

.visibility-btn:active {
    transform: scale(0.96);
}

.visibility-btn.off {
    color: var(--text-muted);
}

.visibility-btn.off:hover {
    background: rgba(0, 0, 0, 0.06);
}

/* 图标尺寸单源：桌面基线由 CSS 锁定，与模板 :size 兜底一致 */
.close-panel-btn svg {
    width: 16px;
    height: 16px;
}

.visibility-btn svg {
    width: 18px;
    height: 18px;
}

.layer-name {
    flex: 1;
}

.layer-context-menu {
    position: absolute;
    min-width: 152px;
    background: var(--panel-bg);
    border: 1px solid var(--border-brand-light);
    border-radius: 6px;
    box-shadow: var(--panel-shadow);
    padding: 4px;
    z-index: var(--z-modal-high);
}

.context-menu-item {
    width: 100%;
    border: none;
    background: transparent;
    text-align: left;
    font-size: 12px;
    color: var(--text-primary);
    padding: 6px 8px;
    border-radius: 4px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
}

.context-menu-item:hover {
    background: var(--bg-brand-light);
    color: var(--brand-accent-dark);
}

.context-has-submenu {
    position: relative;
}

.context-opacity-control {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    background: var(--bg-brand-light);
}

.opacity-label {
    font-size: 12px;
    color: var(--text-primary);
    white-space: nowrap;
    flex-shrink: 0;
}

.opacity-slider {
    flex: 1;
    min-width: 80px;
    height: 4px;
    -webkit-appearance: none;
    appearance: none;
    background: var(--bg-brand-lighter);
    border-radius: 2px;
    outline: none;
    cursor: pointer;
}

.opacity-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--brand-primary);
    cursor: pointer;
    border: 2px solid white;
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
}

.opacity-slider::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--brand-primary);
    cursor: pointer;
    border: 2px solid white;
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
}

.opacity-value {
    font-size: 11px;
    color: var(--text-primary);
    min-width: 30px;
    text-align: right;
    font-weight: 600;
    flex-shrink: 0;
}

.context-submenu {
    position: absolute;
    min-width: 136px;
    background: rgba(255, 255, 255, 0.99);
    border: 1px solid var(--border-brand-light);
    border-radius: 6px;
    box-shadow: 0 8px 18px rgba(15, 23, 42, 0.2);
    padding: 4px;
    z-index: calc(var(--z-modal) + 110);
}

.submenu-arrow {
    color: var(--text-secondary);
    font-size: 10px;
}

@media (max-width: 768px) {
    .layer-switcher {
        top: 5px;
        right: 3px;
    }
}

/* 根本修复：触摸样式与 JS 的 isTouchDevice 同源对齐。
 * 窄屏命中前者（覆盖 F12 模拟），粗指针命中后者（覆盖真机/平板横屏触摸）。
 * 任一命中即放大，桌面细指针宽屏不受影响。 */
@media (max-width: 768px),
(pointer: coarse) {

    /* 悬停提示在触屏无意义，且会遮挡相邻按钮；语义由 aria-label 承担 */
    .icon-toggle.has-hover-label::after {
        display: none;
    }

    .layer-manager-panel {
        width: 240px;
        max-height: 60vh;
    }

    .layer-item {
        padding: 8px;
        gap: 10px;
        font-size: 14px;
    }

    .panel-header {
        padding: 10px 10px 10px 12px;
    }

    .panel-header svg {
        width: 18px;
        height: 18px;
    }

    .visibility-btn {
        width: 32px;
        height: 32px;
    }

    .visibility-btn svg {
        width: 20px;
        height: 20px;
    }

    .close-panel-btn {
        width: 30px;
        height: 30px;
    }

    .close-panel-btn svg {
        width: 18px;
        height: 18px;
    }

    /* 底部工具条与选择触发器触屏档（平板粗指针等宽屏触控保持 ≥40px 命中区） */
    .switcher-toolbar {
        height: 42px;
        padding: 0 3px;
    }

    .icon-toggle {
        min-width: 40px;
        height: 40px;
        padding: 4px;
        border-radius: 10px;
        background-clip: content-box;
    }

    .icon-toggle.hd-on,
    .icon-toggle.active {
        color: var(--brand-accent-dark);
        background: rgba(255, 255, 255, 0.94);
        background-clip: content-box;
        box-shadow: none;
    }

    .icon-toggle.danger {
        padding: 4px;
        background-clip: content-box;
    }

    .icon-toggle svg {
        width: 17px;
        height: 17px;
    }

    /* V3.7.19 折叠态胶囊触屏档：命中区 ≥40px，图标同步放大 */
    .collapsed-chip {
        min-height: 40px;
        padding: 0 12px;
        font-size: 13px;
    }

    .collapsed-chip svg {
        width: 18px;
        height: 18px;
    }

    .layer-switcher :deep(.search-form) {
        height: auto;
        min-height: 44px;
    }

    .layer-switcher :deep(.search-form .search-input) {
        min-height: 38px;
        padding: 6px 6px 6px 10px;
        font-size: 14px;
    }

    .layer-switcher :deep(.search-form .search-clear-btn) {
        width: 24px;
        height: 24px;
        min-width: 24px;
        min-height: 24px;
        margin-right: 2px;
    }

    .layer-switcher :deep(.search-form .service-pill-btn) {
        height: 26px;
        min-height: 26px;
        padding: 0 5px;
        font-size: 11px;
    }

    .layer-switcher :deep(.search-form .search-btn) {
        width: 38px;
        height: 38px;
        border-radius: 7px;
    }

    .layer-switcher :deep(.search-form .search-btn svg) {
        width: 15px;
        height: 15px;
    }

    .dropdown-arrow {
        width: 16px;
        height: 16px;
    }

    .year-chevron {
        width: 16px;
        height: 16px;
    }

    .submenu-arrow {
        width: 16px;
        height: 16px;
    }

    /* 自定义瓦片服务表单触屏档：可点击目标按基线 ≥40px，控件同步加高 */
    .custom-input-shell {
        height: 44px;
    }

    .custom-url-wrapper {
        padding: 4px 10px 10px;
        max-height: min(52vh, 360px);
        overflow-y: auto;
        overscroll-behavior: contain;
        -webkit-overflow-scrolling: touch;
    }

    .custom-url-wrapper.is-collapsed {
        padding: 0 10px;
        overflow: visible;
    }

    .custom-url-head {
        min-height: 40px;
        padding: 0 2px;
    }

    .custom-url-head-badge {
        max-width: 42%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .custom-url-input {
        font-size: 13px;
    }

    .custom-url-btn {
        height: 40px;
        padding: 0 14px;
        font-size: 12px;
    }

    .custom-url-btn svg {
        width: 15px;
        height: 15px;
    }

    .custom-select-trigger {
        height: auto;
        min-height: 40px;
    }

    .ogc-advanced summary {
        min-height: 36px;
    }

    .ogc-field-label,
    .wms-layer-label {
        font-size: 11px;
    }

    input.ogc-control,
    .themed-select.ogc-control :deep(.themed-select-trigger),
    .wms-layer-select :deep(.themed-select-trigger) {
        height: auto;
        min-height: 40px;
        font-size: 12px;
    }

    .drag-handle svg {
        width: 18px;
        height: 18px;
    }

    /* V3.7.16：统一目录树新增控件同步放大（折叠行 / 关闭钮 / 搜索框触屏目标 ≥40px） */
    .close-search-btn {
        width: 40px;
        height: 40px;
    }

    .close-search-btn svg {
        width: 16px;
        height: 16px;
    }

    .catalog-search-input,
    .layer-search-input {
        min-height: 40px;
        font-size: 14px;
    }

    .history-year-toggle {
        min-height: 40px;
    }

    .wayback-filter-btn,
    .wayback-filter-reset {
        min-height: 40px;
        padding: 0 12px;
        font-size: 12px;
    }

    .custom-select-option {
        min-height: 40px;
    }

    /* V3.7.16：小屏限制下拉高度，条目徽标（entry-coord-tag）字号同步放大保证可读 */
    .custom-select-dropdown {
        max-height: min(450px, 62vh);
    }

    .entry-coord-tag,
    .entry-service-tag,
    .entry-proxy-tag {
        font-size: 11px;
        padding: 2px 7px;
    }

    /* V3.7.16：标题搜索入口此前约 35px，补齐触屏目标 ≥40px */
    .panel-search-toggle {
        min-height: 40px;
        display: inline-flex;
        align-items: center;
    }
}

@media (max-width: 768px),
(max-height: 500px) and (pointer: coarse) {
    .layer-switcher {
        /* ===== V3.7.31 窄屏与横屏触控设计令牌（同心圆角 + 125px 鹰眼齐平下限） =====
         * 常态总高 = 搜索(34) + 底图(33) + 间距(6) + 工具条(40) + 上下内距(6*2) = 125px；
         * 外圆角 14px = 内卡片圆角 8px + 内距 6px。 */
        --ls-pad: 6px;
        --ls-gap: 6px;
        --ls-row-search: 34px;
        --ls-row-basemap: 33px;
        --ls-row-tools: 40px;
        --ls-panel-radius: 14px;
        --ls-card-radius: 8px;
        --ls-toolbar-radius: 9px;
        top: 5px;
        right: 3px;
        width: min(288px, calc(100vw - 152px));
        max-width: calc(100vw - 152px);
        min-width: 0;
        /* 必须是 min-height 而不是 height：搜索出结果或展开自定义 URL 时内容远超 125px，
         * min-height 保持常态与鹰眼图齐平下限，内容增加时自然长高而不溢出到面板外。 */
        min-height: calc(var(--ls-row-search) + var(--ls-row-basemap) + var(--ls-row-tools) + var(--ls-gap) + var(--ls-pad) * 2);
        padding: var(--ls-pad);
        gap: var(--ls-gap);
        box-sizing: border-box;
        justify-content: flex-start;
        border-radius: var(--ls-panel-radius);
    }

    .layer-switcher.is-collapsed {
        right: 10px;
        width: auto;
        min-width: 0;
        height: auto;
        /* 必须清零 min-height：基础规则用 min-height 托底 125px，折叠态只应包住胶囊 */
        min-height: 0;
        padding: 4px;
        border-radius: 999px;
    }

    .collapsed-chip {
        min-height: var(--ls-row-tools);
    }

    .layer-switcher:has(.custom-url-wrapper),
    .layer-switcher:has(.cesium-overlay-toggles) {
        height: auto;
    }

    .custom-url-wrapper:not(.is-collapsed) {
        max-height: min(46vh, 220px);
        overflow-y: auto;
    }

    /* 工具条：显式 40px 高 + space-evenly 均布；隐藏竖线为 320–360px 窄屏留出触控余量 */
    .switcher-toolbar {
        justify-content: space-evenly;
        gap: 0;
        width: 100%;
        height: var(--ls-row-tools);
        flex: 0 0 var(--ls-row-tools);
        padding: 0;
        box-sizing: border-box;
        overflow-x: auto;
        scrollbar-width: none;
    }

    .toolbar-divider {
        display: none;
    }

    .switcher-toolbar>.icon-toggle {
        flex: 0 0 40px;
        width: var(--ls-row-tools);
        min-width: 40px;
        height: var(--ls-row-tools);
        padding: 4px;
        margin-left: 0;
    }

    .custom-select-trigger {
        height: var(--ls-row-basemap);
        min-height: var(--ls-row-basemap);
        padding: 0 8px;
        font-size: 12.5px;
        box-sizing: border-box;
    }

    .custom-select-trigger .preset-index {
        padding: 1px 5px;
        font-size: 10.5px;
    }

    .icon-toggle svg {
        width: 16px;
        height: 16px;
    }

    .icon-collapse {
        opacity: 0.85;
    }

    .icon-collapse svg {
        width: 15px;
        height: 15px;
    }

    .layer-switcher :deep(.search-form) {
        height: var(--ls-row-search);
        min-height: var(--ls-row-search);
        padding: 3px 4px 3px 0;
        box-sizing: border-box;
    }

    .layer-switcher :deep(.search-form .search-input) {
        height: 26px;
        min-height: 26px;
        padding: 0 6px 0 9px;
        font-size: 13px;
    }

    .layer-switcher :deep(.search-form .search-clear-btn) {
        width: 24px;
        height: 24px;
        min-width: 24px;
        min-height: 24px;
        margin-right: 2px;
    }

    .layer-switcher :deep(.search-form .service-pill-btn) {
        height: 26px;
        min-height: 26px;
        padding: 0 5px;
        font-size: 11px;
    }

    .layer-switcher :deep(.search-form .search-btn) {
        width: 26px;
        height: 26px;
        border-radius: 6px;
    }

    .layer-switcher :deep(.search-form .search-btn svg) {
        width: 14px;
        height: 14px;
    }

    .layer-switcher :deep(.search-form .search-btn:active) {
        transform: scale(0.96);
    }

    /* 移动端展开骨架三段高度严格对齐真实令牌（34 + 1 + 33 / 6 / 40），消除底部绿带与切换跳变 */
    .sk-ls-card .sk-ls-row:first-child {
        height: var(--ls-row-search);
    }

    .sk-ls-card .sk-ls-row:last-child {
        height: var(--ls-row-basemap);
    }

    .sk-ls-toolbar {
        height: var(--ls-row-tools);
        flex: 0 0 var(--ls-row-tools);
    }

    .switcher-card-stack :deep(.async-skeleton),
    .switcher-card-stack :deep(.async-placeholder--failed) {
        height: var(--ls-row-search) !important;
        min-height: var(--ls-row-search) !important;
    }
}

/* 320–380px 需同时避让鹰眼图，仅收紧外距，不再增加面板高度。 */
@media (max-width: 380px) {
    .layer-switcher {
        right: 6px;
        width: min(288px, calc(100vw - 144px));
        max-width: calc(100vw - 144px);
    }

    .custom-select-trigger {
        padding: 0 8px;
    }
}

@media (max-width: 340px) {
    .layer-switcher {
        right: 4px;
        width: calc(100vw - 140px);
        max-width: calc(100vw - 140px);
    }
}

@media (prefers-reduced-motion: reduce) {

    .layer-switcher .icon-toggle,
    .layer-switcher :deep(.search-form .search-clear-btn) {
        width: 24px;
        height: 24px;
        min-width: 24px;
        min-height: 24px;
        margin-right: 2px;
    }

    .layer-switcher :deep(.search-form .service-pill-btn) {
        height: 26px;
        min-height: 26px;
        padding: 0 5px;
        font-size: 11px;
    }

    .layer-switcher :deep(.search-form .search-btn) {
        transition-duration: 0.01ms;
    }

    .layer-switcher .icon-toggle:active,
    .layer-switcher :deep(.search-form .search-btn:active) {
        transform: none;
    }

    .wayback-spin {
        animation: none;
    }
}

/* Cesium overlay 开关 */
.cesium-overlay-toggles {
    margin-top: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.cesium-overlay-item {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--bg-brand-light);
    font-size: 12px;
    cursor: pointer;
}

.cesium-overlay-item input[type="checkbox"] {
    width: 14px;
    height: 14px;
    cursor: pointer;
}

/* 展开过渡骨架屏：尺寸对齐 .switcher-card-stack（35 + 1 + 35）与 .switcher-toolbar（32），避免挂载瞬间高度跳变 */
.layer-switcher-skeleton {
    position: relative;
    z-index: var(--z-local-content);
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    gap: var(--ls-gap);
    width: 100%;
    min-width: 0;
}

.sk-ls-card {
    display: flex;
    flex-direction: column;
    border-radius: var(--ls-card-radius);
    background: var(--bg-primary);
    box-shadow: 0 2px 6px rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    overflow: hidden;
}

.sk-ls-row {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 35px;
    padding: 0 8px;
    min-width: 0;
}

.sk-ls-row .sk-w-60 {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
    max-width: 60%;
}

.sk-ls-row .sk-w-50 {
    flex: 1 1 auto;
    width: auto;
    min-width: 0;
    max-width: 50%;
}

.sk-ls-divider {
    height: 1px;
    background: rgba(var(--brand-primary-rgb), 0.14);
}

.sk-ls-pill {
    width: 44px;
    height: 20px;
}

.sk-ls-btn {
    width: 24px;
    height: 24px;
    margin-left: auto;
}

.sk-ls-prefix {
    width: 26px;
}

.sk-ls-arrow {
    width: 14px;
    height: 14px;
    margin-left: auto;
}

.sk-ls-toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 6px;
    border-radius: var(--ls-toolbar-radius);
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.22);
}

.sk-ls-tool {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.22);
}

.sk-ls-tool-end {
    margin-left: auto;
}
</style>
