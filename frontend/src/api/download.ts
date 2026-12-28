import axios from 'axios';
import backendAPI from './backend';
import { isAbortOrCancelError } from './backend/client';
import {
    BACKEND_BASE_URL,
    BACKEND_REQUEST_TIMEOUT_MS,
    DOWNLOAD_REQUEST_TIMEOUT_MS,
    DOWNLOAD_SERVICE_BASE_URL,
} from '../config/publicRuntime';
import { readErrorPayload } from './blobError';

// ────────────────────────────────────────────────────────────────
// 瓦片下载服务（V3.7.28 起回归主后端）
//
// 下载管线已恢复到主后端 /api/download/*：瓦片抓取、GeoTIFF 拼装、裁剪、
// 磁盘存储与过期清理全部在主后端完成，前端只调同一 origin 的接口。
//
// 基址由 VITE_DOWNLOAD_SERVICE_URL 指定（见 src/config/publicRuntime.ts）：
//   留空（默认）→ 跟随 VITE_BACKEND_URL：本地走同源 /api/download/*（vite proxy），
//                线上走主后端 HF Space 地址，带主站登录态；
//   显式配置    → 仅在未来确有独立下载节点时使用（当前无此节点，勿填）。
//
// 默认路径走 backendAPI，可复用登录 token 或游客签名 token 与统一错误提示，按配额主体计费（不强制登录）。
// ────────────────────────────────────────────────────────────────

/** 是否使用远端下载节点（已配置且与主后端基址不同） */
const USE_REMOTE_SERVICE =
    Boolean(DOWNLOAD_SERVICE_BASE_URL) && DOWNLOAD_SERVICE_BASE_URL !== BACKEND_BASE_URL;

/**
 * 下载请求客户端。
 *
 * 节点与主后端不是同一套用户体系，故不复用 backendAPI 的拦截器
 * （那套会注入主站 token / 设备头，并在失败时弹全局 toast）。
 * 这里只做「解包响应 + 归一化错误」，提示仍由调用方（MapDownloader）负责，
 * 避免与主站错误提示重复。
 */
const downloadAPI = USE_REMOTE_SERVICE
    ? axios.create({
          baseURL: DOWNLOAD_SERVICE_BASE_URL,
          timeout: BACKEND_REQUEST_TIMEOUT_MS,
          headers: { 'Content-Type': 'application/json' },
      })
    : backendAPI;

if (USE_REMOTE_SERVICE) {
    downloadAPI.interceptors.response.use(
        (response: any) => {
            // 文件流保留完整响应：调用方要读 headers 里的文件名
            if (response?.config?.responseType === 'blob' || response?.config?.responseType === 'arraybuffer') {
                return response;
            }
            return response.data;
        },
        async (error: any) => {
            if (isAbortOrCancelError(error)) {
                return Promise.reject(error);
            }
            const resp = error?.response;
            const status = Number(resp?.status || 0);

            // 文件下载走 responseType: 'blob'，失败体同样是 Blob：
            // 直接读 resp.data.detail 恒为 undefined，文案会退化成
            // "Request failed with status code 4xx"。必须先读文本再解析。
            const { message, detailCode } = resp
                ? await readErrorPayload(resp.data, status)
                : { message: '', detailCode: '' };

            const apiError = new Error(message || error?.message || '瓦片下载服务请求失败');
            (apiError as any).status = status;
            (apiError as any).detailCode = detailCode;
            // V3.7.27：主后端额度耗尽改用 402；下载额度不足仍可能返回 429 + 专用 code。
            // 两者都识别，兼容默认主后端路径与未来可能的独立节点路径。
            (apiError as any).isQuotaExceeded = status === 402 || status === 429;
            (apiError as any).isQuotaInsufficient = detailCode === 'DOWNLOAD_QUOTA_INSUFFICIENT' || status === 402 || status === 429;
            (apiError as any).originalError = error;
            return Promise.reject(apiError);
        },
    );
}

