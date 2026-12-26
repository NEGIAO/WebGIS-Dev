/**
 * 路线规划结果图层的默认 StyleDocument 覆写模板（纯文档、不依赖 OL / Cesium）。
 *
 * 设计原则：
 * - 基于统一 `StyleDocument` 协议在预设模板（preset `default`）之上覆写 `renderer.rules`、
 *   图层标注字段 `labelText` 与方向箭头的逐要素 `featureOverrides.rotation`；
 * - `symbolOverrides` 保持为空：统一解析顺序是 preset → rule.symbol → symbolOverrides → feature.symbol，
 *   若在 `symbolOverrides` 写全局颜色/宽度会把所有规则盖掉；
 * - 业务要素只携带 `routeRole`、`legKind`、`trafficLevel`、`labelText` 等业务属性，
 *   不预烘焙任何私有 Style；标注默认取 `labelText`（非标注要素同时由规则 `labelVisibility: 'off'` 关闭）；
 * - 不设置 `label.placement: 'line'`：三维 `linePlacement` 能力为 `unsupported`，会让
 *   `updatePresentation` 以 `CAPABILITY_UNSUPPORTED` 拒绝用户在三维对路线图层做的任意样式编辑。
 *   默认 `'point'` 在 OL 与 Cesium 中均取线中点锚点，双端一致可编辑可切换。
 * - 颜色统一写 `rgb(...)` 字符串，避免 UI 约定门禁的 hex 棘轮膨胀。
 */

import driveArrowIconUrl from '@/assets/icons/route-arrow-drive.svg';
import rideArrowIconUrl from '@/assets/icons/route-arrow-ride.svg';
import walkArrowIconUrl from '@/assets/icons/route-arrow-walk.svg';
import { createStyleDocument } from './documents';
import type { Expression, LabelSpec, PresentationOverride, RendererRule, StyleDocument, SymbolSpec } from './types';

/** 路线业务要素上供默认标注字段名称（写入 label.field，用户可在标注页签改选其它字段） */
export const ROUTE_LABEL_FIELD = 'labelText';
/** 方向箭头逐要素覆盖键前缀（重规划时按此前缀替换箭头角度，不动用户其它要素覆盖） */
export const ROUTE_ARROW_FEATURE_PREFIX = 'route-arrow-';

const WHITE = 'rgb(255, 255, 255)';
const DARK_TEXT = 'rgb(31, 41, 55)';

function eq(field: string, value: string): Expression {
    return { op: '==', left: { op: 'get', field }, right: { op: 'literal', value } };
}

function legFilter(kind: string): Expression {
    return { op: 'all', args: [eq('routeRole', 'leg'), eq('legKind', kind)] };
}

function arrowFilter(kind: string): Expression {
    return { op: 'all', args: [eq('routeRole', 'arrow'), eq('legKind', kind)] };
}

function trafficFilter(level: string): Expression {
    return { op: 'all', args: [eq('routeRole', 'traffic'), eq('trafficLevel', level)] };
}

/** 分方式主线规则（互斥条件，rule.title 供规则编辑器中文列表展示） */
function buildLegRules(): RendererRule[] {
    const casing = { casingColor: WHITE, casingWidth: 2 };
    return [
        {
            id: 'route-leg-drive',
            title: '驾车路线',
            filter: legFilter('drive'),
            symbol: { strokeColor: 'rgb(37, 99, 235)', strokeWidth: 7, strokeOpacity: 0.95, lineDash: 'solid', ...casing },
            labelVisibility: 'off',
        },
        {
            id: 'route-leg-ride',
            title: '骑行路线',
            filter: legFilter('ride'),
            symbol: { strokeColor: 'rgb(16, 185, 129)', strokeWidth: 5, strokeOpacity: 0.95, lineDash: 'solid', ...casing },
            labelVisibility: 'off',
        },
        {
            id: 'route-leg-walk',
            title: '步行路线',
            filter: legFilter('walk'),
            symbol: { strokeColor: 'rgb(107, 114, 128)', strokeWidth: 4, strokeOpacity: 0.95, lineDash: 'dash', ...casing },
            labelVisibility: 'off',
        },
        {
            id: 'route-leg-bus',
            title: '公交线路',
            filter: legFilter('bus'),
            symbol: { strokeColor: 'rgb(245, 158, 11)', strokeWidth: 6, strokeOpacity: 0.95, lineDash: 'solid', ...casing },
            label: { offsetY: -14, fontSize: 12, fontWeight: 'bold', color: 'rgb(180, 83, 9)', haloColor: WHITE, haloWidth: 3 },
        },
        {
            id: 'route-leg-subway',
            title: '地铁线路',
            filter: legFilter('subway'),
            symbol: { strokeColor: 'rgb(139, 92, 246)', strokeWidth: 8, strokeOpacity: 0.96, lineDash: 'solid', casingColor: WHITE, casingWidth: 2.5 },
            label: { offsetY: -15, fontSize: 12, fontWeight: 'bold', color: 'rgb(109, 40, 217)', haloColor: WHITE, haloWidth: 3 },
        },
        {
            id: 'route-leg-railway',
            title: '铁路线路',
            filter: legFilter('railway'),
            symbol: { strokeColor: 'rgb(71, 85, 105)', strokeWidth: 5, strokeOpacity: 0.95, lineDash: 'dash-dot', ...casing },
            label: { offsetY: -14, fontSize: 12, fontWeight: 'bold', color: 'rgb(51, 65, 85)', haloColor: WHITE, haloWidth: 3 },
        },
    ];
}

