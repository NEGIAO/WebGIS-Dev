import { get as getProjection } from 'ol/proj.js';
import { register, setProjectionCodeLookup } from 'ol/proj/proj4.js';
import proj4 from 'proj4';
import backendAPI from '@/api/backend/client';
import { buildProj4DefForCode, isProj4String, projDefinitionAlias } from './crsPresets';
import {
    extractWktAuthorityCodeFromText,
    makeWktAlias,
    sanitizeWktText,
} from './crs-engine';

const AUTHORITY_CODE_PATTERN = /\b(EPSG|ESRI)[:/]{1,2}(\d{3,6}(?:\+\d{3,6})?)/i;
const URN_AUTHORITY_PATTERN = /urn:ogc:def:crs:(EPSG|ESRI):[^:]*:(\d{3,6}(?:\+\d{3,6})?)/i;
const CANONICAL_AUTHORITY_PATTERN = /^(?:EPSG|ESRI):\d{3,6}(?:\+\d{3,6})?$/i;
const WKT_PATTERN = /\b(PROJCS|PROJCRS|GEOGCS|GEODCRS)\s*\[/i;

const WKT_NAME_TO_EPSG = [
    { pattern: /WGS[_\s]?84|GCS_WGS_1984/i, epsg: 'EPSG:4326' },
    { pattern: /WEB[_\s]?MERCATOR|PSEUDO[-_\s]?MERCATOR/i, epsg: 'EPSG:3857' },
    { pattern: /CGCS[_\s]?2000|GCS_CHINA_GEODETIC_COORDINATE_SYSTEM_2000/i, epsg: 'EPSG:4490' },
    { pattern: /XI'?AN[_\s]?1980|GCS_XIAN_1980/i, epsg: 'EPSG:4610' },
    { pattern: /BEIJING[_\s]?1954|GCS_BEIJING_1954/i, epsg: 'EPSG:4214' },
];

export interface ResolvedBackendCrs {
    authority: string;
    code: string;
    name: string;
    proj4: string;
    wkt2: string;
    isProjected: boolean;
    isGeographic: boolean;
    units: string;
    datumWarning: string;
}

const backendCrsCache = new Map<string, ResolvedBackendCrs | null>();
let olLookupConfigured = false;

function extractWktProjectionName(text = '') {
    const input = String(text || '');
    if (!input) return '';
    return input.match(/PROJ(?:CS|CRS)\s*\[\s*["']([^"']+)["']/i)?.[1] || '';
}

function makeProjectionTag(prefix: string, value: string) {
    const normalized = String(value || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!normalized) return null;
    return `${prefix}:${normalized}`;
}

export function normalizeProjectionCode(input: any): any {
    if (!input) return null;

    if (typeof input === 'object') {
        if (typeof input.getCode === 'function') {
            return normalizeProjectionCode(input.getCode());
        }

        const candidates = [
            input.code,
            input.name,
            input.srsName,
            input.properties?.name,
            input.properties?.code,
            input.crs,
            input.projection,
        ];

        for (const candidate of candidates) {
            const normalizedCandidate = normalizeProjectionCode(candidate);
            if (normalizedCandidate) return normalizedCandidate;
        }

        return null;
    }

    const text = String(input).trim();
    if (!text) return null;

    // 保留自定义别名（WKT:PRJ_XXXXXXXX / PROJ:xxxxxxxx）
    if (/^WKT:/i.test(text)) return `WKT:${text.slice(4).toUpperCase()}`;
    if (/^PROJ:/i.test(text)) return `PROJ:${text.slice(5).toLowerCase()}`;

    // 规范化常见别名：OL 内置但 proj4 未定义的编码（900913/102100/102113、CRS84 各写法）
    // 统一归到 EPSG:3857 / EPSG:4326，避免「OL 能查投影但 reprojectGeoJSON 找不到 proj4 定义」
    const upper = text.toUpperCase();
    if (
        upper === 'CRS84' ||
        upper === 'CRS:84' ||
        upper === 'OGC:CRS84' ||
        upper === 'OGC:CRS:84' ||
        upper === 'URN:OGC:DEF:CRS:OGC:1.3:CRS84' ||
        upper === 'URN:OGC:DEF:CRS:OGC::CRS84' ||
        upper === 'HTTP://WWW.OPENGIS.NET/DEF/CRS/OGC/1.3/CRS84'
    ) {
        return 'EPSG:4326';
    }
    if (/^EPSG:(?:900913|102100|102113)$/.test(upper)) return 'EPSG:3857';
    if (upper === '900913' || upper === '102100' || upper === '102113') return 'EPSG:3857';

    if (WKT_PATTERN.test(text)) {
        const isProjectedWkt = /\bPROJ(?:CS|CRS)\s*\[/i.test(text);
        const fromAuthority = extractWktAuthorityCodeFromText(text);
        if (fromAuthority) return fromAuthority;

        // 投影 WKT 不能按基准面名字映射到地理坐标系
        if (!isProjectedWkt) {
            for (const entry of WKT_NAME_TO_EPSG) {
                if (entry.pattern.test(text)) return entry.epsg;
            }
        }

        const projectionName = extractWktProjectionName(text);
        if (projectionName) {
            return makeProjectionTag('PCS', projectionName);
        }
    }

    const urnMatch = text.match(URN_AUTHORITY_PATTERN);
    if (urnMatch) return `${urnMatch[1].toUpperCase()}:${urnMatch[2]}`;

    const authorityMatch = text.match(AUTHORITY_CODE_PATTERN);
    if (authorityMatch) return `${authorityMatch[1].toUpperCase()}:${authorityMatch[2]}`;

    if (/^\d{3,6}(?:\+\d{3,6})?$/.test(text)) return `EPSG:${text}`;
    if (CANONICAL_AUTHORITY_PATTERN.test(text)) {
        return text.toUpperCase();
    }

    return text;
}

/**
 * 从 CSV / WKT / EWKT 文本头部提取显式 CRS 声明：
 *   - EWKT: `SRID=4547;POINT(...)`
 *   - 注释头: `# @crs=EPSG:4547` / `# @srid=4547`
 */
export function detectSridHeader(text = ''): string {
    const source = String(text || '').replace(/^\uFEFF/, '');
    if (!source) return '';

    const head = source.slice(0, 4096);
    const ewktMatch = head.match(/^\s*SRID\s*=\s*(\d{3,6})\s*;/im);
    if (ewktMatch?.[1]) return `EPSG:${ewktMatch[1]}`;

    const commentMatch = head.match(/^#\s*@(?:crs|srid|epsg)\s*=\s*([^\r\n]+)/im);
    if (commentMatch?.[1]) {
        const candidate = commentMatch[1].trim();
        return normalizeProjectionCode(candidate) || candidate;
    }

    return '';
}

function sampleCoordinatesFromGeometry(geometry: any, out: number[][], limit = 80) {
    if (!geometry || !Array.isArray(out) || out.length >= limit) return;

    if (geometry.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
        for (const sub of geometry.geometries) {
            sampleCoordinatesFromGeometry(sub, out, limit);
            if (out.length >= limit) return;
        }
        return;
    }

    const coords = geometry.coordinates;
    if (!Array.isArray(coords)) return;

    const stack = [coords];
    while (stack.length && out.length < limit) {
        const node = stack.pop();
        if (!Array.isArray(node) || !node.length) continue;

        if (typeof node[0] === 'number' && typeof node[1] === 'number') {
            out.push([node[0], node[1]]);
            continue;
        }

        for (let i = node.length - 1; i >= 0; i--) {
            stack.push(node[i]);
        }
    }
}

/**
 * 坐标量级推断（按中国场景校准）。
 *   - |x| <= 180 && |y| <= 90                     → EPSG:4326 (high)
 *   - |x| < 1e6                                   → 无带号 GK/UTM 平面坐标 (ambiguous)
 *   - 13.5e6 <= |x| <= 15.0e6 && |y| <= 8.5e6     → 与 6 度带 13/14 带号前缀重叠 (ambiguous)
 *   - 1e6 <= |x| <= 15.5e6 && |y| <= 8.5e6        → EPSG:3857 (medium)
 *   - |x| >= 15.5e6 && |x| <= 46e6                → 疑似带号前缀平面坐标，提示带号 (ambiguous)
 */
function inferProjectionFromCoordinatesDetailed(coords: any) {
    if (!coords?.length) return { code: null, confidence: 'none', hint: '' };

    let total = 0;
    let inDegrees = 0;
    let planarNoZone = 0;
    let overlapMercatorOrZone = 0;
    let mercatorLike = 0;
    let zonePrefixedLike = 0;
    let firstZoneCandidate = 0;

    for (const point of coords) {
        const x = Number(point?.[0]);
        const y = Number(point?.[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        total += 1;

        if (x >= -180 && x <= 180 && y >= -90 && y <= 90) {
            inDegrees += 1;
            continue;
        }

        const absX = Math.abs(x);
        const absY = Math.abs(y);
        if (absX < 1e6) {
            planarNoZone += 1;
        } else if (absX >= 13.5e6 && absX <= 15.0e6 && absY <= 8.5e6) {
            overlapMercatorOrZone += 1;
            if (!firstZoneCandidate) firstZoneCandidate = Math.floor(absX / 1e6);
        } else if (absX <= 15.5e6 && absY <= 8.5e6) {
            mercatorLike += 1;
        } else if (absX > 15.5e6 && absX <= 46e6) {
            zonePrefixedLike += 1;
            if (!firstZoneCandidate) firstZoneCandidate = Math.floor(absX / 1e6);
        }
    }

    if (!total) return { code: null, confidence: 'none', hint: '' };

    if (inDegrees / total >= 0.9) {
        return { code: 'EPSG:4326', confidence: 'high', hint: '' };
    }
    if (planarNoZone / total >= 0.9) {
        return {
            code: null,
            confidence: 'ambiguous',
            hint: '检测到平面坐标（东坐标约 30 万~70 万米），缺少带号 / 中央经线，无法自动判定',
        };
    }
    if (overlapMercatorOrZone / total >= 0.9) {
        return {
            code: null,
            confidence: 'ambiguous',
            hint: `东坐标落在 1350 万~1500 万米重叠区间（可能是 Web 墨卡托，也可能是第 ${firstZoneCandidate} 带带号前缀投影），请手动确认`,
        };
    }
    if (mercatorLike / total >= 0.9) {
        return {
            code: 'EPSG:3857',
            confidence: 'medium',
            hint: '按坐标量级推断为 Web 墨卡托（EPSG:3857）',
        };
    }
    if (zonePrefixedLike / total >= 0.9 && firstZoneCandidate >= 13 && firstZoneCandidate <= 45) {
        const degreeHint = firstZoneCandidate >= 25 ? '3 度带' : '6 度带';
        return {
            code: null,
            confidence: 'ambiguous',
            hint: `检测到疑似带号前缀平面坐标（第 ${firstZoneCandidate} 带，${degreeHint}），无法区分基准面（CGCS2000 / 西安 80 / 北京 54），请手动指定`,
        };
    }
    return {
        code: null,
        confidence: 'ambiguous',
        hint: '坐标量级不一致或超出常见投影范围，需要手动指定坐标系',
    };
}

function inferProjectionFromCoordinates(coords: any) {
    return inferProjectionFromCoordinatesDetailed(coords).code;
}

export function detectGeoJSONProjectionDetailed(geojson: any) {
    if (!geojson) return { code: null, confidence: 'none', hint: '' };

    const crsName = geojson?.crs?.properties?.name || geojson?.crs?.name;
    const normalized = normalizeProjectionCode(crsName);
    if (normalized) return { code: normalized, confidence: 'declared', hint: '' };

    const samples: any[] = [];
    if (Array.isArray(geojson?.features)) {
        for (const feature of geojson.features) {
            sampleCoordinatesFromGeometry(feature?.geometry, samples, 120);
            if (samples.length >= 120) break;
        }
    } else if (Array.isArray(geojson)) {
        for (const feature of geojson) {
            sampleCoordinatesFromGeometry(feature?.geometry || feature, samples, 120);
            if (samples.length >= 120) break;
        }
    } else if (geojson?.type === 'Feature') {
        sampleCoordinatesFromGeometry(geojson.geometry, samples, 120);
    } else if (geojson?.coordinates || geojson?.geometries) {
        sampleCoordinatesFromGeometry(geojson, samples, 120);
    }

    return inferProjectionFromCoordinatesDetailed(samples);
}

export function detectGeoJSONProjection(geojson: any) {
    return detectGeoJSONProjectionDetailed(geojson).code;
}

export function detectProjectionFromKmlText(kmlText: any) {
    if (!kmlText) return null;

    const srsMatch = String(kmlText).match(/srsName=["']([^"']+)["']/i);
    const srsNormalized = normalizeProjectionCode(srsMatch?.[1]);
    if (srsNormalized) return srsNormalized;

    const coordText = String(kmlText).match(/<coordinates>([^<]+)<\/coordinates>/i)?.[1];
    if (!coordText) return null;

    const pairs = coordText
        .trim()
        .split(/\s+/)
        .slice(0, 30)
        .map((chunk) => chunk.split(',').map((v) => Number(v.trim())))
        .filter((arr) => Number.isFinite(arr[0]) && Number.isFinite(arr[1]))
        .map((arr) => [arr[0], arr[1]]);

    return inferProjectionFromCoordinates(pairs);
}

/**
 * 调用后端本地 pyproj 服务解析任意 EPSG / WKT1 / WKT2 / ESRI PRJ / +proj= 定义（带内存缓存）。
 */
export async function resolveCrsViaBackend(query: string): Promise<ResolvedBackendCrs | null> {
    const trimmed = String(query || '').trim();
    if (!trimmed) return null;
    if (backendCrsCache.has(trimmed)) {
        return backendCrsCache.get(trimmed) || null;
    }

    // 只有「后端明确答复查不到」（400/404）才缓存负结果；网络抖动 / 5xx / 超时不缓存，
    // 否则一次冷启动失败会让该 CRS 在整个页面会话内持续报「无法解析源坐标系」
    let definitiveMiss: boolean;
    try {
        const res = (await backendAPI.post('/api/geo/crs/resolve', { query: trimmed })) as any;
        const proj4Text = String(res?.proj4 || '').trim();
        if (res && proj4Text) {
            const resolved: ResolvedBackendCrs = {
                authority: String(res.authority || ''),
                code: String(res.code || ''),
                name: String(res.name || ''),
                proj4: proj4Text,
                wkt2: String(res.wkt2 || ''),
                isProjected: Boolean(res.isProjected),
                isGeographic: Boolean(res.isGeographic),
                units: String(res.units || ''),
                datumWarning: String(res.datumWarning || ''),
            };
            backendCrsCache.set(trimmed, resolved);
            return resolved;
        }
        definitiveMiss = true;
    } catch (error: any) {
        // 忽略：下层尝试旧 GET /api/proxy/geo/epsg/{code}/proj4 兼容端点
        const status = Number(error?.status || error?.response?.status || 0);
        definitiveMiss = status === 400 || status === 404;
    }

    // 兼容仅挂载旧接口的部署
    const epsgCode = trimmed.match(/^(?:EPSG:)?(\d{3,6})$/i)?.[1];
    if (epsgCode) {
        try {
            const defText = String(
                await backendAPI.get(`/api/proxy/geo/epsg/${epsgCode}/proj4`, {
                    responseType: 'text',
                    transformResponse: [(value: any) => value],
                }),
            ).trim();
            if (defText && !/Not found/i.test(defText)) {
                const fallback: ResolvedBackendCrs = {
                    authority: 'EPSG',
                    code: `EPSG:${epsgCode}`,
                    name: `EPSG:${epsgCode}`,
                    proj4: defText,
                    wkt2: '',
                    isProjected: !defText.includes('+proj=longlat'),
                    isGeographic: defText.includes('+proj=longlat'),
                    units: defText.includes('+units=m') ? 'metre' : '',
                    datumWarning: '',
                };
                backendCrsCache.set(trimmed, fallback);
                return fallback;
            }
        } catch {
            // ignore
        }
    }

    if (definitiveMiss) backendCrsCache.set(trimmed, null);
    return null;
}

function registerInOl(code: string, def?: string): string | null {
    if (def) {
        try {
            if (!proj4.defs(code)) proj4.defs(code, def);
        } catch {
            return null;
        }
    }
    if (!proj4.defs(code)) return null;
    register(proj4);
    return getProjection(code) ? code : null;
}

/**
 * 配置 OpenLayers `ol/proj/proj4.js` 的异步投影查找函数（用于 GeoTIFFSource loadMissingProjection）。
 * 将原本访问外网 spatialreference.org 的默认实现替换为「本地公式表 → 后端本地 pyproj」。
 */
export function configureOlProj4Lookup(): void {
    if (olLookupConfigured) return;
    olLookupConfigured = true;

    setProjectionCodeLookup(async (code: string) => {
        const normalized = normalizeProjectionCode(code);
        if (!normalized) throw new Error(`Invalid projection code: ${code}`);

        const localDef = buildProj4DefForCode(normalized);
        if (localDef) return localDef;

        const backend = await resolveCrsViaBackend(normalized);
        if (backend?.proj4) return backend.proj4;
        if (backend?.wkt2) return backend.wkt2;

        throw new Error(`Unable to resolve projection definition for ${normalized}`);
    });
}

/**
 * 判断坐标系是否为地理坐标系（经纬度）。
 * 用途：GeoTIFF 后端重投影不可用时，地理坐标系的包围盒换算不涉及旋转/畸变（仅基准微移），
 * 可以安全降级；投影坐标系（UTM / 高斯-克吕格等）按矩形拉伸会明显变形，不得静默近似。
 * @returns true=地理；false=投影；null=无法判定
 */
export async function isGeographicCrs(projectionCode: any): Promise<boolean | null> {
    const rawText = String(projectionCode || '').trim();
    if (!rawText) return null;
    if (isProj4String(rawText)) {
        return /\+proj=(?:longlat|latlong)\b/i.test(rawText);
    }
    const normalized = normalizeProjectionCode(rawText) || rawText;
    const localDef = buildProj4DefForCode(normalized);
    if (localDef) return /\+proj=(?:longlat|latlong)\b/i.test(localDef);
    const backend = await resolveCrsViaBackend(normalized);
    if (backend) {
        if (backend.isGeographic) return true;
        if (backend.isProjected) return false;
    }
    return null;
}

/**
 * 确保给定坐标系同时在 `proj4` 与 OpenLayers 中可用，返回规范化注册键。
 * 支持：
 *   1. `+proj=...` 定义串
 *   2. 已在 proj4 中注册的 `WKT:*` / `PROJ:*` 别名
 *   3. 完整 WKT1 / WKT2 / ESRI PRJ 文本（本地注册失败时回退后端 pyproj）
 *   4. 任意 EPSG 编码（本地公式表 → 后端本地 pyproj → 旧 proxy 端点）
 */
export async function ensureProjectionAvailable(projectionCode: any): Promise<string | null> {
    const rawText = String(projectionCode || '').trim();
    if (!rawText) return null;

    // ① `+proj=` 定义串
    if (isProj4String(rawText)) {
        const alias = projDefinitionAlias(rawText);
        return registerInOl(alias, rawText);
    }

    // ② 已在 proj4 中注册的 `WKT:` / `PROJ:` 别名 → 立即同步到 OL
    if (/^(?:WKT|PROJ):/i.test(rawText)) {
        const normalizedAlias = /^WKT:/i.test(rawText)
            ? `WKT:${rawText.slice(4).toUpperCase()}`
            : `PROJ:${rawText.slice(5).toLowerCase()}`;
        return registerInOl(normalizedAlias);
    }

    // ③ 完整 WKT 文本（优先提取权威 EPSG；无码则尝试本地别名，再回退后端 pyproj）
    if (WKT_PATTERN.test(rawText)) {
        const cleaned = sanitizeWktText(rawText);
        const extracted = extractWktAuthorityCodeFromText(cleaned);
        if (extracted) {
            const byCode = await ensureProjectionAvailable(extracted);
            if (byCode) return byCode;
        }
        const alias = makeWktAlias(cleaned);
        const localRegistered = registerInOl(alias, cleaned);
        if (localRegistered) return localRegistered;

        const backend = await resolveCrsViaBackend(cleaned);
        if (backend?.proj4) {
            const key = backend.code && CANONICAL_AUTHORITY_PATTERN.test(backend.code) ? backend.code : alias;
            return registerInOl(key, backend.proj4);
        }
        return null;
    }

    const normalized = normalizeProjectionCode(rawText);
    if (!normalized) return null;

    if (normalized.startsWith('PCS:') || normalized.startsWith('GCS:')) {
        return null;
    }

    // 已经注册在 OL 中
    if (getProjection(normalized)) {
        return normalized;
    }

    // 已在 proj4 中但尚未同步到 OL
    if (proj4.defs(normalized)) {
        register(proj4);
        if (getProjection(normalized)) return normalized;
    }

    // 本地 SSOT 定义表（CGCS2000 / 西安80 / 北京54 / UTM / 2326 / 3826 等）
    const localDef = buildProj4DefForCode(normalized);
    if (localDef) {
        return registerInOl(normalized, localDef);
    }

    // 后端本地 pyproj 数据库（离线可用，支持冷门 EPSG、ESRI:* 与 EPSG:a+b 复合码）
    const backend = await resolveCrsViaBackend(normalized);
    if (backend?.proj4) {
        const key = CANONICAL_AUTHORITY_PATTERN.test(normalized) ? normalized : backend.code || normalized;
        return registerInOl(key, backend.proj4);
    }

    return null;
}
