/**
 * OGC WMS GetFeatureInfo 客户端实现。
 *
 * 支持 1.1.1（X/Y + SRS）与 1.3.0（I/J + CRS，EPSG:4326 按 axes=lat,lon）。
 * 只依赖浏览器 fetch，不 import ol/*（保持 common 域零引擎依赖）。
 */
function normalizeAttributes(value: any): Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { value: String(value ?? '') };
    const out: Record<string, any> = {};
    for (const [key, item] of Object.entries(value)) {
        out[key] = item && typeof item === 'object' ? JSON.stringify(item) : String(item ?? '');
    }
    return out;
}

export interface WmsFeatureInfoInfo {
    url?: string;
    endpoint?: string;
    layers?: string;
    layersParam?: string;
    selectedIds?: string[];
    version?: string;
    srs?: string;
    crs?: string;
    infoFormat?: string;
    featureCount?: number;
    queryable?: boolean;
    title?: string;
}

async function fetchWithTimeout(url: string, timeoutMs = 10000): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(url, { signal: controller.signal, credentials: 'omit' });
        if (!resp.ok) throw new Error(`GetFeatureInfo HTTP ${resp.status}`);
        return await resp.text();
    } finally {
        clearTimeout(timer);
    }
}

function parseInfoResponse(text: string, format: string): Array<Record<string, any>> {
    const fmt = format.toLowerCase();
    if (fmt.includes('json')) {
        try {
            const json = JSON.parse(text);
            const features = Array.isArray(json?.features) ? json.features : Array.isArray(json) ? json : [];
            if (features.length) {
                return features.map((f: any) => normalizeAttributes(f?.properties || f?.attributes || f));
            }
            if (json && typeof json === 'object') return [normalizeAttributes(json)];
        } catch {
            /* 非 JSON 响应按纯文本处理 */
        }
    }
    if (fmt.includes('xml')) {
        try {
            const doc = new DOMParser().parseFromString(text, 'application/xml');
            if (doc.querySelector('ServiceExceptionReport, ExceptionReport')) return [];
            const members = Array.from(doc.querySelectorAll('*')).filter(
                (el) => /featuremember|feature$/i.test(el.localName || ''),
            );
            const nodes = members.length ? members : Array.from(doc.querySelectorAll('*')).filter(
                (el) => el.children.length > 0 && el.children.length <= 30,
            );
            return nodes.map((node) => {
                const attrs: Record<string, any> = {};
                for (const child of Array.from(node.children)) {
                    const key = child.getAttribute('name') || child.localName;
                    if (key && child.textContent?.trim()) attrs[key] = child.textContent.trim();
                }
                return normalizeAttributes(attrs);
            }).filter((attrs) => Object.keys(attrs).length > 0);
        } catch {
            /* XML 解析失败按纯文本处理 */
        }
    }
    const value = text?.trim();
    return value ? [{ value }] : [];
}

