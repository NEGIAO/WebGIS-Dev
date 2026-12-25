/**
 * 功能名称：HomeView 行政区边界图层辅助 Composable
 */
import type { Ref } from 'vue';

export function useHomeDistrictActions({
    mapContainerRef,
    tocStore,
    message,
    t,
}: {
    mapContainerRef: Ref<any>;
    tocStore: any;
    message: any;
    t: (key: string, params?: Record<string, any>) => string;
}) {
    function getLayerMetaById(layerId: string) {
        const id = String(layerId || '').trim();
        if (!id) return null;
        return tocStore.getLayerMeta(id);
    }

    function isDistrictLayer(layerId: string): boolean {
        return String(getLayerMetaById(layerId)?.sourceType || '') === 'district-boundary';
    }

    function getDistrictMeta(layerId: string) {
        const meta = getLayerMetaById(layerId);
        if (!meta || String(meta.sourceType || '') !== 'district-boundary') return null;
        return meta;
    }

    function focusDistrictLayer(layerId: string): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.focusDistrictByAdcode?.({
            adcode: meta.adcode,
            name: meta.name,
            fit: true,
        });
        return true;
    }

    function handleDistrictLayerVisibility(layerId: string, visible: boolean): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.setDistrictLayerVisibility?.(meta.adcode, !!visible);
        return true;
    }

    function handleDistrictLayerRemove(layerId: string): boolean {
        const meta = getDistrictMeta(layerId);
        if (!meta) return false;

        mapContainerRef.value?.removeDistrictLayer?.(meta.adcode);
        message.success(t('home.districtRemoved', { name: meta.name }));
        return true;
    }

    function syncDistrictLayerVisibility(layerId: string): void {
        const activeId = String(layerId || '').trim();
        const districtLayers = tocStore.layerMetadataList.filter(
            (meta: any) => String(meta.sourceType || '') === 'district-boundary',
        );
        if (!districtLayers.length) return;

        districtLayers.forEach((meta: any) => {
            const shouldShow = meta.id === activeId;
            if (meta.visible === shouldShow) return;
            tocStore.upsertLayerMeta({
                ...meta,
                visible: shouldShow,
            });
        });
    }

    return {
        isDistrictLayer,
        focusDistrictLayer,
        handleDistrictLayerVisibility,
        handleDistrictLayerRemove,
        syncDistrictLayerVisibility,
    };
}
