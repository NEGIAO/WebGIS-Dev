/**
 * 带符号系统的 KML / KMZ 统一导出器（引擎中立）
 *
 * 设计（见 Docs/LLM_record/26-12/2026-12-13/2026-12-13-kml-kmz-styled-export-roundtrip.md）：
 * 1. 逐要素 resolvePresentation → 标准 KML Style（Icon/Line/Poly/Label），第三方软件可读；
 * 2. Document 级 ExtendedData 内嵌完整 StyleDocument（sidecar），本系统再导入无损复现；
 * 3. Placemark id = 原 featureId，保证 sourceStyles / featureOverrides 键对齐；
 * 4. KMZ 额外把点符号渲染为 PNG 一并打包（images/symbol-N.png），第三方看到真实点形/图标。
 *
 * OL 与 Cesium 两侧导出共用本模块，避免两套 KML writer 漂移（SSOT / 单一职责）。
 * 不持有 OL / Cesium 对象；输入为已归一的 GeoJSON 几何（WGS-84）+ 属性 + featureId。
 */

import {
    createImportPresentation,
    resolvePresentation,
    type StyleDocument,
} from '@common/portrayal';
import {
    buildKmlStyleInnerXml,
    buildPresentationSidecarXml,
    escapeXml,
    type KmlGeometryKind,
} from '@common/portrayal/kmlStyleExchange';
import { renderPointSymbolIcon } from '@common/portrayal/symbolIcon';
import { sanitizeExportFileName, triggerTextDownload } from './exportFormatting';

/** 归一后的待导出要素（几何为 WGS-84 GeoJSON）。 */
export interface StyledExportFeature {
    id: string;
    name: string;
    geometry: any;
    properties?: Record<string, unknown>;
}

/** 需打包进 KMZ 的图标资源。 */
export interface PackableIcon {
    fileName: string;
    dataUrl?: string;
    blobUrl?: string;
}

/** buildStyledKmlDocument 产出。 */
export interface StyledKmlBuildResult {
    content: string;
    featureCount: number;
    styleCount: number;
    icons: PackableIcon[];
}

/** 导出入参。 */
export interface StyledKmlExportOptions {
    layerName?: string;
    features: StyledExportFeature[];
    /** 权威符号文档；缺省按 KML 导入预设解析。 */
    presentation?: StyleDocument | null;
    /** 导出文件名（不含扩展名）；缺省按图层名净化。 */
    fileName?: string;
}

const KML_MIME = 'application/vnd.google-earth.kml+xml;charset=utf-8';
const KMZ_MIME = 'application/vnd.google-earth.kmz';

/** GeoJSON 几何类型 → KML 几何大类。 */
function geometryKindOf(geometry: any): KmlGeometryKind {
    const type = String(geometry?.type || '');
    if (type === 'Point' || type === 'MultiPoint') return 'point';
    if (type === 'LineString' || type === 'MultiLineString') return 'line';
    if (type === 'Polygon' || type === 'MultiPolygon') return 'polygon';
    return 'mixed';
}

