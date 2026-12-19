/**
 * 高清晰度 Canvas 2D 点符号工坊（SymbolForge）
 *
 * 职责：
 * - 以 DPR=2 在离屏 Canvas 2D 绘制制图级点符号（圆点、水滴针、菱形、徽标），
 *   带外光晕、微投影、高对比描边与内高光细节，供 OpenLayers Icon 与 Cesium Billboard 共享消费。
 * - 使用有界 LRU 缓存避免重复绘制；在无 DOM 的单元测试环境中安全降级返回元数据。
 */

export type PointMarkerArchetype = 'dot' | 'pin' | 'diamond' | 'badge';
export type PointBadgeEmblem = 'none' | 'leaf' | 'alert' | 'node';

export interface ForgedPointSymbolSpec {
    /** 符号形态：圆点 / 水滴针 / 菱形 / 徽标 */
    archetype: PointMarkerArchetype;
    /** 主填充色（CSS 颜色） */
    fillColor: string;
    /** 外描边高对比色 */
    strokeColor: string;
    /** 描边宽度（CSS px） */
    strokeWidth: number;
    /** 外光晕颜色（含透明度） */
    haloColor: string;
    /** 逻辑尺寸（CSS px，含光晕/投影前的核心主体尺寸） */
    sizePx: number;
    /** 徽标内部矢量图形（仅 badge 生效） */
    emblem?: PointBadgeEmblem;
    /** 内部高光/中心点颜色 */
    innerColor?: string;
}

export interface ForgedPointSymbolResult {
    /** PNG data URL（无 Canvas 环境时为空字符串） */
    dataUrl: string;
    /** 逻辑宽度（CSS px，包含外光晕与阴影留白） */
    width: number;
    /** 逻辑高度（CSS px，包含外光晕与阴影留白） */
    height: number;
    /** 归一化水平锚点 [0..1]（0.5 为居中） */
    anchorX: number;
    /** 归一化垂直锚点 [0..1]（0.5 为居中，pin 约为 0.88 指向针尖） */
    anchorY: number;
    /** 从锚点到符号顶边缘的像素距离，供标注计算安全外缘偏移 */
    topClearancePx: number;
}

const MAX_CACHE_ENTRIES = 128;
const DPR = 2;
const forgeCache = new Map<string, ForgedPointSymbolResult>();

/** 构建稳定缓存键，相同视觉参数复用同一份离屏渲染结果。 */
function buildCacheKey(spec: ForgedPointSymbolSpec): string {
    return [
        spec.archetype,
        spec.fillColor,
        spec.strokeColor,
        spec.strokeWidth,
        spec.haloColor,
        spec.sizePx,
        spec.emblem ?? 'none',
        spec.innerColor ?? '',
    ].join('|');
}

/** 写入有界 LRU 缓存，超限时淘汰最早使用的条目。 */
function putCache(key: string, value: ForgedPointSymbolResult): void {
    if (forgeCache.has(key)) forgeCache.delete(key);
    else if (forgeCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = forgeCache.keys().next().value;
        if (oldest !== undefined) forgeCache.delete(oldest);
    }
    forgeCache.set(key, value);
}

/** 计算符号外盒逻辑尺寸与锚点元数据（纯函数，可用于无 DOM 单测与偏移计算）。 */
export function measurePointSymbolLayout(spec: ForgedPointSymbolSpec): Omit<ForgedPointSymbolResult, 'dataUrl'> {
    const pad = Math.max(6, Math.round(spec.sizePx * 0.28));
    if (spec.archetype === 'pin') {
        const width = Math.round(spec.sizePx + pad * 2);
        const height = Math.round(spec.sizePx * 1.28 + pad * 2);
        const tipY = height - pad + 1;
        const anchorY = Number((tipY / height).toFixed(4));
        const topClearancePx = Math.ceil(tipY - pad + 2);
        return { width, height, anchorX: 0.5, anchorY, topClearancePx };
    }
    const box = Math.round(spec.sizePx + pad * 2);
    const topClearancePx = Math.ceil(spec.sizePx / 2 + spec.strokeWidth + 4);
    return { width: box, height: box, anchorX: 0.5, anchorY: 0.5, topClearancePx };
}

