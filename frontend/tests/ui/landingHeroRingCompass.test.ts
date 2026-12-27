import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from '@vue/compiler-sfc';
import { describe, expect, it, vi } from 'vitest';
import {
    OUTER_METEORS,
    buildCometGradient,
    drawRingMeteors,
    fillTaperedBand,
    resolveMeteorCanvasSize,
} from '../../src/app/composables/heroRingMeteorRenderer';

function createMockCanvasContext(withConic = true) {
    const grad = { addColorStop: vi.fn() };
    const ctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        fillStyle: null as any,
        clearRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        createLinearGradient: vi.fn(() => grad),
        createRadialGradient: vi.fn(() => grad),
        ...(withConic ? { createConicGradient: vi.fn(() => grad) } : {}),
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, raw: ctx, grad };
}

describe('LandingHeroSection background ring shooting-star meteors', () => {
    const vuePath = resolve(__dirname, '../../src/app/components/landing/LandingHeroSection.vue');
    const composablePath = resolve(__dirname, '../../src/app/composables/useHeroRingMeteors.ts');
    const rendererPath = resolve(__dirname, '../../src/app/composables/heroRingMeteorRenderer.ts');
    const source = readFileSync(vuePath, 'utf-8');
    const composableSource = readFileSync(composablePath, 'utf-8');
    const rendererSource = readFileSync(rendererPath, 'utf-8');
    const { descriptor } = parse(source);
    const template = descriptor.template?.content ?? '';
    const script = descriptor.scriptSetup?.content ?? '';
    const style = descriptor.styles.map((s) => s.content).join('\n');

    it('renders sibling canvas meteor layers inside .hero-bg__rings without circular clipping or nested rotation', () => {
        for (const ring of ['outer', 'mid', 'inner']) {
            expect(template).toContain(`<div class="hero-bg__ring hero-bg__ring--${ring}"></div>`);
            const pattern = new RegExp(
                `<canvas[^>]*ref="${ring}MeteorEl"[^>]*class="hero-bg__ring-compass hero-bg__ring-compass--${ring}"[^>]*></canvas>`,
            );
            expect(template).toMatch(pattern);
        }
        expect(source).not.toMatch(/<svg\b/);
        expect(composableSource).not.toMatch(/<svg\b/);
        expect(rendererSource).not.toMatch(/<svg\b/);
        expect(style).toContain('.hero-bg__ring::before');
        expect(style).toContain('.hero-bg__ring--outer::after');
        expect(style).toContain('.hero-bg__ring--mid::after');
        // 去圆形裁剪避开 iOS Safari 透明+rounded+旋转黑块缺陷
        const compassRule = style.match(/\.hero-bg__ring-compass\s*\{[^}]*\}/)?.[0] ?? '';
        expect(compassRule).not.toContain('border-radius');
        expect(compassRule).toContain('grid-area: 1 / 1');
        // 卸载时释放移动端 canvas backing store 显存
        expect(composableSource).toContain('canvas.width = 0');
        expect(composableSource).toContain('canvas.height = 0');
    });

    it('lazy-loads HiDPI continuous tapered meteor rendering via useHeroRingMeteors with head-first spin directions and strong outer-to-inner fade', () => {
        expect(script).toContain('useHeroRingMeteors');
        expect(composableSource).toContain("import('./heroRingMeteorRenderer')");
        expect(composableSource).toContain('lastSignature');
        expect(composableSource).toContain('requestIdleCallback');
        expect(composableSource).toContain('requestAnimationFrame');
        expect(composableSource).toContain('MutationObserver');
        expect(composableSource).toContain("window.removeEventListener('resize', onResize)");
        expect(rendererSource).toContain('drawRingMeteors');
        expect(rendererSource).toContain('buildCometGradient');
        expect(rendererSource).toContain('fillTaperedBand');
        expect(rendererSource).toContain('createConicGradient');
        expect(rendererSource).toContain('devicePixelRatio');
        expect(rendererSource).toContain('resolveMeteorCanvasSize');
        expect(rendererSource).toContain('readMeteorPalette');
        expect(rendererSource).toContain('--brand-gold-rgb');
        expect(rendererSource).toContain('--brand-primary-rgb');
        expect(rendererSource).toContain('OUTER_METEORS, -1, palette');
        expect(rendererSource).toContain('MID_METEORS, 1, palette');
        expect(rendererSource).toContain('INNER_METEORS, -1, palette');
        expect(style).toMatch(/\.hero-bg__ring-compass--outer\s*\{[^}]*opacity:\s*1/s);
        expect(style).toMatch(/\.hero-bg__ring-compass--mid\s*\{[^}]*opacity:\s*0\.48/s);
        expect(style).toMatch(/\.hero-bg__ring-compass--inner\s*\{[^}]*opacity:\s*0\.22/s);
        expect(style).toMatch(/\.hero-bg__ring-compass--outer\s*\{[^}]*animation:\s*ring-spin-rev/s);
        expect(style).toMatch(/\.hero-bg__ring-compass--mid\s*\{[^}]*animation:\s*ring-spin /s);
        expect(style).toMatch(/\.hero-bg__ring-compass--inner\s*\{[^}]*animation:\s*ring-spin-rev/s);
        expect(style).toContain('.hero-section.is-offscreen');
        expect(style).toContain('animation-play-state: paused');
        expect(style).toContain('prefers-reduced-motion: no-preference');
        expect(style).not.toMatch(/\.hero-bg__ring-compass[^{]*\{[^}]*mask-image/s);
        expect(style).not.toMatch(/transition\s*:\s*all\b/);
    });

    it('renders meteors cleanly with conic gradient and linear fallback, and clamps canvas backing size', () => {
        const toRad = (deg: number) => ((deg - 90) * Math.PI) / 180;
        const conic = createMockCanvasContext(true);
        buildCometGradient(conic.ctx, 200, 200, '201, 162, 39', 30, 76, 46, -1, 0.9, toRad, 180);
        expect(conic.raw.createConicGradient).toHaveBeenCalledTimes(1);
        expect(conic.grad.addColorStop).toHaveBeenCalledTimes(8);

        const linear = createMockCanvasContext(false);
        const lg = buildCometGradient(linear.ctx, 200, 200, '76, 175, 80', 80, 42, 38, 1, 0.8, toRad, 180);
        expect(linear.raw.createLinearGradient).toHaveBeenCalledTimes(1);
        expect(linear.grad.addColorStop).toHaveBeenCalledTimes(4);

        fillTaperedBand(linear.ctx, 200, 200, 180, 42, 38, 1, 4, 16, toRad, lg);
        expect(linear.raw.beginPath).toHaveBeenCalled();
        expect(linear.raw.arc).toHaveBeenCalledTimes(1);
        expect(linear.raw.fill).toHaveBeenCalled();

        const canvas = { width: 0, height: 0, getContext: () => conic.ctx } as unknown as HTMLCanvasElement;
        drawRingMeteors(canvas, 400, OUTER_METEORS, -1, { gold: '201, 162, 39', primary: '76, 175, 80' });
        expect(canvas.width).toBe(400);
        expect(canvas.height).toBe(400);
        expect(conic.raw.clearRect).toHaveBeenCalledWith(0, 0, 400, 400);
        expect(conic.raw.fill).toHaveBeenCalled();

        expect(resolveMeteorCanvasSize(null, 512, 768, 2)).toBe(768);
        expect(resolveMeteorCanvasSize(null, 64, 768, 1)).toBe(128);
        expect(
            resolveMeteorCanvasSize({ clientWidth: 300, getBoundingClientRect: () => ({ width: 300 }) } as any, 512, 1024, 1.5),
        ).toBe(480);
    });
});
