import { ownImportBlob, importContext } from '../cesiumImportResources';
/**
 * czmlLoader.js
 * CZML 格式加载器
 */

import { createImportPresentation } from '@common/portrayal';
import { createBlobUrl, revokeBlobUrl, flyToEntity } from './utils';
import { readImportJson } from '@common/data-import/jsonReader';

/**
 * 加载 CZML 文件到 Cesium
 *
 * @param {Object} ctx
 * @param {File} ctx.file
 * @param {Function} ctx.getCesium
 * @param {Function} ctx.getViewer
 * @param {Object} ctx.message
 * @param {import('vue').Ref} ctx.loadedDataSources
 * @param {{ current: number }} ctx.nextId
 */
export interface CzmlLoadOptions {
    file: File;
    getCesium: () => any;
    getViewer: () => any;
    message: { success: (msg: string) => any };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
}

export async function loadCZML({ file, getCesium, getViewer, message, loadedDataSources, nextId }: CzmlLoadOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const blobUrl = ownImportBlob(getViewer, createBlobUrl(file));
    try {
        const context = importContext(getViewer);
        context?.reportProgress({ stage: 'parsing', message: '正在解析 CZML…' });
        await context?.yieldToMain();
        const sourcePackets: unknown = await readImportJson(file, { signal: context?.signal });
        context?.reportProgress({ stage: 'preparing', message: '正在创建 CZML 实体…' });
        await context?.yieldToMain();
        // Keep the parsed packets for replay; avoid a second Cesium download and JSON parse of the same Blob.
        // Preserve the original source URI so relative model/image references still resolve as before.
        const dataSource = await Cesium.CzmlDataSource.load(sourcePackets, { sourceUri: blobUrl });

        const id = `czml_${++nextId.current}`;
        dataSource.name = file.name;

        await viewer.dataSources.add(dataSource);
        // 贴地统一由 groundPlacementService.applyOnImport 接管（含地形未就绪排队），
        // loader 不再各自调用 clamp —— 这是「同一件事多份实现」的清理点之一。
        flyToEntity(viewer, Cesium, dataSource, 'czml');

        const record = {
            id,
            name: file.name,
            type: 'czml',
            entity: dataSource,
            blobUrl,
            sourcePackets,
            presentation: createImportPresentation('czml', file.name),
        };
        loadedDataSources.value = [...loadedDataSources.value, record];

        message.success(`CZML "${file.name}" 加载成功`);
        return record;
    } catch (error) {
        revokeBlobUrl(blobUrl);
        throw error;
    }
}