/** 绘制带圆角的徽标底盘路径。 */
function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    // Canvas arcTo 在 radius < 0 时抛 IndexSizeError：极端边框/字号组合可能把内框算成负尺寸。
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

/** 在徽标中心绘制简洁矢量图元（非 emoji，跨平台一致）。 */
function drawEmblem(ctx: CanvasRenderingContext2D, emblem: PointBadgeEmblem, cx: number, cy: number, r: number, color: string): void {
    if (emblem === 'none') return;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (emblem === 'leaf') {
        ctx.beginPath();
        ctx.moveTo(cx - r * 0.42, cy + r * 0.42);
        ctx.quadraticCurveTo(cx - r * 0.52, cy - r * 0.35, cx + r * 0.45, cy - r * 0.46);
        ctx.quadraticCurveTo(cx + r * 0.42, cy + r * 0.38, cx - r * 0.42, cy + r * 0.42);
        ctx.closePath();
        ctx.fill();
        ctx.lineWidth = Math.max(1.2, r * 0.14);
        ctx.beginPath();
        ctx.moveTo(cx - r * 0.46, cy + r * 0.48);
        ctx.lineTo(cx + r * 0.16, cy - r * 0.14);
        ctx.stroke();
    } else if (emblem === 'alert') {
        ctx.lineWidth = Math.max(1.8, r * 0.22);
        ctx.beginPath();
        ctx.moveTo(cx, cy - r * 0.42);
        ctx.lineTo(cx, cy + r * 0.1);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy + r * 0.36, Math.max(1.2, r * 0.13), 0, Math.PI * 2);
        ctx.fill();
    } else if (emblem === 'node') {
        const d = r * 0.34;
        ctx.lineWidth = Math.max(1.3, r * 0.15);
        ctx.beginPath();
        ctx.moveTo(cx - d, cy - d);
        ctx.lineTo(cx + d, cy + d);
        ctx.moveTo(cx + d, cy - d);
        ctx.lineTo(cx - d, cy + d);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, r * 0.22), 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

