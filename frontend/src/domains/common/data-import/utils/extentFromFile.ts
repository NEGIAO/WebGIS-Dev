/**
 * @file extentFromFile.ts
 * @description 从矢量文件解析地理范围（bbox），供「范围选择」类面板统一复用。
 *
 * 背景：坐标往返（GeorefStudio）与瓦片下载（MapDownloader）都需要一个矩形范围，
 * 但此前只能在地图上框选或用当前视图。用户手里往往已经有现成的面数据
 * （行政边界、项目区、红线），重新描一遍既费时又不准。
 *
 * 设计取舍：
 * - 本模块只负责「文件 → 4326 包围盒」，不建图层、不弹 toast、不碰地图，
 *   便于任意面板复用与单测；
 * - 复用既有解析器（`parseShpPartsToGeoJSON` 自带 .prj 重投影），不重造解析；
 * - 输出统一为 EPSG:4326 的 `[minLon, minLat, maxLon, maxLat]`，与
 *   `ExtentPicker` 的 `extent-change` 载荷同构，调用方无需再做转换。
 */

export type ExtentFileBBox4326 = [number, number, number, number];

/** 范围来源：框选 / 当前视图 / 上传文件 / TOC 面图层 */
export type ExtentSourceKind = 'draw' | 'view' | 'file' | 'toc';

/**
 * 由调用方注入的 TOC 面图层候选。
 *
 * 放在本模块而非组件内，是为了让「生产方」（ol 域读取图层树）与「消费方」
 * （ExtentPicker）都只依赖这个纯类型，避免 ol 域反向 import 组件。
 */
export interface ExtentTocSource {
    id: string;
    label: string;
    /** 该图层在 EPSG:4326 下的包围盒 */
    bbox: ExtentFileBBox4326;
}

export interface ExtentFromFileResult {
    /** 4326 包围盒 [minLon, minLat, maxLon, maxLat] */
    bbox: ExtentFileBBox4326;
    /** 参与范围计算的要素数 */
    featureCount: number;
    /** 出现过的几何类型（去重后以 / 连接），用于提示用户「读到的是什么」 */
    geometryKinds: string;
    /** 用于界面展示的来源名（文件名） */
    sourceLabel: string;
}

/** `<input type="file">` 的 accept 值：与下方支持的解析分支保持一致 */
export const EXTENT_FILE_ACCEPT = '.geojson,.json,.kml,.kmz,.shp,.dbf,.shx,.prj,.cpg,.zip';

/** 解析失败时抛出的结构化错误，`reason` 供调用方决定提示文案 */
export class ExtentFileError extends Error {
    public readonly reason: 'unsupported' | 'empty' | 'parse' | 'range' | 'missing-parts';

    constructor(reason: ExtentFileError['reason'], message: string) {
        super(message);
        this.name = 'ExtentFileError';
        this.reason = reason;
    }
}

function extOf(name: string): string {
    const match = /\.([^.]+)$/.exec(String(name || '').toLowerCase());
    return match ? match[1] : '';
}

/**
 * 递归遍历 GeoJSON 坐标数组，累计经纬度包围盒。
 *
 * 只认数值对，跳过 null（GeoJSON 允许空洞）——比构造 OL 几何再取 extent 更轻，
 * 且不依赖投影配置。
 */
function walkCoordinates(node: any, acc: ExtentFileBBox4326): void {
    if (!Array.isArray(node)) return;
    if (node.length >= 2 && typeof node[0] === 'number' && typeof node[1] === 'number') {
        const [lon, lat] = node;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        if (lon < acc[0]) acc[0] = lon;
        if (lat < acc[1]) acc[1] = lat;
        if (lon > acc[2]) acc[2] = lon;
        if (lat > acc[3]) acc[3] = lat;
        return;
    }
    for (const child of node) walkCoordinates(child, acc);
}

