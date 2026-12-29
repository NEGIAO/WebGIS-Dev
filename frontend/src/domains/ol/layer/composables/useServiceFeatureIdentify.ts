/**
 * OL 在线服务要素点查与罗盘点击让路逻辑（从 useLayerControlHandlers.ts 拆分）。
 */
import { watch } from 'vue';
import { toLonLat, transformExtent } from 'ol/proj';
import { unByKey } from 'ol/Observable';
import { buildRequestProxyUrl } from '@ol/tile-source/tileLifecycle';
import { queryCandidateAtPoint } from '@common/basemap/wmsService';
import { composeIdentifyHeading } from '@common/basemap/identifyPresentation';
import { getQuerySource } from '@common/data-protocol/querySource';
import { renderOrderedIds, useRemoteServices } from '@common/basemap/remoteServices';
import { shouldSkipIdentifyForCompass } from './compassIdentifyGuard';

export function createServiceFeatureIdentify(options: {
    selectedLayerRef?: any;
    mapInstanceRef?: any;
    onIdentifyResult?: any;
    shouldSuppressIdentify?: () => boolean;
    isAttributeQueryEnabledRef?: any;
}) {
    const {
        selectedLayerRef,
        mapInstanceRef,
        onIdentifyResult,
        shouldSuppressIdentify,
        isAttributeQueryEnabledRef,
    } = options;

    let arcgisIdentifyInfo: any = null;
    let identifyClickKey: any = null;
    let identifyBoundMap: any = null;
    let identifySeq = 0;
    const remoteStore = useRemoteServices();

    function collectIdentifyCandidates() {
        const candidates: any[] = [];
        if (arcgisIdentifyInfo && selectedLayerRef?.value === 'custom') {
            candidates.push({
                serviceTitle: arcgisIdentifyInfo.title || '自定义服务',
                info: arcgisIdentifyInfo,
            });
        }
        for (const record of remoteStore.records.value) {
            if (!record.visible || !record.queryable) continue;
            if (record.kind === 'wms') {
                candidates.push({
                    serviceTitle: record.title || record.url,
                    info: { ...record, wms: true },
                });
                continue;
            }
            if (record.kind !== 'arcgis') continue;
            for (const name of renderOrderedIds(record)) {
                candidates.push({
                    serviceTitle: record.title || record.url,
                    info: { ...record, arcgis: true },
                    subLayerName: name,
                });
            }
        }
        return candidates;
    }

    async function handleMapIdentify(evt: any): Promise<void> {
        if (isAttributeQueryEnabledRef && !isAttributeQueryEnabledRef.value) return;
        if (shouldSuppressIdentify?.()) return;
        if (shouldSkipIdentifyForCompass(mapInstanceRef?.value, evt)) return;
        const candidates = collectIdentifyCandidates();
        if (!candidates.length) return;
        const map = mapInstanceRef?.value;
        if (!map || !evt?.coordinate) return;

        const view = map.getView();
        const size = map.getSize();
        if (!size?.[0]) return;
        const lonLat = toLonLat(evt.coordinate, view.getProjection());
        let extentDeg: any[] = [];
        try {
            extentDeg = transformExtent(view.calculateExtent(size), view.getProjection(), 'EPSG:4326');
        } catch {
            /* 投影转换失败时留空 */
        }

        const seq = ++identifySeq;
        const settled = await Promise.allSettled(
            candidates.map((candidate) =>
                queryCandidateAtPoint(
                    candidate,
                    lonLat as [number, number],
                    { extent: extentDeg, width: size[0], height: size[1] },
                    { buildProxyUrl: buildRequestProxyUrl },
                ),
            ),
        );
        if (seq !== identifySeq) return;

        settled.forEach((entry, index) => {
            if (entry.status === 'rejected') {
                console.warn(
                    '[Identify] 候选查询失败:',
                    candidates[index]?.subLayerName || candidates[index]?.serviceTitle || '(未知)',
                    '→',
                    entry.reason?.message,
                );
            }
        });

        for (const entry of settled) {
            if (entry.status !== 'fulfilled') continue;
            const { candidate, hits } = entry.value;
            const hit = hits?.[0];
            if (!hit) continue;
            const attributes =
                hit.attributes && Object.keys(hit.attributes).length
                    ? hit.attributes
                    : {
                          服务名称: candidate.serviceTitle || '在线服务',
                          图层名称: hit.layerName || '—',
                          提示: '该服务未返回可查询属性',
                      };
            const registered = getQuerySource(`rsvc:${candidate.info?.id || ''}`);
            onIdentifyResult?.({
                title: composeIdentifyHeading(candidate.serviceTitle, hit.layerName),
                attributes,
                sourceId: registered?.id,
                sourceName: registered?.name || candidate.serviceTitle,
            });
            return;
        }
    }

    function unbindIdentifyListener(): void {
        if (identifyClickKey !== null) {
            unByKey(identifyClickKey);
            identifyClickKey = null;
        }
        identifyBoundMap = null;
    }

    function ensureIdentifyListener(map: any): void {
        if (identifyBoundMap === map && identifyClickKey !== null) return;
        unbindIdentifyListener();
        if (!map) return;
        identifyClickKey = map.on('singleclick', handleMapIdentify);
        identifyBoundMap = map;
    }

    function bindArcgisIdentify(info: any): void {
        arcgisIdentifyInfo = info;
        ensureIdentifyListener(mapInstanceRef?.value);
    }

    function disableArcgisIdentify(): void {
        arcgisIdentifyInfo = null;
    }

    const stopMapWatch = mapInstanceRef
        ? watch(
              mapInstanceRef,
              (map) => {
                  ensureIdentifyListener(map);
              },
              { immediate: true },
          )
        : null;

    function dispose(): void {
        stopMapWatch?.();
        unbindIdentifyListener();
        arcgisIdentifyInfo = null;
    }

    return {
        handleMapIdentify,
        ensureIdentifyListener,
        unbindIdentifyListener,
        bindArcgisIdentify,
        disableArcgisIdentify,
        dispose,
    };
}