/** 在给定 2D 上下文绘制对应形态的点符号。 */
function renderArchetype(ctx: CanvasRenderingContext2D, spec: ForgedPointSymbolSpec, layout: Omit<ForgedPointSymbolResult, 'dataUrl'>): void {
    const cx = layout.width / 2;
    const cy = layout.height / 2;
    const r = spec.sizePx / 2;
    const inner = spec.innerColor || 'rgba(255, 255, 255, 0.94)';

    if (spec.archetype === 'dot') {
        // 外光晕环
        ctx.save();
        ctx.fillStyle = spec.haloColor;
        ctx.beginPath();
        ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // 主圆 + 微投影 + 高对比描边
        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.34)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1.5;
        ctx.fillStyle = spec.fillColor;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.lineWidth = spec.strokeWidth;
        ctx.strokeStyle = spec.strokeColor;
        ctx.beginPath();
        ctx.arc(cx, cy, r - spec.strokeWidth * 0.25, 0, Math.PI * 2);
        ctx.stroke();

        // 中心精确定位高光点
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2.2, r * 0.28), 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    if (spec.archetype === 'pin') {
        const pad = Math.max(6, Math.round(spec.sizePx * 0.28));
        const headR = spec.sizePx * 0.42;
        const headY = pad + headR;
        const tipY = layout.height - pad + 1;

        // 针尖着地微投影椭圆
        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.26)';
        ctx.beginPath();
        ctx.ellipse(cx, tipY + 0.5, headR * 0.55, 2.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // 水滴外轮廓
        const tracePin = () => {
            ctx.beginPath();
            ctx.arc(cx, headY, headR, Math.PI * 0.82, Math.PI * 0.18, false);
            ctx.quadraticCurveTo(cx + headR * 0.45, headY + headR * 1.15, cx, tipY);
            ctx.quadraticCurveTo(cx - headR * 0.45, headY + headR * 1.15, cx + Math.cos(Math.PI * 0.82) * headR, headY + Math.sin(Math.PI * 0.82) * headR);
            ctx.closePath();
        };

        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.30)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1.5;
        tracePin();
        ctx.fillStyle = spec.fillColor;
        ctx.fill();
        ctx.restore();

        tracePin();
        ctx.lineWidth = spec.strokeWidth;
        ctx.strokeStyle = spec.strokeColor;
        ctx.lineJoin = 'round';
        ctx.stroke();

        // 水滴中心高亮孔洞
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.arc(cx, headY, Math.max(2.8, headR * 0.36), 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    if (spec.archetype === 'diamond') {
        const outerR = r + 3.5;
        ctx.save();
        ctx.fillStyle = spec.haloColor;
        ctx.beginPath();
        ctx.moveTo(cx, cy - outerR);
        ctx.lineTo(cx + outerR, cy);
        ctx.lineTo(cx, cy + outerR);
        ctx.lineTo(cx - outerR, cy);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        const traceDiamond = (radius: number) => {
            ctx.beginPath();
            ctx.moveTo(cx, cy - radius);
            ctx.lineTo(cx + radius, cy);
            ctx.lineTo(cx, cy + radius);
            ctx.lineTo(cx - radius, cy);
            ctx.closePath();
        };

        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.32)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1.5;
        traceDiamond(r);
        ctx.fillStyle = spec.fillColor;
        ctx.fill();
        ctx.restore();

        traceDiamond(r - 0.3);
        ctx.lineWidth = spec.strokeWidth;
        ctx.strokeStyle = spec.strokeColor;
        ctx.lineJoin = 'round';
        ctx.stroke();

        // 内菱形切面高光
        traceDiamond(Math.max(2.6, r * 0.36));
        ctx.fillStyle = inner;
        ctx.fill();
        return;
    }

    // badge：圆角徽标 + 外光晕 + 双层精饰边框 + 内部矢量图元
    const side = spec.sizePx;
    const x = cx - side / 2;
    const y = cy - side / 2;
    const corner = Math.round(side * 0.32);

    ctx.save();
    ctx.fillStyle = spec.haloColor;
    traceRoundedRect(ctx, x - 3, y - 3, side + 6, side + 6, corner + 3);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.34)';
    ctx.shadowBlur = 4.5;
    ctx.shadowOffsetY = 1.8;
    traceRoundedRect(ctx, x, y, side, side, corner);
    ctx.fillStyle = spec.fillColor;
    ctx.fill();
    ctx.restore();

    traceRoundedRect(ctx, x + 0.4, y + 0.4, side - 0.8, side - 0.8, corner);
    ctx.lineWidth = spec.strokeWidth;
    ctx.strokeStyle = spec.strokeColor;
    ctx.stroke();

    drawEmblem(ctx, spec.emblem ?? 'node', cx, cy, side * 0.48, inner);
}

/**
 * 锻造高清晰度 DPR=2 点符号 PNG DataURL 与锚点布局。
 * @param spec 点符号视觉参数
 * @returns 含 dataUrl、逻辑宽高、锚点及顶部安全间距的符号结果
 */
export function forgePointSymbol(spec: ForgedPointSymbolSpec): ForgedPointSymbolResult {
    const key = buildCacheKey(spec);
    const cached = forgeCache.get(key);
    if (cached) {
        putCache(key, cached);
        return cached;
    }
    const layout = measurePointSymbolLayout(spec);
    if (typeof document === 'undefined') {
        return { ...layout, dataUrl: '' };
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(layout.width * DPR));
    canvas.height = Math.max(1, Math.round(layout.height * DPR));
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ...layout, dataUrl: '' };

    ctx.scale(DPR, DPR);
    renderArchetype(ctx, spec, layout);

    let dataUrl: string;
    try {
        dataUrl = canvas.toDataURL('image/png');
    } catch {
        dataUrl = '';
    }
    const result: ForgedPointSymbolResult = { ...layout, dataUrl };
    putCache(key, result);
    return result;
}

/** 释放点符号缓存，场景卸载或测试重置时调用。 */
export function clearSymbolForgeCache(): void {
    forgeCache.clear();
}

export interface ForgedPillLabelSpec {
    text: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: 'normal' | 'bold';
    textColor: string;
    backgroundColor: string;
    borderColor: string;
    borderWidth: number;
    paddingX: number;
    paddingY: number;
    haloColor?: string;
    haloWidth?: number;
    /** 底板圆角半径（px）；缺省或超过半高时按全胶囊绘制。 */
    borderRadius?: number;
}