/** 输出 WGS84 坐标与原始高程；非法输入整段拒绝，避免静默拼接坏几何。 */
function coordinatesText(positions: Array<number[]>): string {
    if (!Array.isArray(positions) || !positions.every((p) => Array.isArray(p) && p.length >= 2
        && Number.isFinite(p[0]) && Math.abs(p[0]) <= 180 && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90
        && (p[2] === undefined || Number.isFinite(p[2])))) return '';
    return positions
        .map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)},${p[2] ?? 0}`)
        .join(' ');
}

/** 有高程的 GeoJSON 按海拔导出；二维数据保持 KML 默认贴地行为。 */
function altitudeMode(positions: Array<number[]>): string {
    return positions.some((p) => p[2] !== undefined) ? '<altitudeMode>absolute</altitudeMode>' : '';
}

/** 闭合环（首尾相同）。 */
function closeRing(ring: Array<number[]>): Array<number[]> {
    if (!Array.isArray(ring) || ring.length < 3 || !coordinatesText(ring)) return [];
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) return [...ring, [...first]];
    return ring;
}

/** 单个 GeoJSON 几何 → KML 几何 XML；不支持返回 null。 */
function geometryToKml(geometry: any): string | null {
    const type = String(geometry?.type || '');
    if (type === 'Point') {
        const text = coordinatesText([geometry.coordinates]);
        return text ? `<Point>${altitudeMode([geometry.coordinates])}<coordinates>${text}</coordinates></Point>` : null;
    }
    if (type === 'MultiPoint') {
        const parts = (Array.isArray(geometry.coordinates) ? geometry.coordinates : []).map((p: number[]) => geometryToKml({ type: 'Point', coordinates: p })).filter(Boolean);
        return parts.length ? `<MultiGeometry>${parts.join('')}</MultiGeometry>` : null;
    }
    if (type === 'LineString') {
        const text = coordinatesText(geometry.coordinates || []);
        return text && geometry.coordinates.length >= 2 ? `<LineString>${altitudeMode(geometry.coordinates)}<tessellate>1</tessellate><coordinates>${text}</coordinates></LineString>` : null;
    }
    if (type === 'MultiLineString') {
        const parts = (Array.isArray(geometry.coordinates) ? geometry.coordinates : []).map((line: number[][]) => geometryToKml({ type: 'LineString', coordinates: line })).filter(Boolean);
        return parts.length ? `<MultiGeometry>${parts.join('')}</MultiGeometry>` : null;
    }
    if (type === 'Polygon') {
        const rings = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
        if (!rings.length) return null;
        const closed = rings.map(closeRing);
        if (closed.some((ring: number[][]) => ring.length < 4)) return null;
        const outer = coordinatesText(closed[0]);
        if (!outer) return null;
        let xml = `<Polygon>${altitudeMode(closed.flat())}<outerBoundaryIs><LinearRing><coordinates>${outer}</coordinates></LinearRing></outerBoundaryIs>`;
        for (const hole of rings.slice(1)) {
            const text = coordinatesText(closeRing(hole));
            if (text) xml += `<innerBoundaryIs><LinearRing><coordinates>${text}</coordinates></LinearRing></innerBoundaryIs>`;
        }
        return `${xml}</Polygon>`;
    }
    if (type === 'MultiPolygon') {
        const parts = (Array.isArray(geometry.coordinates) ? geometry.coordinates : []).map((rings: number[][][]) => geometryToKml({ type: 'Polygon', coordinates: rings })).filter(Boolean);
        return parts.length ? `<MultiGeometry>${parts.join('')}</MultiGeometry>` : null;
    }
    if (type === 'GeometryCollection') {
        const parts = (Array.isArray(geometry.geometries) ? geometry.geometries : []).map((g: any) => geometryToKml(g)).filter(Boolean);
        return parts.length ? `<MultiGeometry>${parts.join('')}</MultiGeometry>` : null;
    }
    return null;
}

/** 业务属性 ExtendedData（剔除内部键与几何）。 */
function businessExtendedData(properties: Record<string, unknown> | undefined): string {
    const entries = Object.entries(properties || {}).filter(([key]) => key !== 'geometry' && !key.startsWith('_') && !key.startsWith('$') && !key.startsWith('portrayal_') && key !== 'styleUrl' && key !== 'StyleUrl');
    if (!entries.length) return '';
    const lines = entries.map(([key, value]) => {
        const text = value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
        return `        <Data name="${escapeXml(key)}"><value>${escapeXml(text)}</value></Data>`;
    });
    return `      <ExtendedData>\n${lines.join('\n')}\n      </ExtendedData>\n`;
}

/**
 * 功能：构建带样式的 KML 文档文本。
 * 参数：layerName / features / presentation；packageIcons=true 时为 KMZ 收集点符号 PNG。
 * 返回：KML 文本、要素数、共享样式数、待打包图标清单。
 * 核心逻辑：逐要素解析有效符号 → 生成标准 Style XML → 按 XML 文本去重共享 →
 *   Placemark 引用 styleUrl；Document 级写入 sidecar。
 */
export function buildStyledKmlDocument(
    { layerName = 'layer', features, presentation }: StyledKmlExportOptions,
    packageIcons = false,
): StyledKmlBuildResult {
    const document = presentation ?? createImportPresentation('kml', layerName);
    const styleIdByXml = new Map<string, string>();
    const styles: Array<{ id: string; inner: string }> = [];
    const iconBySource = new Map<string, PackableIcon>();
    const placemarks: string[] = [];
    let featureCount = 0;

    const resolveIcon = (symbol: any): { href: string; hotSpot?: { x: number; y: number }; scale?: number; bakedIcon?: boolean } => {
        const url = String(symbol.iconUrl || '');
        if (/^https?:\/\//i.test(url)) return { href: url, scale: 1 };
        if (!packageIcons) return { href: '' };

        // 三条分支（data: / blob: / 烘焙渲染）都会给出键与载荷，故不做初值占位：
        // 空初值在每条路径上都被覆盖，属无效赋值（ESLint no-useless-assignment）。
        let sourceKey: string;
        let packable: PackableIcon;
        if (/^data:image\//i.test(url)) {
            sourceKey = url;
            packable = { fileName: '', dataUrl: url };
        } else if (/^blob:/i.test(url)) {
            sourceKey = url;
            packable = { fileName: '', blobUrl: url };
        } else {
            const rendered = renderPointSymbolIcon(symbol);
            if (!rendered?.dataUrl) return { href: '' };
            sourceKey = rendered.dataUrl;
            packable = { fileName: '', dataUrl: rendered.dataUrl };
            const existing = iconBySource.get(sourceKey);
            if (existing) return { href: existing.fileName, hotSpot: { x: rendered.anchorX, y: rendered.anchorY }, scale: 1, bakedIcon: true };
            const fileName = `images/symbol-${iconBySource.size + 1}.png`;
            packable.fileName = fileName;
            iconBySource.set(sourceKey, packable);
            return { href: fileName, hotSpot: { x: rendered.anchorX, y: rendered.anchorY }, scale: 1, bakedIcon: true };
        }
        const existing = iconBySource.get(sourceKey);
        if (existing) return { href: existing.fileName, hotSpot: { x: 0.5, y: 0.5 }, scale: 1 };
        const fileName = `images/symbol-${iconBySource.size + 1}.png`;
        packable.fileName = fileName;
        iconBySource.set(sourceKey, packable);
        return { href: fileName, hotSpot: { x: 0.5, y: 0.5 }, scale: 1 };
    };

    (Array.isArray(features) ? features : []).forEach((feature, index) => {
        const geometryXml = geometryToKml(feature.geometry);
        if (!geometryXml) return;
        featureCount += 1;
        const featureId = String(feature.id || `f-${index + 1}`);
        const kind = geometryKindOf(feature.geometry);
        const resolved = resolvePresentation(document, { featureId, properties: feature.properties || {} });

        let iconHref = '';
        let hotSpot: { x: number; y: number } | undefined;
        let iconScale: number | undefined;
        let bakedIcon = false;
        if (kind === 'point' || kind === 'mixed') {
            const icon = resolveIcon(resolved.symbol);
            iconHref = icon.href;
            hotSpot = icon.hotSpot;
            iconScale = icon.scale;
            bakedIcon = icon.bakedIcon ?? false;
        }

        const styleInner = buildKmlStyleInnerXml(resolved.symbol, resolved.label, { geometryKind: kind, iconHref, hotSpot, iconScale, bakedIcon });
        let styleId = styleIdByXml.get(styleInner);
        if (!styleId) {
            styleId = `wg-s${styles.length + 1}`;
            styleIdByXml.set(styleInner, styleId);
            styles.push({ id: styleId, inner: styleInner });
        }

        const name = escapeXml(feature.name || `${layerName}_${featureCount}`);
        const extended = businessExtendedData(feature.properties);
        placemarks.push(
            `    <Placemark id="${escapeXml(featureId)}">\n      <name>${name}</name>\n      <styleUrl>#${styleId}</styleUrl>\n${extended}      ${geometryXml}\n    </Placemark>`,
        );
    });

    const styleXml = styles.map((s) => `    <Style id="${s.id}">\n${s.inner}\n    </Style>`).join('\n');
    const sidecar = buildPresentationSidecarXml(presentation);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(layerName)}</name>
