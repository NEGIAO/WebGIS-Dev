/**
 * Coordinate input processing helpers used by TOC draw panel.
 * Validation messages go through translate (layer.*) for UI language.
 */
import { translate as t } from '@common/app/useLocale';

function toNumberLike(value: any) {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return NaN;
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    return Number(trimmed);
}

export function validateCoordinateInput(rawLng: unknown, rawLat: unknown) {
    const lng = toNumberLike(rawLng);
    const lat = toNumberLike(rawLat);

    if (!String(rawLng ?? '').trim() || !String(rawLat ?? '').trim()) {
        return {
            valid: false,
            error: t('layer.coordEmptyRequired'),
        };
    }

    if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        return {
            valid: false,
            error: t('layer.coordMustBeNumber'),
        };
    }

    if (lng < -180 || lng > 180) {
        return {
            valid: false,
            error: t('layer.coordLngOutOfRange'),
        };
    }

    if (lat < -90 || lat > 90) {
        return {
            valid: false,
            error: t('layer.coordLatOutOfRange'),
        };
    }

    return { valid: true, lng, lat };
}

export function normalizeCoordinateValue(value: any, precision = 6) {
    const num = Number(value);
    if (!Number.isFinite(num)) return NaN;
    return Number(num.toFixed(precision));
}

export function normalizeCoordinatePair(lng: unknown, lat: unknown, precision = 6) {
    return {
        lng: normalizeCoordinateValue(lng, precision),
        lat: normalizeCoordinateValue(lat, precision),
    };
}

export function generatePointName(lng: unknown, lat: unknown, crsType = 'wgs84') {
    const prefix = String(crsType || 'wgs84').toUpperCase();
    return `${prefix}_${Number(lng).toFixed(6)}_${Number(lat).toFixed(6)}`;
}

export interface ParsedCoordinatePair {
    lng: number;
    lat: number;
    crsType?: 'wgs84' | 'gcj02';
    swapped?: boolean;
}

/** 转换度分秒（DMS）为十进制度；输入不合法时返回 NaN。 */
function dmsToDecimal(deg: string, min: string, sec: string, hemi?: string): number {
    const d = Number(deg);
    const m = Number(min || 0);
    const s = Number(sec || 0);
    if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return NaN;
    if (m < 0 || m >= 60 || s < 0 || s >= 60) return NaN;
    const sign = d < 0 ? -1 : 1;
    let value = Math.abs(d) + m / 60 + s / 3600;
    const h = (hemi || '').toUpperCase();
    if (h === 'S' || h === 'W' || h === '南纬' || h === '西经') {
        value = -value;
    } else if (h === 'N' || h === 'E' || h === '北纬' || h === '东经') {
        value = Math.abs(value);
    } else {
        value *= sign;
    }
    return value;
}

/** 检测粘贴文本中是否显式标注坐标系。 */
function detectCrsHint(text: string): 'wgs84' | 'gcj02' | undefined {
    if (/gcj[\s\-_]*02|火星/i.test(text)) return 'gcj02';
    if (/wgs[\s\-_]*84|epsg\s*:\s*4326/i.test(text)) return 'wgs84';
    return undefined;
}

/**
 * 从任意复制/粘贴文本中智能提取一对经纬度坐标：
 * - 支持逗号/中文逗号/空格/分号/斜杠/括号/JSON 文本；
 * - 支持带「经度/纬度/lng/lon/lat」标签及自动纠序；
 * - 支持 E/W/N/S、东经/西经/北纬/南纬 与度分秒（DMS）；
 * - 支持无标签时自动识别 Google Maps 的 `lat, lng`（|a|<=90 且 90<|b|<=180）；
 * - 若文本显式包含 WGS84 / GCJ02，一并返回 crsType。
 */
