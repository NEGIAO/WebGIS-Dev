import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, shallowRef } from 'vue';
import {
    registerRemoteService, getRemoteService, useRemoteServices, unregisterRemoteService,
    setRemoteServiceOpacity, setRemoteServiceSublayerOpacity, setRemoteServiceSublayer,
    removeRemoteServiceSublayer, reorderRemoteServiceSublayers, usesPerSublayerRequests,
    remoteServiceRecordForSublayer, effectiveRemoteSublayerOpacity, renderSignature,
} from '../../src/domains/common/basemap/remoteServices';
import { buildRemoteServiceGroup } from '../../src/domains/common/basemap/remoteServiceNodeBuilder';
import { createOlRemoteServiceAdapter } from '../../src/domains/ol/services/olRemoteServiceAdapter';
import { createCesiumRemoteServiceAdapter } from '../../src/domains/cesium/services/cesiumRemoteServiceAdapter';

vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({ info: vi.fn(), warning: vi.fn() }) }));

const disposers: Array<() => void> = [];
afterEach(() => {
    disposers.splice(0).forEach((dispose) => dispose());
    [...useRemoteServices().records.value].forEach((record) => unregisterRemoteService(record.id));
});

/** Supply real OL layers and injected Cesium providers without requiring a WebGL canvas. */
function setup(kind: 'wms' | 'arcgis' = 'wms', withSublayers = true, overrides: Partial<Parameters<typeof registerRemoteService>[0]> = {}) {
    const id = registerRemoteService({
        kind, url: 'https://services.example/map', endpoint: 'https://services.example/map', title: 'Layers',
        selectedLayerId: '', layerLabel: '', layersParam: kind === 'arcgis' ? 'show:1,2' : 'a,b',
        sublayers: withSublayers ? ['a', 'b'].map((name) => ({ name, title: name, label: name })) : [],
        styles: 'style-a,style-b', queryable: true, srs: 'EPSG:3857',
        ...overrides,
    });
    const olLayers: any[] = [];
    const map = {
        addLayer: (layer: any) => olLayers.push(layer),
        removeLayer: (layer: any) => { const index = olLayers.indexOf(layer); if (index >= 0) olLayers.splice(index, 1); },
    };
    const imagery: any[] = [];
    const collection = {
        addImageryProvider: (provider: any) => { const layer = { provider, alpha: 1, show: true }; imagery.push(layer); return layer; },
        remove: (layer: any) => { const index = imagery.indexOf(layer); if (index >= 0) imagery.splice(index, 1); },
        raiseToTop: (layer: any) => { collection.remove(layer); imagery.push(layer); },
    };
    class Provider { constructor(public options: any) {} }
    const Cesium = { WebMapServiceImageryProvider: Provider, UrlTemplateImageryProvider: Provider, WebMercatorTilingScheme: class {} };
    const ol = createOlRemoteServiceAdapter({ mapInstanceRef: shallowRef(map) });
    const cesium = createCesiumRemoteServiceAdapter({ getViewer: () => ({ imageryLayers: collection }), getCesium: () => Cesium });
    disposers.push(() => ol.dispose(), () => cesium.dispose());
    return { id, record: getRemoteService(id)!, olLayers, imagery };
}

