/**
 * @file extentFromLayers.ts
 * @description 从地图图层枚举「可作为范围来源」的图层（纯 OL 逻辑，位于 common）。
 *
 * 为什么放在 common 而不是 ol 域：选择器（`ExtentPicker`）位于 common，不能 import
 * `@ol/*` 域模块；但这里只需要 OL **库**能力（`map.getLayers()` / `ol/proj`），
 * 与 ol 域的业务模块无关，因此放在 common 既合规又能被选择器直接调用。
 *
 * 为什么让选择器自己算（而不是由 app 层 provide / 注册表转发）：
 *   两次「候选为空」的返工都源于转发链路——`provide/inject` 在面板链路里静默失效、
 *   模块级注册表也读不到（app 层注册未执行）。选择器自己用 `inject('olMap')` 拿地图
 *   再枚举，只依赖一个**已被框选功能验证过**的通道，链路最短。
 *
 * 口径依据：矢量导入（`useCreateManagedVectorLayer`）、栅格导入与绘制落库
 * （`addManagedLayerRecord`）最终都会 `layer.set('managedLayerId', id)`，
 * 故「地图上带 managedLayerId 的图层」== 「TOC 里的用户图层」。
 */
import { transformExtent } from 'ol/proj';
import type { ExtentTocSource } from './extentFromFile';

export type OlMapLike = {
    getLayers?: () => { getArray?: () => any[] };
    getView?: () => { getProjection?: () => any };
};