function buildTrafficRules(): RendererRule[] {
    const levels: Array<[string, string, string]> = [
        ['smooth', '路况畅通', 'rgb(34, 197, 94)'],
        ['slow', '路况缓行', 'rgb(234, 179, 8)'],
        ['congested', '路况拥堵', 'rgb(239, 68, 68)'],
        ['severe', '严重拥堵', 'rgb(153, 27, 27)'],
        ['unknown', '路况未知', 'rgb(156, 163, 175)'],
    ];
    return levels.map(([level, title, strokeColor]) => ({
        id: `route-traffic-${level}`,
        title,
        filter: trafficFilter(level),
        symbol: { strokeColor, strokeWidth: 4, strokeOpacity: 0.96, lineDash: 'solid', casingWidth: 0 },
        labelVisibility: 'off',
    }));
}

function buildPointRules(): RendererRule[] {
    const labelBase: Partial<LabelSpec> = { color: DARK_TEXT, haloColor: WHITE, haloWidth: 3 };
    const markerSymbol = (color: string, width: number, radius: number): Partial<SymbolSpec> => ({
        pointShape: 'circle', pointRadius: radius, fillColor: color, fillOpacity: 1,
        strokeColor: WHITE, strokeOpacity: 1, strokeWidth: width,
    });
    const arrowSymbol = (iconUrl: string, borderColor: string, iconSize = 22): Partial<SymbolSpec> => ({
        iconUrl, iconSize, fillOpacity: 1, strokeColor: borderColor, strokeOpacity: 1, rotation: 0,
    });
    return [
        {
            id: 'route-arrow-drive',
            title: '驾车方向箭头',
            filter: arrowFilter('drive'),
            symbol: arrowSymbol(driveArrowIconUrl, 'rgb(37, 99, 235)', 22),
            labelVisibility: 'off',
        },
        {
            id: 'route-arrow-ride',
            title: '骑行方向箭头',
            filter: arrowFilter('ride'),
            symbol: arrowSymbol(rideArrowIconUrl, 'rgb(16, 185, 129)', 20),
            labelVisibility: 'off',
        },
        {
            id: 'route-arrow-walk',
            title: '步行方向箭头',
            filter: arrowFilter('walk'),
            symbol: arrowSymbol(walkArrowIconUrl, 'rgb(107, 114, 128)', 20),
            labelVisibility: 'off',
        },
        {
            id: 'route-via',
            title: '途经站',
            filter: eq('routeRole', 'via'),
            symbol: {
                pointShape: 'circle', pointRadius: 3.5, fillColor: WHITE, fillOpacity: 1,
                strokeColor: 'rgb(107, 114, 128)', strokeOpacity: 1, strokeWidth: 1.5,
            },
            labelVisibility: 'off',
        },
        {
            id: 'route-waypoint',
            title: '驾车途经点',
            filter: { op: 'all', args: [eq('routeRole', 'stop'), eq('stopRole', 'waypoint')] },
            symbol: markerSymbol('rgb(245, 158, 11)', 2, 6),
            label: { ...labelBase, offsetY: -15, fontSize: 11, fontWeight: 'bold', color: 'rgb(146, 64, 14)' },
        },
        {
            id: 'route-stop',
            title: '上车站与换乘站',
            filter: eq('routeRole', 'stop'),
            symbol: {
                pointShape: 'circle', pointRadius: 5, fillColor: WHITE, fillOpacity: 1,
                strokeColor: 'rgb(245, 158, 11)', strokeOpacity: 1, strokeWidth: 2,
            },
            label: { ...labelBase, offsetY: -14, fontSize: 11 },
        },
        {
            id: 'route-start',
            title: '起点',
            filter: eq('routeRole', 'start'),
            symbol: markerSymbol('rgb(16, 185, 129)', 2, 7),
            label: { ...labelBase, offsetY: -16, fontSize: 12, fontWeight: 'bold', color: 'rgb(6, 95, 70)' },
        },
        {
            id: 'route-end',
            title: '终点',
            filter: eq('routeRole', 'end'),
            symbol: markerSymbol('rgb(239, 68, 68)', 2, 7),
            label: { ...labelBase, offsetY: -16, fontSize: 12, fontWeight: 'bold', color: 'rgb(153, 27, 27)' },
        },
    ];
}

