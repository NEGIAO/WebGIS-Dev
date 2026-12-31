/**
 * 功能名称：3D Tiles 瓦片树叶子基底采样与统计分位数辅助
 * 说明：从 tilesetTerrainFit 拆出，承载 JSON/运行时瓦片树遍历、包围盒（region/box/sphere）
 *       基底提取、抽稀及加权分位数计算。
 */

/** 基底高合理性下限（米，死海以下视为转换器伪值） */
export const MIN_SANE_BASE_HEIGHT = -450;
/** 基底高合理性上限（米，高于全球最高城市数据视为伪值） */
export const MAX_SANE_BASE_HEIGHT = 9000;
/** region 垂直跨度合理性上限（米）：超过视为伪值 */
export const MAX_SANE_VERTICAL_SPAN = 10000;
/** 参与地形配对的采样点上限（sampleTerrainMostDetailed 单批规模） */
export const MAX_PAIR_SAMPLES = 256;
/** 瓦片树遍历节点数上限（防御超大内联树卡死主线程） */
const MAX_TREE_VISITS = 20000;
/** 外联子 JSON 受限 BFS 展开上限（防止镇远类数百子文件引发请求风暴） */
const MAX_EXTERNAL_JSON_DEPTH = 3;
const MAX_EXTERNAL_JSON_FETCHES = 20;
const MIN_INLINE_LEAVES_BEFORE_EXPAND = 24;

export interface TilesetBaseSample {
    lonRad: number;
    latRad: number;
    baseH: number;
    tight: boolean;
    weight?: number;
    /** 包围盒足迹，只用于检查单片内部地形起伏，不能视为逐建筑地面。 */
    footprint?: { west: number; south: number; east: number; north: number };
}

const EARTH_RADIUS = 6378137;
const wrapLongitude = (longitude: number) => Math.atan2(Math.sin(longitude), Math.cos(longitude));

/** 每片中心与四角共享面积权重；采样总预算固定，不因大范围数据扩大网络批次。 */
function probeFootprints(samples: TilesetBaseSample[]): TilesetBaseSample[] {
    const leaves = decimate(samples, Math.floor(MAX_PAIR_SAMPLES / 5));
    return leaves.flatMap((sample) => {
        const footprint = sample.footprint;
        if (!footprint) return [sample];
        const { west, south, east, north } = footprint;
        const points = [[sample.lonRad, sample.latRad], [west, south], [west, north], [east, south], [east, north]];
        return points.map(([lonRad, latRad]) => ({ ...sample, lonRad, latRad, weight: (sample.weight || 1) / points.length }));
    });
}

/** 已排序数组的分位数（线性插值） */
export function sortedPercentile(sorted: number[], p: number): number {
    if (!sorted.length) return NaN;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** 面积加权分位数（pairs 需已按 d 升序） */
export function weightedQuantile(pairs: Array<{ d: number; w: number }>, p: number): number {
    if (!pairs.length) return NaN;
    const total = pairs.reduce((acc: number, it) => acc + it.w, 0);
    if (!(total > 0)) return pairs[Math.floor((pairs.length - 1) * p)]?.d ?? NaN;
    const target = total * p;
    let acc = 0;
    for (const it of pairs) {
        acc += it.w;
        if (acc >= target) return it.d;
    }
    return pairs[pairs.length - 1].d;
}

/** 等步长抽稀到不超过 max 个 */
function decimate<T>(arr: T[], max: number): T[] {
    if (arr.length <= max) return arr;
    const step = arr.length / max;
    const out = [];
    for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]);
    return out;
}

/**
 * 从单个 boundingVolume（3D Tiles JSON 原始结构）提取基底采样
 */
