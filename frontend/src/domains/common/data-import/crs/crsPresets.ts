/**
 * 中国常用大地/投影坐标系预设与 proj4 定义生成（零依赖，可被 Node 直接验证）。
 *
 * 覆盖区间均已通过后端 pyproj 数据库实测校验：
 *   - CGCS2000 (GRS80):
 *       4491~4501  6 度带 · 带号 13~23        x_0 = 带号 × 1e6 + 500000
 *       4502~4512  6 度带 · 中央经线 75E~135E x_0 = 500000
 *       4513~4533  3 度带 · 带号 25~45        x_0 = 带号 × 1e6 + 500000
 *       4534~4554  3 度带 · 中央经线 75E~135E x_0 = 500000
 *   - Xian 1980 (IAU76):
 *       2327~2337  6 度带 · 带号 13~23
 *       2338~2348  6 度带 · 中央经线 75E~135E
 *       2349~2369  3 度带 · 带号 25~45
 *       2370~2390  3 度带 · 中央经线 75E~135E
 *   - Beijing 1954 (krass):
 *       21413~21423  6 度带 · 带号 13~23
 *       21453~21463  6 度带 · 中央经线 75E~135E
 *       2401~2421    3 度带 · 带号 25~45
 *       2422~2442    3 度带 · 中央经线 75E~135E
 *   - 常用地方系:
 *       2326  Hong Kong 1980 Grid System
 *       3826  TWD97 / TM2 zone 121
 *   - UTM (WGS84):
 *       32601~32660  北半球 1~60 带
 *       32701~32760  南半球 1~60 带
 */

/** 预设分组：地理坐标系 / 投影坐标系 */
export type CrsPresetKind = 'geographic' | 'projected';

import { translate } from '@common/app/useLocale';

/** 坐标系家族 */
export type GaussKrugerDatum = 'cgcs2000' | 'xian1980' | 'beijing1954';

/** 下拉选项 */
export interface CrsPreset {
    /** 规范化编码，形如 `EPSG:4547` */
    code: string;
    /** 界面主文案 */
    label: string;
    /** 界面副文案（带号 / 中央经线） */
    hint: string;
    kind: CrsPresetKind;
}

interface GkRange {
    from: number;
    to: number;
    zoneFrom?: number;
    cmFrom?: number;
    step: 3 | 6;
    withZonePrefix: boolean;
}

interface DatumRanges {
    datum: GaussKrugerDatum;
    label: string;
    ellps: string;
    threeZone: GkRange;
    threeCm: GkRange;
    sixZone: GkRange;
    sixCm: GkRange;
}

const DATUM_RANGES: Record<GaussKrugerDatum, DatumRanges> = {
    cgcs2000: {
        datum: 'cgcs2000',
        label: 'CGCS2000',
        ellps: 'GRS80',
        threeZone: { from: 4513, to: 4533, zoneFrom: 25, step: 3, withZonePrefix: true },
        threeCm: { from: 4534, to: 4554, cmFrom: 75, step: 3, withZonePrefix: false },
        sixZone: { from: 4491, to: 4501, zoneFrom: 13, step: 6, withZonePrefix: true },
        sixCm: { from: 4502, to: 4512, cmFrom: 75, step: 6, withZonePrefix: false },
    },
    xian1980: {
        datum: 'xian1980',
        label: '西安 1980',
        ellps: 'IAU76',
        threeZone: { from: 2349, to: 2369, zoneFrom: 25, step: 3, withZonePrefix: true },
        threeCm: { from: 2370, to: 2390, cmFrom: 75, step: 3, withZonePrefix: false },
        sixZone: { from: 2327, to: 2337, zoneFrom: 13, step: 6, withZonePrefix: true },
        sixCm: { from: 2338, to: 2348, cmFrom: 75, step: 6, withZonePrefix: false },
    },
    beijing1954: {
        datum: 'beijing1954',
        label: '北京 1954',
        ellps: 'krass',
        threeZone: { from: 2401, to: 2421, zoneFrom: 25, step: 3, withZonePrefix: true },
        threeCm: { from: 2422, to: 2442, cmFrom: 75, step: 3, withZonePrefix: false },
        sixZone: { from: 21413, to: 21423, zoneFrom: 13, step: 6, withZonePrefix: true },
        sixCm: { from: 21453, to: 21463, cmFrom: 75, step: 6, withZonePrefix: false },
    },
};

/** 不带带号前缀时的高斯投影假东（米） */
const FALSE_EASTING = 500000;