/**
 * 创建新的底图下载任务
 * @param {{ tile_url_template: string, bbox: number[], resolution_m: number }} payload
 * @returns {Promise<any>} 后端返回的任务信息
 */
export async function apiDownloadCreateTask(payload: any = {}) {
    return downloadAPI.post('/api/download/tasks', payload);
}

/**
 * 获取任务状态（用于轮询）
 * @param {string} taskId
 * @returns {Promise<any>} 任务状态信息
 */
export async function apiDownloadTaskStatus(taskId: any) {
    const safeId = encodeURIComponent(String(taskId || '').trim());
    return downloadAPI.get(`/api/download/tasks/${safeId}`);
}

/**
 * 下载请求超时时间：统一由 src/config/publicRuntime 派生（VITE_DOWNLOAD_REQUEST_TIMEOUT）
 */
const DOWNLOAD_REQUEST_TIMEOUT = DOWNLOAD_REQUEST_TIMEOUT_MS;

/**
 * 下载生成的 GeoTIFF 文件（使用流式响应，用于前端进度可视化）
 * @param {string} taskId
 * @param {(progress: number, meta?: { loaded: number, total: number }) => void} onProgress
 * @param {{ signal?: AbortSignal }} options
 * @returns {Promise<import('axios').AxiosResponse<Blob>>} 完整响应对象（含 headers）
 */
export async function apiDownloadTaskFile(
    taskId: string,
    onProgress?: (progress: number, meta?: { loaded: number; total: number }) => void,
    options: { signal?: AbortSignal } = {},
) {
    const safeId = encodeURIComponent(String(taskId || '').trim());
    return downloadAPI.get(`/api/download/tasks/${safeId}/file`, {
        responseType: 'blob',
        timeout: DOWNLOAD_REQUEST_TIMEOUT,
        signal: options.signal,
        onDownloadProgress: (progressEvent: any) => {
            const loaded = Number(progressEvent?.loaded || 0);
            const total = Number(progressEvent?.total || 0);
            const progress =
                total > 0 ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100))) : 0;
            if (typeof onProgress === 'function') {
                onProgress(progress, { loaded, total });
            }
        },
    });
}

/**
 * 取消下载任务（通知后端中止执行，避免无意义消耗）
 * @param {string} taskId
 */
export async function apiDownloadCancelTask(taskId: any) {
    const safeId = encodeURIComponent(String(taskId || '').trim());
    return downloadAPI.post(`/api/download/tasks/${safeId}/cancel`);
}

/**
 * 根据 bbox 估算瓦片总数（与后端 _estimate_tile_count 使用相同算法）
 * @param {number[]} bbox [minLon, minLat, maxLon, maxLat]（`bboxCrs=EPSG:3857` 时为米制 x/y）
 * @param {number} resolutionM 分辨率（米/像素），层级模式可传 0
 * @param {number} [zoom] 指定瓦片层级；提供时后端按层级模式估算
 * @param {string} [bboxCrs] bbox 坐标系，默认 EPSG:4326
 * @returns {Promise<{ status: string, tile_count: number }>}
 */
export async function apiEstimateTileCount(
    bbox: number[] | string,
    resolutionM: number,
    zoom?: number,
    bboxCrs?: string,
) {
    const bboxStr = Array.isArray(bbox) ? bbox.join(',') : String(bbox || '');
    const params: Record<string, string | number> = { bbox: bboxStr, resolution_m: resolutionM };
    if (zoom !== undefined && zoom !== null) {
        params.zoom = zoom;
    }
    // 3857 米制范围若不声明 CRS，后端会按经纬度裁剪成 1 片瓦片，预览与预扣额度都会失真
    if (bboxCrs) {
        params.bbox_crs = bboxCrs;
    }
    return downloadAPI.get('/api/download/estimate-tiles', { params });
}

/**
 * 获取当前用户的任务列表（我的任务）
 * @returns {Promise<any>} 任务列表
 */
export async function apiDownloadListMyTasks() {
    return downloadAPI.get('/api/download/tasks');
}