function bvToBaseSample(bv: any, M: any, Cesium: any): TilesetBaseSample | null {
    if (!bv || typeof bv !== 'object') return null;

    if (Array.isArray(bv.region) && bv.region.length >= 6) {
        const r = bv.region.map(Number);
        if (!r.slice(0, 6).every(Number.isFinite) || r[5] < r[4] || r[5] - r[4] > MAX_SANE_VERTICAL_SPAN) return null;
        const width = r[2] >= r[0] ? r[2] - r[0] : r[2] - r[0] + Math.PI * 2;
        const area = width * Math.abs(r[3] - r[1]) * Math.cos((r[1] + r[3]) / 2) * EARTH_RADIUS ** 2;
        return {
            lonRad: wrapLongitude(r[0] + width / 2),
            latRad: (r[1] + r[3]) / 2,
            baseH: r[4],
            tight: true,
            weight: Number.isFinite(area) && area > 0 ? area : undefined,
            footprint: { west: r[0], south: r[1], east: r[2], north: r[3] },
        };
    }

    if (Array.isArray(bv.box) && bv.box.length >= 12) {
        const b = bv.box.map(Number);
        if (!b.every(Number.isFinite)) return null;
        let minH = Infinity;
        const corners: Array<{ longitude: number; latitude: number }> = [];
        const corner = new Cesium.Cartesian3();
        const world = new Cesium.Cartesian3();
        for (const sx of [-1, 1]) {
            for (const sy of [-1, 1]) {
                for (const sz of [-1, 1]) {
                    corner.x = b[0] + sx * b[3] + sy * b[6] + sz * b[9];
                    corner.y = b[1] + sx * b[4] + sy * b[7] + sz * b[10];
                    corner.z = b[2] + sx * b[5] + sy * b[8] + sz * b[11];
                    Cesium.Matrix4.multiplyByPoint(M, corner, world);
                    const cc = Cesium.Cartographic.fromCartesian(world);
                    if (cc && cc.height < minH) minH = cc.height;
                    if (cc) corners.push(cc);
                }
            }
        }
        const centerWorld = Cesium.Matrix4.multiplyByPoint(
            M,
            new Cesium.Cartesian3(b[0], b[1], b[2]),
            new Cesium.Cartesian3(),
        );
        const cc = Cesium.Cartographic.fromCartesian(centerWorld);
        if (!cc || !Number.isFinite(minH)) return null;
        // 大尺寸平底 box 的 8 角 minH 会被地球曲率拉低（6km 跨度可达 -6m）；
        // 优先取盒心底面高程作为基底高度，足迹四角仍保留给地形起伏校验。
        // 兼容局部 Z 轴朝下/倒置的 OBB：取 center ± zAxis 中高程较低者作为真实基底高程
        const faceA = Cesium.Cartographic.fromCartesian(
            Cesium.Matrix4.multiplyByPoint(M, new Cesium.Cartesian3(b[0] - b[9], b[1] - b[10], b[2] - b[11]), new Cesium.Cartesian3()),
        );
        const faceB = Cesium.Cartographic.fromCartesian(
            Cesium.Matrix4.multiplyByPoint(M, new Cesium.Cartesian3(b[0] + b[9], b[1] + b[10], b[2] + b[11]), new Cesium.Cartesian3()),
        );
        const faceMinH = [faceA?.height, faceB?.height].filter((v): v is number => Number.isFinite(v));
        const baseH = faceMinH.length > 0 ? Math.min(...faceMinH) : minH;
        const hx = Math.hypot(b[3], b[4], b[5]);
        const hy = Math.hypot(b[6], b[7], b[8]);
        const area = 4 * hx * hy;
        const longitudes = corners.map((corner) => wrapLongitude(corner.longitude - cc.longitude));
        return {
            lonRad: cc.longitude,
            latRad: cc.latitude,
            baseH,
            tight: true,
            weight: Number.isFinite(area) && area > 0 ? area : undefined,
            footprint: {
                west: wrapLongitude(cc.longitude + Math.min(...longitudes)),
                east: wrapLongitude(cc.longitude + Math.max(...longitudes)),
                south: Math.min(...corners.map((corner) => corner.latitude)),
                north: Math.max(...corners.map((corner) => corner.latitude)),
            },
        };
    }

    if (Array.isArray(bv.sphere) && bv.sphere.length >= 4) {
        const s = bv.sphere.map(Number);
        if (!s.every(Number.isFinite)) return null;
        const centerWorld = Cesium.Matrix4.multiplyByPoint(
            M,
            new Cesium.Cartesian3(s[0], s[1], s[2]),
            new Cesium.Cartesian3(),
        );
        const cc = Cesium.Cartographic.fromCartesian(centerWorld);
        if (!cc) return null;
        const area = Math.PI * s[3] * s[3];
        return {
            lonRad: cc.longitude,
            latRad: cc.latitude,
            baseH: cc.height - s[3],
            tight: false,
            weight: Number.isFinite(area) && area > 0 ? area : undefined,
        };
    }

    return null;
}

interface ExternalJsonLeafCandidate {
    node: any;
    M: any;
    baseUrl: string;
    uri: string;
    sample: TilesetBaseSample | null;
}

