import { fitTilesetToTerrain } from './tilesetTerrainFit';
import { applyTilesetMaterial } from './tilesetMaterial';
import { ImportPipelineError } from '@common/data-import/pipeline/errors';
import { STABLE_TILESET_DISPLAY_OPTIONS, withCesiumTilesetResourceBudget } from '../../../resourceBudget';
import { ASSET_BASE_URL } from '@/config/publicRuntime';
import { loadGltfFromUrl } from '../gltfLoader';
import { isViewerAlive } from '../../../../utils/viewerGuard';

export interface TilesetSampleLoaderBaseOptions {
    getCesium: () => any;
    getViewer: () => any;
    message: {
        success: (msg: string) => any;
        warning: (msg: string) => any;
        error: (msg: string) => any;
    };
    loadedDataSources: { value: any[] };
    nextId: { current: number };
}

/**
 * 样例 3D Tiles 的统一取回：失败必须带出「样例名 + 地址 + 状态码/原因」。
 *
 * 背景：`Cesium3DTileset.fromUrl` 对 403/404 抛出的错误往往没有可用 message，
 * 经管线归一化后退化成「导入失败，请重试或检查数据」，用户无法判断是网络、
 * 权限还是数据本身的问题（实测 baimo 样例远端返回 403 时即如此）。
 */
async function loadSampleTilesetOrThrow(Cesium: any, url: string, label: string, options: any) {
    try {
        return await Cesium.Cesium3DTileset.fromUrl(url, withCesiumTilesetResourceBudget(options));
    } catch (error: any) {
        const status = Number(error?.statusCode ?? error?.response?.status ?? error?.status);
        const detail = Number.isFinite(status) && status >= 400
            ? `HTTP ${status}`
            : String(error?.message || error || '未知原因');
        const hint = status === 403 || status === 401
            ? '（样例资源需要授权或已下线）'
            : status === 404 ? '（样例资源不存在）' : '';
        throw new ImportPipelineError(
            Number.isFinite(status) && status >= 400 ? `HTTP_${status}` : 'SAMPLE_UNAVAILABLE',
            `样例「${label}」加载失败：${detail}${hint} — ${url}`,
            Number.isFinite(status) && status >= 400 ? status : undefined,
            { cause: error },
        );
    }
}

/**
 * 加载内置样例 3D Tiles（public/tileset/city/tileset.json，镇远古城）
 * 默认应用白膜贴图材质
 */