/** 从 GeoJSON（FeatureCollection / Feature / 裸几何）提取要素列表 */
function toFeatureList(geojson: any): any[] {
    if (!geojson || typeof geojson !== 'object') return [];
    if (geojson.type === 'FeatureCollection') {
        return Array.isArray(geojson.features) ? geojson.features : [];
    }
    if (geojson.type === 'Feature') return [geojson];
    if (typeof geojson.type === 'string' && geojson.coordinates) {
        return [{ type: 'Feature', geometry: geojson, properties: {} }];
    }
    return [];
}

/**
 * 计算 GeoJSON 的 4326 包围盒。
 *
 * 经纬度越界（|lon|>180 或 |lat|>90）时抛 `range` 错误：这类数据通常是投影坐标
 * 却被当成 WGS84 读入，静默接受会得到一个「在地图外」的假范围，比报错更难排查。
 */
export function bboxFromGeoJSON(geojson: any, sourceLabel = ''): ExtentFromFileResult {
    const features = toFeatureList(geojson);
    if (!features.length) {
        throw new ExtentFileError('empty', '文件中没有可用的要素');
    }

    const acc: ExtentFileBBox4326 = [Infinity, Infinity, -Infinity, -Infinity];
    const kinds = new Set<string>();
    let counted = 0;

    for (const feature of features) {
        const geometry = feature?.geometry;
        if (!geometry || !Array.isArray(geometry.coordinates)) continue;
        counted += 1;
        if (typeof geometry.type === 'string') kinds.add(geometry.type);
        walkCoordinates(geometry.coordinates, acc);
    }

    if (!counted || !Number.isFinite(acc[0]) || acc[2] < acc[0] || acc[3] < acc[1]) {
        throw new ExtentFileError('empty', '文件中没有可用的面/线/点坐标');
    }
    if (Math.abs(acc[0]) > 180 || Math.abs(acc[2]) > 180 || Math.abs(acc[1]) > 90 || Math.abs(acc[3]) > 90) {
        throw new ExtentFileError(
            'range',
            '坐标超出经纬度范围，疑似投影坐标：请先转换为 WGS84 / EPSG:4326 后再上传',
        );
    }

    return {
        bbox: [acc[0], acc[1], acc[2], acc[3]],
        featureCount: counted,
        geometryKinds: Array.from(kinds).join(' / '),
        sourceLabel,
    };
}

/**
 * 以中心为锚点向内缩放包围盒（保持原比例）。
 *
 * 用途：「当前视图」取范围时不能直接等于四至——选区会贴死视口边缘，被侧栏、
 * 控件或提示条压住，用户看不清边界。统一向内缩一圈（默认 92%）留出可视边距。
 *
 * @param bbox 原始包围盒 [minX, minY, maxX, maxY]
 * @param keep 保留比例（0~1），默认 0.92
 */
export function insetExtent(
    bbox: ExtentFileBBox4326,
    keep = 0.92,
): ExtentFileBBox4326 {
    const ratio = Number.isFinite(keep) && keep > 0 && keep <= 1 ? keep : 0.92;
    const [minX, minY, maxX, maxY] = bbox;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const halfW = ((maxX - minX) * ratio) / 2;
    const halfH = ((maxY - minY) * ratio) / 2;
    return [cx - halfW, cy - halfH, cx + halfW, cy + halfH];
}

/** 读取 File 为文本（UTF-8 优先，失败回落 GBK——国内数据常见） */
async function readText(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        try {
            return new TextDecoder('gbk').decode(buffer);
        } catch {
            return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
        }
    }
}

/** KML 文本 → GeoJSON（复用 OL 的 KML 格式，避免自写 XML 解析） */
async function kmlTextToGeoJSON(text: string): Promise<any> {
    const { KML } = await import('ol/format');
    const features = new KML().readFeatures(text, {
        dataProjection: 'EPSG:4326',
        featureProjection: 'EPSG:4326',
    });
    // 只取几何转回 GeoJSON，统一走 bboxFromGeoJSON 的包围盒计算
    const { GeoJSON } = await import('ol/format');
    const writer = new GeoJSON();
    return writer.writeFeaturesObject(features as any, {
        dataProjection: 'EPSG:4326',
        featureProjection: 'EPSG:4326',
    });
}

