/**
 * 功能名称：HomeView 侧边栏、面板页签、天气看板、属性浮窗与拖拽分栏状态 Composable
 * 说    明：集中管理 SidePanel 展开/收起（含 useTimerRegistry 扫光动画定时器）、拖拽调宽、
 *           工具箱子标签二次点击切换、天气看板 2D 联动、账号中心浮窗与属性查询结果浮窗。
 */
import { nextTick, provide, reactive, ref, shallowRef, watch, type Ref } from 'vue';
import { useChatStore } from '@common/chat/stores/useChatStore';
import { useCompassStore } from '@common/compass/stores/useCompassStore';
import { useWeatherStore } from '@common/weather/stores/useWeatherStore';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import { useTimerRegistry } from '@common/composables/useTimerRegistry';
import { MAP_VIEW_OL } from '@ol/url-state/useMapViewUrlState';
import type { QueryResultEnvelope } from '@common/data-protocol/querySource';
import { importIntoActiveScene } from '@common/data-import/importIntake';
import type { GeorefRestoreReadyPayload } from '@common/data-import/utils/georefVectorizeUtils';

export const DEFAULT_SIDE_PANEL_RATIO = 30;
export const MIN_SIDE_PANEL_RATIO = 20;
export const MAX_SIDE_PANEL_RATIO = 70;

export interface UseHomePanelsDeps {
    mapContainerRef: Ref<any>;
    is3DMode: Ref<boolean>;
    replaceMapView: (view: string, opts?: any) => Promise<any>;
    setMapView?: (view: string, opts?: any) => Promise<any>;
}

