/**
 * 导入 / 长任务进度格式化（纯函数，供导入任务列表与统一 loading 遮罩共用）。
 *
 * 口径：只有拿到正的总量时才产出百分比；字节量统一用 KiB/MiB/GiB（1024 进制）。
 */
export interface ImportProgressLike {
    loaded?: number;
    total?: number;
    unit?: string;
}

export interface LoadingProgressDetailLike extends ImportProgressLike {
    /** 0..1 进度；缺省时由 loaded/total 推导 */
    fraction?: number;
    /** 阶段/动作标签（如「下载数据」） */
    label?: string;
    /** 附加说明（如当前文件名） */
    message?: string;
}

/** Only a known positive total can produce a percentage for the current stage. */
export function importProgressPercent(progress?: ImportProgressLike | null): number | undefined {
    if (
        !progress ||
        !Number.isFinite(progress.loaded) ||
        !Number.isFinite(progress.total) ||
        (progress.total ?? 0) <= 0
    ) {
        return undefined;
    }
    return Math.min(100, Math.max(0, Math.floor((progress.loaded! / progress.total!) * 100)));
}

/** 字节数人类可读格式（与导入进度展示口径一致）。 */
export function formatByteSize(value: number): string {
    if (value < 1024) return `${Math.floor(value)} B`;
    const unit = value < 1024 ** 2 ? 'KiB' : value < 1024 ** 3 ? 'MiB' : 'GiB';
    const divisor = unit === 'KiB' ? 1024 : unit === 'MiB' ? 1024 ** 2 : 1024 ** 3;
    return `${(value / divisor).toFixed(1)} ${unit}`;
}

/** Format bounded counters without suggesting that a downloaded file is already imported. */
export function formatImportProgress(progress?: ImportProgressLike | null): string {
    if (!progress || !Number.isFinite(progress.loaded)) return '';
    const loaded = Math.max(0, progress.loaded!);
    const total =
        Number.isFinite(progress.total) && (progress.total ?? 0) > 0 ? progress.total : undefined;
    const format = (value: number) => {
        if (progress.unit !== 'bytes') return Math.floor(value).toLocaleString();
        return formatByteSize(value);
    };
    const percent = importProgressPercent(progress);
    return `${format(loaded)}${total === undefined ? '' : ` / ${format(total)} (${percent}%)`}`;
}

/**
 * 统一 loading 遮罩的进度摘要文案：
 * - 有 loaded/total（字节/条目）→ 与导入任务同格式（`1.2 MiB / 7.5 MiB (15%)`）
 * - 仅有 fraction → `15%`
 * - 无可用数据 → 空串（模板回退到百分比或仅进度条）
 */
export function formatLoadingProgressDetail(detail?: LoadingProgressDetailLike | null): string {
    if (!detail) return '';
    if (Number.isFinite(detail.loaded)) {
        const text = formatImportProgress(detail);
        if (text) return text;
    }
    if (Number.isFinite(detail.fraction)) {
        const percent = Math.min(100, Math.max(0, Math.round(Number(detail.fraction) * 100)));
        return `${percent}%`;
    }
    return '';
}