describe('independent remote sublayers in both engines', () => {
    it('keeps request-position WMS styles stable through opacity, selection, sorting, and removal', async () => {
        const { id, record, olLayers, imagery } = setup('wms', true, {
            sublayers: ['a', 'b', 'c'].map((name) => ({ name, title: name, label: name })),
            layersParam: 'c,a', selectedLayerId: 'c,a', selectedIds: ['c', 'a'], styles: 'custom-c,custom-a',
        });
        const assertStyles = (expected: Record<string, string>) => {
            expect(Object.fromEntries(olLayers.map((layer) => {
                const params = layer.getSource().getParams();
                return [params.LAYERS, params.STYLES];
            }))).toEqual(expected);
            expect(Object.fromEntries(imagery.map((layer) => [
                layer.provider.options.layers, layer.provider.options.parameters.styles,
            ]))).toEqual(expected);
        };
        assertStyles({ c: 'custom-c', a: 'custom-a' });
        setRemoteServiceSublayerOpacity(id, 'c', 0.4);
        await nextTick();
        assertStyles({ c: 'custom-c', a: 'custom-a' });
        setRemoteServiceSublayer(id, 'c', false);
        await nextTick();
        assertStyles({ a: 'custom-a' });
        setRemoteServiceSublayer(id, 'c', true);
        reorderRemoteServiceSublayers(id, 'a', 'c');
        await nextTick();
        assertStyles({ c: 'custom-c', a: 'custom-a' });
        removeRemoteServiceSublayer(id, 'c');
        await nextTick();
        assertStyles({ a: 'custom-a' });
        expect(record.wmsSublayerStyles).toEqual({ a: 'custom-a' });
    });
    it('rebuilds both engine sources for explicit style changes and retains names on metadata-only registration', async () => {
        const { id, record, olLayers, imagery } = setup();
        const previousOl = [...olLayers];
        const previousCesium = [...imagery];
        registerRemoteService({ ...record, layersParam: 'b,a', selectedLayerId: 'b,a', styles: 'new-b,new-a' });
        await nextTick();
        expect(olLayers.every((layer) => !previousOl.includes(layer))).toBe(true);
        expect(imagery.every((layer) => !previousCesium.includes(layer))).toBe(true);
        for (const layer of olLayers) {
            const params = layer.getSource().getParams();
            expect(params.STYLES).toBe('new-' + params.LAYERS);
        }
        for (const layer of imagery) expect(layer.provider.options.parameters.styles).toBe('new-' + layer.provider.options.layers);
        const { styles: _styles, ...metadata } = record;
        registerRemoteService({ ...metadata, layersParam: 'a,b', selectedIds: ['a', 'b'] });
        await nextTick();
        expect(getRemoteService(id)?.wmsSublayerStyles).toEqual({ b: 'new-b', a: 'new-a' });
        registerRemoteService({ ...record, styles: '' });
        await nextTick();
        for (const layer of olLayers) expect(layer.getSource().getParams().STYLES).toBe('');
        for (const layer of imagery) expect(layer.provider.options.parameters.styles).toBe('');
    });
    it('resolves legacy and unspecified WMS styles without using capabilities indexes', () => {
        const { record } = setup('wms', true, {
            sublayers: ['a', 'b', 'c'].map((name) => ({ name, title: name, label: name })),
            layersParam: 'c', selectedLayerId: 'c', selectedIds: ['c'], styles: 'custom-c',
        });
        delete record.wmsSublayerStyles;
        expect(remoteServiceRecordForSublayer(record, 'c').styles).toBe('custom-c');
        expect(remoteServiceRecordForSublayer(record, 'a').styles).toBe('');
        record.styles = undefined;
        expect(remoteServiceRecordForSublayer(record, 'c').styles).toBe('');
    });
    it('prunes opacity metadata when sublayers are removed or replaced', () => {
        const { id, record } = setup();
        setRemoteServiceSublayerOpacity(id, 'a', 0.3);
        setRemoteServiceSublayerOpacity(id, 'b', 0.7);
        removeRemoteServiceSublayer(id, 'a');
        expect(record.sublayerOpacities).toEqual({ b: 0.7 });
        registerRemoteService({ ...record, sublayers: [{ name: 'c', title: 'C', label: 'C' }], selectedIds: ['c'] });
        expect(record.sublayerOpacities).toEqual({});
    });
    it('creates separate WMS requests with matching per-layer styles and one TOC service', () => {
        const { record, olLayers, imagery } = setup();
        expect(olLayers).toHaveLength(2);
        expect(imagery).toHaveLength(2);
        for (const layer of olLayers) {
            const name = layer.get('rsvcSublayerId');
            expect(layer.getSource().getParams()).toMatchObject({ LAYERS: name, STYLES: 'style-' + name });
        }
        for (const layer of imagery) {
            expect(layer.provider.options.layers).toMatch(/^[ab]$/);
            expect(layer.provider.options.parameters.styles).toBe('style-' + layer.provider.options.layers);
        }
        const services = buildRemoteServiceGroup([record])[0].children;
        expect(services).toHaveLength(1);
        expect(services[0].children.every((child: any) => child.supportsOpacity)).toBe(true);
    });

    it('multiplies child and parent opacity in place without rebuilding providers', async () => {
        const { id, record, olLayers, imagery } = setup();
        const olBefore = [...olLayers];
        const ceBefore = [...imagery];
        const signature = renderSignature(record);
        setRemoteServiceSublayerOpacity(id, 'a', 0.4);
        setRemoteServiceOpacity(id, 0.5);
        await nextTick();
        expect(renderSignature(record)).toBe(signature);
        expect(olLayers).toEqual(olBefore);
        expect(imagery).toEqual(ceBefore);
        for (const layer of olLayers) expect(layer.getOpacity()).toBeCloseTo(layer.get('rsvcSublayerId') === 'a' ? 0.2 : 0.5);
        for (const layer of imagery) expect(layer.alpha).toBeCloseTo(layer.provider.options.layers === 'a' ? 0.2 : 0.5);
        const leaf = buildRemoteServiceGroup([record])[0].children[0].children.find((child: any) => child.name === 'a');
        expect(leaf.opacity).toBe(0.4);
    });

    it('keeps child opacity after hide/show and removes all handles when the last child is removed', async () => {
        const { id, olLayers, imagery } = setup();
        setRemoteServiceSublayerOpacity(id, 'a', 0);
        setRemoteServiceSublayer(id, 'a', false);
        await nextTick();
        expect(olLayers).toHaveLength(1);
        expect(imagery).toHaveLength(1);
        setRemoteServiceSublayer(id, 'a', true);
        await nextTick();
        expect(olLayers.find((layer) => layer.get('rsvcSublayerId') === 'a').getOpacity()).toBe(0);
        removeRemoteServiceSublayer(id, 'a');
        await nextTick();
        expect(olLayers).toHaveLength(1);
        removeRemoteServiceSublayer(id, 'b');
        await nextTick();
        expect(olLayers).toHaveLength(0);
        expect(imagery).toHaveLength(0);
        expect(getRemoteService(id)).toBeNull();
    });

    it('applies the same visual order in OL z-index and Cesium collection order', async () => {
        const { id, olLayers, imagery } = setup();
        reorderRemoteServiceSublayers(id, 'a', 'b');
        await nextTick();
        const a = olLayers.find((layer) => layer.get('rsvcSublayerId') === 'a');
        const b = olLayers.find((layer) => layer.get('rsvcSublayerId') === 'b');
        expect(a.getZIndex()).toBeGreaterThan(b.getZIndex());
        expect(imagery[imagery.length - 1].provider.options.layers).toBe('a');
    });

    it('retains the legacy ArcGIS fallback when no sublayer metadata exists', () => {
        const { record, olLayers, imagery } = setup('arcgis', false);
        expect(usesPerSublayerRequests(record)).toBe(false);
        expect(olLayers).toHaveLength(1);
        expect(imagery).toHaveLength(1);
        expect(remoteServiceRecordForSublayer(record, 'missing')).toBe(record);
    });

    it('clamps supported values and ignores invalid or undeclared children', () => {
        const { id, record } = setup();
        setRemoteServiceSublayerOpacity(id, 'a', -1);
        expect(effectiveRemoteSublayerOpacity(record, 'a')).toBe(0);
        setRemoteServiceSublayerOpacity(id, 'a', 2);
        setRemoteServiceSublayerOpacity(id, 'a', NaN);
        setRemoteServiceSublayerOpacity(id, 'missing', 0.3);
        expect(record.sublayerOpacities).toEqual({ a: 1 });
    });
});