export interface ForgedPillLabelResult {
    dataUrl: string;
    width: number;
    height: number;
}

const MAX_PILL_CACHE = 256;
const pillCache = new Map<string, ForgedPillLabelResult>();

function buildPillCacheKey(spec: ForgedPillLabelSpec): string {
    return [
        spec.text,
        spec.fontFamily,
        spec.fontSize,
        spec.fontWeight,
        spec.textColor,
        spec.backgroundColor,
        spec.borderColor,
        spec.borderWidth,
        spec.paddingX,
        spec.paddingY,
        spec.haloColor ?? '',
        spec.haloWidth ?? 0,
        spec.borderRadius ?? 0,
    ].join('|');
}

function putPillCache(key: string, value: ForgedPillLabelResult): void {
    if (pillCache.has(key)) pillCache.delete(key);
    else if (pillCache.size >= MAX_PILL_CACHE) {
        const oldest = pillCache.keys().next().value;
        if (oldest !== undefined) pillCache.delete(oldest);
    }
    pillCache.set(key, value);
}

/**
 * 锻造高清晰度 DPR=2 圆角胶囊标牌（Pill Label）PNG DataURL，供 OL Icon 与 Cesium Billboard 共用。
 * 核心逻辑：先测量中英混排文本宽度，再按 height/2 全圆角绘制微投影、磨砂底板、1px 细边框与抗锯齿文字。
 */
