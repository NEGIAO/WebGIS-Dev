/**
 * 栅格图层无损 GeoTIFF（.tif）导出服务（零 OL / Cesium 依赖）。
 *
 * 优先级：transferFile / file（原始 File/Blob） → transferData（ArrayBuffer/视图）
 * → transferBlob（Blob） → transferUrl（远程 COG/GeoTIFF 拉取）。
 * 保持原始像元、波段、NoData 与 GeoKeys 元数据零重采样导出。
 */
import { fetchFileWithLoadingProgress } from '@common/data-import/fetchFileWithProgress';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { formatBytes, sanitizeExportFileName } from './exportFormatting';

export interface RasterExportOptions {
    name: string;
    file?: Blob | File | null;
    data?: ArrayBuffer | ArrayBufferView | null;
    blob?: Blob | null;
    url?: string | null;
    message?: {
        success?: (msg: string) => unknown;
        warning?: (msg: string) => unknown;
        error?: (msg: string) => unknown;
    } | null;
}

export interface RasterExportResult {
    ok: boolean;
    filename?: string;
    sizeBytes?: number;
    reason?: 'NO_SOURCE' | 'FETCH_FAILED' | 'ABORTED';
    message?: string;
}

function buildTifFilename(name: string): string {
    const raw = String(name || 'raster').trim().replace(/\.tiff?$/i, '');
    return `${sanitizeExportFileName(raw || 'raster')}.tif`;
}

function toBlobFromSource(options: RasterExportOptions): Blob | null {
    if (typeof Blob !== 'undefined' && options.file instanceof Blob) {
        return options.file;
    }
    if (options.data instanceof ArrayBuffer) {
        return new Blob([options.data], { type: 'image/tiff' });
    }
    if (options.data && ArrayBuffer.isView(options.data)) {
        const view = options.data;
        const copy = new Uint8Array(view.byteLength);
        copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        return new Blob([copy], { type: 'image/tiff' });
    }
    if (typeof Blob !== 'undefined' && options.blob instanceof Blob) {
        return options.blob;
    }
    return null;
}

export async function exportRasterLayerAsTif(options: RasterExportOptions): Promise<RasterExportResult> {
    const filename = buildTifFilename(options.name);
    const localBlob = toBlobFromSource(options);

    if (localBlob) {
        triggerBrowserDownload(localBlob, filename);
        const sizeBytes = localBlob.size;
        const msg = `已导出 GeoTIFF：${filename}（${formatBytes(sizeBytes)}）`;
        options.message?.success?.(msg);
        return { ok: true, filename, sizeBytes, message: msg };
    }

    const remoteUrl = String(options.url || '').trim();
    if (remoteUrl) {
        try {
            const fetched = await fetchFileWithLoadingProgress(remoteUrl, filename, {
                owner: 'raster-tif-export',
                label: '导出 GeoTIFF',
                mimeType: 'image/tiff',
            });
            triggerBrowserDownload(fetched, filename);
            const sizeBytes = fetched.size;
            const msg = `已导出 GeoTIFF：${filename}（${formatBytes(sizeBytes)}）`;
            options.message?.success?.(msg);
            return { ok: true, filename, sizeBytes, message: msg };
        } catch (error: unknown) {
            if ((error as { name?: string })?.name === 'AbortError') {
                return { ok: false, reason: 'ABORTED', message: '已取消 GeoTIFF 导出' };
            }
            const detail = error instanceof Error ? error.message : String(error || '未知原因');
            const msg = `导出 GeoTIFF 失败：${detail}`;
            options.message?.error?.(msg);
            return { ok: false, reason: 'FETCH_FAILED', message: msg };
        }
    }

    const msg = '该栅格图层缺少可导出的原始 GeoTIFF 数据';
    options.message?.warning?.(msg);
    return { ok: false, reason: 'NO_SOURCE', message: msg };
}