/** 构造 WMS GetFeatureInfo URL；像素坐标按 1.1.1 X/Y 或 1.3.0 I/J 命名。 */
export function buildWmsFeatureInfoUrl(
    info: WmsFeatureInfoInfo,
    lon: number,
    lat: number,
    view: { extent?: number[]; width?: number; height?: number },
): string {
    const rawEndpoint = String(info.endpoint || info.url || '').trim();
    if (!rawEndpoint) throw new Error('WMS GetFeatureInfo 缺少服务端点');
    // V3.7.17：保留端点上已有的 token/key 等鉴权参数；只覆盖 WMS 控制参数。
    let endpoint: URL;
    try {
        endpoint = new URL(rawEndpoint);
    } catch {
        throw new Error('WMS GetFeatureInfo 服务端点不是合法 URL');
    }
    const extent = Array.isArray(view.extent) ? view.extent.map(Number) : [];
    const width = Number(view.width);
    const height = Number(view.height);
    if (extent.length !== 4 || !extent.every(Number.isFinite)) throw new Error('WMS GetFeatureInfo 缺少视图范围');
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('WMS GetFeatureInfo 缺少视图尺寸');
    }

    const [minLon, minLat, maxLon, maxLat] = extent as [number, number, number, number];
    const version = info.version || '1.1.1';
    const is130 = version === '1.3.0';
    const crs = is130
        ? String(info.crs || info.srs || 'EPSG:3857')
        : String(info.srs || info.crs || 'EPSG:3857');
    const isGeographic130 = is130 && /4326/i.test(crs);

    // 调用方给的是 EPSG:4326 度范围；声明 3857 的 WMS 必须先投影，否则 BBOX 会落在 (0,0) 附近。
    const toMercator = (valueLon: number, valueLat: number): [number, number] => {
        const half = 20037508.342789244;
        const mercatorLon = (valueLon * half) / 180;
        const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, valueLat));
        const mercatorLat = (Math.log(Math.tan(((90 + clampedLat) * Math.PI) / 360)) / Math.PI) * half;
        return [mercatorLon, mercatorLat];
    };
    const [xMin, yMin] = /3857/i.test(crs)
        ? toMercator(minLon, minLat)
        : [minLon, minLat];
    const [xMax, yMax] = /3857/i.test(crs)
        ? toMercator(maxLon, maxLat)
        : [maxLon, maxLat];
    const [clickX, clickY] = /3857/i.test(crs) ? toMercator(lon, lat) : [lon, lat];

    const bbox = isGeographic130
        ? [yMin, xMin, yMax, xMax]
        : [xMin, yMin, xMax, yMax];
    // V3.7.17 Code Review：像素换算必须以实际发出的 BBOX 为基准。
    // 1.3.0 + EPSG:4326 的 BBOX 轴序为 lat,lon，若仍用 xMin/spanX（经度）配 I（纬度），
    // 点击会被钳制到地图角落。以 bbox[0..3] 统一取第一/第二轴范围，兼容 1.1.1 与 1.3.0/3857。
    const [bboxMinA, bboxMinB, bboxMaxA, bboxMaxB] = bbox;
    const spanA = Math.max(bboxMaxA - bboxMinA, 1e-12);
    const spanB = Math.max(bboxMaxB - bboxMinB, 1e-12);
    // 1.3.0 + EPSG:4326 的轴序为 lat,lon：I 对应纬度，J 对应经度。
    const pixelA = isGeographic130 ? clickY : clickX;
    const pixelB = isGeographic130 ? clickX : clickY;
    const px = Math.max(0, Math.min(width - 1, Math.floor(((pixelA - bboxMinA) / spanA) * width)));
    const py = Math.max(0, Math.min(height - 1, Math.floor(((bboxMaxB - pixelB) / spanB) * height)));
    const layers = Array.isArray(info.selectedIds) && info.selectedIds.length
        ? info.selectedIds.join(',')
        : String(info.layers || info.layersParam || '');
    if (!layers) throw new Error('WMS GetFeatureInfo 缺少 QUERY_LAYERS');

    const wmsParams: Record<string, string> = {
        SERVICE: 'WMS',
        VERSION: version,
        REQUEST: 'GetFeatureInfo',
        LAYERS: layers,
        QUERY_LAYERS: layers,
        INFO_FORMAT: info.infoFormat || 'application/json',
        WIDTH: String(width),
        HEIGHT: String(height),
        BBOX: bbox.join(','),
        [is130 ? 'CRS' : 'SRS']: crs,
        [is130 ? 'I' : 'X']: String(px),
        [is130 ? 'J' : 'Y']: String(py),
        FEATURE_COUNT: String(Math.max(1, Number(info.featureCount) || 10)),
    };
    // 清掉端点上同名的旧 WMS 参数（含两种版本的 CRS/SRS 互斥键），再写入本次值；鉴权参数保持不动。
    Object.keys(wmsParams).forEach((key) => endpoint.searchParams.delete(key));
    endpoint.searchParams.delete(is130 ? 'SRS' : 'CRS');
    Object.entries(wmsParams).forEach(([key, value]) => endpoint.searchParams.set(key, value));
    return endpoint.toString();
}

export async function queryWmsFeatureInfo(
    info: WmsFeatureInfoInfo,
    lonLat: [number, number],
    view: Record<string, any>,
    requestOptions: { buildProxyUrl?: (url: string) => string | null } = {},
): Promise<Array<{ layerName: string; attributes: Record<string, any> }>> {
    if (!info?.queryable) return [];
    const url = buildWmsFeatureInfoUrl(info, Number(lonLat[0]), Number(lonLat[1]), view as any);
    let text: string;
    try {
        text = await fetchWithTimeout(url);
    } catch (error) {
        const proxied = requestOptions.buildProxyUrl?.(url);
        if (!proxied || proxied === url) throw error;
        text = await fetchWithTimeout(proxied);
    }
    const format = info.infoFormat || 'application/json';
    return parseInfoResponse(text, format).map((attributes) => ({
        layerName: String(info.title || 'WMS'),
        attributes,
    }));
}
