import { detectDataRange } from '@common/data-import/rasterUtils';
import type { ImportContext } from '@common/data-import/pipeline';
import { yieldSlice } from '@common/data-import/yieldUi';

const SAMPLE_BUDGET = 65536;
const WINDOW_SIZE = 64;
const GRID_SIZE = 4;

/** Estimate initial contrast with bounded windows; never decode a whole large raster for its legend. */
export async function readInitialRasterRange(
    image: any,
    nodataValue: number | null,
    pool?: any,
    context?: ImportContext,
    totalBytes?: number,
): Promise<{ nodataValue: number | null; min: number; max: number; estimated: boolean }> {
    context?.assertCurrent();
    const width = Number(image.getWidth());
    const height = Number(image.getHeight());
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new Error('栅格尺寸无效');
    }
    const options: Record<string, any> = { samples: [0], interleave: true, signal: context?.signal };
    if (pool) options.pool = pool;
    if (width * height <= SAMPLE_BUDGET) {
        const data = await image.readRasters(options);
        context?.assertCurrent();
        return { ...detectDataRange(data, { nodataValue }), estimated: false };
    }

    const sampleWidth = Math.min(WINDOW_SIZE, width);
    const sampleHeight = Math.min(WINDOW_SIZE, height);
    const columns = Math.min(GRID_SIZE, Math.ceil(width / sampleWidth));
    const rows = Math.min(GRID_SIZE, Math.ceil(height / sampleHeight));
    const samples = new Float64Array(columns * rows * sampleWidth * sampleHeight);
    let sampleOffset = 0;
    let completed = 0;
    const total = columns * rows;
    const byteTotal = Number(totalBytes);
    const reportBytes = Number.isFinite(byteTotal) && byteTotal > 0;
    context?.reportProgress({
        stage: 'preparing',
        message: '正在采样栅格显示范围…',
        ...(reportBytes ? { loaded: 0, total: byteTotal, unit: 'bytes' as const } : {}),
    });
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            if (context) await context.yieldToMain();
            else await yieldSlice();
            context?.assertCurrent();
            const x = columns === 1 ? 0 : Math.round(column * (width - sampleWidth) / (columns - 1));
            const y = rows === 1 ? 0 : Math.round(row * (height - sampleHeight) / (rows - 1));
            const data = await image.readRasters({ ...options, window: [x, y, x + sampleWidth, y + sampleHeight] });
            context?.assertCurrent();
            samples.set(data, sampleOffset);
            sampleOffset += data.length;
            completed++;
            if (reportBytes) {
                context?.reportProgress({
                    loaded: Math.min(byteTotal, Math.round(byteTotal * completed / total)),
                    total: byteTotal,
                    unit: 'bytes',
                });
            }
        }
    }
    // A sparse spatial sample cannot prove a sentinel is NoData. Only the file's declaration masks it.
    const range = detectDataRange(samples.subarray(0, sampleOffset), { nodataValue });
    return { ...range, nodataValue, estimated: true };
}
