/**
 * 地图样式常量与公共交互表达入口（统一委托给 common/portrayal + olPresentationCompiler）。
 * 不再在此手写 new Style / Fill / Stroke / CircleStyle。
 */
import {
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    createStyleDocument,
    createTemplatePresentation,
    getCartographicSymbolTemplate,
    resolvePresentation,
    toLegacyStyleConfig,
} from '@common/portrayal';
import type { SymbolSpec } from '@common/portrayal/types';
import { readThemeToken } from '@common/utils/themeTokens';
import { compileOlGeometry } from '@ol/services/portrayal/olPresentationCompiler';

/** 从 9 套精修点线面模板投影为兼容旧字段对象，并保留旧键名别名以防外部调用断链。 */
function templateToLegacy(templateId: string) {
    const tpl = getCartographicSymbolTemplate(templateId);
    const presentation = createTemplatePresentation(tpl.id);
    return {
        ...toLegacyStyleConfig(presentation),
        fillColor: tpl.polygon.fillColor,
        fillOpacity: tpl.polygon.fillOpacity,
        strokeColor: tpl.polygon.strokeColor,
        strokeWidth: tpl.polygon.strokeWidth,
        pointRadius: Math.max(5, Math.round(tpl.point.sizePx / 4)),
        presentation,
    };
}

export const STYLE_TEMPLATES: Record<string, ReturnType<typeof templateToLegacy>> = Object.fromEntries(
    CARTOGRAPHIC_SYMBOL_TEMPLATES.map((tpl) => [tpl.id, templateToLegacy(tpl.id)]),
);

function compileSymbol(symbol: Partial<SymbolSpec>, presetId = 'default') {
    const resolved = resolvePresentation(
        createStyleDocument({ sourcePolicy: 'replace', ...symbol }, presetId),
    );
    return compileOlGeometry(resolved)[0];
}

/** 创建地图交互样式对象（绘制、用户定位、公交起终点、天气选点、路线），统一由编译器生成。 */
export function createMapStylesObject() {
    return {
        draw: compileSymbol({
            fillColor: readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'),
            fillOpacity: 0.2,
            strokeColor: readThemeToken('--map-draw-stroke', 'rgb(255, 204, 51)'),
            strokeWidth: 2,
            pointRadius: 7,
            casingWidth: 0,
        }, 'draw'),
        userPoint: compileSymbol({
            fillColor: readThemeToken('--map-user-blue', 'rgb(30, 144, 255)'),
            fillOpacity: 1,
            strokeColor: readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'),
            strokeWidth: 2,
            pointRadius: 8,
            pointArchetype: undefined,
            casingWidth: 0,
        }),
        userAccuracy: compileSymbol({
            fillColor: readThemeToken('--map-user-blue', 'rgb(30, 144, 255)'),
            fillOpacity: 0.12,
            strokeColor: 'rgba(30,144,255,0.3)',
            strokeWidth: 1,
            casingWidth: 0,
        }),
        busStart: compileSymbol({
            fillColor: readThemeToken('--map-bus-start', 'rgb(34, 197, 94)'),
            fillOpacity: 1,
            strokeColor: readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'),
            strokeWidth: 2,
            pointRadius: 8,
            casingWidth: 0,
        }),
        busEnd: compileSymbol({
            fillColor: readThemeToken('--map-bus-end', 'rgb(239, 68, 68)'),
            fillOpacity: 1,
            strokeColor: readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'),
            strokeWidth: 2,
            pointRadius: 8,
            casingWidth: 0,
        }),
        weatherPick: compileSymbol({
            fillColor: readThemeToken('--map-weather-pick', 'rgb(14, 165, 233)'),
            fillOpacity: 1,
            strokeColor: readThemeToken('--map-surface-white', 'rgb(255, 255, 255)'),
            strokeWidth: 2,
            pointRadius: 8,
            casingWidth: 0,
        }),
        busRouteTransit: compileSymbol({
            strokeColor: readThemeToken('--map-bus-transit', 'rgb(37, 99, 235)'),
            strokeWidth: 4,
            lineCap: 'round',
            lineJoin: 'round',
            casingWidth: 0,
        }, 'route'),
        busRouteWalk: compileSymbol({
            strokeColor: readThemeToken('--map-bus-walk', 'rgb(107, 114, 128)'),
            strokeWidth: 3,
            lineDash: 'dash',
            lineCap: 'round',
            lineJoin: 'round',
            casingWidth: 0,
        }, 'route'),
        driveRoute: compileSymbol({
            strokeColor: 'rgba(34, 197, 94, 0.8)',
            strokeWidth: 6,
            lineCap: 'round',
            lineJoin: 'round',
            casingWidth: 0,
        }, 'route'),
    };
}

/** 搜索结果默认样式（预警红水滴/点标记 + 浅底光晕标注）。 */
export const SEARCH_RESULT_STYLE = templateToLegacy('alert_red');

/** 搜索 AOI 结果样式（科技青面边界 + 标注）。 */
export const SEARCH_AOI_STYLE = templateToLegacy('future_cyan');
