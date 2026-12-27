export interface TrailPoint {
    x: number;
    y: number;
}

export interface TrailPalette {
    gold: string;
    primary: string;
}

export interface CometTrailHandle {
    cancel: () => void;
}

export interface CometTrailOptions {
    durationMs?: number;
    onArrive?: () => void;
    onComplete?: () => void;
}

interface SparkleMote {
    tSpawn: number;
    offsetX: number;
    offsetY: number;
    driftX: number;
    driftY: number;
    radius: number;
    life: number;
    useGold: boolean;
}

const SPARKLE_MOTES: readonly SparkleMote[] = Object.freeze([
    { tSpawn: 0.08, offsetX: -4, offsetY: 5, driftX: -22, driftY: -26, radius: 2.6, life: 0.44, useGold: true },
    { tSpawn: 0.14, offsetX: 6, offsetY: -3, driftX: 20, driftY: -22, radius: 2.0, life: 0.40, useGold: false },
    { tSpawn: 0.21, offsetX: -7, offsetY: -4, driftX: -26, driftY: 18, radius: 2.4, life: 0.42, useGold: true },
    { tSpawn: 0.27, offsetX: 5, offsetY: 6, driftX: 24, driftY: 20, radius: 1.9, life: 0.38, useGold: false },
    { tSpawn: 0.33, offsetX: -3, offsetY: -6, driftX: -15, driftY: -30, radius: 2.7, life: 0.46, useGold: true },
    { tSpawn: 0.39, offsetX: 8, offsetY: 2, driftX: 28, driftY: -12, radius: 2.1, life: 0.42, useGold: false },
    { tSpawn: 0.45, offsetX: -6, offsetY: 4, driftX: -20, driftY: 26, radius: 2.3, life: 0.40, useGold: true },
    { tSpawn: 0.52, offsetX: 4, offsetY: -5, driftX: 22, driftY: -24, radius: 2.5, life: 0.42, useGold: true },
    { tSpawn: 0.58, offsetX: -5, offsetY: -2, driftX: -24, driftY: -14, radius: 2.0, life: 0.38, useGold: false },
    { tSpawn: 0.65, offsetX: 7, offsetY: 5, driftX: 20, driftY: 22, radius: 2.6, life: 0.40, useGold: true },
    { tSpawn: 0.72, offsetX: -4, offsetY: 6, driftX: -18, driftY: 24, radius: 1.9, life: 0.36, useGold: false },
    { tSpawn: 0.79, offsetX: 6, offsetY: -4, driftX: 18, driftY: -22, radius: 2.4, life: 0.36, useGold: true },
    { tSpawn: 0.86, offsetX: -2, offsetY: -5, driftX: -12, driftY: -20, radius: 2.1, life: 0.35, useGold: false },
    { tSpawn: 0.92, offsetX: 4, offsetY: 3, driftX: 15, driftY: 18, radius: 2.0, life: 0.34, useGold: true },
]);

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const VIEWPORT_EDGE_PAD = 12;

/** 控制点 x 夹持在视口内（无 window 环境如纯函数单测中原样返回） */
const clampViewportX = (x: number): number => {
    if (typeof window === 'undefined' || typeof window.innerWidth !== 'number' || window.innerWidth <= 0) {
        return x;
    }
    const max = Math.max(VIEWPORT_EDGE_PAD, window.innerWidth - VIEWPORT_EDGE_PAD);
    return Math.min(max, Math.max(VIEWPORT_EDGE_PAD, x));
};

const easeInOutCubic = (t: number): number =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);

export const readTrailPalette = (): TrailPalette => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return { gold: '201, 162, 39', primary: '76, 175, 80' };
    }
    const styles = window.getComputedStyle(document.documentElement);
    return {
        gold: styles.getPropertyValue('--brand-gold-rgb').trim() || '201, 162, 39',
        primary: styles.getPropertyValue('--brand-primary-rgb').trim() || '76, 175, 80',
    };
};

