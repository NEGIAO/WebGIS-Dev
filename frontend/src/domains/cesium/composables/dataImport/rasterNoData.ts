/**
 * 栅格图层 NoData（背景透明）运行时重算（三维侧）
 *
 * 与二维侧同口径：NoData 是**规格文本**（单值 / 多值 / 区间），一个像元必须在
 * **所有数据波段都命中规格**时才判为背景；alpha 波段自动接回，不需要开关。
 * 实现方式是「按新值重渲 canvas → 换一张 SingleTileImageryProvider」，
 * 而不是给 ImageryLayer 挂 colorToAlpha —— 后者按颜色判透明，
 * 会把影像里真实存在的同色地物一起吃掉。
 */

import { toRaw } from 'vue';
import { parseNodataSpec } from '@common/data-import/rasterUtils';
import { revokeBlobUrl } from './loaders/utils';
import { isViewerAlive } from '../../utils/viewerGuard';

/**
 * 连点重入令牌（纯逻辑，可脱离 Cesium 单测）。
 *
 * 每次 claim 递增全局序号并记录到该图层；只有最后一次调用被视为有效。
 * isCurrent 同时承担「是否被更新调用取代」与「是否属于某次具体调用」两种判断。
 */
export function createNoDataRunGuard() {
    const tokens = new Map<string, number>();
    let seq = 0;
    return {
        /** 发起一次调用，返回本次令牌（序号全局单调递增） */
        claim(id: string): number {
            const token = ++seq;
            tokens.set(id, token);
            return token;
        },
        /** 该令牌是否仍是对应图层的最新调用 */
        isCurrent(id: string, token: number): boolean {
            return tokens.get(id) === token;
        },
        /** 该图层当前令牌（无调用时为 undefined） */
        current(id: string): number | undefined {
            return tokens.get(id);
        },
    };
}

/**
 * 未被图层接管的 Blob URL 是否必须回收（纯逻辑）。
 * 成功换层后置 adopted=true（URL 归图层所有），失败 / 被取代 / 销档时必须由发起方回收。
 */
export function shouldRevokeBlobUrl(adopted: boolean): boolean {
    return !adopted;
}

export interface RasterNoDataDeps {
    getCesium: () => any;
    getViewer: () => any;
    message: any;
    loadedDataSources: { value: any[] };
    rasterCache: Map<string, any>;
}

/**
 * 创建「设置栅格 NoData」函数
 * @param deps 依赖注入（见 RasterNoDataDeps）
 * @returns setRasterNoData(id, nodataValue)
 */
