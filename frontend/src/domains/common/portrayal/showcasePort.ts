/**
 * 双引擎符号模板实景预览端口注册表 + 3×3 WGS-84 样板数据生成器
 *
 * 职责：
 * - 解耦 common UI 预览控制器与 OpenLayers / Cesium 引擎实现（遵守领域单向依赖门禁）；
 * - 构造确定性的 3×3 制图样板网格（每格含 1 面 + 1 线 + 1 点，含中英文+数值标注），
 *   使双引擎在完全相同的地理坐标下呈现全部 9 套点线面与 4 套标注实景对比。
 */

import { CARTOGRAPHIC_SYMBOL_TEMPLATES, type CartographicFontId, type LabelPresetId } from './symbolTemplates';

export type ShowcaseEngine = 'openlayers' | 'cesium';

export interface ShowcaseLoadOptions {
    /** 要展示的模板 ID 列表（为空时默认全部 9 套） */
    templateIds?: string[];
    /** 当前选中的标注组合模板 ID */
    labelPresetId: LabelPresetId;
    /** 可选覆盖字体方案 ID（缺省使用标注模板默认搭配字体） */
    fontId?: CartographicFontId;
    /** 是否加载后自动飞向/缩放到样板区域 */
    fitView: boolean;
}

export interface PortrayalShowcasePort {
    engine: ShowcaseEngine;
    isReady: () => boolean;
    loadShowcase: (options: ShowcaseLoadOptions) => Promise<string | null>;
    updateShowcase: (options: Omit<ShowcaseLoadOptions, 'fitView'>) => Promise<boolean>;
    clearShowcase: () => Promise<boolean>;
    isLoaded: () => boolean;
    getLayerId: () => string | null;
}

export interface ShowcaseSampleFeature {
    id: string;
    templateId: string;
    geometryType: 'Polygon' | 'LineString' | 'Point';
    label: string;
    subtitle: string;
    coordinates: number[] | number[][] | number[][][];
}

/** 预览样板默认中心点（北京奥林匹克森林公园一带，WGS-84，浅色电子图与卫星影像均有丰富地物参照）。 */
export const SHOWCASE_DEFAULT_CENTER: readonly [number, number] = [116.391, 39.998];

/** 预览图层统一名称（双引擎 TOC 显示一致）。 */
export const SHOWCASE_LAYER_NAME = '符号模板实景预览（9套）';

const ports = new Map<ShowcaseEngine, PortrayalShowcasePort>();
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) {
        try {
            listener();
        } catch (error) {
            console.error('[portrayal-showcase] subscriber failed', error);
        }
    }
}

/** 注册引擎侧预览端口，返回卸载清理函数。 */
export function registerPortrayalShowcasePort(port: PortrayalShowcasePort): () => void {
    ports.set(port.engine, port);
    notify();
    return () => {
        if (ports.get(port.engine) !== port) return;
        ports.delete(port.engine);
        notify();
    };
}

/** 获取指定引擎的预览端口。 */
export function getPortrayalShowcasePort(engine: ShowcaseEngine): PortrayalShowcasePort | null {
    return ports.get(engine) ?? null;
}

