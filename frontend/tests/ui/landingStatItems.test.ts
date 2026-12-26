import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { createRenderer, nextTick } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { describe, expect, it, vi } from 'vitest';
import { HERO_STATS } from '../../src/app/data/landingConfig';

function createNodeOps() {
    return {
        insert(el: any, parent: any, anchor: any) {
            el.parentNode = parent;
            const idx = anchor ? parent.children.indexOf(anchor) : -1;
            if (idx >= 0) parent.children.splice(idx, 0, el);
            else parent.children.push(el);
        },
        remove(el: any) {
            const p = el.parentNode;
            if (!p) return;
            const idx = p.children.indexOf(el);
            if (idx >= 0) p.children.splice(idx, 1);
            el.parentNode = null;
        },
        createElement(tag: string) {
            return { tag, props: {}, children: [], parentNode: null };
        },
        createText(text: string) {
            return { tag: '#text', text, parentNode: null };
        },
        createComment(text: string) {
            return { tag: '#comment', text, parentNode: null };
        },
        setText(node: any, text: string) {
            node.text = text;
        },
        setElementText(el: any, text: string) {
            el.children = [];
            el.text = text;
        },
        parentNode(node: any) {
            return node.parentNode;
        },
        nextSibling(node: any) {
            const p = node.parentNode;
            if (!p) return null;
            return p.children[p.children.indexOf(node) + 1] || null;
        },
        patchProp(el: any, key: string, _prev: any, next: any) {
            el.props[key] = next;
        },
    };
}

function findAll(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
    if (!node) return out;
    if (pred(node)) out.push(node);
    if (Array.isArray(node.children)) {
        for (const child of node.children) findAll(child, pred, out);
    }
    return out;
}

function hasClass(node: any, cls: string): boolean {
    const raw = typeof node?.props?.class === 'string' ? node.props.class : '';
    return raw.split(/\s+/).includes(cls);
}

describe('LandingHeroSection stat-item interactive dials', () => {
    const vuePath = resolve(__dirname, '../../src/app/components/landing/LandingHeroSection.vue');
    const source = readFileSync(vuePath, 'utf-8');
    const { descriptor } = parse(source);

    it('renders all four HERO_STATS entries as focusable buttons with distinct variant modifiers and layers', async () => {
        const compiled = compileTemplate({
            source: descriptor.template!.content,
            filename: 'LandingHeroSection.vue',
            id: 'landing-stat-items-test',
            compilerOptions: { hoistStatic: false },
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const onStatPointerMove = vi.fn();
        const resetStatTilt = vi.fn();
        const onStatClick = vi.fn();
        const clearStatPulse = vi.fn();

        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            components: {
                MapPinned: { template: '<span />' },
                Rocket: { template: '<span />' },
                Star: { template: '<span />' },
                GitFork: { template: '<span />' },
                BrandIcon: { template: '<span />' },
            },
            setup() {
                return {
                    heroVersion: 'V3.7.58',
                    heroStats: HERO_STATS.map((stat) => ({ ...stat, label: stat.labelKey })),
                    statDisplay: [0, 400, 8, 0],
                    githubPageUrl: 'https://github.com/NEGIAO/WebGIS-Dev',
                    formattedStars: '123',
                    formattedForks: '45',
                    githubIsLive: true,
                    t: (key: string) => key,
                    STAT_VARIANTS: ['dual', 'basemaps', 'analysis', 'ai'],
                    activeStatKey: vue.ref<string | null>('landing.statAnalysis'),
                    pulsingStatKey: vue.ref<string | null>('landing.statAi'),
                    pulseSeq: vue.ref(1),
                    onStatPointerMove,
                    resetStatTilt,
                    onStatClick,
                    clearStatPulse,
                };
            },
            render,
        });
        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const buttons = findAll(
            root,
            (n) => n.tag === 'button' && hasClass(n, 'stat-item'),
        );
        expect(buttons).toHaveLength(4);

        const expectedVariants = ['dual', 'basemaps', 'analysis', 'ai'];
        const expectedTexts = ['2D/3D', '400+', '8', 'AI'];
        buttons.forEach((btn, idx) => {
            expect(btn.props.type).toBe('button');
            expect(hasClass(btn, `stat-item--${expectedVariants[idx]}`)).toBe(true);
            expect(findAll(btn, (n) => hasClass(n, 'stat-face'))).toHaveLength(1);
            expect(findAll(btn, (n) => hasClass(n, 'stat-face__fx'))).toHaveLength(1);
            expect(findAll(btn, (n) => hasClass(n, 'stat-face__glow'))).toHaveLength(1);
            const valueNodes = findAll(btn, (n) => hasClass(n, 'stat-value'));
            expect(valueNodes).toHaveLength(1);
            expect(valueNodes[0].text).toBe(expectedTexts[idx]);
            expect(findAll(btn, (n) => hasClass(n, 'stat-label'))).toHaveLength(1);
        });

        expect(hasClass(buttons[2], 'is-active')).toBe(true);
        expect(buttons[2].props['aria-pressed']).toBe(true);
        expect(buttons[0].props['aria-pressed']).toBeUndefined();

        expect(hasClass(buttons[3], 'is-pulsing')).toBe(true);
        expect(findAll(buttons[3], (n) => hasClass(n, 'stat-pulse'))).toHaveLength(1);
        expect(findAll(buttons[0], (n) => hasClass(n, 'stat-pulse'))).toHaveLength(0);

        buttons[1].props.onClick?.();
        expect(onStatClick).toHaveBeenCalledWith('landing.statBasemaps');
        buttons[1].props.onPointermove?.({ pointerType: 'mouse' });
        expect(onStatPointerMove).toHaveBeenCalledTimes(1);
        buttons[1].props.onPointerleave?.({});
        expect(resetStatTilt).toHaveBeenCalledTimes(1);

        app.unmount();
    });

    it('keeps per-item signature animations, pointer tilt, reduced-motion guard, and UI convention hygiene', () => {
        const script = descriptor.scriptSetup?.content ?? '';
        const style = descriptor.styles.map((s) => s.content).join('\n');

        expect(script).toContain('--stat-tilt-x');
        expect(script).toContain('--stat-tilt-y');
        expect(script).toContain('--stat-glow-x');
        expect(script).toContain('--stat-glow-y');
        expect(script).toContain("prefers-reduced-motion: reduce");
        expect(script).toContain('handleOutsideStatPointerDown');
        expect(script).toContain("document.removeEventListener('pointerdown', handleOutsideStatPointerDown)");

        expect(style).toContain('.stat-item--dual');
        expect(style).toContain('.stat-item--basemaps');
        expect(style).toContain('.stat-item--analysis');
        expect(style).toContain('.stat-item--ai');
        expect(style).toContain('@keyframes stat-ring-orbit');
        expect(style).toContain('@keyframes stat-dial-spin');
        expect(style).toContain('@keyframes stat-dual-flip');
        expect(style).toContain('@keyframes stat-layer-ripple');
        expect(style).toContain('@keyframes stat-radar-sweep');
        expect(style).toContain('@keyframes stat-ai-shimmer');
        expect(style).toContain('@keyframes stat-click-pulse');
        expect(style).not.toMatch(/transition\s*:\s*all\b/);
        expect(source).not.toMatch(/<svg\b/);
    });
});
