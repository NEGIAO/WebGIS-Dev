import proj4 from 'proj4';
import {
    buildCrsDatumWarning,
    buildProj4DefForCode,
    isProj4String,
    projDefinitionAlias,
} from './crsPresets';

/** 源坐标系的判定依据，决定界面是否要提示用户复核 */
export type ProjectionConfidence = 'override' | 'declared' | 'inferred' | 'ambiguous' | 'default';

type ProjectionResult = {
    sourceCrs: string;
    targetCrs: 'EPSG:4326' | 'EPSG:3857';
    needsTransform: boolean;
    prjProvided: boolean;
    prjResolved: boolean;
    prjName: string;
    prjError?: string;
    /** override=人工指定 / declared=文件声明 / inferred=量级推断 / ambiguous=存疑 / default=兜底 4326 */
    confidence: ProjectionConfidence;
    /** 为 true 时调用方应提示「请手动指定坐标系」，不要静默按 4326 处理 */
    ambiguous: boolean;
    /** 面向用户的判定说明（歧义原因或推断依据），无内容时为空串 */
    hint: string;
    /** 缺乏七参数等基准转换风险提示 */
    datumWarning: string;
};

export const UNSUPPORTED_PROJECTED_CRS_CODE = 'UNSUPPORTED_PROJECTED_CRS';
export const UNSUPPORTED_PROJECTED_CRS_MESSAGE =
    '投影坐标系处理遇到问题。系统已尝试自动转换到 WGS84，若转换失败可能存在坐标系配置问题。';

type PrjRegistrationResult = {
    code: string;
    prjName: string;
    resolved: boolean;
    error?: string;
};

function normalizeCrs(code = ''): string {
    const raw = String(code || '').trim();
    if (!raw) return '';

    // Preserve custom aliases registered via proj4.defs(alias, wkt / projString).
    // WKT aliases use uppercase hex (`WKT:PRJ_XXXXXXXX`), PROJ aliases use lowercase hash (`PROJ:xxxxxxxx`).
    if (/^WKT:/i.test(raw)) return `WKT:${raw.slice(4).toUpperCase()}`;
    if (/^PROJ:/i.test(raw)) return `PROJ:${raw.slice(5).toLowerCase()}`;
    // PROJ 定义串必须保持原样（+proj= / +zone= 大小写敏感，整体大写后 isProj4String 与 proj4 均无法识别）
    if (isProj4String(raw)) return raw;

    const text = raw.toUpperCase().replace(/_/g, ':');
    if (text.startsWith('EPSG:') || text.startsWith('ESRI:')) {
        // 常见别名归一：OL 内置的 900913 / 102100 / 102113 即 EPSG:3857
        if (text === 'EPSG:900913' || text === 'EPSG:102100' || text === 'EPSG:102113') return 'EPSG:3857';
        return text;
    }
    if (text === '900913' || text === '102100' || text === '102113') return 'EPSG:3857';
    // CRS84 各写法（GeoJSON crs 成员 / OGC 规范名）即 WGS84 经纬度
    if (
        text === 'CRS84' ||
        text === 'CRS:84' ||
        text === 'OGC:CRS84' ||
        text === 'OGC:CRS:84' ||
        text === 'URN:OGC:DEF:CRS:OGC:1.3:CRS84' ||
        text === 'URN:OGC:DEF:CRS:OGC::CRS84'
    ) {
        return 'EPSG:4326';
    }
    if (/^\d{3,6}(?:\+\d{3,6})?$/.test(text)) return `EPSG:${text}`;
    return text;
}

export function sanitizeWktText(wkt = ''): string {
    return String(wkt || '')
        .replace(/^\uFEFF/, '')
        .replace(/\0/g, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[\t ]+/g, ' ')
        .replace(/\s*\n\s*/g, ' ')
        .trim();
}

