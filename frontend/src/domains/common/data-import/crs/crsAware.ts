import {
    detectGeoJSONProjection,
    detectProjectionFromKmlText,
    ensureProjectionAvailable,
    normalizeProjectionCode,
    resolveCrsViaBackend,
} from '@common/data-import/crs/crsUtils';
import {
    extractWktAuthorityCodeFromText,
    makeWktAlias,
    resolveDatasetProjection,
    sanitizeWktText,
} from './crs-engine';

const WKT_CRS_PATTERN = /\b(PROJCS|PROJCRS|GEOGCS|GEODCRS)\s*\[/i;

function detectProjectionFromPrjText(prjText: any) {
    const text = sanitizeWktText(String(prjText || ''));
    if (!text) return null;

    const authority = extractWktAuthorityCodeFromText(text);
    if (authority) return authority;

    const isProjected = /\bPROJ(?:CS|CRS)\s*\[/i.test(text);
    if (isProjected) {
        return null;
    }

    if (/WGS[_\s]?84|GCS_WGS_1984|WGS 84/i.test(text)) return 'EPSG:4326';
    if (/Web_Mercator|Pseudo[-_\s]?Mercator|3857/i.test(text)) return 'EPSG:3857';
    if (/CGCS[_\s]?2000|China Geodetic Coordinate System 2000/i.test(text)) return 'EPSG:4490';
    if (/Xian[_\s]?1980|西安80/i.test(text)) return 'EPSG:4610';
    if (/Beijing[_\s]?1954|北京54/i.test(text)) return 'EPSG:4214';

    return null;
}

export function detectKmlProjectionHint(kmlText: any) {
    const text = String(kmlText || '');
    const projected = detectProjectionFromKmlText(text);
    if (projected) return projected;

    // KML 的 LookAt/Region 通常基于椭球体经纬度表达，默认按 WGS84 解读。
    if (/<\s*(?:[\w-]+:)?LookAt\b/i.test(text) || /<\s*(?:[\w-]+:)?Region\b/i.test(text)) {
        return 'EPSG:4326';
    }

    return null;
}

export async function resolveProjectionOrDefault(inputProjection: any, label = '数据') {
    const normalized = normalizeProjectionCode(inputProjection);
    if (normalized) {
        const available = await ensureProjectionAvailable(normalized);
        if (available) {
            return { projection: available, warning: null };
        }
    }

    return {
        projection: 'EPSG:4326',
        warning: `${label} 坐标系无法识别，尝试按 WGS84（EPSG:4326）渲染。`,
    };
}

export async function detectShpProjectionFromPrj(prjText: any) {
    const text = sanitizeWktText(String(prjText || ''));
    if (!text) {
        return resolveProjectionOrDefault(null, 'Shapefile');
    }

    const candidate = detectProjectionFromPrjText(text);
    if (candidate) {
        const available = await ensureProjectionAvailable(candidate);
        if (available) {
            return { projection: available, warning: null };
        }
    }

    // 投影 WKT 但拿不到 EPSG 编号（ESRI 风格 PRJ 的常态）：
    // 先交由 crs-engine 本地注册；失败则调后端 pyproj 精确解析。
    if (WKT_CRS_PATTERN.test(text)) {
        const engineResolved = resolveDatasetProjection({ prjText: text });
        if (engineResolved.prjResolved && engineResolved.sourceCrs) {
            const olReady = await ensureProjectionAvailable(engineResolved.sourceCrs);
            if (olReady) {
                return { projection: olReady, warning: null };
            }
        }

        const backend = await resolveCrsViaBackend(text);
        if (backend?.proj4) {
            const key =
                backend.code && /^(?:EPSG|ESRI):\d{3,6}(?:\+\d{3,6})?$/i.test(backend.code)
                    ? backend.code
                    : makeWktAlias(text);
            const registered =
                (await ensureProjectionAvailable(key)) ||
                (await ensureProjectionAvailable(backend.proj4));
            if (registered) {
                return {
                    projection: registered,
                    warning: backend.datumWarning || null,
                };
            }
        }
    }

    return resolveProjectionOrDefault(candidate, 'Shapefile');
}

export async function detectGeoJsonProjection(geojsonData: any) {
    const candidate = detectGeoJSONProjection(geojsonData);
    return resolveProjectionOrDefault(candidate, 'GeoJSON');
}

function decodeBufferToText(buffer: any) {
    if (!(buffer instanceof ArrayBuffer)) return '';
    const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
        return new TextDecoder('gbk', { fatal: false }).decode(buffer);
    } catch {
        return utf8;
    }
}

interface ArchiveEntryLike {
    extension: string;
    buffer: unknown;
}

export async function precheckArchiveCrs(entries: any = []) {
    const output: {
        prjProjection: string | null;
        kmlProjection: string | null;
        resolvedProjection: string;
        warning: string | null;
        needsReprojection: boolean;
    } = {
        prjProjection: null,
        kmlProjection: null,
        resolvedProjection: 'EPSG:4326',
        warning: null,
        needsReprojection: false,
    };

    const prjEntry =
        entries.find(
            (item: ArchiveEntryLike) =>
                item.extension === 'prj' && item.buffer instanceof ArrayBuffer,
        ) || null;
    if (prjEntry) {
        const prjText = decodeBufferToText(prjEntry.buffer);
        const prjResolved = await detectShpProjectionFromPrj(prjText);
        output.prjProjection = prjResolved.projection;
        output.resolvedProjection = prjResolved.projection || output.resolvedProjection;
        if (prjResolved.warning) output.warning = prjResolved.warning;
    }

    const kmlEntry =
        entries.find(
            (item: ArchiveEntryLike) =>
                item.extension === 'kml' && item.buffer instanceof ArrayBuffer,
        ) || null;
    if (kmlEntry) {
        const kmlText = decodeBufferToText(kmlEntry.buffer);
        const kmlHint = detectKmlProjectionHint(kmlText);
        if (kmlHint) {
            const kmlResolved = await resolveProjectionOrDefault(kmlHint, 'KML/KMZ');
            output.kmlProjection = kmlResolved.projection;
            if (!output.prjProjection) {
                output.resolvedProjection = kmlResolved.projection || output.resolvedProjection;
                if (kmlResolved.warning) output.warning = kmlResolved.warning;
            }
        }
    }

    output.needsReprojection = !['EPSG:4326', 'EPSG:3857'].includes(
        String(output.resolvedProjection || '').toUpperCase(),
    );
    if (!output.prjProjection && !output.kmlProjection && !output.warning) {
        output.warning = '坐标系未明确声明，尝试按 WGS84（EPSG:4326）渲染。';
    }

    return output;
}
