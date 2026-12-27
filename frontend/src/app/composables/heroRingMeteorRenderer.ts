export interface MeteorSpec {
    head: number;
    span: number;
    tone: 'gold' | 'primary';
    alpha: number;
    width: number;
}

export const OUTER_METEORS: readonly MeteorSpec[] = [
    { head: 30, span: 46, tone: 'gold', alpha: 0.94, width: 2.8 },
    { head: 135, span: 34, tone: 'primary', alpha: 0.72, width: 2.4 },
    { head: 225, span: 28, tone: 'gold', alpha: 0.56, width: 2.1 },
    { head: 310, span: 22, tone: 'primary', alpha: 0.38, width: 1.8 },
];

export const MID_METEORS: readonly MeteorSpec[] = [
    { head: 80, span: 38, tone: 'primary', alpha: 0.86, width: 2.6 },
    { head: 210, span: 28, tone: 'gold', alpha: 0.62, width: 2.2 },
    { head: 330, span: 20, tone: 'primary', alpha: 0.4, width: 1.9 },
];

export const INNER_METEORS: readonly MeteorSpec[] = [
    { head: 150, span: 32, tone: 'gold', alpha: 0.78, width: 2.4 },
    { head: 320, span: 24, tone: 'primary', alpha: 0.48, width: 2 },
];

export const buildCometGradient = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rgb: string,
    headDeg: number,
    tailDeg: number,
    span: number,
    dir: 1 | -1,
    alpha: number,
    toRad: (deg: number) => number,
    r: number,
) => {
    if (typeof ctx.createConicGradient === 'function') {
        const f = Math.min(0.95, span / 360);
        const startDeg = dir > 0 ? tailDeg : headDeg;
        const grad = ctx.createConicGradient(toRad(startDeg), cx, cy);
        if (dir > 0) {
            grad.addColorStop(0, `rgba(${rgb}, 0)`);
            grad.addColorStop(f * 0.34, `rgba(${rgb}, ${(alpha * 0.08).toFixed(3)})`);
            grad.addColorStop(f * 0.62, `rgba(${rgb}, ${(alpha * 0.28).toFixed(3)})`);
            grad.addColorStop(f * 0.84, `rgba(${rgb}, ${(alpha * 0.64).toFixed(3)})`);
            grad.addColorStop(f, `rgba(${rgb}, ${alpha.toFixed(3)})`);
            grad.addColorStop(Math.min(1, f + 0.008), `rgba(${rgb}, ${(alpha * 0.65).toFixed(3)})`);
            grad.addColorStop(Math.min(1, f + 0.025), `rgba(${rgb}, 0)`);
            grad.addColorStop(1, `rgba(${rgb}, 0)`);
        } else {
            grad.addColorStop(0, `rgba(${rgb}, ${alpha.toFixed(3)})`);
            grad.addColorStop(f * 0.16, `rgba(${rgb}, ${(alpha * 0.64).toFixed(3)})`);
            grad.addColorStop(f * 0.38, `rgba(${rgb}, ${(alpha * 0.28).toFixed(3)})`);
            grad.addColorStop(f * 0.66, `rgba(${rgb}, ${(alpha * 0.08).toFixed(3)})`);
            grad.addColorStop(f, `rgba(${rgb}, 0)`);
            grad.addColorStop(0.975, `rgba(${rgb}, 0)`);
            grad.addColorStop(0.992, `rgba(${rgb}, ${(alpha * 0.65).toFixed(3)})`);
            grad.addColorStop(1, `rgba(${rgb}, ${alpha.toFixed(3)})`);
        }
        return grad;
    }
    const tRad = toRad(tailDeg);
    const hRad = toRad(headDeg);
    const grad = ctx.createLinearGradient(
        cx + r * Math.cos(tRad),
        cy + r * Math.sin(tRad),
        cx + r * Math.cos(hRad),
        cy + r * Math.sin(hRad),
    );
    grad.addColorStop(0, `rgba(${rgb}, 0)`);
    grad.addColorStop(0.45, `rgba(${rgb}, ${(alpha * 0.16).toFixed(3)})`);
    grad.addColorStop(0.78, `rgba(${rgb}, ${(alpha * 0.56).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${rgb}, ${alpha.toFixed(3)})`);
    return grad;
};

export const fillTaperedBand = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    r: number,
    tailDeg: number,
    span: number,
    dir: 1 | -1,
    maxWidth: number,
    steps: number,
    toRad: (deg: number) => number,
    fillStyle: CanvasGradient,
) => {
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const rad = toRad(tailDeg + dir * span * t);
        const rr = r + (maxWidth * Math.pow(t, 1.38)) / 2;
        const x = cx + rr * Math.cos(rad);
        const y = cy + rr * Math.sin(rad);
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    // 头部半圆收口，避免彗头接缝生硬
    const headRad = toRad(tailDeg + dir * span);
    const hHalf = maxWidth / 2;
    const hx = cx + r * Math.cos(headRad);
    const hy = cy + r * Math.sin(headRad);
    ctx.arc(hx, hy, hHalf, headRad, headRad + Math.PI, dir < 0);
    for (let s = steps; s >= 0; s--) {
        const t = s / steps;
        const rad = toRad(tailDeg + dir * span * t);
        const rr = r - (maxWidth * Math.pow(t, 1.38)) / 2;
        ctx.lineTo(cx + rr * Math.cos(rad), cy + rr * Math.sin(rad));
    }
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
};