/** 从矢量要素几何求并集包围盒 */
export function readVectorExtent(source: any): number[] | null {
    const features = source?.getFeatures?.();
    if (!Array.isArray(features) || !features.length) return null;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let hit = false;

    for (const feature of features) {
        const extent = feature?.getGeometry?.()?.getExtent?.();
        if (
            !Array.isArray(extent)
            || extent.length < 4
            || !extent.slice(0, 4).every((value: any) => Number.isFinite(Number(value)))
        ) {
            continue;
        }
        const [x0, y0, x1, y1] = extent.slice(0, 4).map(Number);
        if (x1 < x0 || y1 < y0) continue;
        if (x0 < minX) minX = x0;
        if (y0 < minY) minY = y0;
        if (x1 > maxX) maxX = x1;
        if (y1 > maxY) maxY = y1;
        hit = true;
    }

    if (!hit || !Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
    return [minX, minY, maxX, maxY];
}

/**
 * 取图层原始 extent。
 *
 * 回退顺序按「可信度」而非「成本」排列：
 *   要素并集 → source.getExtent → layer.getExtent → tileGrid → 图层属性 extent
 *   → 图层 metadata.extent → 传入的 metadata.extent
 *
 * 后三条专为「source 不可用」的图层准备：WebGL 矢量图层、ImageStatic/GeoTIFF
 * 等源的 `getExtent()` 可能缺失或返回 null，此时只能依赖登记时存下的范围。
 */
export function readRawExtent(olLayer: any, metadata?: any): number[] | null {
    const source = olLayer?.getSource?.();

    const fromFeatures = readVectorExtent(source);
    if (fromFeatures) return fromFeatures;

    let layerMeta: any;
    try {
        layerMeta = olLayer?.get?.('metadata');
    } catch {
        layerMeta = null;
    }

    const candidates = [
        source?.getExtent?.(),
        olLayer?.getExtent?.(),
        source?.getTileGrid?.()?.getExtent?.(),
        olLayer?.get?.('extent'),
        layerMeta?.extent,
        metadata?.extent,
    ];
    for (const raw of candidates) {
        if (
            Array.isArray(raw)
            && raw.length >= 4
            && raw.slice(0, 4).every((value: any) => Number.isFinite(Number(value)))
            && Number(raw[2]) > Number(raw[0])
            && Number(raw[3]) > Number(raw[1])
        ) {
            return raw.slice(0, 4).map(Number);
        }
    }
    return null;
}

function looksLikeLonLat(extent: number[]): boolean {
    return (
        Math.abs(extent[0]) <= 180
        && Math.abs(extent[2]) <= 180
        && Math.abs(extent[1]) <= 90
        && Math.abs(extent[3]) <= 90
    );
}

/** 换算到 EPSG:4326（量级自适应，避免错误的投影声明把范围判废） */
export function toExtent4326(
    rawExtent: number[],
    olLayer: any,
    map: OlMapLike,
): [number, number, number, number] | null {
    const source = olLayer?.getSource?.();
    const mapProjection = map?.getView?.()?.getProjection?.();
    const declared = source?.getProjection?.() || mapProjection || 'EPSG:3857';

    const normalize = (extent: any): [number, number, number, number] | null => {
        if (!extent || extent.length < 4) return null;
        const [minLon, minLat, maxLon, maxLat] = Array.from(extent).slice(0, 4).map(Number);
        if (![minLon, minLat, maxLon, maxLat].every(Number.isFinite)) return null;
        if (maxLon <= minLon || maxLat <= minLat) return null;
        if (Math.abs(minLon) > 180 || Math.abs(maxLon) > 180) return null;
        if (Math.abs(minLat) > 90 || Math.abs(maxLat) > 90) return null;
        return [minLon, minLat, maxLon, maxLat];
    };

    if (looksLikeLonLat(rawExtent)) return normalize(rawExtent);

    const declaredText = String(declared || '').toUpperCase();
    const declaredIsLonLat = declaredText.includes('4326') || declaredText.includes('CRS:84');
    const fromProjection = declaredIsLonLat ? (mapProjection || 'EPSG:3857') : declared;

    try {
        return normalize(transformExtent(rawExtent, fromProjection, 'EPSG:4326'));
    } catch {
        return null;
    }
}

/** 是否为「全世界量级」的范围：底图/瓦片图层常见，作为范围来源没有意义 */
function isWorldScale(bbox: number[]): boolean {
    const width = bbox[2] - bbox[0];
    const height = bbox[3] - bbox[1];
    return width >= 300 || height >= 150;
}

/**
 * 枚举地图上可作范围来源的图层。
 *
 * 两级识别，避免「缺少 managedLayerId 就一个都读不到」：
 *   1. **首选**：带 `managedLayerId` 的图层（TOC 受管图层，权威口径）；
 *   2. **兜底**：没有该属性但有名字、且范围不是全世界量级的图层——
 *      覆盖某些未走受管登记路径的绘制/临时图层。
 *
 * 兜底会排除底图：底图/瓦片通常是全世界范围，且无自定义名字。
 *
 * @param map OL 地图实例
 * @param getName 按 id 取显示名（可选），取不到回退图层自身 name/title/label
 */
export interface ExtentSourceDiagnostics {
    /** 受管图层数（带 managedLayerId） */
    managed: number;
    /** 受管图层中「取不到有效范围」的数量 */
    managedWithoutExtent: number;
    /** 受管图层中「范围换算到 4326 失败」的数量 */
    managedWithoutBbox: number;
    /** 被纳入的候选数 */
    picked: number;
}

/** 最近一次枚举的诊断（供界面展示，避免用户去翻控制台） */
export let lastExtentDiagnostics: ExtentSourceDiagnostics = {
    managed: 0,
    managedWithoutExtent: 0,
    managedWithoutBbox: 0,
    picked: 0,
};

export function buildExtentSourcesFromMap(
    map: OlMapLike | null | undefined,
    getName?: (id: string) => string | undefined,
): ExtentTocSource[] {
    // 诊断是模块级共享快照：每次枚举先清零。否则「无地图 / 无图层」的提前返回
    // 会残留上一次计数，选择器空态诊断行显示出与当前状态矛盾的数字。
    lastExtentDiagnostics = { managed: 0, managedWithoutExtent: 0, managedWithoutBbox: 0, picked: 0 };
    if (!map) return [];
    const layers = map.getLayers?.()?.getArray?.() || [];
    if (!layers.length) return [];

    const seen = new Set<string>();
    const sources: ExtentTocSource[] = [];
    let managed = 0;
    let managedWithoutExtent = 0;
    let managedWithoutBbox = 0;

    for (let index = 0; index < layers.length; index += 1) {
        const layer = layers[index];
        const managedId = String(layer?.get?.('managedLayerId') || '').trim();
        // 标注层与几何层共用 managedLayerId，只保留先出现的那层
        if (String(layer?.get?.('zBand') || '') === 'label') continue;

        const isManaged = Boolean(managedId);
        if (isManaged) managed += 1;

        const raw = readRawExtent(layer);
        if (!raw) {
            if (isManaged) managedWithoutExtent += 1;
            continue;
        }

        const bbox = toExtent4326(raw, layer, map);
        if (!bbox) {
            if (isManaged) managedWithoutBbox += 1;
            continue;
        }

        const nameFromLayer = String(
            layer?.get?.('name') || layer?.get?.('title') || layer?.get?.('label') || '',
        ).trim();

        // 兜底路径：无 managedLayerId 时要求「有名字」且「非全世界范围」
        if (!managedId) {
            if (!nameFromLayer) continue;
            if (isWorldScale(bbox)) continue;
        }

        const id = managedId || `layer-${index}`;
        if (seen.has(id)) continue;
        seen.add(id);

        sources.push({
            id,
            label: String(getName?.(id) || nameFromLayer || id),
            bbox,
        });
    }

    lastExtentDiagnostics = {
        managed,
        managedWithoutExtent,
        managedWithoutBbox,
        picked: sources.length,
    };
    return sources;
}
