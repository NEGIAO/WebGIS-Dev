/**
 * largeFileConfirm.ts — 大体积数据导入前遮罩确认工具
 *
 * 职责：
 * 1. 轻量估算即将导入的文件/批次体积（仅读取 size / byteLength / length，不读取文件内容）；
 * 2. 当单文件或总体积超过阈值时，在现有 GlobalLoading 导入遮罩中暂停并提醒崩溃/卡死风险；
 * 3. 尊重用户选择：「继续导入」放行，「取消导入」抛出 ImportPipelineError('CANCELLED')。
 */

import { loadLocaleMessages } from '@common/app/useLocale';
import { ImportPipelineError } from './pipeline/errors';
import type { ImportContext } from './pipeline/types';

export const MB_BYTES = 1024 * 1024;
/** 提醒阈值：≥50 MB 弹出风险提示，交由用户确认 */
export const LARGE_FILE_WARN_BYTES = 50 * MB_BYTES;
/** 高危阈值：≥200 MB 标记为 critical（原硬拦截上限，现改为高危提醒并尊重用户选择） */
export const CRITICAL_FILE_WARN_BYTES = 200 * MB_BYTES;

/** 遮罩确认卡片附带的可序列化大文件信息 */
export interface LargeFileConfirmInfo {
    datasetName: string;
    totalBytes: number;
    maxFileBytes: number;
    largestFileName: string;
    fileCount: number;
    severity: 'warning' | 'critical';
    thresholdMB: number;
    /** 可选弹窗标题：提供时卡片优先渲染本文案，避免小体积多要素文件误报“文件体积较大” */
    title?: string;
    /** 可选内部规模明细（如三维矢量要素数与顶点数） */
    detail?: string;
    featureCount?: number;
    vertexCount?: number;
    /** 可选风险说明：提供时卡片优先渲染本文案，不再套用按字节阈值生成的通用提示 */
    hint?: string;
}

export interface SizeMeasureInput {
    name?: string;
    content?: unknown;
    file?: File | Blob | null;
    resources?: unknown[] | null;
    files?: unknown[] | null;
}

function byteLengthOf(item: unknown): { bytes: number; name: string } {
    if (!item) return { bytes: 0, name: '' };
    if (typeof Blob !== 'undefined' && item instanceof Blob) {
        return { bytes: item.size || 0, name: (item as File).name || '' };
    }
    if (item instanceof ArrayBuffer) {
        return { bytes: item.byteLength || 0, name: '' };
    }
    if (ArrayBuffer.isView(item)) {
        return { bytes: item.byteLength || 0, name: '' };
    }
    if (typeof item === 'string') {
        return { bytes: item.length * 2, name: '' };
    }
    if (typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.size === 'number' && Number.isFinite(obj.size)) {
            return { bytes: Math.max(0, obj.size), name: String(obj.name || obj.path || '') };
        }
        if (obj.file) {
            const inner = byteLengthOf(obj.file);
            return { bytes: inner.bytes, name: inner.name || String(obj.name || obj.path || '') };
        }
        if (obj.content) {
            const inner = byteLengthOf(obj.content);
            return { bytes: inner.bytes, name: inner.name || String(obj.name || obj.path || '') };
        }
    }
    return { bytes: 0, name: '' };
}

/** 轻量统计本次导入载荷的总字节数、文件数与最大单文件信息 */
export function measureImportPayloadSize(input: SizeMeasureInput = {}): {
    totalBytes: number;
    maxFileBytes: number;
    largestFileName: string;
    fileCount: number;
} {
    const list =
        Array.isArray(input.resources) && input.resources.length
            ? input.resources
            : Array.isArray(input.files) && input.files.length
              ? input.files
              : null;

    if (list) {
        let totalBytes = 0;
        let maxFileBytes = 0;
        let largestFileName = '';
        for (const item of list) {
            const measured = byteLengthOf(item);
            totalBytes += measured.bytes;
            if (measured.bytes >= maxFileBytes) {
                maxFileBytes = measured.bytes;
                largestFileName = measured.name || largestFileName;
            }
        }
        return {
            totalBytes,
            maxFileBytes,
            largestFileName: largestFileName || String(input.name || ''),
            fileCount: list.length,
        };
    }

    const single = byteLengthOf(input.file ?? input.content);
    return {
        totalBytes: single.bytes,
        maxFileBytes: single.bytes,
        largestFileName: single.name || String(input.name || ''),
        fileCount: single.bytes > 0 ? 1 : 0,
    };
}

/** 格式化字节数为 MB/GB 文本 */
export function formatLargeByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes >= 1024 * MB_BYTES) return `${(bytes / (1024 * MB_BYTES)).toFixed(2)} GB`;
    if (bytes >= MB_BYTES) return `${(bytes / MB_BYTES).toFixed(1)} MB`;
    return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * 若单文件或总体积达到警告阈值，在 GlobalLoading 遮罩中暂停等待用户确认。
 * - 返回 true 表示允许继续导入；
 * - 用户点击「取消导入」时抛出 ImportPipelineError('CANCELLED', ...)。
 */
export async function confirmLargeFileImport(
    context: Pick<ImportContext, 'itemId' | 'waitForInput' | 'yieldToMain'> | undefined | null,
    input: SizeMeasureInput,
    options: { warnBytes?: number; criticalBytes?: number } = {},
): Promise<boolean> {
    if (!context || typeof context.waitForInput !== 'function') return true;
    const warnBytes = options.warnBytes ?? LARGE_FILE_WARN_BYTES;
    const criticalBytes = options.criticalBytes ?? CRITICAL_FILE_WARN_BYTES;

    const measured = measureImportPayloadSize(input);
    const triggerBytes = Math.max(measured.totalBytes, measured.maxFileBytes);
    if (triggerBytes < warnBytes) return true;

    await loadLocaleMessages().catch(() => {});

    // 高危档只看最大单文件：浏览器卡死 / 崩溃风险来自「单个超大文件整体读入内存」，
    // 大量小文件（3D Tiles 目录、GeoTIFF 金字塔等按需读取）不应因总体积被标成高危。
    const severity: 'warning' | 'critical' = measured.maxFileBytes >= criticalBytes ? 'critical' : 'warning';
    const info: LargeFileConfirmInfo = {
        datasetName: String(input.name || measured.largestFileName || '导入数据'),
        totalBytes: measured.totalBytes,
        maxFileBytes: measured.maxFileBytes,
        largestFileName: measured.largestFileName,
        fileCount: Math.max(1, measured.fileCount),
        severity,
        thresholdMB: Math.round((severity === 'critical' ? criticalBytes : warnBytes) / MB_BYTES),
    };

    const answer = await context.waitForInput<{ action?: string } | string | boolean>({
        itemId: context.itemId,
        kind: 'large-file-confirm',
        display: 'overlay',
        prompt: `文件体积过大（${formatLargeByteSize(info.totalBytes)}），继续导入可能导致浏览器卡顿或崩溃`,
        meta: info as unknown as Record<string, unknown>,
    });

    const cancelled =
        answer === false ||
        answer === 'cancel' ||
        (typeof answer === 'object' && answer !== null && answer.action === 'cancel');

    if (cancelled) {
        throw new ImportPipelineError(
            'CANCELLED',
            `已取消大体积文件导入：${info.datasetName}（${formatLargeByteSize(info.totalBytes)}）`,
        );
    }

    if (typeof context.yieldToMain === 'function') {
        await context.yieldToMain();
    }
    return true;
}
