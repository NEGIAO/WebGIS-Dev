/**
 * 带统一 loading 遮罩 + 字节进度的文件下载工具。
 *
 * 用于跨引擎转换等「导入管线之前」需要先取回源数据的场景：
 * 遮罩实时显示 `已下载 / 总量 (百分比)`，支持取消（中止 fetch）。
 */
import { hideLoading, setLoadingProgressDetail, showLoading } from '@common/ui/loading';

export interface FetchFileWithProgressOptions {
    /** 遮罩归属标识，默认 `file-download` */
    owner?: string;
    /** 进度阶段标签，默认 `下载数据` */
    label?: string;
    /** 附加 MIME 类型 */
    mimeType?: string;
}

function readTotal(response: Response): number | undefined {
    const encoding = response.headers?.get?.('content-encoding');
    if (encoding && encoding !== 'identity') return undefined;
    const raw = Number(response.headers?.get?.('content-length'));
    return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

/**
 * 下载远程文件为 File，并在统一 loading 遮罩上实时上报字节进度。
 * @param url 资源地址
 * @param filename 目标文件名（决定扩展名，供导入管线识别格式）
 * @param options 遮罩/标签/类型选项
 */
export async function fetchFileWithLoadingProgress(
    url: string,
    filename: string,
    options: FetchFileWithProgressOptions = {},
): Promise<File> {
    const owner = options.owner || 'file-download';
    const label = options.label || '下载数据';
    const controller = new AbortController();
    showLoading(`正在下载 ${filename}…`, {
        owner,
        timeoutMs: 0,
        progress: 0,
        progressDetail: { loaded: 0, unit: 'bytes', label },
        cancelable: true,
        onCancel: () => controller.abort(),
    });
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
            throw new Error(`下载失败（HTTP ${response.status}）`);
        }
        const total = readTotal(response);
        if (!response.body) {
            const buffer = await response.arrayBuffer();
            setLoadingProgressDetail(
                { loaded: buffer.byteLength, total: buffer.byteLength, unit: 'bytes', label },
                owner,
            );
            return new File([buffer], filename, { type: options.mimeType });
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value?.byteLength) continue;
                chunks.push(value);
                loaded += value.byteLength;
                setLoadingProgressDetail(
                    { loaded, total, unit: 'bytes', label },
                    owner,
                );
            }
        } catch (error) {
            // 取消或读流异常时显式释放底层流，避免连接保持占用（与云资源下载一致）。
            try { await reader.cancel(); } catch { /* ignore */ }
            throw error;
        }
        return new File(chunks as BlobPart[], filename, { type: options.mimeType });
    } finally {
        hideLoading(owner);
    }
}
