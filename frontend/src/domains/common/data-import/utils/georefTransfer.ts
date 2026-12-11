/**
 * 功能名称：坐标往返的前端纯工具函数
 * 说    明：只做字节/文本/文件名转换，不触碰 store 与 DOM 之外的副作用。
 */
import type { GeorefMetadata } from '@/api/georef';

/**
 * Base64 字符串转 Blob。
 * @param base64 标准 base64（可含换行）
 * @param mime MIME 类型
 */
export function base64ToBlob(base64: string, mime: string): Blob {
    const binary = atob(String(base64 || '').replace(/\s/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
}

/** 把坐标元数据格式化为可读 sidecar 文件 Blob */
export function metadataToBlob(metadata: GeorefMetadata): Blob {
    return new Blob([JSON.stringify(metadata, null, 2)], {
        type: 'application/json;charset=utf-8',
    });
}

/** 清理文件名片段：只允许 ASCII 字母数字、下划线与连字符 */
export function safeFileName(value: string): string {
    return String(value || '')
        .replace(/[^A-Za-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'georef';
}

/** File → UTF-8 文本（sidecar 读取） */
export function readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('文件读取失败'));
        reader.readAsText(file, 'utf-8');
    });
}

/** 数值展示：保留固定小数位，非法值回退为空串 */
export function formatMetric(value: number, digits = 2): string {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue)) return '';
    return numberValue.toFixed(digits);
}

/**
 * 从 Content-Disposition 中解析 RFC5987 文件名；解析失败返回兜底名。
 */
export function filenameFromDisposition(header: string | null, fallback: string): string {
    const raw = String(header || '');
    const match = raw.match(/filename\*=UTF-8''([^;]+)/i);
    if (match?.[1]) {
        try {
            return decodeURIComponent(match[1].trim().replace(/^"|"$/g, ''));
        } catch {
            return fallback;
        }
    }
    const plain = raw.match(/filename="?([^";]+)"?/i);
    return plain?.[1]?.trim() || fallback;
}