export const computeFlightControlPoints = (
    origin: TrailPoint,
    target: TrailPoint,
): readonly [TrailPoint, TrailPoint, TrailPoint, TrailPoint] => {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dist = Math.hypot(dx, dy) || 1;
    // 上行轨迹（如 Register / Landing 右下角 → 顶部 TopBar）：右偏上滑 S 型弧线，控制点保持在视口内
    if (dy < 0) {
        const cp1: TrailPoint = {
            x: clampViewportX(origin.x + dx * 0.18 + 60),
            y: Math.max(28, origin.y + dy * 0.42),
        };
        const cp2: TrailPoint = {
            x: clampViewportX(target.x - dx * 0.22 + 40),
            y: Math.max(28, target.y + Math.min(140, Math.abs(dy) * 0.28)),
        };
        return [origin, cp1, cp2, target];
    }
    // 下行轨迹（如 Hero 琴音按钮 → 右下角 / TopBar → 右下角）：优雅拱起弧线且不冲出顶部
    const archLift = Math.min(180, Math.max(64, dist * 0.28));
    const sway = dx >= 0 ? 1 : -1;
    const cp1: TrailPoint = {
        x: clampViewportX(origin.x + dx * 0.22 + sway * Math.min(90, dist * 0.12)),
        y: Math.max(24, origin.y - archLift * 0.72),
    };
    const cp2: TrailPoint = {
        x: clampViewportX(target.x - dx * 0.16 + sway * Math.min(54, dist * 0.08)),
        y: Math.max(24, target.y - Math.max(56, archLift * 0.85) + dy * 0.06),
    };
    return [origin, cp1, cp2, target];
};

export const evalCubicBezier = (
    p0: TrailPoint,
    p1: TrailPoint,
    p2: TrailPoint,
    p3: TrailPoint,
    t: number,
): TrailPoint => {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    return {
        x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
        y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
    };
};

const drawRing = (
    ctx: CanvasRenderingContext2D,
    center: TrailPoint,
    radius: number,
    lineWidth: number,
    rgb: string,
    alpha: number,
) => {
    if (alpha <= 0.01 || radius <= 0.5) return;
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
    ctx.stroke();
};

const drawCometRibbon = (
    ctx: CanvasRenderingContext2D,
    pts: readonly [TrailPoint, TrailPoint, TrailPoint, TrailPoint],
    headT: number,
    fadeOut: number,
    palette: TrailPalette,
) => {
    const tailT = Math.max(0, headT - 0.36);
    const segments = 24;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < segments; i++) {
        const aNorm = i / segments;
        const bNorm = (i + 1) / segments;
        const ta = tailT + (headT - tailT) * aNorm;
        const tb = tailT + (headT - tailT) * bNorm;
        const pa = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], ta);
        const pb = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], tb);
        const useGold = bNorm > 0.42;
        const rgb = useGold ? palette.gold : palette.primary;
        const coreAlpha = Math.pow(bNorm, 1.55) * 0.92 * fadeOut;
        const glowAlpha = Math.pow(bNorm, 1.8) * 0.28 * fadeOut;
        const coreW = 0.8 + bNorm * 3.8;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.lineWidth = coreW * 2.8;
        ctx.strokeStyle = `rgba(${rgb}, ${glowAlpha.toFixed(3)})`;
        ctx.stroke();
        ctx.lineWidth = coreW;
        ctx.strokeStyle = `rgba(${rgb}, ${coreAlpha.toFixed(3)})`;
        ctx.stroke();
    }
    const head = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], headT);
    const glowR = 26;
    const grad = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, glowR);
    grad.addColorStop(0, `rgba(255, 255, 255, ${(0.96 * fadeOut).toFixed(3)})`);
    grad.addColorStop(0.24, `rgba(${palette.gold}, ${(0.76 * fadeOut).toFixed(3)})`);
    grad.addColorStop(0.56, `rgba(${palette.primary}, ${(0.28 * fadeOut).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${palette.primary}, 0)`);
    ctx.beginPath();
    ctx.arc(head.x, head.y, glowR, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
};

