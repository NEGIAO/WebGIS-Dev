/**
 * 影像坐标往返面板底图预设与活动地图引擎双向同步 composable。
 * 从 GeorefStudio.ts 拆出，保持面板实例精简且低于架构文件行数阈值。
 */
import { computed, ref, watch, type Ref } from 'vue';
import { createLayerConfigs } from '@/constants';
import {
    listDownloadablePresets,
    type DownloadablePreset,
} from '@common/data-import/utils/basemapTemplate';
import { getActiveMapEngineAdapter } from '@common/map-adapter';
import type { useMessage } from '@common/shell/useMessage';

export interface BasemapSyncHost {
    selectedPreset: Ref<string>;
    tilePresets: { value: DownloadablePreset[] };
    unbindBasemapSync: (() => void) | null;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function syncBasemapSelectionHost(
    host: Pick<BasemapSyncHost, 'selectedPreset' | 'tilePresets'>,
    id = getActiveMapEngineAdapter()?.getBasemap() || '',
): void {
    const nextId = String(id || '').trim();
    if (host.tilePresets.value.some((item) => item.id === nextId)) {
        host.selectedPreset.value = nextId;
    }
}

export function bindBasemapSyncHost(host: BasemapSyncHost): void {
    host.unbindBasemapSync?.();
    host.unbindBasemapSync = null;
    const adapter = getActiveMapEngineAdapter();
    if (!adapter) return;
    const handler = (payload: { id?: string } | undefined): void => {
        syncBasemapSelectionHost(host, payload?.id);
    };
    adapter.on('basemap-change', handler);
    host.unbindBasemapSync = () => adapter.off('basemap-change', handler);
    syncBasemapSelectionHost(host, adapter.getBasemap());
}

export async function pushBasemapToMapHost(host: BasemapSyncHost, id: string): Promise<void> {
    const nextId = String(id || '').trim();
    if (!nextId || nextId === 'custom') return;
    const adapter = getActiveMapEngineAdapter();
    if (!adapter) return;
    if (adapter.getBasemap() === nextId) return;
    try {
        if (!adapter.isReady()) throw new Error('Map engine is not ready');
        await adapter.setBasemap(nextId);
    } catch {
        host.message.warning(`${host.t('georef.basemap')}：${host.t('district.loadFailed')}`);
    } finally {
        if (getActiveMapEngineAdapter() === adapter) syncBasemapSelectionHost(host, adapter.getBasemap());
    }
}

export interface GeorefBasemapSyncDeps {
    customTemplate: Ref<string>;
    onPresetChanged: () => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefBasemapSync(deps: GeorefBasemapSyncDeps) {
    const selectedPreset = ref('');
    const layerConfigVersion = ref(0);
    let layerConfigMap = new Map<string, any>();
    let layerConfigBuilt = false;
    let tiandituTk = '';
    let ovitalTdtkey = '';
    let henuArcgisToken = '';

    const tilePresets = computed<DownloadablePreset[]>(() => {
        void layerConfigVersion.value;
        return listDownloadablePresets(layerConfigMap);
    });

    const presetOptions = computed(() =>
        tilePresets.value.map((preset) => ({ value: preset.id, label: preset.label })),
    );

    const activePreset = computed(() =>
        tilePresets.value.find((preset) => preset.id === selectedPreset.value) || null,
    );

    const isCustomPreset = computed(() => activePreset.value?.isCustom === true);

    const tileTemplate = computed(() => {
        if (isCustomPreset.value) return deps.customTemplate.value.trim();
        return activePreset.value?.template || '';
    });

    const host: BasemapSyncHost = {
        selectedPreset,
        tilePresets,
        unbindBasemapSync: null,
        message: deps.message,
        t: deps.t,
    };

    const onPresetChange = async (value: string | number): Promise<void> => {
        selectedPreset.value = String(value);
        await pushBasemapToMapHost(host, String(value));
    };

    const refreshLayerConfigs = (nextTkRaw: any, nextKeyRaw: any, nextHenuTokenRaw: any): void => {
        const nextTk = String(nextTkRaw || '').trim();
        const nextKey = String(nextKeyRaw || '').trim();
        const nextHenuToken = String(nextHenuTokenRaw || '').trim();
        if (
            layerConfigBuilt
            && nextTk === tiandituTk
            && nextKey === ovitalTdtkey
            && nextHenuToken === henuArcgisToken
        ) return;
        if (nextTk) tiandituTk = nextTk;
        if (nextKey) ovitalTdtkey = nextKey;
        if (nextHenuToken) henuArcgisToken = nextHenuToken;
        layerConfigBuilt = true;
        layerConfigMap = new Map(
            createLayerConfigs(tiandituTk, ovitalTdtkey, '', henuArcgisToken)
                .map((item: any) => [item.id, item]),
        );
        layerConfigVersion.value += 1;
    };

    const setupWatchers = (): void => {
        watch(
            tilePresets,
            (list) => {
                if (!layerConfigBuilt || !list.length) return;
                if (selectedPreset.value !== 'custom') syncBasemapSelectionHost(host);
                if (list.some((item) => item.id === selectedPreset.value)) return;
                const mapId = getActiveMapEngineAdapter()?.getBasemap() || '';
                const preferred = list.find((item) => item.id === mapId) || list[0];
                selectedPreset.value = preferred.id;
            },
            { immediate: true },
        );

        watch(selectedPreset, (id) => {
            const preset = tilePresets.value.find((item) => item.id === id);
            if (preset?.template) deps.customTemplate.value = preset.template;
            deps.onPresetChanged();
        });

        watch(() => getActiveMapEngineAdapter(), () => bindBasemapSyncHost(host), { immediate: true });
    };

    const dispose = (): void => {
        host.unbindBasemapSync?.();
        host.unbindBasemapSync = null;
    };

    return {
        selectedPreset,
        layerConfigVersion,
        tilePresets,
        presetOptions,
        activePreset,
        isCustomPreset,
        tileTemplate,
        onPresetChange,
        refreshLayerConfigs,
        setupWatchers,
        dispose,
    };
}