/** 输入叠加层规则（避让区域、避让绘制草稿及顶点编号，二三维统一符号） */
function buildOverlayRules(): RendererRule[] {
    return [
        {
            id: 'route-avoid-polygon',
            title: '避让区域',
            filter: eq('routeRole', 'avoid-polygon'),
            symbol: {
                fillColor: 'rgb(239, 68, 68)',
                fillOpacity: 0.22,
                fillPattern: 'hatch',
                strokeColor: 'rgb(220, 38, 38)',
                strokeOpacity: 0.95,
                strokeWidth: 2.5,
                lineDash: 'dash',
                casingWidth: 0,
            },
            label: {
                color: 'rgb(153, 27, 27)',
                fontSize: 12,
                fontWeight: 'bold',
                haloColor: WHITE,
                haloWidth: 3,
                backgroundEnabled: true,
                backgroundColor: 'rgba(255, 255, 255, 0.9)',
                borderColor: 'rgba(220, 38, 38, 0.45)',
                borderWidth: 1,
                borderRadius: 6,
                paddingX: 6,
                paddingY: 3,
                declutter: false,
            },
        },
        {
            id: 'route-avoid-draft',
            title: '避让绘制草稿',
            filter: eq('routeRole', 'avoid-draft'),
            symbol: {
                fillColor: 'rgb(249, 115, 22)',
                fillOpacity: 0.16,
                fillPattern: 'solid',
                strokeColor: 'rgb(234, 88, 12)',
                strokeOpacity: 0.95,
                strokeWidth: 2.2,
                lineDash: 'dot',
                casingWidth: 0,
            },
            labelVisibility: 'off',
        },
        {
            id: 'route-avoid-draft-vertex',
            title: '避让草稿顶点',
            filter: eq('routeRole', 'avoid-draft-vertex'),
            symbol: {
                pointShape: 'circle',
                pointRadius: 5.5,
                fillColor: WHITE,
                fillOpacity: 1,
                strokeColor: 'rgb(234, 88, 12)',
                strokeOpacity: 1,
                strokeWidth: 2.2,
                casingWidth: 0,
            },
            label: {
                offsetY: -14,
                fontSize: 11,
                fontWeight: 'bold',
                color: 'rgb(194, 65, 12)',
                haloColor: WHITE,
                haloWidth: 3,
                declutter: false,
            },
        },
    ];
}

function buildArrowFeatureOverrides(arrowRotations: Record<string, number>): Record<string, PresentationOverride> {
    const entries: Array<[string, PresentationOverride]> = [];
    for (const [id, rotation] of Object.entries(arrowRotations || {})) {
        if (!id || !Number.isFinite(rotation)) continue;
        entries.push([id, { symbol: { rotation: Math.round(rotation * 100) / 100 } }]);
    }
    return Object.fromEntries(entries);
}

/**
 * 生成默认路线表达文档：基于 `default` 预设模板 + 规则/标注/箭头朝向覆写。
 */
export function createRouteStyleDocument(
    options: { labelEnabled?: boolean; arrowRotations?: Record<string, number> } = {},
): StyleDocument {
    return createStyleDocument(
        {
            schemaVersion: 1,
            preset: { id: 'default' },
            sourcePolicy: 'replace',
            renderer: {
                type: 'rules',
                rules: [...buildLegRules(), ...buildTrafficRules(), ...buildPointRules(), ...buildOverlayRules()],
                defaultSymbol: { strokeColor: 'rgb(37, 99, 235)', strokeWidth: 5, casingColor: WHITE, casingWidth: 1.5 },
            },
            symbolOverrides: {},
            label: { enabled: options.labelEnabled !== false, field: ROUTE_LABEL_FIELD },
            featureOverrides: buildArrowFeatureOverrides(options.arrowRotations || {}),
        },
        'default',
    );
}

/**
 * 重绘新路线方案时保留用户在统一符号系统（TOC 样式/标注页签）中已提交的定制，
 * 仅替换随几何变化的方向箭头朝向覆盖（`route-arrow-` 前缀），并保留用户其它要素覆盖。
 */
export function mergeRouteStyleDocumentForPlan(
    previous: StyleDocument | null | undefined,
    arrowRotations: Record<string, number>,
): StyleDocument {
    const base = createRouteStyleDocument({ arrowRotations });
    if (!previous || typeof previous !== 'object') return base;

    const preservedFeatureOverrides: Record<string, PresentationOverride> = {};
    for (const [id, override] of Object.entries(previous.featureOverrides || {})) {
        if (!id.startsWith(ROUTE_ARROW_FEATURE_PREFIX)) preservedFeatureOverrides[id] = override;
    }

    return createStyleDocument(
        {
            schemaVersion: 1,
            preset: previous.preset || base.preset,
            sourcePolicy: previous.sourcePolicy || base.sourcePolicy,
            renderer: previous.renderer || base.renderer,
            symbolOverrides: previous.symbolOverrides || {},
            label: { ...base.label, ...(previous.label || {}) },
            featureOverrides: { ...preservedFeatureOverrides, ...base.featureOverrides },
        },
        'default',
    );
}
