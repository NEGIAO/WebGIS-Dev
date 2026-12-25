import { parseNodataSpec } from '@common/data-import/rasterUtils';
import { layerActionFailed, layerActionOk, type LayerActionResult } from '@common/map-adapter/types';

function syncMetadataField(target: any, key: string, value: any): void {
    target.metadata = { ...(target.metadata || {}), [key]: value };
    const standardItem = target.standardTocItem || target.metadata?.standardTocItem;
    if (standardItem) {
        standardItem.metadata = { ...(standardItem.metadata || {}), [key]: value };
    }
}

export function useUserLayerRasterActions({
    normalizeLayerId,
    findUserLayer,
    emitUserLayersChange,
}: {
    normalizeLayerId: (layerId: any) => string;
    findUserLayer: (layerId: any) => any;
    emitUserLayersChange: () => void;
}) {
    async function setUserLayerNodata({
        layerId,
        nodataValue,
    }: {
        layerId?: any;
        nodataValue?: string | null;
    } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const apply = target.metadata?.applyRasterNodata;
        if (typeof apply !== 'function') {
            return layerActionFailed(
                'NOT_RASTER',
                '当前图层不是栅格，或该栅格未提供 NoData 重算入口',
                id,
            );
        }

        const text = nodataValue === null || nodataValue === undefined
            ? ''
            : String(nodataValue).trim();
        const { error } = parseNodataSpec(text);
        if (error) {
            return layerActionFailed('NODATA_INVALID', error, id);
        }
        let applied: { nodataValue: string | null } | null;
        try {
            applied = await apply(text || null);
        } catch (error: any) {
            return layerActionFailed(
                'NODATA_APPLY_FAILED',
                `重算栅格渲染失败：${error?.message || error}`,
                id,
            );
        }

        const appliedNodata = applied?.nodataValue ?? null;
        syncMetadataField(target, 'nodataValue', appliedNodata);
        emitUserLayersChange();
        return layerActionOk(id, { nodataValue: appliedNodata });
    }

    async function setUserLayerColorRamp({
        layerId,
        colorRamp,
    }: {
        layerId?: any;
        colorRamp?: string | null;
    } = {}): Promise<LayerActionResult> {
        const id = normalizeLayerId(layerId);
        const target = findUserLayer(id);
        if (!target) {
            return layerActionFailed('LAYER_NOT_FOUND', `No user layer matches id "${id}"`, id);
        }

        const apply = target.metadata?.applyRasterColorRamp;
        if (typeof apply !== 'function') {
            return layerActionFailed(
                'NOT_SINGLE_BAND_RASTER',
                '当前图层不是单波段栅格，或未提供色带切换入口',
                id,
            );
        }

        const nextRamp = String(colorRamp || '').trim();
        let applied: { colorRamp: string } | null;
        try {
            applied = await apply(nextRamp);
        } catch (error: any) {
            return layerActionFailed(
                'COLOR_RAMP_APPLY_FAILED',
                `切换栅格色带失败：${error?.message || error}`,
                id,
            );
        }

        const appliedRamp = applied?.colorRamp ?? nextRamp;
        syncMetadataField(target, 'rasterColorRamp', appliedRamp);
        emitUserLayersChange();
        return layerActionOk(id, { colorRamp: appliedRamp });
    }

    return {
        setUserLayerNodata,
        setUserLayerColorRamp,
    };
}
