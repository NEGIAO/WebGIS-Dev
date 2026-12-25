import type { ImportContext } from '@common/data-import/pipeline';
import { yieldSlice } from '@common/data-import/yieldUi';

/** SingleTile imagery needs a bounded texture; the original File remains available for later operations. */
export function rasterPreviewSize(
    width: number,
    height: number,
    limits?: { maxSide?: number; maxPixels?: number },
) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new Error('GeoTIFF 影像尺寸无效');
    const maxSide = Number.isFinite(limits?.maxSide) && (limits?.maxSide as number) > 0 ? (limits!.maxSide as number) : 4096;
    const maxPixels = Number.isFinite(limits?.maxPixels) && (limits?.maxPixels as number) > 0 ? (limits!.maxPixels as number) : 2048 * 2048;
    const scale = Math.min(1, maxSide / width, maxSide / height, Math.sqrt(maxPixels / (width * height)));
    return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

/**
 * Read downsampled imagery in bounded source windows. Passing only width/height to geotiff.js
 * still allocates a full-resolution source raster before resampling, so read small windows explicitly.
 * Compressed TIFF strips/tiles are decoded by geotiff.js and can themselves exceed this output budget.
 */
export async function readRasterPreview(image: any, options: any, width: number, height: number, context?: ImportContext, rgb = false, totalBytes?: number): Promise<any> {
    const sourceWidth = image.getWidth(); const sourceHeight = image.getHeight();
    const read = rgb ? image.readRGB.bind(image) : image.readRasters.bind(image);
    const totalPixels = Math.max(1, width * height);
    const byteTotal = Number(totalBytes);
    const reportBytes = Number.isFinite(byteTotal) && byteTotal > 0;
    if (sourceWidth === width && sourceHeight === height) {
        if (context && reportBytes) {
            context.reportProgress({ stage: 'parsing', message: '正在生成栅格预览…', loaded: byteTotal, total: byteTotal, unit: 'bytes' });
        }
        return read({ ...options, signal: context?.signal });
    }
    const stepX = Math.max(1, Math.floor(1024 * width / sourceWidth));
    const stepY = Math.max(1, Math.floor(1024 * height / sourceHeight));
    let output: any;
    let completed = 0;
    let lastYield = performance.now();
    for (let y = 0; y < height; y += stepY) {
        for (let x = 0; x < width; x += stepX) {
            context?.assertCurrent();
            const w = Math.min(stepX, width - x); const h = Math.min(stepY, height - y);
            const window = [Math.floor(x * sourceWidth / width), Math.floor(y * sourceHeight / height),
                Math.floor((x + w) * sourceWidth / width), Math.floor((y + h) * sourceHeight / height)];
            // Extreme source dimensions can make even a single output pixel span >1024 source pixels.
            // Keep nearest-neighbour samples at the cell origin without expanding that source window.
            window[2] = Math.min(window[2]!, window[0]! + 1024);
            window[3] = Math.min(window[3]!, window[1]! + 1024);
            const chunk = await read({ ...options, window, width: w, height: h, signal: context?.signal });
            const bands = options.interleave ? [chunk] : chunk;
            const stride = options.interleave ? chunk.length / (w * h) : 1;
            if (!output) {
                const arrays = bands.map((band: any) => new band.constructor(width * height * stride));
                output = options.interleave ? arrays[0] : arrays;
            }
            const targets = options.interleave ? [output] : output;
            for (let band = 0; band < bands.length; band++) {
                for (let row = 0; row < h; row++) targets[band].set(bands[band].subarray(row * w * stride, (row + 1) * w * stride), ((y + row) * width + x) * stride);
            }
            completed += w * h;
            if (context) {
                if (reportBytes) {
                    // 预览按输出像素推进；对外进度折算为输入文件字节，与其它导入阶段统一为文件大小单位。
                    const loadedBytes = Math.min(byteTotal, Math.round(byteTotal * Math.min(1, completed / totalPixels)));
                    context.reportProgress({ stage: 'parsing', message: '正在生成栅格预览…', loaded: loadedBytes, total: byteTotal, unit: 'bytes' });
                } else {
                    context.reportProgress({ stage: 'parsing', message: '正在生成栅格预览…' });
                }
            }
            if (performance.now() - lastYield > 12) {
                if (context) await context.yieldToMain(); else await yieldSlice();
                lastYield = performance.now();
            }
        }
    }
    return output;
}
