/**
 * 点符号 → PNG 图标（KMZ 打包专用，引擎中立 Canvas 2D）
 *
 * 职责：把统一 SymbolSpec 的点符号渲染为 PNG data URL，供 KMZ 以相对路径
 * Icon href 携带，使 Google Earth / QGIS 等第三方软件看到与本系统一致的点形/图标。
 *
 * 口径对齐：
 * - dot / pin / diamond / badge 复用 `symbolForge.forgePointSymbol`，参数与
 *   `olPresentationCompiler.compileImage` 完全一致（白描边、fillColor 28% 光晕、
 *   sizePx = iconSize || max(18, pointRadius*3.5)），保证跨软件视觉保真。
 * - circle / square / triangle / diamond / star 以 Canvas 镜像 OL RegularShape
 *   语义（points / radius / radius2 / angle / rotation）。
 *
 * 边界：不持有 OL / Cesium 对象；无 DOM 环境安全降级返回 null。
 */

import type { SymbolSpec } from './types';
import { forgePointSymbol } from './symbolForge';
import { cssColorWithAlpha } from './kmlStyleExchange';

/** 渲染产物：data URL + 逻辑尺寸 + 归一化锚点（top-origin，0.5 居中）。 */
export interface RenderedSymbolIcon {
    dataUrl: string;
    width: number;
    height: number;
    anchorX: number;
    anchorY: number;
}

const DPR = 2;

/**
 * 功能：渲染点符号为 PNG。
 * 参数：symbol —— 有效符号（resolvePresentation 结果）。
 * 返回：RenderedSymbolIcon；http(s)/blob 图标（交由打包器处理）或无 DOM 时返回 null。
 * 核心逻辑：iconUrl(data:) 直接透传；archetype 走 SymbolForge；其余按几何形状 Canvas 绘制。
 */
export function renderPointSymbolIcon(symbol: SymbolSpec): RenderedSymbolIcon | null {
    if (typeof document === 'undefined') return null;

    if (symbol.iconUrl) {
        if (/^data:image\//i.test(symbol.iconUrl)) {
            const size = Math.max(1, symbol.iconSize || 32);
            return { dataUrl: symbol.iconUrl, width: size, height: size, anchorX: 0.5, anchorY: 0.5 };
        }
        // http(s) 保留外链、blob 由打包器 fetch 取字节，这里不渲染。
        return null;
    }

    if (symbol.pointArchetype) {
        const forged = forgePointSymbol({
            archetype: symbol.pointArchetype,
            emblem: symbol.pointEmblem ?? 'none',
            fillColor: symbol.fillColor,
            strokeColor: '#FFFFFF',
            strokeWidth: Math.min(3, Math.max(1.5, symbol.strokeWidth || 2)),
            haloColor: cssColorWithAlpha(symbol.fillColor, 0.28),
            sizePx: symbol.iconSize || Math.max(18, symbol.pointRadius * 3.5),
        });
        if (!forged.dataUrl) return null;
        return {
            dataUrl: forged.dataUrl,
            width: forged.width,
            height: forged.height,
            anchorX: forged.anchorX,
            anchorY: forged.anchorY,
        };
    }

    return renderShapeIcon(symbol);
}

/**
 * 功能：Canvas 绘制基础几何点形（镜像 OL RegularShape）。
 * 参数：symbol —— 含 pointShape / pointRadius / 颜色 / 旋转。
 * 返回：PNG 产物；上下文不可用返回 null。
 */
function renderShapeIcon(symbol: SymbolSpec): RenderedSymbolIcon | null {
    const radius = Math.max(1, symbol.pointRadius || 6);
    const stroke = Math.max(0, symbol.strokeWidth || 0);
    const pad = Math.max(2, stroke + 2);
    const logical = Math.ceil((radius + pad) * 2);
    const canvas = document.createElement('canvas');
    canvas.width = logical * DPR;
    canvas.height = logical * DPR;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(DPR, DPR);

    const cx = logical / 2;
    const cy = logical / 2;
    const rotation = ((symbol.rotation || 0) * Math.PI) / 180;
    const fill = cssColorWithAlpha(symbol.fillColor, symbol.fillOpacity);
    const strokeColor = cssColorWithAlpha(symbol.strokeColor, symbol.strokeOpacity);

    ctx.beginPath();
    if (symbol.pointShape === 'circle') {
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    } else {
        const points = symbol.pointShape === 'triangle' ? 3 : symbol.pointShape === 'star' ? 5 : 4;
        const inner = symbol.pointShape === 'star' ? radius * 0.45 : radius;
        const angle = symbol.pointShape === 'square' ? Math.PI / 4 : 0;
        const total = symbol.pointShape === 'star' ? points * 2 : points;
        for (let i = 0; i < total; i += 1) {
            const r = symbol.pointShape === 'star' && i % 2 === 1 ? inner : radius;
            const theta = rotation - Math.PI / 2 + angle + (i * 2 * Math.PI) / total;
            const x = cx + r * Math.cos(theta);
            const y = cy + r * Math.sin(theta);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.closePath();
    }

    if (symbol.fillOpacity > 0) {
        ctx.fillStyle = fill;
        ctx.fill();
    }
    if (stroke > 0) {
        ctx.lineWidth = stroke;
        ctx.strokeStyle = strokeColor;
        ctx.lineJoin = 'round';
        ctx.stroke();
    }

    return { dataUrl: canvas.toDataURL('image/png'), width: logical, height: logical, anchorX: 0.5, anchorY: 0.5 };
}