/** 订阅预览端口注册或状态变更。 */
export function subscribePortrayalShowcase(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** 供引擎端口在加载/移除预览层后主动刷新 UI 状态。 */
export function notifyPortrayalShowcaseChanged(): void {
    notify();
}

/**
 * 构造 3×3 制图样板要素集（WGS-84）。
 * 每套模板占据一个清晰独立的网格单元，内部包含：
 * - Polygon（圆润切角六边形地块，检验填充透明度与描边/衬线层次）
 * - LineString（穿行折线，检验主线宽、外衬线与实/虚/点划线）
 * - Point（高清晰度点符号，检验 Canvas 2D 锚点与标注外缘安全偏移）
 *
 * @param templateIds 筛选的模板 ID 列表（省略时输出全部 9 套）
 * @param center 网格中心 WGS-84 坐标 [lon, lat]
 */
export function buildShowcaseSamples(
    templateIds?: string[],
    center: readonly [number, number] = SHOWCASE_DEFAULT_CENTER,
): ShowcaseSampleFeature[] {
    const selected = templateIds?.length
        ? CARTOGRAPHIC_SYMBOL_TEMPLATES.filter((tpl) => templateIds.includes(tpl.id))
        : [...CARTOGRAPHIC_SYMBOL_TEMPLATES];
    const [centerLon, centerLat] = center;
    const stepLon = 0.022;
    const stepLat = 0.016;
    const features: ShowcaseSampleFeature[] = [];

    selected.forEach((tpl, idx) => {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const cx = centerLon + (col - 1) * stepLon;
        const cy = centerLat + (1 - row) * stepLat;
        const order = String(idx + 1).padStart(2, '0');

        // 1. 面要素：略带切角的制图样板多边形
        const dx = 0.0052;
        const dy = 0.0034;
        const polygonRing: number[][] = [
            [cx - dx * 0.85, cy + dy],
            [cx + dx * 0.72, cy + dy * 0.92],
            [cx + dx, cy + dy * 0.12],
            [cx + dx * 0.82, cy - dy],
            [cx - dx * 0.70, cy - dy * 0.88],
            [cx - dx, cy - dy * 0.15],
            [cx - dx * 0.85, cy + dy],
        ];
        features.push({
            id: `showcase:${tpl.id}:polygon`,
            templateId: tpl.id,
            geometryType: 'Polygon',
            label: `${order} ${tpl.name} · ${tpl.enName}`,
            subtitle: tpl.category,
            coordinates: [polygonRing],
        });

        // 2. 线要素：横贯地块下侧的微弯路径，便于观察外衬线与虚线
        const lineCoords: number[][] = [
            [cx - dx * 1.05, cy - dy * 0.55],
            [cx - dx * 0.25, cy - dy * 0.12],
            [cx + dx * 0.35, cy - dy * 0.42],
            [cx + dx * 1.08, cy + dy * 0.05],
        ];
        features.push({
            id: `showcase:${tpl.id}:line`,
            templateId: tpl.id,
            geometryType: 'LineString',
            label: `${tpl.name} 走廊 ${(1.4 + idx * 0.3).toFixed(1)}km`,
            subtitle: tpl.line.lineDash,
            coordinates: lineCoords,
        });

        // 3. 点要素：位于地块中上部，与面/线标签自然错开，便于检验点外缘安全偏移
        features.push({
            id: `showcase:${tpl.id}:point`,
            templateId: tpl.id,
            geometryType: 'Point',
            label: `${order} ${tpl.name} · ${tpl.point.archetype.toUpperCase()}`,
            subtitle: tpl.enName,
            coordinates: [cx - dx * 0.12, cy + dy * 0.36],
        });
    });

    return features;
}

/** 计算样板集整体 WGS-84 外包框 [minLon, minLat, maxLon, maxLat]。 */
export function computeShowcaseBounds(samples: ShowcaseSampleFeature[]): [number, number, number, number] {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const visit = (coord: number[]) => {
        if (coord[0] < minLon) minLon = coord[0];
        if (coord[0] > maxLon) maxLon = coord[0];
        if (coord[1] < minLat) minLat = coord[1];
        if (coord[1] > maxLat) maxLat = coord[1];
    };
    for (const sample of samples) {
        if (sample.geometryType === 'Point') visit(sample.coordinates as number[]);
        else if (sample.geometryType === 'LineString') (sample.coordinates as number[][]).forEach(visit);
        else (sample.coordinates as number[][][])[0]?.forEach(visit);
    }
    if (!Number.isFinite(minLon)) {
        return [SHOWCASE_DEFAULT_CENTER[0] - 0.02, SHOWCASE_DEFAULT_CENTER[1] - 0.015, SHOWCASE_DEFAULT_CENTER[0] + 0.02, SHOWCASE_DEFAULT_CENTER[1] + 0.015];
    }
    return [minLon, minLat, maxLon, maxLat];
}
