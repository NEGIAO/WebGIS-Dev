import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRenderer, defineComponent, h, nextTick } from 'vue';
import { defineResilientAsync } from '@common/utils/defineResilientAsync';

interface MockNode {
    tag: string;
    props: Record<string, any>;
    children: Array<MockNode>;
    text?: string;
    parent: MockNode | null;
}

function createMockHost() {
    const root: MockNode = { tag: 'root', props: {}, children: [], parent: null };
    const renderer = createRenderer<MockNode, MockNode>({
        patchProp(el, key, _prev, next) {
            if (next === null || next === undefined) delete el.props[key];
            else el.props[key] = next;
        },
        insert(child, parent, anchor) {
            child.parent = parent;
            const idx = anchor ? parent.children.indexOf(anchor) : -1;
            if (idx >= 0) parent.children.splice(idx, 0, child);
            else parent.children.push(child);
        },
        remove(child) {
            if (!child.parent) return;
            const idx = child.parent.children.indexOf(child);
            if (idx >= 0) child.parent.children.splice(idx, 1);
            child.parent = null;
        },
        createElement: (tag) => ({ tag, props: {}, children: [], parent: null }),
        createText: (text) => ({ tag: '#text', props: {}, children: [], text, parent: null }),
        createComment: (text) => ({ tag: '#comment', props: {}, children: [], text, parent: null }),
        setText: (node, text) => {
            node.text = text;
        },
        setElementText: (el, text) => {
            el.children = [{ tag: '#text', props: {}, children: [], text, parent: el }];
        },
        parentNode: (node) => node.parent,
        nextSibling: (node) => {
            if (!node.parent) return null;
            const idx = node.parent.children.indexOf(node);
            return idx >= 0 ? (node.parent.children[idx + 1] ?? null) : null;
        },
    });
    return {
        root,
        render: (vnode: any) => renderer.render(vnode, root),
        firstElement: () => root.children.find((node) => node.tag !== '#comment' && node.tag !== '#text'),
    };
}