/** UTM（WGS84）编码区间：北半球 32601~32660，南半球 32701~32760 */
const UTM_NORTH_FROM = 32601;
const UTM_SOUTH_FROM = 32701;

/** 常见区域投影定义（已与 pyproj 核对） */
const REGIONAL_DEFS: Record<string, string> = {
    // HK80 → WGS84 七参数（与后端 pyproj / GDAL 使用的最佳 Helmert 转换一致；缺参数时偏差约 300 米）
    'EPSG:2326':
        '+proj=tmerc +lat_0=22.3121333333333 +lon_0=114.178555555556 +k=1 +x_0=836694.05 +y_0=819069.8 +ellps=intl +units=m +no_defs +towgs84=-162.619,-276.959,-161.764,0.067753,-2.243648,-1.158828,-1.094246',
    'EPSG:3826':
        '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 +ellps=GRS80 +units=m +no_defs',
};

function buildGaussKrugerProj4(centralMeridian: number, x0: number, ellps: string): string {
    return [
        '+proj=tmerc',
        '+lat_0=0',
        `+lon_0=${centralMeridian}`,
        '+k=1',
        `+x_0=${x0}`,
        '+y_0=0',
        `+ellps=${ellps}`,
        '+units=m',
        '+no_defs',
    ].join(' ');
}

/**
 * 把任意输入规范成 `EPSG:xxxx`（支持纯数字、EPSG:xxxx、OGC URN）。
 */
export function normalizeEpsgCode(input: unknown): string {
    const raw = String(input ?? '').trim();
    if (!raw) return '';
    const fromUrn = raw.match(/urn:ogc:def:crs:EPSG:[^:]*:(\d{3,6})/i)?.[1];
    if (fromUrn) return `EPSG:${fromUrn}`;
    const fromPlain = raw.match(/^(?:epsg\s*[:/_ ]?\s*)?(\d{3,6})$/i)?.[1];
    if (fromPlain) return `EPSG:${fromPlain}`;
    return '';
}

function epsgNumber(code: string): number {
    const normalized = normalizeEpsgCode(code);
    return normalized ? Number(normalized.slice(5)) : Number.NaN;
}

export interface GaussKrugerMeta {
    datum: GaussKrugerDatum;
    label: string;
    ellps: string;
    degree: 3 | 6;
    zone: number;
    centralMeridian: number;
    withZonePrefix: boolean;
}

function matchRange(n: number, range: GkRange, meta: Omit<GaussKrugerMeta, 'degree' | 'zone' | 'centralMeridian' | 'withZonePrefix'>): GaussKrugerMeta | null {
    if (n < range.from || n > range.to) return null;
    if (range.withZonePrefix && range.zoneFrom !== undefined) {
        const zone = range.zoneFrom + (n - range.from);
        const centralMeridian = range.step === 3 ? zone * 3 : zone * 6 - 3;
        return { ...meta, degree: range.step, zone, centralMeridian, withZonePrefix: true };
    }
    const centralMeridian = (range.cmFrom ?? 75) + (n - range.from) * range.step;
    const zone = range.step === 3 ? centralMeridian / 3 : (centralMeridian + 3) / 6;
    return { ...meta, degree: range.step, zone, centralMeridian, withZonePrefix: false };
}

/**
 * 判定编码是否属于中国三大高斯-克吕格体系（CGCS2000 / 西安 1980 / 北京 1954）。
 */
export function describeGaussKruger(code: string): GaussKrugerMeta | null {
    const n = epsgNumber(code);
    if (!Number.isFinite(n)) return null;
    for (const def of Object.values(DATUM_RANGES)) {
        const base = { datum: def.datum, label: def.label, ellps: def.ellps };
        const matched =
            matchRange(n, def.threeZone, base) ||
            matchRange(n, def.threeCm, base) ||
            matchRange(n, def.sixZone, base) ||
            matchRange(n, def.sixCm, base);
        if (matched) return matched;
    }
    return null;
}

/** 兼容旧调用：判定编码是否属于 CGCS2000 高斯-克吕格四段区间之一 */
export function describeCgcs2000(
    code: string,
): { zone: number | null; centralMeridian: number; withZonePrefix: boolean } | null {
    const meta = describeGaussKruger(code);
    if (!meta || meta.datum !== 'cgcs2000') return null;
    return {
        zone: meta.zone,
        centralMeridian: meta.centralMeridian,
        withZonePrefix: meta.withZonePrefix,
    };
}

/**
 * 判断是否属于缺乏显式七参数转换的老坐标系（西安 80 / 北京 54）。
 * 若数据未自带 +towgs84，返回用户可读的精度风险说明（随界面语言）；否则返回空串。
 */
