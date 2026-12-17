/**
 * 三维功能模块共享的资源加载遮罩与带进度下载工具。
 *
 * 设计目标：
 * - 复用体积云 `assetFetch.ts` 的流式字节读取与取消能力，避免重复实现；
 * - 统一驱动全局 HUD 遮罩（`showLoading` / `setLoadingProgressDetail` / `hideLoading`），
 *   按 `owner` 隔离，实时显示已下载字节数、总大小、进度条及取消按钮；
 * - 提供 `fetchBlobUrlWithProgress`，供 `Cesium.Model.fromGltfAsync` 等接受 URL 的接口
 *   先流式下载并展示实时进度，再交由 Cesium 解析本地 Blob URL。
 */

import { hideLoading, setLoadingProgressDetail, showLoading } from '@common/ui/loading';
import {
    fetchArrayBufferWithProgress,
    fetchBlobWithProgress,
    isAbortError,
    throwIfAborted,
    type AssetLoadOptions,
} from '../modules/cloud/lib/assetFetch';

export {
    fetchArrayBufferWithProgress,
    fetchBlobWithProgress,
    isAbortError,
    throwIfAborted,
    type AssetLoadOptions,
};

/**
 * 当前各 owner 对应的最新会话令牌。
 * 同一 owner 启动新会话后，旧会话的令牌失效：旧会话的 `closeMask` 不再调用
 * `hideLoading(owner)`（否则会关掉新会话的遮罩），其进度上报也不再写入新遮罩。
 */
const activeOwnerTokens = new Map<string, symbol>();

/** 创建模块加载遮罩会话的配置项 */
export interface ModuleLoadingSessionOptions {
    /** 遮罩归属标识（防止不同模块并发误关遮罩） */
    owner: string;
    /** 遮罩主标题 */
    title: string;
    /** 默认阶段标签，如 `下载资源` */
    label?: string;
    /** 是否显示取消按钮，默认 true */
    cancelable?: boolean;
    /** 用户点击取消按钮时的业务清理回调 */
    onCancel?: () => void;
}

/** 模块加载遮罩会话句柄 */
export interface ModuleLoadingSession {
    /** 中止信号，透传给 fetch / 异步流程 */
    readonly signal: AbortSignal;
    /** 是否已触发中止 */
    readonly isAborted: boolean;
    /** 开启全局 HUD 遮罩（幂等） */
    start: () => void;
    /** 上报单文件流式下载字节进度 */
    reportFileProgress: (file: string, loaded: number, total: number) => void;
    /** 切换到非网络阶段提示（可清空字节计数并展示阶段进度） */
    setStage: (message: string, fraction?: number, stageLabel?: string) => void;
    /** 用户取消：关闭遮罩、触发 AbortSignal 并回调 onCancel */
    cancel: () => void;
    /** 正常/异常结束时关闭遮罩（不触发 onCancel） */
    finish: () => void;
    /** 静默中止（用于模块卸载或新轮次覆盖，不触发 onCancel 提示） */
    abortSilent: () => void;
}

/** 带进度下载后得到的 Blob URL 资源描述符 */
export interface BlobUrlResource {
    /** 可传给 Cesium.Model.fromGltfAsync 的 URL（本地 blob: 或原 inline URL） */
    blobUrl: string;
    /** 远程下载得到的 Blob（若为 inline URL 则为 null） */
    blob: Blob | null;
    /** 原始资源所在目录，供 .gltf 引用外部 .bin/贴图解析 */
    basePath?: string;
    /** 释放创建的 ObjectURL（幂等） */
    revoke: () => void;
}

/**
 * 创建带实时进度、owner 隔离与可取消语义的全局加载遮罩会话。
 * @param options 遮罩配置项（owner、标题、默认标签、取消回调等）
 * @returns 遮罩会话控制对象
 */
