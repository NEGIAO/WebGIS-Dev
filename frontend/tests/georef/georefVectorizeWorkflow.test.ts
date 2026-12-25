import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { computed, createRenderer, nextTick, ref } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiInspect = vi.hoisted(() => vi.fn());
const apiVectorize = vi.hoisted(() => vi.fn());
const triggerDownload = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/georef', () => ({
    apiGeorefRestore: vi.fn(),
    apiGeorefRestoreVector: vi.fn(),
    apiGeorefRestoreModel3d: vi.fn(),
    apiGeorefVectorizeInspect: apiInspect,
    apiGeorefVectorize: apiVectorize,
}));

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload: triggerDownload,
}));

vi.mock('@common/data-import/yieldUi', () => ({
    withImportMask: (_label: string, fn: () => Promise<any>) => fn(),
}));

vi.mock('@common/ui/loading', () => ({
    setLoadingProgressDetail: vi.fn(),
}));

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (key: string) => key }),
}));

vi.mock('@common/ui/ThemedSelect.vue', () => ({
    default: {
        name: 'ThemedSelect',
        props: ['modelValue', 'options', 'placeholder', 'ariaLabel'],
        emits: ['update:modelValue'],
        template: '<div class="themed-select-stub"></div>',
    },
}));

import {
    DEFAULT_VECTORIZE_COLOR_TOLERANCE,
    DEFAULT_VECTORIZE_SIMPLIFY_PX,
    buildSwatchGroupsFromPalette,
    buildVectorizeConfigPayload,
    buildVectorizedPresentation,
    mergeSwatchGroups,
    splitColorFromGroup,
} from '../../src/domains/common/data-import/utils/georefVectorizeUtils';
import { useGeorefRestore } from '../../src/domains/common/data-import/composables/useGeorefRestore';
import { useGeorefVectorize } from '../../src/domains/common/data-import/composables/useGeorefVectorize';

const t = (key: string) => key;
const makeMessage = () => ({
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    soup: vi.fn(),
});