export function buildCrsDatumWarning(code: string): string {
    const normalized = normalizeEpsgCode(code);
    if (!normalized) return '';
    if (normalized === 'EPSG:4610' || normalized === 'EPSG:4214') {
        return translate('common.importCrsDatumWarningGeneric');
    }
    const meta = describeGaussKruger(normalized);
    if (meta && (meta.datum === 'xian1980' || meta.datum === 'beijing1954')) {
        const datumLabel = meta.datum === 'xian1980'
            ? translate('common.importCrsDatumXian80')
            : translate('common.importCrsDatumBeijing54');
        return translate('common.importCrsDatumWarningDatum', { datum: datumLabel });
    }
    return '';
}

/** 生成 CGCS2000 高斯-克吕格投影的 proj4 定义串（保留旧导出名） */
export function buildCgcs2000Proj4Def(code: string): string | null {
    const meta = describeGaussKruger(code);
    if (!meta || meta.datum !== 'cgcs2000') return null;
    const x0 = meta.withZonePrefix ? meta.zone * 1000000 + FALSE_EASTING : FALSE_EASTING;
    return buildGaussKrugerProj4(meta.centralMeridian, x0, meta.ellps);
}

/** 由中央经线反查高斯-克吕格 EPSG 编码 */
export function gaussKrugerCodeFromCentralMeridian(
    datum: GaussKrugerDatum,
    centralMeridian: number,
    options: { degree?: 3 | 6; withZonePrefix?: boolean } = {},
): string {
    const def = DATUM_RANGES[datum];
    const degree = options.degree === 6 ? 6 : 3;
    const cm = Number(centralMeridian);
    if (!def || !Number.isFinite(cm) || cm < 75 || cm > 135) return '';

    if (degree === 3) {
        const zone = cm / 3;
        if (!Number.isInteger(zone)) return '';
        const range = options.withZonePrefix ? def.threeZone : def.threeCm;
        return options.withZonePrefix
            ? `EPSG:${range.from + (zone - (range.zoneFrom ?? 25))}`
            : `EPSG:${range.from + (cm - (range.cmFrom ?? 75)) / 3}`;
    }

    const zone = (cm + 3) / 6;
    if (!Number.isInteger(zone)) return '';
    const range = options.withZonePrefix ? def.sixZone : def.sixCm;
    return options.withZonePrefix
        ? `EPSG:${range.from + (zone - (range.zoneFrom ?? 13))}`
        : `EPSG:${range.from + (cm - (range.cmFrom ?? 75)) / 6}`;
}

/** 由中央经线反查 CGCS2000 EPSG 编码（兼容旧导出名） */
export function cgcs2000CodeFromCentralMeridian(
    centralMeridian: number,
    options: { degree?: 3 | 6; withZonePrefix?: boolean } = {},
): string {
    return gaussKrugerCodeFromCentralMeridian('cgcs2000', centralMeridian, options);
}

/** 是否为 PROJ 定义串（`+proj=utm +zone=50 …`，大小写不敏感） */
export function isProj4String(input: unknown): boolean {
    return /^\s*\+proj\s*=/i.test(String(input ?? ''));
}

