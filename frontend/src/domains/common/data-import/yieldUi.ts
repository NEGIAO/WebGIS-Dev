/**
 * yieldUi.js
 * 数据导入的 UI 让步与遮罩握手工具
 *
 * 背景：导入管线里仍有不少必须留在主线程的大任务（DOMParser 解析、
 * OL Format.readFeatures、Cesium KmlDataSource.load 等）。两类小工具：
 * 1. nextPaint()      —— 两个 rAF：让 showLoading 的遮罩真正完成一次合成，
 *                        避免重活开始时遮罩还没绘制出来（旧版本"卡死时
 *                        从来没见过遮罩"的根因之一）。
 * 2. withImportMask() —— 统一的导入遮罩包装：showLoading(timeoutMs=0) →
 *                        遮罩上屏 → 执行任务 → hideLoading。
 *                        GlobalLoading 遮罩 pointer-events:none 允许点击
 *                        穿透，仅作友好提示不锁交互。
 */

import { showLoading, hideLoading } from '@common/ui/loading';

/**
 * 让浏览器完成一次绘制（遮罩/进度提示可见）后返回
 * @returns {Promise<void>}
 */
export function nextPaint() {
    return new Promise<void>((resolve) => {
        let firstFrame: number | undefined;
        let secondFrame: number | undefined;
        /** Hidden browser tabs may suspend rAF; always finish and cancel the unused callbacks. */
        const finish = () => {
            clearTimeout(fallback);
            if (typeof cancelAnimationFrame === 'function') {
                if (firstFrame !== undefined) cancelAnimationFrame(firstFrame);
                if (secondFrame !== undefined) cancelAnimationFrame(secondFrame);
            }
            resolve();
        };
        const fallback = setTimeout(finish, 64);
        if (typeof requestAnimationFrame === 'function') {
            firstFrame = requestAnimationFrame(() => {
                if (typeof requestAnimationFrame === 'function') {
                    secondFrame = requestAnimationFrame(finish);
                } else {
                    finish();
                }
            });
        } else {
            setTimeout(finish, 16);
        }
    });
}

/**
 * 在协作式耗时循环中让出主线程一个时间片，让 UI 有机会响应
 * 典型用法：每处理 N 个节点后 await yieldSlice()
 * @returns {Promise<void>}
 */
export function yieldSlice() {
    return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export interface ImportMaskOptions {
    /** 遮罩归属标识：hideLoading(owner) 只关闭自己那一轮 */
    owner?: string;
    /** 初始进度 0..1；不传则仅显示阻塞遮罩（无进度条） */
    progress?: number | null;
    /** 结构化进度明细（已加载/总量/标签/说明），配合 setLoadingProgressDetail 实时刷新 */
    progressDetail?: {
        loaded?: number;
        total?: number;
        unit?: string;
        label?: string;
        message?: string;
        fraction?: number;
    } | null;
    /** 是否显示取消按钮（传入 onCancel 或 run 接收 AbortSignal 时默认开启） */
    cancelable?: boolean;
    /** 取消回调 */
    onCancel?: () => void;
    /** 可选外部 AbortSignal（与遮罩内部取消按钮联动） */
    signal?: AbortSignal;
}

function createAbortError(): Error {
    const error = new Error('Operation canceled');
    error.name = 'AbortError';
    return error;
}

/**
 * 导入遮罩包装
 *
 * @param {string} text - 遮罩文案（如"正在解析 KMZ…"）
 * @param {(signal: AbortSignal) => Promise<T>} run - 实际导入/加载任务（接收 signal 即自动启用统一取消按钮）
 * @param {ImportMaskOptions} [options] - 归属 / 进度 / 取消选项
 * @returns {Promise<T>} run 的返回值
 * @template T
 */
export async function withImportMask<T = any>(
    text: string,
    run: (signal: AbortSignal) => Promise<T>,
    options: ImportMaskOptions = {},
): Promise<T> {
    const owner = options.owner;
    const controller = new AbortController();
    const externalSignal = options.signal;
    const forwardExternalAbort = () => controller.abort();
    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener('abort', forwardExternalAbort, { once: true });
        }
    }
    const cancelable = options.cancelable === false
        ? false
        : Boolean(options.cancelable === true || typeof options.onCancel === 'function' || run.length > 0);
    const handleCancel = () => {
        controller.abort();
        options.onCancel?.();
    };
    showLoading(text, {
        timeoutMs: 0,
        owner,
        progress: Number.isFinite(options.progress as number) ? Number(options.progress) : null,
        progressDetail: options.progressDetail ?? null,
        cancelable,
        onCancel: cancelable ? handleCancel : undefined,
    });
    try {
        // 双 rAF 等待遮罩上屏再进入重活，避免"任务开跑时遮罩还没绘制"
        await nextPaint();
        await nextPaint();
        if (controller.signal.aborted) {
            throw createAbortError();
        }
        return await run(controller.signal);
    } finally {
        if (externalSignal) {
            externalSignal.removeEventListener('abort', forwardExternalAbort);
        }
        hideLoading(owner);
    }
}
