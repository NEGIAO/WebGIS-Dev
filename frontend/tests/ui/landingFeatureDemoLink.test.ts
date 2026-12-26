import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { createRenderer, nextTick } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { describe, expect, it } from 'vitest';
import { FEATURES } from '../../src/app/data/landingConfig';
import { decodePanelState } from '../../src/domains/common/url-state/panelCodec';
import zhCore from '../../src/locales/core/zh-CN';
import enCore from '../../src/locales/core/en-US';

const EXPECTED_DEMO_FILES = [
    '01_Tianditu_Z18_1024.zip',
    '02_Gemini_Super_Resolution.jpeg',
    '03_Gemini_Parcel_Extraction.jpeg',
    '04_Vectorization.geojson',
    'demo.png',
];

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

function findAnchors(node: any, out: any[] = []): any[] {
    if (!node) return out;
    if (node.tag === 'a') out.push(node);
    if (Array.isArray(node.children)) {
        for (const child of node.children) findAnchors(child, out);
    }
    return out;
}

describe('AI imagery geo-reconstruction demo doc & LandingView GitHub link', () => {
    it('configures feature12 GitHub demo link metadata and bilingual labels', () => {
        const feature12 = FEATURES.find((item) => item.key === 'feature12');
        expect(feature12).toBeDefined();
        expect(feature12?.linkPath).toBe('blob/main/Docs/Guide/georef-ai-cropland-demo.md');
        expect(feature12?.linkLabelKey).toBe('landing.feature12DemoLink');
        expect(zhCore.landing.feature12DemoLink.trim().length).toBeGreaterThan(0);
        expect(enCore.landing.feature12DemoLink.trim().length).toBeGreaterThan(0);
    });

    it('configures valid tryQuery panel links for every LandingView feature', () => {
        expect(FEATURES.length).toBeGreaterThanOrEqual(13);
        expect(zhCore.landing.featureTryPanel.trim().length).toBeGreaterThan(0);
        expect(enCore.landing.featureTryPanel.trim().length).toBeGreaterThan(0);
        for (const item of FEATURES) {
            expect(item.tryQuery, `missing tryQuery on ${item.key}`).toBeTruthy();
            const params = new URLSearchParams(item.tryQuery);
            const ui = params.get('ui');
            if (ui) {
                expect(decodePanelState(ui).length, `invalid ui code ${ui} on ${item.key}`).toBeGreaterThan(0);
            }
            if (params.get('view') === 'cesium') {
                expect(Number(params.get('z')), `cesium z on ${item.key} must be height in meters`).toBeGreaterThanOrEqual(100);
            }
        }
        const georef = FEATURES.find((item) => item.key === 'feature12');
        expect(decodePanelState(new URLSearchParams(georef?.tryQuery).get('ui'))).toEqual(['side.georef']);
    });

    it('keeps case-study document and all referenced demo assets intact on disk', () => {
        const repoRoot = resolve(__dirname, '../../..');
        const docPath = resolve(repoRoot, 'Docs/Guide/georef-ai-cropland-demo.md');
        expect(existsSync(docPath)).toBe(true);
        const content = readFileSync(docPath, 'utf-8');
        for (const file of EXPECTED_DEMO_FILES) {
            expect(content).toContain(`../../frontend/public/demo/${file}`);
            expect(existsSync(resolve(repoRoot, 'frontend/public/demo', file))).toBe(true);
        }
    });

    it('renders clickable GitHub demo link inside LandingFeaturesSection for feature12', async () => {
        const vuePath = resolve(__dirname, '../../src/app/components/landing/LandingFeaturesSection.vue');
        const { descriptor } = parse(readFileSync(vuePath, 'utf-8'));
        const compiled = compileTemplate({
            source: descriptor.template!.content,
            filename: 'LandingFeaturesSection.vue',
            id: 'landing-demo-link-test',
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const targetUrl = 'https://github.com/NEGIAO/WebGIS-Dev/blob/main/Docs/Guide/georef-ai-cropland-demo.md';
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            components: {
                SectionTitle: { template: '<div></div>' },
                BrandIcon: { template: '<span></span>' },
                ExternalLink: { template: '<span></span>' },
            },
            props: ['features', 'previewUrl', 'georefPreviewUrl', 't'],
            render,
        }, {
            features: [{
                key: 'feature12',
                icon: { template: '<span></span>' },
                hero: true,
                previewKey: 'georef',
                no: '10',
                title: zhCore.landing.feature12Title,
                desc: zhCore.landing.feature12Desc,
                tags: [],
                linkUrl: targetUrl,
                linkLabel: zhCore.landing.feature12DemoLink,
            }],
            previewUrl: '/images/preview-540.webp',
            georefPreviewUrl: '/images/georef-ai-preview.webp',
            t: (key: string) => key,
        });
        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const anchors = findAnchors(root);
        expect(anchors).toHaveLength(1);
        expect(anchors[0].props.href).toBe(targetUrl);
        expect(anchors[0].props.target).toBe('_blank');
        expect(anchors[0].props.rel).toBe('noopener noreferrer');
        app.unmount();
    });
});