export function createRasterNoDataSetter({
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    rasterCache,
}: RasterNoDataDeps) {
    /** 每个图层的最近一次调用令牌：连点时只让最后一次渲染落地 */
    const runGuard = createNoDataRunGuard();

    /**
     * @param id 图层 id（loadedDataSources 记录 id）
     * @param nodataValue NoData 规格文本（`0` / `0,255` / `0-10`）；null / '' 表示清除
     * @returns 是否已应用（false = 未生效：校验失败 / 渲染失败 / 被更新的调用取代）
     */
    async function setRasterNoData(
        id: string,
        nodataValue: string | null,
    ): Promise<boolean> {
        return rerenderRaster(id, { nodataValue });
    }

    /**
     * 切换单波段栅格色带（保留当前 NoData）
     * @param id 图层 id
     * @param colorRamp 色带 id（见 rasterColorRamp）
     * @returns 是否已应用
     */
    async function setRasterColorRamp(id: string, colorRamp: string): Promise<boolean> {
        const { isValidRasterColorRampId } = await import('@common/data-import/rasterColorRamp');
        if (!isValidRasterColorRampId(colorRamp)) {
            message.warning(`不支持的色带：${colorRamp}`);
            return false;
        }
        return rerenderRaster(id, { colorRamp });
    }

    /**
     * NoData 与色带共用的重算入口：未传的一项沿用记录中的当前值，
     * 避免改背景透明把黑白重置成高程，或换色带丢掉 NoData。
     */
    async function rerenderRaster(
        id: string,
        opts: { nodataValue?: string | null; colorRamp?: string },
    ): Promise<boolean> {
        const Cesium = getCesium();
        const viewer = getViewer();
        if (!Cesium || !viewer) {
            message.error('Cesium 3D 场景未就绪，请稍后重试');
            return false;
        }

        const record = (loadedDataSources.value || []).find((item: any) => item.id === id);
        if (!record || record.type !== 'tif') {
            message.warning('仅栅格（GeoTIFF）图层支持背景透明');
            return false;
        }

        const cache = rasterCache.get(id);
        if (cache?.heightMesh) {
            message.warning('该栅格已拉伸为高程网格，请移除图层后重新导入再设置背景透明');
            return false;
        }
        if (!record.file) {
            message.warning('该栅格缺少原始文件句柄，无法重算渲染；请移除后重新导入');
            return false;
        }

        // 规格解析与二维侧共用：非法写法必须显式报错，不能静默当成「清除」
        const nodataInput = opts.nodataValue === undefined ? (record.nodataValue ?? null) : opts.nodataValue;
        const parsed = parseNodataSpec(nodataInput ?? '');
        if (parsed.error) {
            message.warning(parsed.error);
            return false;
        }
        const nodataSpec =
            parsed.spec.values.length || parsed.spec.ranges.length ? parsed.spec : null;

        // 句柄必须在第一个 await 之前取好：await 期间图层可能已被移除或换成高程网格
        const oldLayer = toRaw(record.entity);
        if (!oldLayer) {
            message.warning('该栅格缺少场景句柄，无法重算渲染；请移除后重新导入');
            return false;
        }

        const nextRamp = opts.colorRamp ?? record.rasterColorRamp ?? 'elevation';
        const token = runGuard.claim(id);
        /** 期间有更新的调用接管 */
        const isSuperseded = () => !runGuard.isCurrent(id, token);
        /** 期间图层已被移除（销档） */
        const isRemoved = () =>
            !(loadedDataSources.value || []).some((item: any) => item === record);

        let nextUrl: string | null = null;
        let tiff: any = null;
        let pendingCanvas: HTMLCanvasElement | null = null;
        let canvasAdopted = false;
        /** 本次 Blob URL 是否已被图层接管；未接管就必须在退出时回收 */
        let adopted = false;
        try {
            const [
                { ensureGeoTIFF, renderGeoTiffToCanvas },
                { ensureProjectionAvailable },
                { getRasterPreviewLimits, warpCanvasTo4326 },
            ] = await Promise.all([
                import('./geoTiffUtils'),
                import('@common/data-import/crs/crsUtils'),
                import('@common/data-import/crs/rasterReproject'),
            ]);
            if (isSuperseded() || isRemoved() || !isViewerAlive(viewer)) return false;
            const { fromBlob } = await ensureGeoTIFF();
            tiff = await fromBlob(record.file);
            const image = await tiff.getImage();
            const warpSpec = record.frontendWarpSpec;
            const previewLimits = warpSpec
                ? { maxSide: warpSpec.maxSide, maxPixels: warpSpec.maxPixels }
                : getRasterPreviewLimits();
            const rendered = await renderGeoTiffToCanvas(
                image,
                nodataSpec,
                undefined,
                Number((record.file as any)?.size) || undefined,
                nextRamp,
                previewLimits,
            );
            let canvas = rendered.canvas;
            pendingCanvas = canvas;
            const { samplesPerPixel, hasAlphaBand } = rendered;
            if (warpSpec) {
                if (isSuperseded() || isRemoved() || !isViewerAlive(viewer)) return false;
                await ensureProjectionAvailable(warpSpec.sourceCrs);
                if (isSuperseded() || isRemoved() || !isViewerAlive(viewer)) return false;
                const warped = await warpCanvasTo4326({
                    canvas,
                    sourceBbox: warpSpec.sourceBbox,
                    sourceCrs: warpSpec.sourceCrs,
                    maxSide: warpSpec.maxSide,
                    maxPixels: warpSpec.maxPixels,
                });
                canvas.width = 0;
                canvas.height = 0;
                canvas = warped.canvas;
                pendingCanvas = canvas;
            }
            if (isSuperseded() || isRemoved() || !isViewerAlive(viewer)) return false;

            const blob = await new Promise<Blob>((resolve, reject) => {
                canvas.toBlob((result) => {
                    if (result) resolve(result);
                    else reject(new Error('GeoTIFF 图像转换 Blob 失败'));
                });
            });

            // 令牌与销档判定必须紧贴写入点：此后全程同步，不给并发调用插队的机会
            if (isSuperseded() || isRemoved() || !isViewerAlive(viewer)) return false;

            nextUrl = URL.createObjectURL(blob);
            const isImageryLayer = oldLayer instanceof Cesium.ImageryLayer;
            const index = isImageryLayer ? viewer.imageryLayers.indexOf(oldLayer) : -1;
            // 期间图层已从场景摘除：再加一层只会让已删图层“复活”
            if (isImageryLayer && index < 0) return false;
            const provider = new Cesium.SingleTileImageryProvider({
                url: nextUrl,
                rectangle: record.rectangle,
            });
            const nextLayer =
                index >= 0
                    ? viewer.imageryLayers.addImageryProvider(provider, index)
                    : viewer.imageryLayers.addImageryProvider(provider);

            // 图层顺序之外的显示状态由用户管过（显隐 / 透明度），换层后必须继承
            if (isImageryLayer) {
                nextLayer.alpha = oldLayer.alpha;
                nextLayer.show = oldLayer.show;
                viewer.imageryLayers.remove(oldLayer);
            }
            if (record.blobUrl) revokeBlobUrl(record.blobUrl);

            record.entity = nextLayer;
            record.blobUrl = nextUrl;
            adopted = true;
            record.nodataValue = nodataSpec ? nodataSpec.raw : null;
            if (record.samplesPerPixel === 1 || samplesPerPixel === 1) record.rasterColorRamp = nextRamp;
            record.samplesPerPixel = samplesPerPixel;

            if (cache) {
                cache.canvas = canvas;
                canvasAdopted = true;
                cache.nodataValue = record.nodataValue;
                cache.hasAlphaBand = hasAlphaBand;
            }

            // 整组替换触发元数据店同步（TOC 菜单要跟着刷新）
            loadedDataSources.value = [...loadedDataSources.value];
            viewer.scene?.requestRender?.();

            const nodataText = opts.colorRamp
                ? '色带已切换'
                : nodataSpec ? `背景值 ${nodataSpec.raw} 已设为透明` : '已清除 NoData';
            const alphaText = hasAlphaBand ? '，透明通道按文件 alpha 显示' : '';
            message.success(nodataText + alphaText);
            return true;
        } catch (error: any) {
            message.error(`栅格背景透明重算失败：${error?.message || error}`);
            return false;
        } finally {
            try { await tiff?.close?.(); } catch { /* ignore */ }
            if (!canvasAdopted && pendingCanvas) {
                pendingCanvas.width = 0;
                pendingCanvas.height = 0;
            }
            // 失败 / 被取代 / 图层已移除时本次产物无人接管，不回收就是 Blob URL 泄漏
            if (nextUrl && shouldRevokeBlobUrl(adopted)) revokeBlobUrl(nextUrl);
        }
    }

    return { setRasterNoData, setRasterColorRamp };
}