/** 顶层 CRS 节点关键字（WKT1 / WKT2 / ESRI） */
const TOP_LEVEL_CRS_RE = /\b(PROJCS|PROJCRS|GEOGCS|GEOGCRS|GEODCRS|COMPOUNDCRS|COMPD_CS|VERTCS|VERTCRS|LOCAL_CS|LOCALCRS|ENGCRS|BOUNDCRS)\s*\[/i;
/** 顶层 CRS 节点的直接子项：WKT1 AUTHORITY["EPSG","code"] 或 WKT2 ID["EPSG",code,...] */
const DIRECT_AUTHORITY_RE = /^(?:AUTHORITY|ID)\s*\[\s*["'](EPSG|ESRI)["']\s*,\s*["']?(\d{3,6})["']?/i;

/**
 * 从 WKT 文本中提取【最外层 CRS 节点自身】的 AUTHORITY / ID 编码（全项目唯一实现）。
 *
 * 旧实现取全文最后一个 AUTHORITY：当 PROJCS 自身没有 AUTHORITY、而末尾带 VERTCS / 内层 GEOGCS 的
 * AUTHORITY（ArcGIS Pro 的 Z 感知数据常见 `VERTCS[…AUTHORITY["EPSG",5773]]`）时，会误返回
 * 内层地理码或垂直码，把米制坐标当经纬度。WKT2 的 `ID["EPSG",code]` 旧实现也匹配不到。
 *
 * 现按括号深度只认第一个顶层 CRS 节点的**直接子项**：投影 CRS 没有自身编码时返回空串，
 * 交由上层按 WKT 别名 / 后端 pyproj 精确解析，不再回落到内层编码。
 */
export function extractWktAuthorityCodeFromText(wktText = ''): string {
    const text = sanitizeWktText(wktText);
    if (!text) return '';
    const head = TOP_LEVEL_CRS_RE.exec(text);
    if (!head) return '';

    let depth = 1;
    let index = head.index + head[0].length;
    let quote: string | null = null;
    let found: { authority: string; code: number } | null = null;
    while (index < text.length && depth > 0) {
        const ch = text[index];
        if (quote) {
            if (ch === quote) quote = null;
            index += 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            index += 1;
            continue;
        }
        if (ch === '[') {
            depth += 1;
            index += 1;
            continue;
        }
        if (ch === ']') {
            depth -= 1;
            index += 1;
            continue;
        }
        if (depth === 1 && (ch === 'A' || ch === 'a' || ch === 'I' || ch === 'i')) {
            const prev = index > 0 ? text[index - 1] : '';
            if (!prev || !/[A-Za-z0-9_]/.test(prev)) {
                const match = DIRECT_AUTHORITY_RE.exec(text.slice(index));
                if (match) {
                    const authority = String(match[1] || '').toUpperCase();
                    const code = Number(match[2]);
                    if (Number.isFinite(code) && (authority === 'EPSG' || authority === 'ESRI')) {
                        found = { authority, code };
                    }
                }
            }
        }
        index += 1;
    }

    if (!found) return '';
    // EPSG 的 6000–9999 段通常为椭球/基准/单位等内部参数码，不作为外层投影码返回；
    // ESRI 权威码（如 54009 / 102003 / 102100）不在该约束内。
    if (found.authority === 'EPSG' && found.code >= 6000 && found.code <= 9999) return '';
    return `${found.authority}:${found.code}`;
}

function detectFromPrj(prjText = ''): string {
    const text = sanitizeWktText(prjText);
    if (!text) return '';

    const isProjectedWkt = /\bPROJ(?:CS|CRS)\s*\[/i.test(text);
    const authorityCode = extractWktAuthorityCodeFromText(text);
    if (authorityCode) return authorityCode;

    if (isProjectedWkt) {
        // 对无 AUTHORITY 的 UTM 投影，可根据 Zone + 半球准确推断 EPSG 码
        // 兼容 GDAL「UTM zone 48N」与 ESRI「UTM_Zone_48N」两种写法（旧正则 \b 无法匹配 48N 的 N）
        if (/UTM|UNIVERSAL\s+TRANSVERSE\s+MERCATOR/i.test(text)) {
            const zoneMatch = text.match(/[Zz]one[_\s]*(\d{1,2})(?![0-9])/i);
            if (zoneMatch?.[1]) {
                const zone = parseInt(zoneMatch[1], 10);
                const isSouth = /[_\s]S\b|South|Hemisphere\s*=\s*South|\d{1,2}\s*S\b/i.test(text);
                // ESRI 的 .prj 常写 WGS_1984（不是 WGS84）
                const isWgs84 = /WGS[_\s]?(?:19)?84/i.test(text);
                if (isWgs84 && zone >= 1 && zone <= 60) {
                    return `EPSG:${(isSouth ? 32700 : 32600) + zone}`;
                }
            }
        }
        // 其他未带 AUTHORITY 的投影 WKT 不再靠名称胡乱猜测（避免历史上 2387-2390 误映射），
        // 返回空串交由 WKT 注册或后端 pyproj 精确解析。
        return '';
    }

    // Geographic coordinate systems
    if (/WGS[_\s]?84|GCS_WGS_1984/i.test(text)) return 'EPSG:4326';
    if (/WEB[_\s]?MERCATOR|PSEUDO[-_\s]?MERCATOR|3857/i.test(text)) return 'EPSG:3857';
    if (/CGCS[_\s]?2000|4490|GCS_CHINA_GEODETIC_COORDINATE_SYSTEM_2000/i.test(text))
        return 'EPSG:4490';
    if (/XI'?AN[_\s]?1980|4610|GCS_XIAN_1980|西安80/i.test(text)) return 'EPSG:4610';
    if (/BEIJING[_\s]?1954|4214|GCS_BEIJING_1954|北京54/i.test(text)) return 'EPSG:4214';

    return '';
}

/** 从 KML 中提取显式 EPSG/ESRI（含复合码）；无信号时返回空串 */
function detectFromKml(kmlText = ''): string {
    const text = String(kmlText || '');
    if (!text) return '';
    const match = text.match(/\b(EPSG|ESRI)[:\s]*(\d{3,6}(?:\+\d{3,6})?)/i);
    return match?.[2] ? `${match[1].toUpperCase()}:${match[2]}` : '';
}

function extractPrjName(prjText = ''): string {
    const text = sanitizeWktText(prjText);
    if (!text) return '';
    const projected = text.match(/PROJ(?:CS|CRS)\s*\[\s*["']([^"']+)["']/i)?.[1];
    if (projected) return projected;
    return text.match(/GEO(?:GCS|DCRS)\s*\[\s*["']([^"']+)["']/i)?.[1] || '';
}

function hashText(text = ''): string {
    const value = String(text || '');
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

export function makeWktAlias(prjText = ''): string {
    return `WKT:PRJ_${hashText(sanitizeWktText(prjText))}`;
}

export function registerWktProjection(prjText = ''): PrjRegistrationResult {
    const text = sanitizeWktText(prjText);
    const prjName = extractPrjName(text);

    if (!text) {
        return {
            code: '',
            prjName,
            resolved: true,
        };
    }

    const directCode = normalizeCrs(detectFromPrj(text));
    if (directCode) {
        // 确保本地已有该 EPSG 定义（无本地定义时仍返回 code，交由异步 ensureProjectionAvailable 查后端）
        ensureCrsDef(directCode);
        return {
            code: directCode,
            prjName,
            resolved: true,
        };
    }

    const alias = makeWktAlias(text);
    try {
        if (!proj4.defs(alias)) {
            proj4.defs(alias, text);
        }
        if (proj4.defs(alias)) {
            return {
                code: alias,
                prjName,
                resolved: true,
            };
        }
    } catch (error: any) {
        return {
            code: '',
            prjName,
            resolved: false,
            error: error?.message || String(error),
        };
    }

    return {
        code: '',
        prjName,
        resolved: false,
        error: '无法解析 PRJ WKT 定义',
    };
}

export function createUnsupportedProjectedCrsError(detail = '', notified = false): Error {
    const error = new Error(
        detail
            ? `${UNSUPPORTED_PROJECTED_CRS_MESSAGE}（${detail}）`
            : UNSUPPORTED_PROJECTED_CRS_MESSAGE,
    ) as Error & {
        code?: string;
        userMessage?: string;
        notified?: boolean;
    };
    error.code = UNSUPPORTED_PROJECTED_CRS_CODE;
    error.userMessage = UNSUPPORTED_PROJECTED_CRS_MESSAGE;
    error.notified = !!notified;
    return error;
}

export function isUnsupportedProjectedCrsError(error: any): boolean {
    return String(error?.code || '').toUpperCase() === UNSUPPORTED_PROJECTED_CRS_CODE;
}

/** 从 SSOT `buildProj4DefForCode` 预注册最基础地理/WebMercator 定义 */
function ensureProjectionDefs(): void {
    for (const code of ['EPSG:4326', 'EPSG:4490', 'EPSG:4610', 'EPSG:4214', 'EPSG:3857']) {
        if (!proj4.defs(code)) {
            const def = buildProj4DefForCode(code);
            if (def) proj4.defs(code, def);
        }
    }
}

/**
 * 按需注册任意 EPSG / PROJ / 已注册别名到 proj4（同步版；复杂/未知 EPSG 需使用 crsUtils.ensureProjectionAvailable）。
 */
export function ensureCrsDef(code: string): boolean {
    const raw = String(code || '').trim();
    if (!raw) return false;
    ensureProjectionDefs();

    if (isProj4String(raw)) {
        const alias = projDefinitionAlias(raw);
        if (!proj4.defs(alias)) {
            try {
                proj4.defs(alias, raw);
            } catch {
                return false;
            }
        }
        return !!proj4.defs(alias);
    }

    const normalized = normalizeCrs(raw);
    if (!normalized) return false;
    if (proj4.defs(normalized)) return true;

    const def = buildProj4DefForCode(normalized);
    if (!def) return false;
    try {
        proj4.defs(normalized, def);
    } catch {
        return false;
    }
    return !!proj4.defs(normalized);
}

/**
 * 解析数据集应使用的源坐标系。
 * 优先级：人工指定 > .prj WKT > KML 显式声明 > 调用方探测 > 默认 4326。
 */
export function resolveDatasetProjection(input: {
    prjText?: string;
    kmlText?: string;
    sourceCrs?: string;
    sourceConfidence?: 'declared' | 'inferred' | 'ambiguous' | 'none';
    sourceHint?: string;
    overrideCrs?: string;
    targetCrs?: 'EPSG:4326' | 'EPSG:3857';
}): ProjectionResult {
    ensureProjectionDefs();

    const targetCrs = input?.targetCrs || 'EPSG:4326';
    const prjText = sanitizeWktText(input?.prjText || '');
    const prjResolved = registerWktProjection(prjText);
    const base: Pick<ProjectionResult, 'targetCrs' | 'prjProvided' | 'prjName' | 'prjError'> = {
        targetCrs,
        prjProvided: !!prjText.trim(),
        prjName: prjResolved.prjName,
        prjError: prjResolved.error,
    };

    // ① 人工指定：跳过一切推断。支持 EPSG 编码、WKT 别名、完整 WKT 与 `+proj=` 定义串
    const rawOverride = String(input?.overrideCrs || '').trim();
    let override = '';
    if (rawOverride) {
        if (isProj4String(rawOverride)) {
            const alias = projDefinitionAlias(rawOverride);
            if (!proj4.defs(alias)) {
                try {
                    proj4.defs(alias, rawOverride);
                } catch {
                    // 非法 PROJ 串：交由上层异步解析或回落
                }
            }
            override = proj4.defs(alias) ? alias : '';
        } else if (/\b(?:PROJ(?:CS|CRS)|GEO(?:GCS|DCRS))\s*\[/i.test(rawOverride)) {
            const wktRes = registerWktProjection(rawOverride);
            override = wktRes.code;
        } else {
            override = normalizeCrs(rawOverride);
        }
    }
    if (override) {
        return {
            ...base,
            sourceCrs: override,
            needsTransform: override !== targetCrs,
            prjResolved: true,
            confidence: 'override',
            ambiguous: false,
            hint: '',
            datumWarning: buildCrsDatumWarning(override),
        };
    }

    // ② .prj WKT
    const sourceByPrj = normalizeCrs(prjResolved.code);
    if (sourceByPrj) {
        return {
            ...base,
            sourceCrs: sourceByPrj,
            needsTransform: sourceByPrj !== targetCrs,
            prjResolved: true,
            confidence: 'declared',
            ambiguous: false,
            hint: '',
            datumWarning: buildCrsDatumWarning(sourceByPrj),
        };
    }

    // ③ KML 显式声明
    const sourceByKml = normalizeCrs(detectFromKml(input?.kmlText || ''));
    if (sourceByKml) {
        return {
            ...base,
            sourceCrs: sourceByKml,
            needsTransform: sourceByKml !== targetCrs,
            prjResolved: true,
            confidence: 'declared',
            ambiguous: false,
            hint: '',
            datumWarning: buildCrsDatumWarning(sourceByKml),
        };
    }

    // ④ 调用方预探测（GeoJSON crs 成员 / 坐标量级推断）
    const sourcePreset = normalizeCrs(input?.sourceCrs || '');
    if (sourcePreset) {
        return {
            ...base,
            sourceCrs: sourcePreset,
            needsTransform: sourcePreset !== targetCrs,
            prjResolved: true,
            confidence: input?.sourceConfidence === 'inferred' ? 'inferred' : 'declared',
            ambiguous: false,
            hint: input?.sourceHint || '',
            datumWarning: buildCrsDatumWarning(sourcePreset),
        };
    }

    // ⑤ 兜底：无法判定时不做静默处理，交给调用方提示
    const ambiguous = input?.sourceConfidence === 'ambiguous';
    return {
        ...base,
        sourceCrs: 'EPSG:4326',
        needsTransform: targetCrs !== 'EPSG:4326',
        prjResolved: !prjText.trim() ? true : prjResolved.resolved,
        confidence: ambiguous ? 'ambiguous' : 'default',
        ambiguous,
        hint: ambiguous ? input?.sourceHint || '未能判定源坐标系，暂按 WGS84 处理' : '',
        datumWarning: '',
    };
}

/** 重投影统计：用于向调用方报告被丢弃的要素数 */
export type ReprojectStats = { droppedFeatures: number; invalidPoints: number };

function transformCoordinates(
    coords: any,
    forward: (coord: [number, number]) => [number, number],
    stats: ReprojectStats,
    rangeCheck: boolean,
): any {
    if (!Array.isArray(coords)) return coords;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
        const [x, y] = forward([coords[0], coords[1]]);
        const extra = coords.slice(2);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            stats.invalidPoints += 1;
            return null;
        }
        if (rangeCheck && (Math.abs(x) > 180.0001 || Math.abs(y) > 90.0001)) {
            stats.invalidPoints += 1;
            return null;
        }
        return [x, y, ...extra];
    }
    const mapped = coords.map((child) =>
        transformCoordinates(child, forward, stats, rangeCheck),
    );
    return mapped.some((item) => item === null) ? null : mapped;
}

function cloneGeometryWithTransform(
    geometry: any,
    forward: (coord: [number, number]) => [number, number],
    stats: ReprojectStats,
    rangeCheck: boolean,
): any {
    if (!geometry || typeof geometry !== 'object') return geometry;
    if (geometry.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
        const nextGeoms = geometry.geometries
            .map((sub: any) => cloneGeometryWithTransform(sub, forward, stats, rangeCheck))
            .filter(Boolean);
        return { ...geometry, geometries: nextGeoms };
    }
    if (!Array.isArray(geometry.coordinates)) return { ...geometry };
    const nextCoords = transformCoordinates(geometry.coordinates, forward, stats, rangeCheck);
    if (nextCoords === null) return null;
    return { ...geometry, coordinates: nextCoords };
}

export function reprojectGeoJSON<T>(
    geojson: T,
    sourceCrs: string,
    targetCrs: 'EPSG:4326' | 'EPSG:3857' = 'EPSG:4326',
    options: { onInvalid?: (stats: ReprojectStats) => void } = {},
): T {
    const normalizedSource = normalizeCrs(sourceCrs);
    if (!normalizedSource || normalizedSource === targetCrs) return geojson;

    ensureProjectionDefs();
    if (!ensureCrsDef(normalizedSource)) {
        throw createUnsupportedProjectedCrsError(`无法解析源坐标系 ${normalizedSource}`);
    }

    const converter = proj4(normalizedSource, targetCrs);
    const forward = (coord: [number, number]): [number, number] => converter.forward(coord);
    const stats: ReprojectStats = { droppedFeatures: 0, invalidPoints: 0 };
    const rangeCheck = targetCrs === 'EPSG:4326';

    const applyToFeature = (feature: any): any => {
        if (!feature || typeof feature !== 'object') return feature;
        if (!feature.geometry) return { ...feature };
        const nextGeom = cloneGeometryWithTransform(feature.geometry, forward, stats, rangeCheck);
        if (nextGeom === null) {
            stats.droppedFeatures += 1;
            return null;
        }
        return { ...feature, geometry: nextGeom };
    };

    const raw = geojson as any;
    let out: any;
    if (raw?.type === 'FeatureCollection' && Array.isArray(raw.features)) {
        out = { ...raw, features: raw.features.map(applyToFeature).filter(Boolean) };
    } else if (raw?.type === 'Feature') {
        out = applyToFeature(raw) ?? { ...raw, geometry: null };
    } else if (raw?.type === 'GeometryCollection' || raw?.coordinates) {
        out = cloneGeometryWithTransform(raw, forward, stats, rangeCheck) ?? raw;
    } else {
        out = raw;
    }

    if (stats.droppedFeatures > 0 || stats.invalidPoints > 0) {
        options.onInvalid?.(stats);
    }
    return out as T;
}