/** 读取节点 content 上的外联 .json URI（忽略数组或非 JSON 内容）。 */
function getExternalJsonUri(node: any): string | null {
    const content = !Array.isArray(node?.content) ? node?.content : null;
    const uri = typeof content?.uri === 'string'
        ? content.uri
        : (typeof content?.url === 'string' ? content.url : '');
    return uri && /\.json([?#].*)?$/i.test(uri) ? uri : null;
}

/** 归一化子 tileset JSON URL，用于 visitedUrls 去重（忽略 fragment）。 */
function normalizeTilesetUrlKey(url: string, rootJsonUrl?: string | null): string {
    try {
        const base = rootJsonUrl && /^https?:\/\//i.test(rootJsonUrl)
            ? rootJsonUrl
            : (typeof window !== 'undefined' && window.location?.href ? window.location.href : 'http://__relative.local/');
        const parsed = new URL(url, base);
        parsed.hash = '';
        return parsed.href;
    } catch {
        return url.split('#')[0];
    }
}

/** 解析子 tileset JSON 地址；仅允许 http(s) 且与 rootJsonUrl 同源（拒绝 file: 及跨源协议相对 URL）。 */
function resolveSubTilesetUrl(baseUrl: string, uri: string, rootJsonUrl?: string | null): string | null {
    if (!baseUrl || !uri) return null;
    if (/^file:/i.test(baseUrl)) return null;

    const browserHref = typeof window !== 'undefined' && window.location?.href && /^https?:\/\//i.test(window.location.href)
        ? window.location.href
        : null;
    const isHttpUrl = (value: string | null | undefined): boolean =>
        typeof value === 'string' && /^https?:\/\//i.test(value);

    let rootOrigin: string | null = null;
    if (typeof rootJsonUrl === 'string' && isHttpUrl(rootJsonUrl)) {
        try { rootOrigin = new URL(rootJsonUrl).origin; } catch { return null; }
    } else if (browserHref) {
        try { rootOrigin = new URL(browserHref).origin; } catch { rootOrigin = null; }
    }

    const SENTINEL_ORIGIN = 'http://__relative.local';
    const isAbsoluteBase = /^[a-z][a-z0-9+.-]*:/i.test(baseUrl) || baseUrl.startsWith('//');
    let resolvedBase: URL;
    let relativeMode = false;
    try {
        if (isHttpUrl(baseUrl)) {
            resolvedBase = new URL(baseUrl);
        } else if (baseUrl.startsWith('//')) {
            if (!rootOrigin) return null;
            resolvedBase = new URL(baseUrl, rootOrigin);
        } else if (isAbsoluteBase) {
            return null;
        } else if (browserHref) {
            resolvedBase = new URL(baseUrl, browserHref);
        } else {
            relativeMode = true;
            resolvedBase = new URL(baseUrl, `${SENTINEL_ORIGIN}/`);
        }
    } catch {
        return null;
    }

    // 显式绝对 scheme（含 file:、javascript: 等）或协议相对 URL 严格校验协议与同源
    if (uri.startsWith('//')) {
        if (relativeMode || !rootOrigin) return null;
        try {
            const target = new URL(uri, rootOrigin);
            if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
            if (target.origin !== rootOrigin) return null;
            return target.href;
        } catch {
            return null;
        }
    }

    let resolved: URL;
    try {
        resolved = new URL(uri, resolvedBase);
    } catch {
        return null;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    if (relativeMode) {
        if (resolved.origin !== SENTINEL_ORIGIN) return null;
        const rel = `${resolved.pathname}${resolved.search}${resolved.hash}`;
        return baseUrl.startsWith('./') && rel.startsWith('/') ? `.${rel}` : rel;
    }
    if (rootOrigin && resolved.origin !== rootOrigin) return null;
    return resolved.href;
}

/**
 * 遍历 tileset JSON 树，收集内联叶子采样与外联子 JSON 叶子候选。
 */
function collectJsonLeafNodes(rootNode: any, initialM: any, baseUrl: string, Cesium: any) {
    const leaves: TilesetBaseSample[] = [];
    const externalLeaves: ExternalJsonLeafCandidate[] = [];
    const stack: Array<{ node: any; M: any }> = [{ node: rootNode, M: initialM }];
    let visited = 0;

    while (stack.length && visited < MAX_TREE_VISITS) {
        const item = stack.pop();
        if (!item) break;
        const { node, M } = item;
        visited++;
        if (!node || typeof node !== 'object') continue;

        let M2 = M;
        if (Array.isArray(node.transform) && node.transform.length === 16) {
            M2 = Cesium.Matrix4.multiply(
                M,
                Cesium.Matrix4.fromColumnMajorArray(node.transform),
                new Cesium.Matrix4(),
            );
        }

        const kids = Array.isArray(node.children) ? node.children : [];
        if (kids.length === 0) {
            const contentBv = !Array.isArray(node.content) ? node.content?.boundingVolume : null;
            const sample = bvToBaseSample(contentBv || node.boundingVolume, M2, Cesium);
            const extUri = getExternalJsonUri(node);
            if (extUri) {
                externalLeaves.push({ node, M: M2, baseUrl, uri: extUri, sample });
            } else if (sample) {
                leaves.push(sample);
            }
        } else {
            for (const k of kids) stack.push({ node: k, M: M2 });
        }
    }
    return { leaves, externalLeaves };
}

/**
 * 对根内联叶子过少且包含外联子 JSON 的瓦片树做受限 BFS 展开，
 * 避免停留在 1~2 个超大根包围盒导致基底偏低及视野采样为空。
 */
async function expandExternalJsonLeaves(rootNode: any, rootJsonUrl: string | null | undefined, Cesium: any): Promise<TilesetBaseSample[]> {
    const initial = collectJsonLeafNodes(rootNode, Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY), rootJsonUrl || '', Cesium);
    const leaves = [...initial.leaves];
    let frontier = initial.externalLeaves;

    if (!rootJsonUrl || leaves.length >= MIN_INLINE_LEAVES_BEFORE_EXPAND || frontier.length === 0) {
        for (const ext of frontier) {
            if (ext.sample) leaves.push(ext.sample);
        }
        return leaves;
    }

    const visitedUrls = new Set<string>([normalizeTilesetUrlKey(rootJsonUrl, rootJsonUrl)]);
    let remaining = MAX_EXTERNAL_JSON_FETCHES;
    for (let depth = 0; depth < MAX_EXTERNAL_JSON_DEPTH && frontier.length > 0; depth++) {
        const resolvable: Array<{ entry: ExternalJsonLeafCandidate; url: string }> = [];
        const skipped: ExternalJsonLeafCandidate[] = [];
        for (const entry of frontier) {
            const url = resolveSubTilesetUrl(entry.baseUrl, entry.uri, rootJsonUrl);
            if (!url) {
                skipped.push(entry);
                continue;
            }
            const urlKey = normalizeTilesetUrlKey(url, rootJsonUrl);
            if (visitedUrls.has(urlKey)) continue;
            visitedUrls.add(urlKey);
            resolvable.push({ entry, url });
        }
        if (resolvable.length === 0 || resolvable.length > remaining) break;

        for (const s of skipped) {
            if (s.sample) leaves.push(s.sample);
        }
        remaining -= resolvable.length;
        const fetched = await Promise.all(resolvable.map(({ url }) => fetchTilesetJson(url)));
        const nextFrontier: ExternalJsonLeafCandidate[] = [];
        for (let i = 0; i < resolvable.length; i++) {
            const subJson = fetched[i];
            const { entry, url } = resolvable[i];
            if (!subJson?.root) {
                if (entry.sample) leaves.push(entry.sample);
                continue;
            }
            const sub = collectJsonLeafNodes(subJson.root, entry.M, url, Cesium);
            if (sub.leaves.length === 0 && sub.externalLeaves.length === 0) {
                if (entry.sample) leaves.push(entry.sample);
                continue;
            }
            leaves.push(...sub.leaves);
            nextFrontier.push(...sub.externalLeaves);
        }
        frontier = nextFrontier;
    }

    for (const ext of frontier) {
        if (ext.sample) leaves.push(ext.sample);
    }
    return leaves;
}

/**
 * 运行时瓦片树兜底
 */
function collectRuntimeLeafSamples(tileset: any, Cesium: any): TilesetBaseSample[] {
    const out: TilesetBaseSample[] = [];
    try {
        if (!tileset?.root) return out;
        const stack: any[] = [tileset.root];
        let visited = 0;
        while (stack.length && visited < MAX_TREE_VISITS) {
            const tile = stack.pop();
            visited++;
            if (!tile) continue;
            const kids = tile.children;
            if (kids && kids.length) {
                for (const k of kids) stack.push(k);
                continue;
            }
            const header = tile._header;
            const bv =
                (!Array.isArray(header?.content) ? header?.content?.boundingVolume : null) ||
                header?.boundingVolume;
            const M = tile.computedTransform || Cesium.Matrix4.IDENTITY;
            const sample = bvToBaseSample(bv, M, Cesium);
            if (sample) out.push(sample);
        }
    } catch (e) {
        console.warn('[贴地] 运行时瓦片树遍历失败:', e instanceof Error ? e.message : e);
    }
    return out;
}

const TILESET_JSON_FETCH_TIMEOUT_MS = 10_000;

/** 受保护地 fetch 并解析根/子 tileset.json（超时 + 禁止跨源重定向） */
export async function fetchTilesetJson(url: any) {
    if (!url) return null;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), TILESET_JSON_FETCH_TIMEOUT_MS) : null;
    try {
        const resp = await fetch(url, {
            ...(controller ? { signal: controller.signal } : {}),
            redirect: 'error',
        });
        if (!resp.ok) return null;
        return await resp.json();
    } catch {
        return null;
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
}

export interface CollectBaseSamplesParams {
    tileset: any;
    Cesium: any;
    rootJson?: any;
    rootJsonUrl?: string | null;
}

/**
 * 汇总基底采样：JSON 树（已解析 > fetch）→ 运行时树；紧包围盒优先、合理性过滤、抽稀。
 */
export async function collectTilesetBaseSamples({
    tileset,
    Cesium,
    rootJson,
    rootJsonUrl,
}: CollectBaseSamplesParams) {
    let raw: TilesetBaseSample[] = [];
    let source = 'none';

    if (rootJson?.root) {
        raw = await expandExternalJsonLeaves(rootJson.root, rootJsonUrl, Cesium);
        source = 'leaf-json';
    }
    if (!raw.length && rootJsonUrl) {
        const fetched = await fetchTilesetJson(rootJsonUrl);
        if (fetched?.root) {
            raw = await expandExternalJsonLeaves(fetched.root, rootJsonUrl, Cesium);
            source = 'leaf-json-fetch';
        }
    }
    if (!raw.length) {
        raw = collectRuntimeLeafSamples(tileset, Cesium);
        source = raw.length ? 'leaf-runtime' : 'none';
    }

    const tightOnly = raw.filter((s) => s.tight);
    let picked = tightOnly.length ? tightOnly : raw;

    picked = picked.filter(
        (s) =>
            Number.isFinite(s.lonRad) &&
            Number.isFinite(s.latRad) &&
            Number.isFinite(s.baseH) &&
            s.baseH > MIN_SANE_BASE_HEIGHT &&
            s.baseH < MAX_SANE_BASE_HEIGHT,
    );

    const samples = probeFootprints(picked);
    console.warn(
        '[贴地] 基底采样: 叶子',
        raw.length,
        '个 → 参与配对',
        samples.length,
        '点（来源:',
        source,
        tightOnly.length ? ', 紧包围盒' : ', sphere兜底',
        '）',
    );
    return { samples, source };
}

/**
 * 根 region 单点退化路径
 */
export function resolveTilesetBaseHeight(tileset: any, Cesium: any, rootJson: any = null) {
    const region =
        rootJson?.root?.boundingVolume?.region ||
        tileset?.root?._header?.boundingVolume?.region ||
        null;
    if (Array.isArray(region) && region.length >= 6) {
        const minH = Number(region[4]);
        const maxH = Number(region[5]);
        const sane =
            Number.isFinite(minH) &&
            Number.isFinite(maxH) &&
            minH > MIN_SANE_BASE_HEIGHT &&
            maxH >= minH &&
            maxH - minH < MAX_SANE_VERTICAL_SPAN;
        if (sane) {
            return { baseHeight: minH, reliable: true, source: 'region' };
        }
        console.warn('[贴地] region 高度可疑，弃用: min=', minH, 'max=', maxH);
    }

    const carto = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
    return { baseHeight: carto?.height ?? 0, reliable: false, source: 'sphere-center' };
}

/** 构造沿模型中心点径向方向（地心→模型中心）的垂直平移矩阵 */
export function buildVerticalTranslation(Cesium: any, modelCenter: any, offsetMeters: number) {
    const mag = Cesium.Cartesian3.magnitude(modelCenter);
    if (!(mag > 0)) return Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY);
    const up = Cesium.Cartesian3.normalize(modelCenter, new Cesium.Cartesian3());
    const translation = Cesium.Cartesian3.multiplyByScalar(up, offsetMeters, new Cesium.Cartesian3());
    return Cesium.Matrix4.fromTranslation(translation);
}