export function parseCoordinatePairText(rawText: unknown): ParsedCoordinatePair | null {
    const text = String(rawText ?? '').trim();
    if (!text) return null;

    const crsType = detectCrsHint(text);
    const finalize = (lng: number, lat: number, swapped = false): ParsedCoordinatePair | null => {
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
        if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
        return {
            lng: normalizeCoordinateValue(lng, 6),
            lat: normalizeCoordinateValue(lat, 6),
            ...(crsType ? { crsType } : {}),
            ...(swapped ? { swapped } : {}),
        };
    };

    // 1. 优先匹配度分秒（DMS）格式：116°23'49.66"E, 39°54'59.50"N
    const dmsRegex = /(东经|西经|北纬|南纬|[EWNS])?\s*([+-]?\d{1,3})\s*[°º度]\s*(\d{1,2})\s*['′分]\s*(\d{1,2}(?:\.\d+)?)?\s*["″秒]?\s*(东经|西经|北纬|南纬|[EWNS])?/gi;
    const dmsMatches = [...text.matchAll(dmsRegex)];
    if (dmsMatches.length >= 2) {
        const isLonHemi = (h: string) => h === 'E' || h === 'W' || h === '东经' || h === '西经';
        const isLatHemi = (h: string) => h === 'N' || h === 'S' || h === '北纬' || h === '南纬';
        const coords = dmsMatches.slice(0, 2).map((m) => ({
            leading: (m[1] || '').toUpperCase(),
            trailing: (m[5] || '').toUpperCase(),
            deg: m[2],
            min: m[3],
            sec: m[4] || '0',
        }));
        // 两个坐标仅以空白分隔时，前一坐标的正则会吞掉后一坐标的方位前缀
        // （如「北纬39°… 西经73°…」中的「西经」）；若前后方位轴冲突且后一坐标无前缀，归还给后者。
        const [first, second] = coords;
        if (
            first.leading &&
            first.trailing &&
            !second.leading &&
            ((isLonHemi(first.leading) && isLatHemi(first.trailing)) ||
                (isLatHemi(first.leading) && isLonHemi(first.trailing)))
        ) {
            second.leading = first.trailing;
            first.trailing = '';
        }
        const items = coords.map((coord) => {
            const hemi = coord.leading || coord.trailing;
            return { hemi, value: dmsToDecimal(coord.deg, coord.min, coord.sec, hemi) };
        });
        if (isLatHemi(items[0].hemi) && isLonHemi(items[1].hemi)) {
            return finalize(items[1].value, items[0].value, true);
        }
        if (isLonHemi(items[0].hemi) && isLatHemi(items[1].hemi)) {
            return finalize(items[0].value, items[1].value);
        }
        if (Math.abs(items[0].value) <= 90 && Math.abs(items[1].value) > 90) {
            return finalize(items[1].value, items[0].value, true);
        }
        return finalize(items[0].value, items[1].value);
    }

    // 2. 带显式标签（lng/lon/经度 & lat/纬度，含 JSON）
    const lngLabelMatch = text.match(/(?:经度|longitude|lng|lon)\s*["']?\s*[:=：]\s*([+-]?\d+(?:\.\d+)?)/i);
    const latLabelMatch = text.match(/(?:纬度|latitude|lat)\s*["']?\s*[:=：]\s*([+-]?\d+(?:\.\d+)?)/i);
    if (lngLabelMatch && latLabelMatch) {
        const lngIdx = lngLabelMatch.index ?? 0;
        const latIdx = latLabelMatch.index ?? 0;
        return finalize(Number(lngLabelMatch[1]), Number(latLabelMatch[1]), latIdx < lngIdx);
    }

    // 排除 EPSG:4326 / WGS84 / GCJ02 等代号干扰（避免 WGS84 里的 S84 被误判为南纬）
    const cleaned = text
        .replace(/epsg\s*:\s*\d+/gi, ' ')
        .replace(/(?:wgs|gcj|cgcs|bd)[\s\-_]*\d+/gi, ' ');

    // 3. 带半球字母/中文方位的十进制度：116.39°E, 39.91°N 或 N39.91 E116.39 或 北纬39.91 东经116.39
    const hemiDecRegex = /(?<![a-zA-Z0-9])(?:(东经|西经|北纬|南纬|[EWNS])\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?|([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*(东经|西经|北纬|南纬|[EWNS]))(?![a-zA-Z0-9])/gi;
    const hemiMatches = [...cleaned.matchAll(hemiDecRegex)];
    if (hemiMatches.length >= 2) {
        const items = hemiMatches.slice(0, 2).map((m) => {
            const hemi = (m[1] || m[4] || '').toUpperCase();
            const rawNum = m[2] ?? m[3];
            let val = Math.abs(Number(rawNum));
            if (hemi === 'S' || hemi === 'W' || hemi === '南纬' || hemi === '西经') val = -val;
            return { hemi, value: val };
        });
        const isLonHemi = (h: string) => h === 'E' || h === 'W' || h === '东经' || h === '西经';
        const isLatHemi = (h: string) => h === 'N' || h === 'S' || h === '北纬' || h === '南纬';
        if (isLatHemi(items[0].hemi) && isLonHemi(items[1].hemi)) {
            return finalize(items[1].value, items[0].value, true);
        }
        return finalize(items[0].value, items[1].value);
    }

    // 4. 通用双数值提取
    const numMatches = cleaned.match(/[+-]?\d+(?:\.\d+)?/g);
    if (!numMatches || numMatches.length < 2) return null;

    const a = Number(numMatches[0]);
    const b = Number(numMatches[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;

    // 自动识别 `lat, lng` 顺序（如 Google Maps 复制出来的 39.916527, 116.397128）
    if (Math.abs(a) <= 90 && Math.abs(b) > 90 && Math.abs(b) <= 180) {
        return finalize(b, a, true);
    }
    return finalize(a, b);
}

export function processCoordinateInput(rawLng: unknown, rawLat: unknown, crsType = 'wgs84') {
    const validation = validateCoordinateInput(rawLng, rawLat);
    if (!validation.valid) {
        return {
            valid: false,
            message: validation.error,
            lng: null,
            lat: null,
            crsType: String(crsType || 'wgs84').toLowerCase(),
        };
    }

    const normalized = normalizeCoordinatePair(validation.lng, validation.lat, 6);
    if (!Number.isFinite(normalized.lng) || !Number.isFinite(normalized.lat)) {
        return {
            valid: false,
            message: t('layer.coordNormalizeFailed'),
            lng: null,
            lat: null,
            crsType: String(crsType || 'wgs84').toLowerCase(),
        };
    }

    return {
        valid: true,
        message: '',
        lng: normalized.lng,
        lat: normalized.lat,
        crsType: String(crsType || 'wgs84').toLowerCase(),
    };
}
