/**
 * 防抖行政区搜索调度器。
 * 功能：只应用最新关键词的结果，并取消已过期的 Worker 请求。
 * 参数：search 为请求函数，onState 接收搜索状态，delayMs 为输入防抖毫秒数。
 * 返回：schedule 用于提交关键词，cancel 用于组件卸载时清理计时器与请求。
 * 核心逻辑：每次提交递增序号、清理旧计时器并中止旧请求；仅当前序号可更新结果。
 */
export interface DistrictSearchState<T> {
    results: T[];
    loading: boolean;
    error: string;
}

/** 解析用户输入的 lng,lat 坐标；超出经纬度范围或格式不明时返回 null。 */
export function parseDistrictCoordinateQuery(keyword: string): { lng: number; lat: number } | null {
    const parts = String(keyword || '').trim().split(/[,，\s]+/);
    if (parts.length !== 2 || parts.some((part) => !part)) return null;
    const [lng, lat] = parts.map(Number);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
        return null;
    }
    return { lng, lat };
}

export function createDebouncedDistrictSearch<T>(
    search: (keyword: string, signal: AbortSignal) => Promise<T[]>,
    onState: (state: DistrictSearchState<T>) => void,
    delayMs = 300,
): { schedule: (keyword: string) => void; cancel: () => void } {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let request: AbortController | null = null;
    let requestId = 0;

    const cancel = () => {
        requestId += 1;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        request?.abort();
        request = null;
    };

    const schedule = (rawKeyword: string) => {
        cancel();
        const keyword = String(rawKeyword || '').trim();
        if (keyword.length < 2) {
            onState({ results: [], loading: false, error: '' });
            return;
        }

        const currentId = requestId;
        onState({ results: [], loading: true, error: '' });
        timer = setTimeout(async () => {
            timer = null;
            const controller = new AbortController();
            request = controller;
            try {
                const results = await search(keyword, controller.signal);
                if (currentId !== requestId) return;
                onState({ results, loading: false, error: '' });
            } catch (error) {
                if (currentId !== requestId || controller.signal.aborted) return;
                onState({
                    results: [],
                    loading: false,
                    error: error instanceof Error ? error.message : String(error),
                });
            } finally {
                if (currentId === requestId) request = null;
            }
        }, Math.max(0, delayMs));
    };

    return { schedule, cancel };
}