export function runCometFlightTrail(
    canvas: HTMLCanvasElement | null,
    origin: TrailPoint,
    target: TrailPoint,
    opts?: CometTrailOptions,
): CometTrailHandle {
    const durationMs = opts?.durationMs ?? 1250;
    const arriveAt = 0.68;
    let rafId: number | null = null;
    let finished = false;
    let arrived = false;
    const ctx = canvas?.getContext?.('2d') ?? null;

    const cleanup = (notifyComplete: boolean) => {
        if (finished) return;
        finished = true;
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        if (canvas) {
            ctx?.clearRect(0, 0, canvas.width, canvas.height);
            canvas.width = 0;
            canvas.height = 0;
        }
        if (notifyComplete) opts?.onComplete?.();
    };

    if (!canvas || !ctx || typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') {
        opts?.onArrive?.();
        opts?.onComplete?.();
        return { cancel: () => {} };
    }

    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    const width = Math.max(1, window.innerWidth || 1);
    const height = Math.max(1, window.innerHeight || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const palette = readTrailPalette();
    const pts = computeFlightControlPoints(origin, target);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const frame = (now: number) => {
        if (finished) return;
        const p = clamp01((now - startedAt) / durationMs);
        ctx.clearRect(0, 0, width, height);

        // 0–30%: 起点琴音按钮双环扩散涟漪
        const originP = clamp01(p / 0.30);
        if (originP < 1) {
            drawRing(ctx, origin, 10 + easeOutCubic(originP) * 44, 2.0, palette.gold, (1 - originP) * 0.72);
            const originLag = clamp01((originP - 0.18) / 0.82);
            if (originLag > 0) {
                drawRing(ctx, origin, 8 + easeOutCubic(originLag) * 32, 1.3, palette.primary, (1 - originLag) * 0.54);
            }
        }

        // 0–72%: 子午线虚线轨迹 + 渐变彗尾 + 星屑
        const flightP = clamp01(p / 0.72);
        const headT = easeInOutCubic(flightP);
        const trailFade = p < 0.72 ? 1 : clamp01(1 - (p - 0.72) / 0.28);

        if (trailFade > 0.01 && headT > 0.01) {
            ctx.save();
            ctx.setLineDash([5, 7]);
            ctx.lineWidth = 1.25;
            ctx.strokeStyle = `rgba(${palette.primary}, ${(0.34 * trailFade).toFixed(3)})`;
            ctx.beginPath();
            const arcSteps = 22;
            for (let i = 0; i <= arcSteps; i++) {
                const pt = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], (headT * i) / arcSteps);
                if (i === 0) ctx.moveTo(pt.x, pt.y);
                else ctx.lineTo(pt.x, pt.y);
            }
            ctx.stroke();
            ctx.restore();
            drawCometRibbon(ctx, pts, headT, trailFade, palette);
        }

        for (const mote of SPARKLE_MOTES) {
            const age = (p - mote.tSpawn) / mote.life;
            if (age < 0 || age > 1) continue;
            const anchor = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], mote.tSpawn);
            const drift = easeOutCubic(age);
            const alpha = (1 - age) * 0.85;
            const rgb = mote.useGold ? palette.gold : palette.primary;
            ctx.beginPath();
            ctx.arc(
                anchor.x + mote.offsetX + mote.driftX * drift,
                anchor.y + mote.offsetY + mote.driftY * drift,
                mote.radius * (1 - age * 0.45),
                0,
                Math.PI * 2,
            );
            ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
            ctx.fill();
        }

        if (!arrived && p >= arriveAt) {
            arrived = true;
            opts?.onArrive?.();
        }

        // 抵达唱片中心的双环共振光波
        if (p >= arriveAt) {
            const shockP = clamp01((p - arriveAt) / (1 - arriveAt));
            drawRing(ctx, target, 18 + easeOutCubic(shockP) * 54, 2.4, palette.gold, (1 - shockP) * 0.84);
            const innerShock = clamp01((shockP - 0.14) / 0.86);
            drawRing(ctx, target, 16 + easeOutCubic(innerShock) * 38, 1.5, palette.primary, (1 - innerShock) * 0.62);
        }

        if (p >= 1) {
            cleanup(true);
            return;
        }
        rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return { cancel: () => cleanup(false) };
}