export async function loadSampleTileset({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: TilesetSampleLoaderBaseOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const url = './tileset/city/tileset.json';
    const tileset = await loadSampleTilesetOrThrow(Cesium, url, '镇远古城', {
        maximumScreenSpaceError: 4,
        ...STABLE_TILESET_DISPLAY_OPTIONS,
    });
    if (!isViewerAlive(viewer)) {
        if (!tileset.isDestroyed?.()) tileset.destroy?.();
        return null;
    }

    viewer.scene.primitives.add(tileset);
    applyTilesetMaterial(tileset, 'gradient', Cesium);

    const { terrainElevation, tilesetGeo, currentBaseHeight, baseSamples, fitResidual } = await fitTilesetToTerrain({
        tileset, viewer, Cesium, rootJsonUrl: url, message,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `tileset_${++nextId.current}`;
    const record = {
        id,
        // 节点名取数据本身（镇远古城），不再沿用历史遗留的「腾讯建筑高度」
        name: '镇远古城',
        type: '3dtiles',
        entity: tileset,
        terrainElevation,
        tilesetGeo,
        currentBaseHeight,
        fitResidual,
        terrainFitSamples: baseSamples,
        materialMode: 'gradient',
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    await viewer.flyTo(tileset, {
        duration: 1.5,
        offset: new Cesium.HeadingPitchRange(
            0,
            Cesium.Math.toRadians(-45),
            Math.max(1, tileset.boundingSphere.radius * 0.4),
        ),
    });
    message.success('样例 3D Tiles 加载成功');
    return record;
}

/** Legacy white-model sample alias now loads the bundled lightweight drone model. */
export async function loadSampleBaimoTileset(options: TilesetSampleLoaderBaseOptions) {
    return loadGltfFromUrl({
        ...options,
        url: new URL(`${ASSET_BASE_URL}glb/drone.glb`, document.baseURI).href,
        name: '无人机模型',
    });
}

/**
 * 加载 Cesium Ion 样例：河南大学摄影测量数据 (Asset 5115505)
 */
export async function loadSampleIonTileset({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: TilesetSampleLoaderBaseOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const assetId = 5115505;
    const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(assetId, withCesiumTilesetResourceBudget({
        maximumScreenSpaceError: 4,
        enableCollision: true,
    }));
    if (!isViewerAlive(viewer)) {
        if (!tileset.isDestroyed?.()) tileset.destroy?.();
        return null;
    }

    viewer.scene.primitives.add(tileset);

    const { terrainElevation, tilesetGeo, currentBaseHeight, baseSamples, fitResidual } = await fitTilesetToTerrain({
        tileset, viewer, Cesium, message,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `tileset_${++nextId.current}`;
    const record = {
        id,
        name: 'Cesium Ion 河南大学',
        type: '3dtiles',
        entity: tileset,
        terrainElevation,
        tilesetGeo,
        currentBaseHeight,
        fitResidual,
        terrainFitSamples: baseSamples,
        materialMode: 'none',
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    await viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(114.302537, 34.813816, 158.50),
        orientation: {
            heading: Cesium.Math.toRadians(356.554),
            pitch: Cesium.Math.toRadians(-28.061),
            roll: 0,
        },
        duration: 1.5,
    });
    message.success(`已加载 Cesium Ion 样例 (Asset ${assetId})`);
    return record;
}

/**
 * 加载 Cesium Ion 样例：美国摄影测量数据 (Asset 354759)
 */
export async function loadSampleI3sTileset({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: TilesetSampleLoaderBaseOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const assetId = 354759;
    const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(assetId, withCesiumTilesetResourceBudget({
        maximumScreenSpaceError: 4,
        enableCollision: true,
    }));
    if (!isViewerAlive(viewer)) {
        if (!tileset.isDestroyed?.()) tileset.destroy?.();
        return null;
    }

    viewer.scene.primitives.add(tileset);

    const { terrainElevation, tilesetGeo, currentBaseHeight, baseSamples, fitResidual } = await fitTilesetToTerrain({
        tileset, viewer, Cesium, message,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `tileset_${++nextId.current}`;
    const record = {
        id,
        name: '美国摄影测量数据',
        type: '3dtiles',
        entity: tileset,
        terrainElevation,
        tilesetGeo,
        currentBaseHeight,
        fitResidual,
        terrainFitSamples: baseSamples,
        materialMode: 'none',
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    /**
     * 不能用 `destination: boundingSphere.center`：那会把相机放到**模型中心**
     * （实测相机高度掉到 11.62 m 并黑屏，因为视点被包在几何体内部）。
     * 改为按包围球半径后退到模型外侧。
     */
    await viewer.flyTo(tileset, {
        duration: 1.5,
        offset: new Cesium.HeadingPitchRange(
            0,
            Cesium.Math.toRadians(-45),
            Math.max(1, tileset.boundingSphere.radius * 2.5),
        ),
    });
    message.success(`已加载 Cesium Ion 样例 (Asset ${assetId})`);
    return record;
}

/**
 * 加载 Cesium 官方离散 LOD 样例（TilesetWithDiscreteLOD）
 */
export async function loadSampleDiscreteLODTileset({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: TilesetSampleLoaderBaseOptions) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const url = 'https://raw.githubusercontent.com/CesiumGS/3d-tiles-samples/master/1.0/TilesetWithDiscreteLOD/tileset.json';

    const tileset = await Cesium.Cesium3DTileset.fromUrl(url, withCesiumTilesetResourceBudget({}));
    if (!isViewerAlive(viewer)) {
        if (!tileset.isDestroyed?.()) tileset.destroy?.();
        return null;
    }
    viewer.scene.primitives.add(tileset);

    const { terrainElevation, tilesetGeo, currentBaseHeight, baseSamples, fitResidual } = await fitTilesetToTerrain({
        tileset, viewer, Cesium, message,
    });
    if (!isViewerAlive(viewer)) return null;

    const id = `tileset_${++nextId.current}`;
    const record = {
        id,
        name: '美国Dragon 3d Tiles (离散 LOD)',
        type: '3dtiles',
        entity: tileset,
        terrainElevation,
        tilesetGeo,
        currentBaseHeight,
        fitResidual,
        terrainFitSamples: baseSamples,
        materialMode: 'none',
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    await viewer.flyTo(tileset, {
        duration: 2,
        offset: new Cesium.HeadingPitchRange(
            Cesium.Math.toRadians(0.0),
            Cesium.Math.toRadians(-25.0),
            tileset.boundingSphere.radius * 2.5,
        ),
    });
    message.success('已加载离散 LOD 样例 (TilesetWithDiscreteLOD)');
    return record;
}
