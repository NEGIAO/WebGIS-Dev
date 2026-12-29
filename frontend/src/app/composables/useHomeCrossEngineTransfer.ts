/**
 * 功能名称：HomeView 二维 ↔ 三维图层互导 Composable
 */
import type { Ref } from 'vue';
import { findPresentationTarget, getPresentation } from '@common/portrayal';
import { fetchFileWithLoadingProgress } from '@common/data-import/fetchFileWithProgress';
import { MAP_VIEW_CESIUM, MAP_VIEW_OL } from '@ol/url-state/useMapViewUrlState';

export function useHomeCrossEngineTransfer({
    mapContainerRef,
    cesiumContainerRef,
    is3DMode,
    setMapView,
    waitForAgentMapViewReady,
    message,
}: {
    mapContainerRef: Ref<any>;
    cesiumContainerRef: Ref<any>;
    is3DMode: Ref<boolean>;
    setMapView: (view: string, opts?: { writeUrl?: boolean }) => Promise<boolean>;
    waitForAgentMapViewReady: (view: string, opts?: { timeoutMs?: number }) => Promise<boolean>;
    message: any;
}) {
    async function handleImportOlLayerTo3D(payload: any = {}): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;

        // 切换引擎前保存中立表达：OL owner 可能随视图卸载，不能导入完成后再读取。
        const sourceTarget = findPresentationTarget(layerId, 'openlayers');
        const presentation = sourceTarget ? getPresentation(sourceTarget)?.document : undefined;

        let transferSource: any =
            mapContainerRef.value?.exportUserLayerFor3D?.({ layerId }) || null;
        if (!transferSource) {
            const legacySnapshot = mapContainerRef.value?.exportUserLayerGeoJSON?.({ layerId });
            if (legacySnapshot?.text) {
                transferSource = {
                    kind: 'geojson',
                    name: legacySnapshot.name || 'layer',
                    text: legacySnapshot.text,
                };
            }
        }
        if (!transferSource) {
            message.warning('该图层暂不支持导入到 3D（缺少可用的源数据）');
            return;
        }

        let file: File | null = null;
        let geojsonData: any = null;
        if (transferSource.kind === 'geojson') {
            if (transferSource.data && typeof transferSource.data === 'object') {
                geojsonData = transferSource.data;
            } else {
                const safeName =
                    String(transferSource.name || 'layer').replace(/[\\/:*?"<>|]+/g, '_') || 'layer';
                file = new File([transferSource.text], `${safeName}.geojson`, {
                    type: 'application/geo+json',
                });
            }
        } else if (transferSource.kind === 'file') {
            if (!(transferSource.file instanceof Blob)) {
                message.warning('该图层暂不支持导入到 3D（原始文件不可用）');
                return;
            }
            file = transferSource.file as File;
            if (!/\.(tiff?)$/i.test(file.name || '')) {
                const safeName = String(transferSource.name || 'raster').replace(/[\\/:*?"<>|]+/g, '_') || 'raster';
                file = new File([file], `${safeName}.tif`, { type: 'image/tiff' });
            }
        } else if (transferSource.kind === 'url') {
            const safeName =
                String(transferSource.name || 'raster').replace(/[\\/:*?"<>|]+/g, '_') || 'raster';
            const filename = /\.(tiff?)$/i.test(safeName) ? safeName : `${safeName}.tif`;
            try {
                file = await fetchFileWithLoadingProgress(String(transferSource.url), filename, {
                    owner: 'cross-engine-to-3d',
                    label: '下载数据',
                    mimeType: 'image/tiff',
                });
            } catch (error: any) {
                if (error?.name !== 'AbortError') {
                    message.error(`读取栅格数据失败：${error?.message || error || '未知原因'}`);
                }
                return;
            }
        } else {
            message.warning('该图层暂不支持导入到 3D');
            return;
        }

        if (!is3DMode.value || !cesiumContainerRef.value) {
            const switched = await setMapView(MAP_VIEW_CESIUM);
            if (!switched) {
                message.error('3D 视图加载失败，无法导入该图层');
                return;
            }
        }

        const ready = await waitForAgentMapViewReady(MAP_VIEW_CESIUM, { timeoutMs: 30000 });
        if (!ready || !cesiumContainerRef.value) {
            message.error('3D 视图尚未就绪，请稍后重试');
            return;
        }

        const safeGeoName =
            String(transferSource.name || 'layer').replace(/[\\/:*?"<>|]+/g, '_') || 'layer';
        await Promise.resolve(
            cesiumContainerRef.value?.importUserData?.(
                geojsonData
                    ? { content: geojsonData, name: `${safeGeoName}.geojson`, presentation }
                    : { resources: [file], presentation: transferSource.kind === 'geojson' ? presentation : undefined },
            ),
        );
    }

    async function handleImportCesiumLayerTo2D(payload: any = {}): Promise<void> {
        const layerId = String(payload?.layerId || '').trim();
        if (!layerId) return;
        const rawId = layerId.startsWith('cesium:') ? layerId.slice('cesium:'.length) : layerId;
        if (!rawId) return;

        const { useCesiumLayersStore } = await import('@cesium-domain/stores/cesiumLayers');
        const cesiumStore = useCesiumLayersStore();
        const exported = cesiumStore.exportTo2D(rawId);
        if (!exported.ok) {
            if (exported.reason === 'no-adapter') {
                message.error('3D 视图尚未就绪，无法导出该图层');
            } else if (exported.reason === 'empty') {
                message.warning('该图层没有可导入到 2D 的数据');
            } else {
                message.warning('该图层暂不支持导入到 2D');
            }
            return;
        }

        const safeName =
            String(exported.name || 'layer').replace(/[\\/:*?"<>|]+/g, '_') || 'layer';
        let importPayload: Record<string, any>;
        if (exported.kind === 'geojson') {
            const record = cesiumStore.getRecord(rawId);
            importPayload = {
                content: exported.data ?? exported.text,
                type: 'geojson',
                name: /\.geojson$/i.test(safeName) ? safeName : `${safeName}.geojson`,
                presentation: record?.presentation || null,
            };
        } else {
            const file = exported.file;
            let content: ArrayBuffer;
            try {
                content = await file.arrayBuffer();
            } catch (error: any) {
                message.error(`读取栅格数据失败：${error?.message || error || '未知原因'}`);
                return;
            }
            const filename = /\.(tiff?)$/i.test(file.name || '')
                ? file.name
                : `${safeName}.tif`;
            importPayload = {
                content,
                type: 'tif',
                name: filename,
                file: file instanceof File && file.name === filename
                    ? file
                    : new File([file], filename, { type: 'image/tiff' }),
            };
        }

        if (is3DMode.value || !mapContainerRef.value) {
            const switched = await setMapView(MAP_VIEW_OL);
            if (!switched) {
                message.error('2D 视图加载失败，无法导入该图层');
                return;
            }
        }
        const ready = await waitForAgentMapViewReady(MAP_VIEW_OL, { timeoutMs: 30000 });
        if (!ready || !mapContainerRef.value) {
            message.error('2D 视图尚未就绪，请稍后重试');
            return;
        }

        await mapContainerRef.value?.addUserDataLayer?.(importPayload);
    }

    return {
        handleImportOlLayerTo3D,
        handleImportCesiumLayerTo2D,
    };
}