export function useHomePanels(deps: UseHomePanelsDeps) {
    const { mapContainerRef, is3DMode, replaceMapView, setMapView } = deps;
    const message = useMessage();
    const { t } = useLocale();
    const weatherStore = useWeatherStore();
    const compassStore = useCompassStore();
    const chatStore = useChatStore();
    const { later, cancel } = useTimerRegistry();

    const locationInfo = reactive({
        isInDihuan: false,
        lonLat: [0, 0],
    });

    const selectedImage = ref('');
    const isWeatherBoardMode = ref(false);
    const shouldLoadWeatherChartPanel = ref(false);
    const isMagicMode = ref(false);
    const magicEffectData = ref('');
    const isSidePanelCollapsed = ref(true);
    const isPanelRevealing = ref(false);
    let revealTimerHandle: ReturnType<typeof later> | null = null;

    const shouldLoadSidePanel = ref(false);
    watch(isSidePanelCollapsed, (collapsed) => {
        if (!collapsed && !shouldLoadSidePanel.value) {
            shouldLoadSidePanel.value = true;
        }
    });
    const activeSidePanelTab = ref('info');
    const toolboxTab = ref('layers');
    const userLayers = shallowRef<any[]>([]);
    const featureQueryMeta = ref<{ title?: string } | null>(null);
    /** V3.7.28：统一查询信封；存在时面板优先按分组字段渲染 */
    const queryEnvelope = ref<QueryResultEnvelope | null>(null);
    const showQueryPanel = ref(false);
    const toolboxOverview = shallowRef({ drawCount: 0, uploadCount: 0, layers: [] as any[] });
    const baseLayers = shallowRef<any[]>([]);
    const uploadProgress = ref<{ phase: string; [key: string]: any }>({ phase: 'idle' });
    const latestSearchPoi = ref<Record<string, any>>({});
    const activeFeature = ref({ key: 'info', label: '' });
    // 视图标题跟随实际切换结果，覆盖 URL、Agent、加载失败回退等入口。
    // TopBar 只发出请求，不能提前反转一份本地状态来决定当前视图文案。
    watch(
        [is3DMode, () => activeFeature.value.key],
        () => {
            if (activeFeature.value.key !== '3d') return;
            activeFeature.value = {
                key: '3d',
                label: t(is3DMode.value ? 'topbar.view3d' : 'topbar.view2d'),
            };
        },
    );
    const isAccountPanelOpen = ref(false);
    const hasOpenedAccountPanel = ref(false);
    watch(isAccountPanelOpen, (open) => {
        if (open && !hasOpenedAccountPanel.value) {
            hasOpenedAccountPanel.value = true;
        }
    });
    const isAccountPanelFullscreen = ref(false);

    const sidePanelRatio = ref(DEFAULT_SIDE_PANEL_RATIO);
    const isPanelDragging = ref(false);

    provide('isSidePanelCollapsed', isSidePanelCollapsed);

    function handlePanelResize(leftRatio: number): void {
        isPanelDragging.value = true;
        const rightRatio = 100 - leftRatio;
        sidePanelRatio.value = Math.max(
            MIN_SIDE_PANEL_RATIO,
            Math.min(MAX_SIDE_PANEL_RATIO, rightRatio),
        );
    }

    function handlePanelResizeEnd(): void {
        isPanelDragging.value = false;
        nextTick(() => {
            mapContainerRef.value?.updateSize?.();
        });
    }

    function handleLocationChange(locationData: any): void {
        Object.assign(locationInfo, locationData);

        const lon = Number(locationData?.lon);
        const lat = Number(locationData?.lat);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
            weatherStore.setMapPointTrigger({
                lon,
                lat,
                source: String(locationData?.source || 'location-change'),
            });
        }
    }

    function stopCompassTransientInteractions(): void {
        compassStore.setPlacementMode(false);
    }

    function openSidePanelTab(tab: string, keepCompassPlacement = false): void {
        if (!keepCompassPlacement) {
            stopCompassTransientInteractions();
        }
        activeSidePanelTab.value = tab;
        if (!shouldLoadSidePanel.value) {
            shouldLoadSidePanel.value = true;
        }
        isSidePanelCollapsed.value = false;
    }

    function toggleSidePanel(): void {
        if (isSidePanelCollapsed.value && !shouldLoadSidePanel.value) {
            shouldLoadSidePanel.value = true;
        }
        isSidePanelCollapsed.value = !isSidePanelCollapsed.value;
        if (isSidePanelCollapsed.value) {
            compassStore.setPlacementMode(false);
        } else {
            isPanelRevealing.value = true;
            cancel(revealTimerHandle);
            revealTimerHandle = later(() => {
                isPanelRevealing.value = false;
                revealTimerHandle = null;
            }, 620);
        }
        message.soup();
    }

    function openChat(): void {
        openSidePanelTab('chat');
    }

    // 非聊天域的入口（如罗盘宫位面板的「问 AI 解释」）通过 store 请求展开聊天侧栏。
    // 用请求计数而非布尔量，保证连续点击同一宫位时每次都能触发展开动作。
    watch(
        () => chatStore.openChatSignal,
        () => {
            openChat();
        },
    );

    function openToolbox(): void {
        openSidePanelTab('toolbox');
    }

    async function openCompassPanel(): Promise<void> {
        openSidePanelTab('compass', true);
        await compassStore.ensureConfigLoaded();
    }

    /** 路线规划面板的初始交通方式（入口 / URL 还原时写入，面板挂载或变化时读取） */
    const routeInitialMode = ref('drive');

    function openRoutePlanner(mode?: string): void {
        if (mode) routeInitialMode.value = mode;
        openSidePanelTab('route');
    }

    function openBuildingsPanel(): void {
        openSidePanelTab('buildings');
    }

    /**
     * 打开 AI 影像地理重建面板。
     * 框选组件依赖 OL 地图实例（provide('olMap')），故强制切回二维后再展开侧栏。
     */
    async function openGeorefPanel(): Promise<void> {
        if (setMapView) {
            await setMapView(MAP_VIEW_OL);
        } else {
            is3DMode.value = false;
            await replaceMapView(MAP_VIEW_OL);
        }
        openSidePanelTab('georef');
        activeFeature.value = { key: 'georef', label: t('topbar.georefStudio') };
    }

    /**
     * 坐标往返还原/矢量化完成后自动加载到二维场景并登记 TOC。
     * 若等待期间用户已切到三维视图，先切回二维 OL 再入图，避免导入静默落空。
     * - GeoJSON（影像矢量化）：透传 `presentation` 唯一值分色渲染规则，走单文件导入直通分支；
     * - GeoTIFF（栅格回注）：走既有栅格导入管线 fitView 并登记 TOC。
     */
    async function handleGeorefRestored(payload: GeorefRestoreReadyPayload): Promise<void> {
        if (!payload?.intake) return;
        if (is3DMode.value) {
            if (setMapView) {
                await setMapView(MAP_VIEW_OL);
            } else {
                is3DMode.value = false;
                await replaceMapView(MAP_VIEW_OL);
            }
            await nextTick();
            mapContainerRef.value?.updateSize?.();
        }
        await importIntoActiveScene(payload.intake, 'ol');
    }

    function handleActivateFeature(feature: any): void {
        activeFeature.value = feature || { key: 'info', label: t('shell.news') };
    }

    function handleSwitchSidePanelTab(tab: string): void {
        if (tab !== 'compass') {
            stopCompassTransientInteractions();
        }
        activeSidePanelTab.value = tab;
    }

    function handleSwitchToolboxTab(tab: string): void {
        const next = String(tab || '').trim();
        if (next) toolboxTab.value = next;
    }

    function handleControlsOpenTab(tab: string): void {
        const next = String(tab || '').trim();
        if (!next) return;

        handleSwitchSidePanelTab(next);
        if (!shouldLoadSidePanel.value) {
            shouldLoadSidePanel.value = true;
        }
        isSidePanelCollapsed.value = false;
    }

    function handleControlsToggleTab(tab: string): void {
        const next = String(tab || '').trim();
        if (!next) return;

        if (!isSidePanelCollapsed.value && activeSidePanelTab.value === next) {
            isSidePanelCollapsed.value = true;
            compassStore.setPlacementMode(false);
            return;
        }
        handleControlsOpenTab(next);
    }

    function handleControlsOpenToolboxTab(tab: string): void {
        const next = String(tab || '').trim();
        if (!next) return;

        if (toolboxTab.value === next) {
            toolboxTab.value = 'layers';
            nextTick(() => {
                toolboxTab.value = next;
            });
        } else {
            toolboxTab.value = next;
        }
        handleControlsOpenTab('toolbox');
    }

    function handleControlsToggleToolboxTab(tab: string): void {
        if (!isSidePanelCollapsed.value && activeSidePanelTab.value === 'toolbox') {
            isSidePanelCollapsed.value = true;
            compassStore.setPlacementMode(false);
            return;
        }
        handleControlsOpenToolboxTab(tab);
    }

    function handleAccountPanelFullscreenChange(fullscreen: boolean): void {
        isAccountPanelFullscreen.value = Boolean(fullscreen);
        if (isAccountPanelFullscreen.value) {
            isAccountPanelOpen.value = true;
        }
    }

    function handleToggleAccountPanel(): void {
        isAccountPanelOpen.value = !isAccountPanelOpen.value;
    }

    function handleCloseChat(): void {
        activeSidePanelTab.value = 'info';
        activeFeature.value = { key: 'info', label: t('shell.news') };
    }

    function toggleWeatherBoardMode(): void {
        const openingWeather = !isWeatherBoardMode.value;

        if (openingWeather) {
            if (!shouldLoadWeatherChartPanel.value) {
                shouldLoadWeatherChartPanel.value = true;
            }
            if (!shouldLoadSidePanel.value) {
                shouldLoadSidePanel.value = true;
            }
            activeSidePanelTab.value = 'weather';
            isSidePanelCollapsed.value = false;
            if (setMapView) {
                void setMapView(MAP_VIEW_OL);
            } else {
                is3DMode.value = false;
                void replaceMapView(MAP_VIEW_OL);
            }
            activeFeature.value = { key: 'weather-board', label: t('shell.weather') };
        } else {
            activeSidePanelTab.value = 'info';
            activeFeature.value = { key: 'map', label: t('shell.mapView') };
        }
        isWeatherBoardMode.value = openingWeather;
    }

    function handleActivateMagic(effectName: string): void {
        if (effectName === 'off') {
            isMagicMode.value = false;
            magicEffectData.value = '';
        } else {
            isMagicMode.value = true;
            magicEffectData.value = effectName;
        }
    }

    function handleGraphicsOverview(data: any): void {
        toolboxOverview.value = data || { drawCount: 0, uploadCount: 0, layers: [] };
    }

    function handleUploadProgressChange(progress: any): void {
        uploadProgress.value = progress || { phase: 'idle' };
    }

    function handleSearchPoiSelected(poiPayload: any): void {
        const service = String(poiPayload?.service || '')
            .trim()
            .toLowerCase();
        if (service && service !== 'amap') return;
        const poiid = String(poiPayload?.poiid || '').trim();

        latestSearchPoi.value = {
            ...poiPayload,
            poiid,
            _syncAt: Date.now(),
        };
    }

    function closeQueryPanel(): void {
        showQueryPanel.value = false;
        featureQueryMeta.value = null;
        queryEnvelope.value = null;
    }

    /**
     * 统一查询信封入口：由 MapContainer 的 query-result 事件驱动
     * @param envelope 查询信封
     */
    function handleQueryResult(envelope: QueryResultEnvelope | null): boolean {
        if (!envelope || envelope.schemaVersion !== 1 || !Array.isArray(envelope.fields) || !envelope.fields.length) return false;
        if (typeof envelope.sourceId !== 'string' || typeof envelope.sourceName !== 'string') return false;
        queryEnvelope.value = envelope;
        featureQueryMeta.value = envelope.title ? { title: envelope.title } : null;
        showQueryPanel.value = true;
        return true;
    }

    return {
        locationInfo,
        selectedImage,
        isWeatherBoardMode,
        shouldLoadWeatherChartPanel,
        isMagicMode,
        magicEffectData,
        isSidePanelCollapsed,
        isPanelRevealing,
        shouldLoadSidePanel,
        activeSidePanelTab,
        toolboxTab,
        userLayers,
        featureQueryMeta,
        queryEnvelope,
        showQueryPanel,
        toolboxOverview,
        baseLayers,
        uploadProgress,
        latestSearchPoi,
        activeFeature,
        isAccountPanelOpen,
        hasOpenedAccountPanel,
        isAccountPanelFullscreen,
        sidePanelRatio,
        isPanelDragging,
        handlePanelResize,
        handlePanelResizeEnd,
        handleLocationChange,
        toggleSidePanel,
        openChat,
        openToolbox,
        openCompassPanel,
        routeInitialMode,
        openRoutePlanner,
        openBuildingsPanel,
        openGeorefPanel,
        handleGeorefRestored,
        handleActivateFeature,
        handleSwitchSidePanelTab,
        handleSwitchToolboxTab,
        handleControlsOpenTab,
        handleControlsToggleTab,
        handleControlsToggleToolboxTab,
        handleAccountPanelFullscreenChange,
        handleToggleAccountPanel,
        handleCloseChat,
        toggleWeatherBoardMode,
        handleActivateMagic,
        handleGraphicsOverview,
        handleUploadProgressChange,
        handleSearchPoiSelected,
        closeQueryPanel,
        handleQueryResult,
    };
}