describe('georef vectorize utilities & workflow', () => {
    beforeEach(() => {
        apiInspect.mockReset();
        apiVectorize.mockReset();
        triggerDownload.mockReset();
    });

    it('builds swatch groups, merges similar shades and splits them back', () => {
        const groups = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.45, pixel_count: 4500 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.35, pixel_count: 3500 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 2000 },
        ], '类别');
        // 多色时默认取消勾选占比最大的背景色
        expect(groups[0].selected).toBe(false);
        expect(groups[1].selected).toBe(true);
        expect(groups[2].selected).toBe(true);

        const merged = mergeSwatchGroups(groups, groups[2].id, groups[1].id);
        expect(merged).toHaveLength(2);
        expect(merged[1].colors).toEqual(['#dce9ef', '#eff1ec']);
        expect(merged[1].totalRatio).toBeCloseTo(0.55, 4);

        const split = splitColorFromGroup(merged, merged[1].id, '#eff1ec', '类别');
        expect(split).toHaveLength(3);
        expect(split[1].colors).toEqual(['#dce9ef']);
        expect(split[2].colors).toEqual(['#eff1ec']);
    });

    it('emits unchecked swatches as background_colors with default tolerance 22', () => {
        const groups = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.45, pixel_count: 4500 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.35, pixel_count: 3500 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 2000 },
        ]);
        // 仅勾选建筑色
        groups[0].selected = false;
        groups[1].selected = false;
        groups[2].selected = true;
        groups[2].classId = 'building';
        groups[2].classCn = '建筑';

        const cfg = buildVectorizeConfigPayload({
            mode: 'color_classes',
            alphaThreshold: 128,
            alphaClassId: 'fg',
            alphaClassCn: '前景',
            swatchGroups: groups,
            morphClean: true,
            keepHoles: true,
            minAreaM2: 5,
            simplifyPx: 1,
            connectivity: 8,
        });

        expect(DEFAULT_VECTORIZE_COLOR_TOLERANCE).toBe(22);
        expect(DEFAULT_VECTORIZE_SIMPLIFY_PX).toBe(1.1);
        expect(cfg.color_tolerance).toBe(22);
        expect(cfg.smooth_contour).toBe(true);
        expect(cfg.classes).toEqual([
            { class_id: 'building', class_cn: '建筑', colors: ['#eff1ec'], display_color: '#eff1ec' },
        ]);
        expect(cfg.background_colors).toEqual(['#fcf9f2', '#dce9ef']);

        const noSmooth = buildVectorizeConfigPayload({
            mode: 'color_classes',
            alphaThreshold: 128,
            alphaClassId: 'fg',
            alphaClassCn: '前景',
            swatchGroups: groups,
            morphClean: true,
            smoothContour: false,
            keepHoles: true,
            minAreaM2: 5,
            simplifyPx: 1.1,
            connectivity: 8,
        });
        expect(noSmooth.smooth_contour).toBe(false);
        expect(noSmooth.simplify_px).toBe(1.1);
    });

    it('builds unique-renderer StyleDocument without shadowing symbolOverrides', () => {
        const doc = buildVectorizedPresentation([
            { class: 'building', class_cn: '建筑', color: '#d9534f', count: 3, area_m2: 1200 },
            { class: 'road', class_cn: '道路', color: '#4e79a7', count: 2, area_m2: 800 },
        ]);
        expect(doc).toBeTruthy();
        expect(doc!.renderer.type).toBe('unique');
        if (doc!.renderer.type === 'unique') {
            expect(doc!.renderer.field).toBe('class');
            expect(doc!.renderer.values).toHaveLength(2);
            expect(doc!.renderer.values[0].symbol?.fillColor).toBe('#d9534f');
            expect(doc!.renderer.values[0].symbol?.fillOpacity).toBe(1);
            expect(doc!.renderer.values[0].symbol?.strokeOpacity).toBe(1);
            expect(doc!.renderer.values[1].symbol?.fillOpacity).toBe(1);
            expect(doc!.renderer.values[1].symbol?.strokeOpacity).toBe(1);
            expect(doc!.renderer.defaultSymbol?.fillOpacity).toBe(1);
            expect(doc!.renderer.defaultSymbol?.strokeOpacity).toBe(1);
        }
        expect(doc!.symbolOverrides).toEqual({});
        expect(doc!.label.field).toBe('class_cn');
        expect(doc!.label.enabled).toBe(false);
    });

    it('auto-switches mode on inspect and emits restore-ready geojson payload with presentation', async () => {
        const onVectorReady = vi.fn();
        const message = makeMessage();
        const ctrl = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady,
            message: message as any,
            t,
        });

        // 1. 从栅格回注直连 GeoTIFF（含透明通道 → 自动切 alpha 模式）
        apiInspect.mockResolvedValueOnce({
            width: 128,
            height: 128,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1.0, 1.0],
            has_alpha: true,
            transparent_ratio: 0.6,
            suggested_mode: 'alpha',
            palette: [{ hex: '#1e8cd2', rgb: [30, 140, 210], ratio: 1.0, pixel_count: 6500 }],
        });
        const tifFile = new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'water_restored.tif', { type: 'image/tiff' });
        ctrl.loadFromRestoredRaster(tifFile);
        await vi.waitFor(() => expect(ctrl.inspectResult.value).not.toBeNull());
        expect(ctrl.extractMode.value).toBe('alpha');
        expect(ctrl.needsSidecar.value).toBe(false);
        expect(ctrl.canVectorize.value).toBe(true);

        // 2. 执行矢量化并验证自动上图事件
        const geojsonBlob = new Blob([JSON.stringify({ type: 'FeatureCollection', features: [] })], {
            type: 'application/geo+json',
        });
        apiVectorize.mockResolvedValueOnce({
            data: geojsonBlob,
            headers: {
                'content-disposition': "attachment; filename*=UTF-8''water_vectorized.geojson",
                'x-georef-feature-count': '2',
                'x-georef-vectorize-mode': 'alpha',
                'x-georef-vectorize-total-area': '520.50',
                'x-georef-vectorize-classes': encodeURIComponent(JSON.stringify([
                    { class: 'water', class_cn: '水体', color: '#1e8cd2', count: 2, area_m2: 520.5 },
                ])),
            },
        });
        ctrl.applyPromptPresetDefaults('waterExtract');
        await ctrl.executeVectorize();

        expect(triggerDownload).toHaveBeenCalledWith(geojsonBlob, 'water_vectorized.geojson');
        expect(onVectorReady).toHaveBeenCalledTimes(1);
        const readyPayload = onVectorReady.mock.calls[0][0];
        expect(readyPayload.kind).toBe('geojson');
        expect(readyPayload.filename).toBe('water_vectorized.geojson');
        expect(readyPayload.presentation?.renderer?.type).toBe('unique');
        expect(readyPayload.intake).toEqual({
            name: 'water_vectorized.geojson',
            origin: 'georef',
            type: 'geojson',
            content: geojsonBlob,
            presentation: readyPayload.presentation,
        });
        expect(ctrl.resultSummary.value?.featureCount).toBe(2);
        expect(ctrl.resultSummary.value?.totalAreaM2).toBe(520.5);

        // 3. 非透明分类图自动切 color_classes 模式
        apiInspect.mockResolvedValueOnce({
            width: 128,
            height: 128,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1.0, 1.0],
            has_alpha: false,
            transparent_ratio: 0,
            suggested_mode: 'color_classes',
            palette: [
                { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.5, pixel_count: 8000 },
                { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.5, pixel_count: 8000 },
            ],
        });
        ctrl.acceptImageFile(new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'landcover.tif', { type: 'image/tiff' }));
        await vi.waitFor(() => expect(ctrl.extractMode.value).toBe('color_classes'));
        expect(ctrl.colorTolerance.value).toBe(22);
        expect(ctrl.simplifyPx.value).toBe(1.1);
        expect(ctrl.smoothContour.value).toBe(true);
        expect(ref(ctrl.swatchGroups).value).toHaveLength(2);

        // 4. 响应头缺省 x-georef-vectorize-classes 时，兜底从 GeoJSON body 推导 unique 表达
        const fallbackBlob = new Blob([JSON.stringify({
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] },
                properties: { class: 'building', class_cn: '建筑', source_color: '#eff1ec', area_m2: 1400 },
            }],
        })], { type: 'application/geo+json' });
        apiVectorize.mockResolvedValueOnce({
            data: fallbackBlob,
            headers: {
                'content-disposition': "attachment; filename*=UTF-8''fallback_vectorized.geojson",
                'x-georef-feature-count': '1',
                'x-georef-vectorize-mode': 'color_classes',
                'x-georef-vectorize-total-area': '1400.00',
            },
        });
        await ctrl.executeVectorize();
        const fallbackPayload = onVectorReady.mock.calls.at(-1)![0];
        expect(fallbackPayload.presentation?.renderer?.type).toBe('unique');
        if (fallbackPayload.presentation?.renderer?.type === 'unique') {
            expect(fallbackPayload.presentation.renderer.values[0].symbol?.fillColor).toBe('#eff1ec');
        }
        ctrl.dispose();
    });

    it('mounts and updates GeorefVectorizeWorkbench without Vue warnings or null-ref errors', async () => {
        const { default: GeorefVectorizeWorkbenchDef } = await import(
            '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench'
        );
        const vuePath = resolve(__dirname, '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue');
        const { descriptor } = parse(readFileSync(vuePath, 'utf-8'));
        const compiled = compileTemplate({
            source: descriptor.template!.content,
            filename: 'GeorefVectorizeWorkbench.vue',
            id: 'wb-test',
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const warnings: string[] = [];
        const errors: unknown[] = [];

        const nodeOps = {
            insert(el: any, parent: any, anchor: any) {
                if (!parent) throw new Error('INSERT_NO_PARENT');
                el.parentNode = parent;
                const idx = anchor ? parent.children.indexOf(anchor) : -1;
                if (idx >= 0) parent.children.splice(idx, 0, el);
                else parent.children.push(el);
            },
            remove(el: any) {
                const p = el.parentNode;
                if (p) {
                    const i = p.children.indexOf(el);
                    if (i >= 0) p.children.splice(i, 1);
                    el.parentNode = null;
                }
            },
            createElement(tag: string) {
                return {
                    tag, props: {}, children: [], parentNode: null, value: '', checked: false,
                    addEventListener: vi.fn(), removeEventListener: vi.fn(),
                    dispatchEvent: vi.fn(), click: vi.fn(), focus: vi.fn(),
                    setAttribute: vi.fn(), removeAttribute: vi.fn(),
                };
            },
            createText(text: string) { return { tag: '#text', text, parentNode: null }; },
            createComment(text: string) { return { tag: '#comment', text, parentNode: null }; },
            setText(node: any, text: string) { node.text = text; },
            setElementText(el: any, text: string) { el.children = []; el.text = text; },
            parentNode(node: any) { return node.parentNode; },
            nextSibling(node: any) {
                const p = node.parentNode;
                if (!p) return null;
                return p.children[p.children.indexOf(node) + 1] || null;
            },
            patchProp(el: any, key: string, _prev: any, next: any) {
                el.props[key] = next;
                if (key === 'value') el.value = next;
                if (key === 'checked') el.checked = next;
            },
        };

        const ctrl = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady: vi.fn(),
            message: makeMessage() as any,
            t,
        });

        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            ...GeorefVectorizeWorkbenchDef,
            render,
        }, { controller: ctrl, disabled: false });
        app.config.warnHandler = (msg) => warnings.push(msg);
        app.config.errorHandler = (err) => errors.push(err);

        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        // Alpha 模式
        ctrl.inspectResult.value = {
            width: 64, height: 64, source_format: 'geotiff',
            has_georef: true, georef_source: 'geotiff', crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81], pixel_size_m: [1, 1],
            has_alpha: true, transparent_ratio: 0.5, suggested_mode: 'alpha', palette: [],
        };
        ctrl.extractMode.value = 'alpha';
        await nextTick();

        // 多色板模式 + 色卡合并（渲染 merged-tags）+ 展开高级设置 + 结果摘要卡
        ctrl.inspectResult.value = {
            ...ctrl.inspectResult.value,
            has_alpha: false,
            transparent_ratio: 0,
            suggested_mode: 'color_classes',
        };
        ctrl.extractMode.value = 'color_classes';
        ctrl.swatchGroups.value = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.5, pixel_count: 2000 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.3, pixel_count: 1200 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 800 },
        ]);
        ctrl.mergeGroupInto(ctrl.swatchGroups.value[2].id, ctrl.swatchGroups.value[1].id);
        ctrl.advancedOpen.value = true;
        ctrl.smoothContour.value = false;
        ctrl.smoothContour.value = true;
        ctrl.resultSummary.value = {
            featureCount: 1, repairedCount: 1, totalAreaM2: 800,
            mode: 'color_classes', filename: 'test.geojson',
            classes: [{ class: 'building', class_cn: '建筑', color: '#dce9ef', count: 1, area_m2: 800 }],
        };
        await nextTick();

        app.unmount();
        ctrl.dispose();

        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('assigns smallest unused class_N on split and deduplicates/clamps vectorize config payload', () => {
        const groups = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.45, pixel_count: 4500 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.35, pixel_count: 3500 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 2000 },
        ], '类别');
        // 合并 class_2 到 class_1 → 剩余 class_1 与 class_3；再从 class_1 拆分回独立组时应补位 class_2 而非撞名 class_3
        const merged = mergeSwatchGroups(groups, groups[1].id, groups[0].id);
        expect(merged.map((g) => g.classId)).toEqual(['class_1', 'class_3']);

        const split = splitColorFromGroup(merged, merged[0].id, '#dce9ef', '类别');
        expect(split).toHaveLength(3);
        expect(split.map((g) => g.classId)).toEqual(['class_1', 'class_2', 'class_3']);
        expect(new Set(split.map((g) => g.classId)).size).toBe(3);

        // 用户手工把多个选中类别改成相同 classId 时，payload 自动去重为 _2 / _3
        split[0].selected = true;
        split[0].classId = 'building';
        split[1].selected = true;
        split[1].classId = 'building';
        split[2].selected = true;
        split[2].classId = 'building';

        const cfg = buildVectorizeConfigPayload({
            mode: 'color_classes',
            alphaThreshold: 128,
            alphaClassId: 'fg',
            alphaClassCn: '前景',
            swatchGroups: split,
            colorTolerance: '',
            morphClean: true,
            keepHoles: true,
            minAreaM2: 5e9,
            simplifyPx: 1.1,
            connectivity: 8,
        });

        expect(cfg.classes?.map((c) => c.class_id)).toEqual(['building', 'building_2', 'building_3']);
        expect(cfg.color_tolerance).toBe(DEFAULT_VECTORIZE_COLOR_TOLERANCE);
        expect(cfg.min_area_m2).toBe(1e8);
    });

    it('guards zero-feature vectorization without downloading or mounting layer, and passes AbortSignal', async () => {
        const onVectorReady = vi.fn();
        const message = makeMessage();
        const ctrl = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady,
            message: message as any,
            t,
        });

        apiInspect.mockResolvedValueOnce({
            width: 128,
            height: 128,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1, 1],
            has_alpha: true,
            transparent_ratio: 0.9,
            suggested_mode: 'alpha',
            palette: [],
        });
        ctrl.loadFromRestoredRaster(new File([new Uint8Array([1, 2, 3, 4])], 'empty.tif', { type: 'image/tiff' }));
        await vi.waitFor(() => expect(ctrl.canVectorize.value).toBe(true));

        const emptyBlob = new Blob([JSON.stringify({ type: 'FeatureCollection', features: [] })], {
            type: 'application/geo+json',
        });
        apiVectorize.mockResolvedValueOnce({
            data: emptyBlob,
            headers: {
                'content-disposition': "attachment; filename*=UTF-8''empty_vectorized.geojson",
                'x-georef-feature-count': '0',
                'x-georef-repaired-features': '0',
                'x-georef-vectorize-mode': 'alpha',
                'x-georef-vectorize-total-area': '0',
                'x-georef-vectorize-classes': encodeURIComponent(JSON.stringify([])),
            },
        });

        await ctrl.executeVectorize();

        expect(apiVectorize).toHaveBeenCalledTimes(1);
        expect(apiVectorize.mock.calls[0][2]).toBeInstanceOf(AbortSignal);
        expect(triggerDownload).not.toHaveBeenCalled();
        expect(onVectorReady).not.toHaveBeenCalled();
        expect(message.success).not.toHaveBeenCalled();
        expect(message.warning).toHaveBeenCalledWith('georef.vectorizeEmptyWarning');
        expect(ctrl.resultSummary.value).toEqual({
            featureCount: 0,
            repairedCount: 0,
            totalAreaM2: 0,
            mode: 'alpha',
            filename: 'empty_vectorized.geojson',
            classes: [],
        });

        // dispose() cancels an in-flight vectorize request without surfacing an error toast
        let capturedSignal: AbortSignal | undefined;
        apiVectorize.mockImplementationOnce((_fd: FormData, _onProg: any, signal?: AbortSignal) => {
            capturedSignal = signal;
            return new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new Error('aborted')));
            });
        });
        const pending = ctrl.executeVectorize();
        expect(capturedSignal?.aborted).toBe(false);
        ctrl.dispose();
        expect(capturedSignal?.aborted).toBe(true);
        await pending;
        expect(message.error).not.toHaveBeenCalled();
    });

    it('clears stale sidecarFile when loadFromRestoredRaster is invoked without sidecar', async () => {
        const ctrl = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady: vi.fn(),
            message: makeMessage() as any,
            t,
        });

        const manualSidecar = new File(['{"version":1}'], 'old.georef.json', { type: 'application/json' });
        ctrl.acceptSidecarFile(manualSidecar);
        expect(ctrl.sidecarFile.value).toBe(manualSidecar);

        apiInspect.mockResolvedValueOnce({
            width: 64,
            height: 64,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1, 1],
            has_alpha: false,
            transparent_ratio: 0,
            suggested_mode: 'color_classes',
            palette: [],
        });
        const restoredTif = new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], 'restored.tif', { type: 'image/tiff' });
        ctrl.loadFromRestoredRaster(restoredTif, null);

        expect(ctrl.sidecarFile.value).toBeNull();
        expect(ctrl.sidecarAutoFilled.value).toBe(false);
        await vi.waitFor(() => expect(ctrl.inspectResult.value).not.toBeNull());
        ctrl.dispose();
    });

    it('preserves editedFile across raster -> vectorize -> raster but clears it on raster -> vectorize -> vector', () => {
        const editedFile = ref<File | null>(new File([new Uint8Array([1, 2])], 'edited.png', { type: 'image/png' }));
        const sidecarFile = ref<File | null>(null);
        const fileError = ref('');
        const imageInput = ref<HTMLInputElement | null>({ value: 'C:\\fakepath\\edited.png' } as any);
        const progressText = ref('');

        const restore = useGeorefRestore({
            editedFile,
            sidecarFile,
            fileError,
            imageInput,
            progressText,
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onRestoreReady: vi.fn(),
            message: makeMessage() as any,
            t,
        });

        // raster -> vectorize -> raster: retains editedFile
        restore.onRestoreModeChange('vectorize');
        expect(restore.restoreMode.value).toBe('vectorize');
        expect(editedFile.value).not.toBeNull();

        restore.onRestoreModeChange('raster');
        expect(restore.restoreMode.value).toBe('raster');
        expect(editedFile.value?.name).toBe('edited.png');

        // raster -> vectorize -> vector: clears incompatible raster editedFile
        restore.restoreSummary.value = 'old summary';
        restore.aspectWarning.value = true;
        restore.downscaledWarning.value = true;
        restore.alphaPreserved.value = true;

        restore.onRestoreModeChange('vectorize');
        restore.onRestoreModeChange('vector');
        expect(restore.restoreMode.value).toBe('vector');
        expect(editedFile.value).toBeNull();
        expect(restore.restoreSummary.value).toBe('');
        expect(restore.aspectWarning.value).toBe(false);
        expect(restore.downscaledWarning.value).toBe(false);
        expect(restore.alphaPreserved.value).toBe(false);
        expect(imageInput.value?.value).toBe('');

        // vector -> vectorize -> vector: retains new vector file
        const vecFile = new File(['{}'], 'local.geojson', { type: 'application/geo+json' });
        editedFile.value = vecFile;
        restore.onRestoreModeChange('vectorize');
        restore.onRestoreModeChange('vector');
        expect(editedFile.value).toBe(vecFile);

        // vector -> vectorize -> model3d: clears vector file
        restore.onRestoreModeChange('vectorize');
        restore.onRestoreModeChange('model3d');
        expect(editedFile.value).toBeNull();
    });
});