export const drawRingMeteors = (
    canvas: HTMLCanvasElement | null,
    size: number,
    meteors: readonly MeteorSpec[],
    dir: 1 | -1,
    palette: { gold: string; primary: string },
) => {
    if (!canvas) return;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, size, size);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const cx = size / 2;
    const cy = size / 2;
    const scale = size / 1000;
    const r = 486 * scale;
    const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;

    for (const m of meteors) {
        const maxSteps = size <= 420 ? 48 : 96;
        const steps = Math.max(28, Math.min(maxSteps, Math.round(m.span * 2)));
        const rgb = palette[m.tone];
        const tailDeg = m.head - dir * m.span;
        const wCore = m.width * scale;

        // 单笔连续锥形渐变填充（三层柔和羽化晕染），彻底消除分段叠加接缝
        const bloomPasses: ReadonlyArray<readonly [number, number]> = [
            [3.4, 0.11],
            [2.1, 0.24],
            [1.0, 1],
        ];
        for (const [widthMul, alphaMul] of bloomPasses) {
            const grad = buildCometGradient(
                ctx,
                cx,
                cy,
                rgb,
                m.head,
                tailDeg,
                m.span,
                dir,
                m.alpha * alphaMul,
                toRad,
                r,
            );
            fillTaperedBand(ctx, cx, cy, r, tailDeg, m.span, dir, wCore * widthMul, steps, toRad, grad);
        }

        // 流星头部多层柔光光晕与细腻星核
        const hRad = toRad(m.head);
        const hx = cx + r * Math.cos(hRad);
        const hy = cy + r * Math.sin(hRad);
        const headR = wCore * 5.2;
        const grad = ctx.createRadialGradient(hx, hy, 0, hx, hy, headR);
        grad.addColorStop(0, `rgba(255, 255, 255, ${Math.min(1, m.alpha * 0.96).toFixed(3)})`);
        grad.addColorStop(0.16, `rgba(255, 255, 255, ${(m.alpha * 0.55).toFixed(3)})`);
        grad.addColorStop(0.32, `rgba(${rgb}, ${(m.alpha * 0.68).toFixed(3)})`);
        grad.addColorStop(0.58, `rgba(${rgb}, ${(m.alpha * 0.24).toFixed(3)})`);
        grad.addColorStop(0.82, `rgba(${rgb}, ${(m.alpha * 0.06).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${rgb}, 0)`);

        ctx.beginPath();
        ctx.arc(hx, hy, headR, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(hx, hy, wCore * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${(m.alpha * 0.92).toFixed(3)})`;
        ctx.fill();
    }
};

export const readMeteorPalette = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return { gold: '201, 162, 39', primary: '76, 175, 80' };
    }
    const styles = window.getComputedStyle(document.documentElement);
    return {
        gold: styles.getPropertyValue('--brand-gold-rgb').trim() || '201, 162, 39',
        primary: styles.getPropertyValue('--brand-primary-rgb').trim() || '76, 175, 80',
    };
};

export const resolveMeteorCanvasSize = (
    canvas: HTMLCanvasElement | null,
    fallbackCss: number,
    maxBacking: number,
    dpr: number,
): number => {
    const measured = canvas ? canvas.clientWidth || canvas.getBoundingClientRect().width : 0;
    const cssSize = measured > 0 ? Math.ceil(measured / 32) * 32 : fallbackCss;
    return Math.min(maxBacking, Math.max(128, Math.round(cssSize * dpr)));
};

export function renderHeroRingMeteors(
    outer: HTMLCanvasElement | null,
    mid: HTMLCanvasElement | null,
    inner: HTMLCanvasElement | null,
    matchesQuery: (query: string) => boolean,
    prevSignature: string,
): string {
    const palette = readMeteorPalette();
    const isNarrow = matchesQuery('(max-width: 768px)');
    const rawDpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const dpr = isNarrow ? Math.min(1.5, rawDpr) : Math.min(2, rawDpr);
    const outerSize = resolveMeteorCanvasSize(outer, isNarrow ? 384 : 1024, 1536, dpr);
    const midSize = resolveMeteorCanvasSize(mid, isNarrow ? 288 : 768, 1152, dpr);
    const innerSize = resolveMeteorCanvasSize(inner, isNarrow ? 192 : 512, 768, dpr);
    const signature = `${palette.gold}|${palette.primary}|${outerSize}|${midSize}|${innerSize}`;
    if (signature === prevSignature) return prevSignature;
    drawRingMeteors(outer, outerSize, OUTER_METEORS, -1, palette);
    drawRingMeteors(mid, midSize, MID_METEORS, 1, palette);
    drawRingMeteors(inner, innerSize, INNER_METEORS, -1, palette);
    return signature;
}