/** 为 PROJ 串生成稳定别名（小写哈希，`PROJ:<8位>`） */
export function projDefinitionAlias(projStr: string): string {
    const value = String(projStr || '').trim();
    let hash = 2166136261;
    for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `PROJ:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** 基础地理坐标系与常见区域投影 */
export const BASIC_CRS_PRESETS: CrsPreset[] = [
    { code: 'EPSG:4326', label: 'WGS 84', hint: '经纬度 · GPS / OSM', kind: 'geographic' },
    { code: 'EPSG:4490', label: 'CGCS2000', hint: '经纬度 · 国家法定', kind: 'geographic' },
    { code: 'EPSG:3857', label: 'Web 墨卡托', hint: '网络瓦片底图', kind: 'projected' },
    { code: 'EPSG:4610', label: '西安 1980', hint: '经纬度 · 缺七参数', kind: 'geographic' },
    { code: 'EPSG:4214', label: '北京 1954', hint: '经纬度 · 缺七参数', kind: 'geographic' },
    { code: 'EPSG:2326', label: 'HK80 Grid', hint: '香港方格网', kind: 'projected' },
    { code: 'EPSG:3826', label: 'TWD97 / TM2', hint: '台湾 121°E', kind: 'projected' },
];

/**
 * 按 EPSG 编码生成 proj4 定义（**全项目唯一本地定义入口**）。
 * 覆盖：4326 / 4490 / 4610 / 4214 / 3857 / 2326 / 3826 / CGCS2000 四段 / 西安80 四段 / 北京54 四段 / UTM 南北半球。
 * 未命中返回 null（交由后端本地 pyproj 接口解析）。
 */
export function buildProj4DefForCode(code: string): string | null {
    const normalized = normalizeEpsgCode(code);
    if (!normalized) return null;

    switch (normalized) {
        case 'EPSG:4326':
            return '+proj=longlat +datum=WGS84 +no_defs';
        case 'EPSG:4490':
            return '+proj=longlat +ellps=GRS80 +no_defs';
        case 'EPSG:4610':
            // 西安 1980 使用 IAU76 椭球（与 pyproj 一致）
            return '+proj=longlat +ellps=IAU76 +no_defs';
        case 'EPSG:4214':
            // 北京 1954 使用克拉索夫斯基椭球（与 pyproj 一致）
            return '+proj=longlat +ellps=krass +no_defs';
        case 'EPSG:3857':
            return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs';
        default:
            break;
    }

    if (REGIONAL_DEFS[normalized]) {
        return REGIONAL_DEFS[normalized];
    }

    const n = Number(normalized.slice(5));
    if (n >= UTM_NORTH_FROM && n <= UTM_NORTH_FROM + 59) {
        return `+proj=utm +zone=${n - UTM_NORTH_FROM + 1} +datum=WGS84 +units=m +no_defs`;
    }
    if (n >= UTM_SOUTH_FROM && n <= UTM_SOUTH_FROM + 59) {
        return `+proj=utm +zone=${n - UTM_SOUTH_FROM + 1} +south +datum=WGS84 +units=m +no_defs`;
    }

    const gk = describeGaussKruger(normalized);
    if (gk) {
        const x0 = gk.withZonePrefix ? gk.zone * 1000000 + FALSE_EASTING : FALSE_EASTING;
        return buildGaussKrugerProj4(gk.centralMeridian, x0, gk.ellps);
    }

    return null;
}

/** 列出 UTM 预设 */
export function listUtmPresets(
    options: { hemisphere?: 'north' | 'south'; zoneFrom?: number; zoneTo?: number } = {},
): CrsPreset[] {
    const hemisphere = options.hemisphere === 'south' ? 'south' : 'north';
    const from = Math.max(1, options.zoneFrom ?? 1);
    const to = Math.min(60, options.zoneTo ?? 60);
    const base = hemisphere === 'south' ? UTM_SOUTH_FROM : UTM_NORTH_FROM;
    const out: CrsPreset[] = [];
    for (let zone = from; zone <= to; zone += 1) {
        out.push({
            code: `EPSG:${base + zone - 1}`,
            label: `WGS 84 / UTM ${zone}${hemisphere === 'south' ? 'S' : 'N'}`,
            hint: `UTM ${zone} 带 · ${hemisphere === 'south' ? '南半球' : '北半球'}`,
            kind: 'projected',
        });
    }
    return out;
}

function listGaussKrugerPresets(
    datum: GaussKrugerDatum,
    degree: 3 | 6 = 3,
    withZonePrefix = false,
): CrsPreset[] {
    const step = degree === 3 ? 3 : 6;
    const def = DATUM_RANGES[datum];
    const out: CrsPreset[] = [];
    for (let cm = 75; cm <= 135; cm += step) {
        const code = gaussKrugerCodeFromCentralMeridian(datum, cm, { degree, withZonePrefix });
        if (!code) continue;
        const meta = describeGaussKruger(code);
        if (!meta) continue;
        out.push({
            code,
            label: `${def.label} / ${degree} 度带`,
            hint: withZonePrefix ? `带号 ${meta.zone} · 中央经线 ${cm}°E` : `中央经线 ${cm}°E`,
            kind: 'projected',
        });
    }
    return out;
}

/** 列出 CGCS2000 预设（3度带/6度带 × 是否带带号前缀） */
export function listCgcs2000Presets(degree: 3 | 6 = 3, withZonePrefix = false): CrsPreset[] {
    return listGaussKrugerPresets('cgcs2000', degree, withZonePrefix);
}

/** 列出西安 1980 预设 */
export function listXian1980Presets(degree: 3 | 6 = 3, withZonePrefix = false): CrsPreset[] {
    return listGaussKrugerPresets('xian1980', degree, withZonePrefix);
}

/** 列出北京 1954 预设 */
export function listBeijing1954Presets(degree: 3 | 6 = 3, withZonePrefix = false): CrsPreset[] {
    return listGaussKrugerPresets('beijing1954', degree, withZonePrefix);
}