export function createModuleLoadingSession(options: ModuleLoadingSessionOptions): ModuleLoadingSession {
    const owner = options.owner;
    const defaultLabel = options.label ?? '下载资源';
    const cancelable = options.cancelable ?? true;
    const controller = new AbortController();
    const token = Symbol(owner);
    let active = false;

    /** 本会话是否仍是该 owner 的最新会话（新会话接管后为 false） */
    const isOwnerCurrent = () => activeOwnerTokens.get(owner) === token;

    const closeMask = () => {
        if (!active) return;
        active = false;
        // 已被同 owner 的新会话接管：只复位本地状态，不关闭新遮罩
        if (!isOwnerCurrent()) return;
        activeOwnerTokens.delete(owner);
        hideLoading(owner);
    };

    const start = () => {
        if (active || controller.signal.aborted) return;
        active = true;
        activeOwnerTokens.set(owner, token);
        showLoading(options.title, {
            owner,
            timeoutMs: 0,
            progress: 0,
            progressDetail: { loaded: 0, unit: 'bytes', label: defaultLabel },
            cancelable,
            onCancel: cancelable ? () => cancel() : undefined,
        });
    };

    const reportFileProgress = (file: string, loaded: number, total: number) => {
        if (!active || controller.signal.aborted || !isOwnerCurrent()) return;
        const safeLoaded = Math.max(0, Number(loaded) || 0);
        const safeTotal = Number(total);
        // total <= 0 时不伪造百分比，传 undefined 让 HUD 仅显示已下载字节数
        setLoadingProgressDetail(
            {
                loaded: safeLoaded,
                total: Number.isFinite(safeTotal) && safeTotal > 0 ? safeTotal : undefined,
                unit: 'bytes',
                label: defaultLabel,
                message: file ? `正在下载：${file}` : '',
            },
            owner,
        );
    };

    const setStage = (message: string, fraction?: number, stageLabel?: string) => {
        if (!active || controller.signal.aborted || !isOwnerCurrent()) return;
        const nextFraction =
            typeof fraction === 'number' && Number.isFinite(fraction)
                ? Math.min(1, Math.max(0, fraction))
                : undefined;
        setLoadingProgressDetail(
            {
                loaded: undefined,
                total: undefined,
                unit: undefined,
                fraction: nextFraction,
                label: stageLabel ?? defaultLabel,
                message,
            },
            owner,
        );
    };

    const cancel = () => {
        const wasAborted = controller.signal.aborted;
        closeMask();
        if (!wasAborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            controller.abort(err);
            options.onCancel?.();
        }
    };

    const finish = () => {
        closeMask();
    };

    const abortSilent = () => {
        closeMask();
        if (!controller.signal.aborted) {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            controller.abort(err);
        }
    };

    return {
        get signal() {
            return controller.signal;
        },
        get isAborted() {
            return controller.signal.aborted;
        },
        start,
        reportFileProgress,
        setStage,
        cancel,
        finish,
        abortSilent,
    };
}

/**
 * 解析资源 URL 所在的目录基准路径（用于 .gltf 外链缓冲区/纹理定位）。
 * @param url 资源地址
 * @returns 目录基准路径，无法推导时返回 undefined
 */
function resolveBasePath(url: string): string | undefined {
    const clean = url.split(/[?#]/)[0];
    const idx = clean.lastIndexOf('/');
    if (idx < 0) return undefined;
    return clean.slice(0, idx + 1);
}

/**
 * 使用流式读取带字节进度下载资源并包装为 Blob URL。
 * 若输入已是 `blob:` 或 `data:` URL，则直接透传而不重复下载。
 * @param url 目标资源 URL
 * @param options 进度回调与取消信号
 * @returns 包含 `blobUrl`、原始 `blob`、`basePath` 与释放函数 `revoke` 的描述符
 */
export async function fetchBlobUrlWithProgress(
    url: string,
    options: AssetLoadOptions = {},
): Promise<BlobUrlResource> {
    throwIfAborted(options.signal);
    if (/^(blob:|data:)/i.test(url)) {
        return {
            blobUrl: url,
            blob: null,
            basePath: undefined,
            revoke: () => {},
        };
    }

    const blob = await fetchBlobWithProgress(url, options);
    throwIfAborted(options.signal);

    const blobUrl = URL.createObjectURL(blob);
    let revoked = false;
    return {
        blobUrl,
        blob,
        basePath: resolveBasePath(url),
        revoke: () => {
            if (revoked) return;
            revoked = true;
            try {
                URL.revokeObjectURL(blobUrl);
            } catch {
                /* ignore */
            }
        },
    };
}