describe('HomeView 异步骨架懒挂载与定位属性透传', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('HomeView 对 AttributeTable 与 LogMonitor 施加首次按需 v-if 挂载守卫并保留骨架定位类', () => {
        const homeVue = readFileSync(new URL('../../src/app/HomeView.vue', import.meta.url), 'utf8');
        const homeTs = readFileSync(new URL('../../src/app/HomeView.ts', import.meta.url), 'utf8');

        expect(homeVue).toMatch(/<AttributeTable[\s\S]*?v-if="shouldMountAttributeTable"/);
        expect(homeVue).toMatch(/<AttributeTable[\s\S]*?class="home-attribute-table-host"/);
        expect(homeVue).toMatch(/<LogMonitor[\s\S]*?v-if="shouldMountLogMonitor"[\s\S]*?v-show="logMonitorVisible"/);
        expect(homeVue).toContain('.home-account-panel.async-skeleton');
        expect(homeVue).toContain('.home-attribute-table-host.async-skeleton');

        expect(homeTs).toContain('shouldMountAttributeTable');
        expect(homeTs).toContain('hasOpenedAttributeTable');
        expect(homeTs).toContain('shouldMountLogMonitor');
        expect(homeTs).toContain('hasOpenedLogMonitor');
        expect(homeTs).toContain('useAttrStore');
    });

    it('defineResilientAsync 骨架态与失败态透传 class/style 且不泄漏业务 prop 或 error', async () => {
        vi.useFakeTimers();

        const pendingHost = createMockHost();
        let rejectPending!: (err: Error) => void;
        const PendingPanel = defineResilientAsync(
            () => new Promise((_resolve, reject) => { rejectPending = reject; }),
            {
                delayMs: 50,
                retries: 0,
                minHeight: 240,
                label: '加载失败',
                variant: 'table',
            },
        );
        const PendingRoot = defineComponent({
            render: () =>
                h(PendingPanel, {
                    class: 'home-account-panel',
                    style: { left: '215px' },
                    readonly: true,
                    showFab: false,
                }),
        });

        pendingHost.render(h(PendingRoot));
        vi.advanceTimersByTime(60);
        await nextTick();

        const skeletonEl = pendingHost.firstElement();
        expect(skeletonEl).toBeDefined();
        expect(String(skeletonEl!.props.class)).toContain('async-skeleton');
        expect(String(skeletonEl!.props.class)).toContain('home-account-panel');
        expect(skeletonEl!.props.style).toMatchObject({ minHeight: '240px', left: '215px' });
        expect(skeletonEl!.props.readonly).toBeUndefined();
        expect(skeletonEl!.props.showFab).toBeUndefined();
        expect(skeletonEl!.props.error).toBeUndefined();

        vi.useRealTimers();
        rejectPending(new Error('network error'));
        await vi.waitFor(() => {
            const el = pendingHost.firstElement();
            expect(el).toBeDefined();
            expect(String(el!.props.class)).toContain('async-placeholder--failed');
        });

        const failedEl = pendingHost.firstElement();
        expect(failedEl).toBeDefined();
        expect(String(failedEl!.props.class)).toContain('async-placeholder--failed');
        expect(String(failedEl!.props.class)).toContain('home-account-panel');
        expect(failedEl!.props.style).toMatchObject({ minHeight: '240px', left: '215px' });
        expect(failedEl!.props.readonly).toBeUndefined();
        expect(failedEl!.props.showFab).toBeUndefined();
        expect(failedEl!.props.error).toBeUndefined();
    });

    it('defineResilientAsync 仅渲染极简 map-control 扫光块且无重型地图视口骨架', async () => {
        const hasClass = (node: MockNode, cls: string): boolean => {
            const clsText = String(node.props.class || '');
            if (clsText.split(/\s+/).includes(cls)) return true;
            return node.children.some((child) => hasClass(child, cls));
        };

        const mapControlHost = createMockHost();
        const MapControlAsync = defineResilientAsync(() => new Promise(() => {}), {
            delayMs: 0,
            minHeight: 36,
            variant: 'map-control',
        });
        mapControlHost.render(h(defineComponent({ render: () => h(MapControlAsync, { class: 'map-layer-control-host' }) })));
        await nextTick();
        const ctrlEl = mapControlHost.firstElement();
        expect(ctrlEl).toBeDefined();
        expect(String(ctrlEl!.props.class)).toContain('map-layer-control-host');
        expect(ctrlEl!.children).toHaveLength(1);
        expect(hasClass(ctrlEl!, 'sk-map-control')).toBe(true);
        expect(hasClass(ctrlEl!, 'sk-map-control-chip')).toBe(false);
        expect(hasClass(ctrlEl!, 'sk-map-control-card')).toBe(false);
        expect(hasClass(ctrlEl!, 'sk-map-viewport')).toBe(false);
    });

    it('MapContainer 接入极简 map-control 桌面/移动端样式且 HomeView 不再引用 MapViewportSkeleton', () => {
        const mapVue = readFileSync(new URL('../../src/domains/ol/components/MapContainer.vue', import.meta.url), 'utf8');
        const mapTs = readFileSync(new URL('../../src/domains/ol/components/MapContainer.ts', import.meta.url), 'utf8');
        expect(mapTs).toMatch(/LayerControlPanel\s*=\s*defineResilientAsync\([\s\S]*?variant:\s*'map-control'/);
        expect(mapVue).toContain('class="map-layer-control-host"');
        expect(mapVue).toContain('.map-layer-control-host.async-skeleton');
        expect(mapVue).toContain('@media (max-width: 768px)');
        expect(mapVue).toContain('@media (max-width: 380px)');
        expect(mapVue).not.toContain('sk-map-control-chip');
        expect(mapVue).not.toContain('sk-map-control-card');
        expect(mapVue).not.toMatch(/z-index\s*:\s*\d+/);

        const homeVue = readFileSync(new URL('../../src/app/HomeView.vue', import.meta.url), 'utf8');
        const homeTs = readFileSync(new URL('../../src/app/HomeView.ts', import.meta.url), 'utf8');
        expect(homeVue).not.toContain('MapViewportSkeleton');
        expect(homeVue).not.toContain('map-skeleton-fade');
        expect(homeTs).not.toContain('MapViewportSkeleton');
        expect(homeTs).not.toContain('showMapViewportSkeleton');
        expect(homeTs).not.toContain('isCesiumSceneReady');
    });
});