export function forgePillLabel(spec: ForgedPillLabelSpec): ForgedPillLabelResult {
    const key = buildPillCacheKey(spec);
    const cached = pillCache.get(key);
    if (cached) {
        putPillCache(key, cached);
        return cached;
    }

    const fallbackWidth = Math.max(40, Math.round(spec.text.length * spec.fontSize * 0.85 + spec.paddingX * 2 + 8));
    const fallbackHeight = Math.round(spec.fontSize * 1.35 + spec.paddingY * 2 + 8);
    if (typeof document === 'undefined') {
        return { dataUrl: '', width: fallbackWidth, height: fallbackHeight };
    }

    const canvas = document.createElement('canvas');
    const measureCtx = canvas.getContext('2d');
    if (!measureCtx) return { dataUrl: '', width: fallbackWidth, height: fallbackHeight };

    const fontStr = `${spec.fontWeight} ${spec.fontSize}px ${spec.fontFamily}`;
    measureCtx.font = fontStr;
    const metrics = measureCtx.measureText(spec.text);
    const textWidth = Math.ceil(metrics.width);

    const shadowMargin = 10;
    const pillW = Math.max(24, textWidth + Math.round(spec.paddingX * 2));
    const pillH = Math.ceil(spec.fontSize * 1.18 + spec.paddingY * 2);
    const width = pillW + shadowMargin * 2;
    const height = pillH + shadowMargin * 2;

    canvas.width = Math.max(1, Math.round(width * DPR));
    canvas.height = Math.max(1, Math.round(height * DPR));
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl: '', width, height };

    ctx.scale(DPR, DPR);
    const x = shadowMargin;
    const y = shadowMargin;
    // 圆角按请求值绘制，上限为半高（999 之类的大值即全胶囊）。
    const radius = Math.max(0, Math.min(spec.borderRadius ?? pillH / 2, pillH / 2));

    // 判断底板明暗，以自动匹配高光顶缘与阴影强度（浅底柔影、深底微光顶边）。
    const rgbMatch = spec.backgroundColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    const hexMatch = spec.backgroundColor.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    const bgR = rgbMatch ? Number(rgbMatch[1]) : hexMatch ? parseInt(hexMatch[1], 16) : 255;
    const bgG = rgbMatch ? Number(rgbMatch[2]) : hexMatch ? parseInt(hexMatch[2], 16) : 255;
    const bgB = rgbMatch ? Number(rgbMatch[3]) : hexMatch ? parseInt(hexMatch[3], 16) : 255;
    const isLightBg = (bgR * 0.299 + bgG * 0.587 + bgB * 0.114) >= 150;

    // 1. 双层柔和环境阴影 + 贴底接触阴影（margin=10 保证零裁切）
    ctx.save();
    ctx.shadowColor = isLightBg ? 'rgba(15, 23, 42, 0.16)' : 'rgba(2, 6, 23, 0.34)';
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 3;
    traceRoundedRect(ctx, x, y, pillW, pillH, radius);
    ctx.fillStyle = spec.backgroundColor;
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = isLightBg ? 'rgba(15, 23, 42, 0.10)' : 'rgba(2, 6, 23, 0.24)';
    ctx.shadowBlur = 2.5;
    ctx.shadowOffsetY = 1;
    traceRoundedRect(ctx, x, y, pillW, pillH, radius);
    ctx.fillStyle = spec.backgroundColor;
    ctx.fill();
    ctx.restore();

    // 2. 轻微纵向玻璃质感渐变高光（裁切在胶囊内，增强立体感而非平贴色块）
    ctx.save();
    traceRoundedRect(ctx, x, y, pillW, pillH, radius);
    ctx.clip();
    const sheen = ctx.createLinearGradient(0, y, 0, y + pillH);
    if (isLightBg) {
        sheen.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
        sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0.0)');
        sheen.addColorStop(1, 'rgba(15, 23, 42, 0.045)');
    } else {
        sheen.addColorStop(0, 'rgba(255, 255, 255, 0.13)');
        sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)');
        sheen.addColorStop(1, 'rgba(0, 0, 0, 0.14)');
    }
    ctx.fillStyle = sheen;
    ctx.fillRect(x, y, pillW, pillH);
    ctx.restore();

    // 3. 同心发丝外边框 + 极细内高光环（提升边缘锐度）
    const borderW = pillW - spec.borderWidth;
    const borderH = pillH - spec.borderWidth;
    if (spec.borderWidth > 0 && spec.borderColor && borderW > 0 && borderH > 0) {
        const inset = spec.borderWidth / 2;
        const innerR = Math.max(0, radius - inset);
        ctx.save();
        traceRoundedRect(ctx, x + inset, y + inset, borderW, borderH, innerR);
        ctx.lineWidth = spec.borderWidth;
        ctx.strokeStyle = spec.borderColor;
        ctx.stroke();
        ctx.restore();
    }
    const hiInset = (spec.borderWidth > 0 ? spec.borderWidth : 0.5) + 0.6;
    const hiW = pillW - hiInset * 2;
    const hiH = pillH - hiInset * 2;
    if (pillH >= 16 && hiW > 0 && hiH > 0) {
        const hiR = Math.max(0, radius - hiInset);
        ctx.save();
        traceRoundedRect(ctx, x + hiInset, y + hiInset, hiW, hiH, hiR);
        const rimGrad = ctx.createLinearGradient(0, y, 0, y + pillH);
        rimGrad.addColorStop(0, isLightBg ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.18)');
        rimGrad.addColorStop(0.55, 'rgba(255, 255, 255, 0)');
        ctx.lineWidth = 0.75;
        ctx.strokeStyle = rimGrad;
        ctx.stroke();
        ctx.restore();
    }

    // 4. 光学居中高对比文字（按 actualBoundingBox 计算垂直中心，中英混排零偏移；默认无光晕保持笔画锐利）
    ctx.save();
    ctx.font = fontStr;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const textX = width / 2;
    const ascent = metrics.actualBoundingBoxAscent || spec.fontSize * 0.72;
    const descent = metrics.actualBoundingBoxDescent || spec.fontSize * 0.22;
    const textY = y + (pillH + ascent - descent) / 2;
    if (spec.haloWidth && spec.haloWidth > 0 && spec.haloColor) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = spec.haloWidth * 2;
        ctx.strokeStyle = spec.haloColor;
        ctx.strokeText(spec.text, textX, textY);
    }
    ctx.fillStyle = spec.textColor;
    ctx.fillText(spec.text, textX, textY);
    ctx.restore();

    let dataUrl: string;
    try {
        dataUrl = canvas.toDataURL('image/png');
    } catch {
        dataUrl = '';
    }
    const result: ForgedPillLabelResult = { dataUrl, width, height };
    putPillCache(key, result);
    return result;
}

/** 释放胶囊标牌缓存。 */
export function clearPillLabelCache(): void {
    pillCache.clear();
}
