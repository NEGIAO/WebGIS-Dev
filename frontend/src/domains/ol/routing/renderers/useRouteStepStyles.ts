import { Style } from 'ol/style';
import { createStyleDocument, getPreset, resolvePresentation } from '@common/portrayal';
import type { LabelSpec, SymbolSpec } from '@common/portrayal/types';
import { readThemeToken } from '@common/utils/themeTokens';
import { compileOlGeometry, compileOlLabel } from '@ol/services/portrayal/olPresentationCompiler';

const BUS_STEP_COLOR_PALETTE = [
    readThemeToken('--route-blue', 'rgb(59, 130, 246)'),
    readThemeToken('--route-emerald', 'rgb(16, 185, 129)'),
    readThemeToken('--route-violet', 'rgb(139, 92, 246)'),
    readThemeToken('--route-amber', 'rgb(245, 158, 11)'),
    readThemeToken('--route-pink', 'rgb(236, 72, 153)'),
    readThemeToken('--route-cyan', 'rgb(6, 182, 212)'),
];

const DRIVE_STEP_COLOR_PALETTE = [
    readThemeToken('--route-emerald', 'rgb(16, 185, 129)'),
    readThemeToken('--route-sky', 'rgb(14, 165, 233)'),
    readThemeToken('--route-amber', 'rgb(245, 158, 11)'),
    readThemeToken('--route-violet', 'rgb(139, 92, 246)'),
    readThemeToken('--route-red', 'rgb(239, 68, 68)'),
    readThemeToken('--route-teal', 'rgb(20, 184, 166)'),
];

/**
 * 路线步骤样式功能库
 * 职责：公交/驾车步骤样式生成与缓存，不关心业务数据来源。
 */
export function createRouteStepStyles() {
    const MAX_CACHE_SIZE = 200; // [C9] 样式缓存上限
    const styleCache = new globalThis.Map<string, Style>();

    // [C9] 缓存超出上限时清理最旧的条目（Map 迭代顺序即插入顺序）
    function evictIfNeeded() {
        if (styleCache.size > MAX_CACHE_SIZE) {
            const evictCount = styleCache.size - MAX_CACHE_SIZE;
            const keys = styleCache.keys();
            for (let i = 0; i < evictCount; i++) {
                const key = keys.next().value;
                if (key !== undefined) styleCache.delete(key);
            }
        }
    }

    /** 统一编译路线符号，颜色解析/alpha 合成复用适配器，兼容 #fff 和 CSS 颜色。 */
    const geometryStyle = (symbol: Partial<SymbolSpec>): Style => compileOlGeometry(resolvePresentation(
        createStyleDocument({ sourcePolicy: 'replace', ...symbol, casingWidth: 0 }, 'route'),
    ))[0];

    /** 将外部步骤号规范为有限非负整数，避免分数/NaN 索引取得 undefined 颜色。 */
    const normalizedIndex = (value: unknown): number => Number.isFinite(Number(value)) ? Math.abs(Math.trunc(Number(value))) : 0;

    const getBusStepColor = (stepIndex: any) => {
        const idx = normalizedIndex(stepIndex) % BUS_STEP_COLOR_PALETTE.length;
        return BUS_STEP_COLOR_PALETTE[idx];
    };

    const getDriveStepColor = (stepIndex: any) => {
        const idx = normalizedIndex(stepIndex) % DRIVE_STEP_COLOR_PALETTE.length;
        return DRIVE_STEP_COLOR_PALETTE[idx];
    };

    const getBusStepStyle = (stepIndex: any, isWalk = false, isActive = false) => {
        const normalizedStep = normalizedIndex(stepIndex);
        const key = `${normalizedStep}_${isWalk ? 'walk' : 'transit'}_${isActive ? 'active' : 'normal'}`;
        if (styleCache.has(key)) return styleCache.get(key);

        const baseColor = getBusStepColor(normalizedStep);
        const style = geometryStyle({
            strokeColor: baseColor,
            strokeOpacity: isWalk ? isActive ? .9 : .6 : isActive ? 1 : .88,
            strokeWidth: isActive ? (isWalk ? 6 : 7) : isWalk ? 4 : 5,
            lineDash: isWalk ? 'dash' : 'solid',
        });

        styleCache.set(key, style);
        evictIfNeeded();
        return style;
    };

    const getBusStepPointStyle = (
        stepIndex: number | string,
        markerRole = 'segment-start',
        isActive = false,
        stationName = '',
    ) => {
        const normalizedStep = normalizedIndex(stepIndex);
        const role = markerRole === 'segment-end' ? 'segment-end' : 'segment-start';

        const baseColor = getBusStepColor(normalizedStep);
        const labelText = String(stationName || '').trim();
        const key = `point:${normalizedStep}:${role}:${isActive}:${labelText}`;
        const cached = styleCache.get(key);
        if (cached) return cached;
        const style = geometryStyle({
            pointRadius: isActive ? 7 : 5, fillColor: baseColor,
            fillOpacity: role === 'segment-end' ? isActive ? 1 : .88 : isActive ? .9 : .72,
            strokeColor: 'white', strokeWidth: 2,
        });
        if (labelText) {
            const label: LabelSpec = { ...getPreset('route').label, enabled: true, offsetY: role === 'segment-end' ? -14 : 14,
                fontWeight: isActive ? 'bold' : 'normal', fontSize: isActive ? 12 : 11 };
            style.setText(compileOlLabel(label, labelText).getText());
        }
        styleCache.set(key, style);
        evictIfNeeded();
        return style;
    };

    const getDriveStepStyle = (stepIndex = 0, isActive = false, isStepSegment = false) => {
        if (!isStepSegment) {
            const key = 'drive_overview';
            if (styleCache.has(key)) return styleCache.get(key);

            const style = geometryStyle({ strokeColor: 'rgb(5,150,105)', strokeOpacity: .35, strokeWidth: 4 });

            styleCache.set(key, style);
            evictIfNeeded();
            return style;
        }

        const normalizedStep = normalizedIndex(stepIndex);
        const key = `drive_step_${normalizedStep}_${isActive ? 'active' : 'normal'}`;
        if (styleCache.has(key)) return styleCache.get(key);

        const style = geometryStyle({ strokeColor: getDriveStepColor(normalizedStep), strokeOpacity: isActive ? .98 : .9, strokeWidth: isActive ? 8 : 6 });

        styleCache.set(key, style);
        evictIfNeeded();
        return style;
    };

    const clearRouteStepStyleCache = () => {
        styleCache.clear();
    };

    return {
        getBusStepStyle,
        getBusStepPointStyle,
        getDriveStepStyle,
        clearRouteStepStyleCache,
    };
}