/** 从 zip/kmz 中取出可解析的条目字节 */
async function readZipEntries(file: File): Promise<Map<string, ArrayBuffer>> {
    const { loadJsZip } = await import('@common/data-import/loadJsZip');
    const JSZip = await loadJsZip();
    const zip = await new JSZip().loadAsync(await file.arrayBuffer());
    const entries = new Map<string, ArrayBuffer>();
    const names = Object.keys(zip.files);
    for (const name of names) {
        const entry = zip.files[name];
        if (entry.dir) continue;
        entries.set(name.toLowerCase(), await entry.async('arraybuffer'));
    }
    return entries;
}

/**
 * 从用户选择的文件集合解析范围。
 *
 * 支持：GeoJSON / KML / KMZ / Shapefile（.shp 连同同名 .dbf/.shx/.prj/.cpg 一起选）/ 含 shp 的 zip。
 * @param files 用户选中的文件（多选，便于一次带上 shp 的伴生文件）
 */
export async function readExtentFromFile(files: File[] | FileList): Promise<ExtentFromFileResult> {
    const list = Array.from(files || []);
    if (!list.length) throw new ExtentFileError('empty', '未选择文件');

    const byExt = new Map<string, File>();
    for (const file of list) byExt.set(extOf(file.name), file);

    // 1) GeoJSON：直接读文本
    const geojsonFile = byExt.get('geojson') || byExt.get('json');
    if (geojsonFile) {
        const text = await readText(geojsonFile);
        let parsed: any;
        try {
            parsed = JSON.parse(text);
        } catch {
            throw new ExtentFileError('parse', 'GeoJSON 解析失败：文件不是合法的 JSON');
        }
        return bboxFromGeoJSON(parsed, geojsonFile.name);
    }

    // 2) KML：直接读文本
    const kmlFile = byExt.get('kml');
    if (kmlFile) {
        const text = await readText(kmlFile);
        return bboxFromGeoJSON(await kmlTextToGeoJSON(text), kmlFile.name);
    }

    // 3) KMZ / ZIP：解包后按内层格式再走一遍
    const zipFile = byExt.get('kmz') || byExt.get('zip');
    if (zipFile) {
        const entries = await readZipEntries(zipFile);
        const kmlEntry = Array.from(entries.entries()).find(([name]) => name.endsWith('.kml'));
        if (kmlEntry) {
            const text = new TextDecoder('utf-8', { fatal: false }).decode(kmlEntry[1]);
            return bboxFromGeoJSON(await kmlTextToGeoJSON(text), zipFile.name);
        }
        const shpEntry = Array.from(entries.entries()).find(([name]) => name.endsWith('.shp'));
        if (shpEntry) {
            const base = shpEntry[0].replace(/\.shp$/, '');
            const pick = (suffix: string) => entries.get(`${base}${suffix}`);
            const { parseShpPartsToGeoJSON } = await import('@common/data-import/parsers/shpParser');
            const geojson = await parseShpPartsToGeoJSON({
                shp: pick('.shp') as any,
                dbf: pick('.dbf') as any,
                shx: pick('.shx') as any,
                prj: pick('.prj') as any,
                cpg: pick('.cpg') as any,
            });
            return bboxFromGeoJSON(geojson, zipFile.name);
        }
        throw new ExtentFileError('missing-parts', '压缩包内未找到 .kml 或 .shp');
    }

    // 4) Shapefile：主文件 + 伴生文件一次选全
    const shpFile = byExt.get('shp');
    if (shpFile) {
        const { parseShpPartsToGeoJSON } = await import('@common/data-import/parsers/shpParser');
        const geojson = await parseShpPartsToGeoJSON({
            shp: shpFile,
            dbf: byExt.get('dbf') as any,
            shx: byExt.get('shx') as any,
            prj: byExt.get('prj') as any,
            cpg: byExt.get('cpg') as any,
        });
        return bboxFromGeoJSON(geojson, shpFile.name);
    }

    throw new ExtentFileError(
        'unsupported',
        '不支持的文件格式：请上传 GeoJSON / KML / KMZ / Shapefile（.shp 需连同 .dbf/.prj 一起选择）',
    );
}