${sidecar ? `${sidecar}\n` : ''}${styleXml ? `${styleXml}\n` : ''}${placemarks.join('\n')}
  </Document>
</kml>`;

    return { content, featureCount, styleCount: styles.length, icons: [...iconBySource.values()] };
}

/** 触发 Blob 下载并返回字节数。 */
function triggerBlobDownload(fileName: string, blob: Blob): number {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return blob.size;
}

/** 取图标字节（data URL / blob URL 统一经 fetch 解码）。 */
async function fetchIconBlob(icon: PackableIcon): Promise<Blob> {
    const source = icon.dataUrl || icon.blobUrl || '';
    const response = await fetch(source);
    if (!response.ok) throw new Error(`图标资源读取失败: ${response.status}`);
    return response.blob();
}

/**
 * 功能：导出带符号系统的 KML（标准样式 + sidecar，单文件）。
 * 返回：要素数 / 文件名 / 字节数；无几何时 featureCount=0。
 * 说明：点形/图标在 KML 中以标准色/缩放表达，精确点形由 sidecar 在本系统再导入时复现；
 *   需要第三方看到真实点符号图标时请用 KMZ。
 */
export function exportFeaturesAsStyledKml(options: StyledKmlExportOptions) {
    const built = buildStyledKmlDocument(options, false);
    const baseName = sanitizeExportFileName(options.fileName || options.layerName || 'layer');
    if (!built.featureCount || !built.content) {
        return { featureCount: 0, styleCount: 0, fileName: '', sizeBytes: 0 };
    }
    const fileName = `${baseName}.kml`;
    const sizeBytes = triggerTextDownload(fileName, built.content, KML_MIME);
    return { featureCount: built.featureCount, styleCount: built.styleCount, fileName, sizeBytes };
}

/**
 * 功能：导出带符号系统与图标资源的 KMZ（doc.kml + images/*.png）。
 * 返回：要素数 / 文件名 / 字节数；无几何时 featureCount=0。
 * 核心逻辑：构建 KML（packageIcons=true）→ JSZip 打包 doc.kml 与点符号 PNG → 下载。
 */
export async function exportFeaturesAsStyledKmz(options: StyledKmlExportOptions) {
    const built = buildStyledKmlDocument(options, true);
    const baseName = sanitizeExportFileName(options.fileName || options.layerName || 'layer');
    if (!built.featureCount || !built.content) {
        return { featureCount: 0, styleCount: 0, iconCount: 0, fileName: '', sizeBytes: 0 };
    }
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('doc.kml', built.content);
    for (const icon of built.icons) {
        zip.file(icon.fileName, await fetchIconBlob(icon));
    }
    const blob = await zip.generateAsync({ type: 'blob', mimeType: KMZ_MIME, compression: 'DEFLATE' });
    const fileName = `${baseName}.kmz`;
    const sizeBytes = triggerBlobDownload(fileName, blob);
    return { featureCount: built.featureCount, styleCount: built.styleCount, iconCount: built.icons.length, fileName, sizeBytes };
}
