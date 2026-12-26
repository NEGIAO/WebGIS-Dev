import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { computed, createRenderer, nextTick, ref } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiInspect = vi.hoisted(() => vi.fn());
const apiVectorize = vi.hoisted(() => vi.fn());
const apiRestoreStaged = vi.hoisted(() => vi.fn());
const apiDownloadStaged = vi.hoisted(() => vi.fn());
const triggerDownload = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/georef', () => ({
    apiGeorefRestore: vi.fn(),
    apiGeorefRestoreStaged: apiRestoreStaged,
    apiGeorefDownloadStaged: apiDownloadStaged,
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

vi.mock('@common/ui/AccordionCard.vue', () => ({
    default: {
        name: 'AccordionCard',
        props: ['title', 'modelValue', 'defaultOpen', 'variant', 'highlight'],
        emits: ['update:modelValue'],
        template: '<section class="acc-stub"><slot name="icon"></slot><slot name="badge"></slot><slot></slot></section>',
    },
}));

import {
    DEFAULT_VECTORIZE_COLOR_TOLERANCE,
    DEFAULT_VECTORIZE_SIMPLIFY_PX,
    buildLandCoverDirectRgbRules,
    buildSwatchGroupsFromPalette,
    buildVectorizeConfigPayload,
    buildVectorizedPresentation,
    buildVectorizedPresentationFromGeoJsonText,
    mergeSwatchGroups,
    parseRgbInput,
    splitColorFromGroup,
} from '../../src/domains/common/data-import/utils/georefVectorizeUtils';
import {
    createGeorefExportZip,
    extractSidecarFromZipFile,
} from '../../src/domains/common/data-import/utils/georefTransfer';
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

describe('georef vectorize utilities, ZIP roundtrip & 4-step workflow', () => {
    beforeEach(() => {
        apiInspect.mockReset();
        apiVectorize.mockReset();
        apiRestoreStaged.mockReset();
        apiDownloadStaged.mockReset();
        triggerDownload.mockReset();
    });

    it('packs PNG + .georef.json into ZIP and extracts sidecar back cleanly', async () => {
        const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
        const metaJson = JSON.stringify({ version: 1, crs: 'EPSG:3857', out_w: 512, out_h: 512 });
        const metaBlob = new Blob([metaJson], { type: 'application/json' });

        const zipBlob = await createGeorefExportZip({ pngBlob, metaBlob, baseName: 'campus_map' });
        const zipFile = new File([await zipBlob.arrayBuffer()], 'campus_map.zip', { type: 'application/zip' });
        const extracted = await extractSidecarFromZipFile(zipFile);

        expect(extracted).not.toBeNull();
        expect(extracted!.name).toBe('campus_map.georef.json');
        expect(await extracted!.text()).toBe(metaJson);
    });

    it('parses RGB inputs and builds rgb_direct / parcel_instances configs cleanly', () => {
        expect(parseRgbInput('#FACC15')).toBe('#facc15');
        expect(parseRgbInput('#0f0')).toBe('#00ff00');
        expect(parseRgbInput('250, 204, 21')).toBe('#facc15');
        expect(parseRgbInput('rgb(34, 197, 94)')).toBe('#22c55e');
        expect(parseRgbInput('999, 0, 0')).toBeNull();

        const rules = buildLandCoverDirectRgbRules(t);
        expect(rules).toHaveLength(6);
        const rgbCfg = buildVectorizeConfigPayload({
            mode: 'rgb_direct',
            alphaThreshold: 128,
            alphaClassId: 'fg',
            alphaClassCn: '前景',
            swatchGroups: [],
            directRgbRules: rules,
            colorTolerance: 18,
            morphClean: false,
            smoothContour: false,
            keepHoles: true,
            minAreaM2: 2,
            simplifyPx: 0.8,
            connectivity: 8,
        });
        expect(rgbCfg.mode).toBe('rgb_direct');
        expect(rgbCfg.classes).toHaveLength(6);
        expect(rgbCfg.morph_clean).toBe(false);
        expect(rgbCfg.color_tolerance).toBe(18);

        const parcelCfg = buildVectorizeConfigPayload({
            mode: 'parcel_instances',
            alphaThreshold: 128,
            alphaClassId: 'fg',
            alphaClassCn: '前景',
            swatchGroups: [],
            parcelClassId: 'cropland',
            parcelClassCn: '耕地地块',
            parcelMinSaturation: 70,
            parcelFlatTol: 20,
            parcelBorderExpandPx: 2,
            morphClean: true, // parcel_instances 强制关闭破坏细长地块的 5x5 开运算
            keepHoles: true,
            minAreaM2: 10,
            simplifyPx: 0.8,
            connectivity: 8,
        });
        expect(parcelCfg.mode).toBe('parcel_instances');
        expect(parcelCfg.morph_clean).toBe(false);
        expect(parcelCfg.connectivity).toBe(4);
        expect(parcelCfg.parcel_min_saturation).toBe(70);
        expect(parcelCfg.parcel_border_expand_px).toBe(2);
    });

    it('builds swatch groups, merges similar shades and splits them back', () => {
        const groups = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.45, pixel_count: 4500 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.35, pixel_count: 3500 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 2000 },
        ], '类别');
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
        expect(cfg.classes).toEqual([
            { class_id: 'building', class_cn: '建筑', colors: ['#eff1ec'], display_color: '#eff1ec' },
        ]);
        expect(cfg.background_colors).toEqual(['#fcf9f2', '#dce9ef']);
    });

    it('builds per-parcel fill presentation from GeoJSON text', () => {
        const jsonText = JSON.stringify({
            type: 'FeatureCollection',
            features: [
                {
                    type: 'Feature',
                    id: 'parcel_001',
                    geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                    properties: { parcel_id: 1, class: 'cropland', class_cn: '耕地地块', source_color: '#22c55e', fill: '#22c55e', 'fill-opacity': 0.78, stroke: '#111827' },
                },
                {
                    type: 'Feature',
                    id: 'parcel_002',
                    geometry: { type: 'Polygon', coordinates: [[[2, 2], [3, 2], [3, 3], [2, 2]]] },
                    properties: { parcel_id: 2, class: 'cropland', class_cn: '耕地地块', source_color: '#f97316', fill: '#f97316', 'fill-opacity': 0.78, stroke: '#111827' },
                },
            ],
        });
        const doc = buildVectorizedPresentationFromGeoJsonText(jsonText);
        expect(doc?.renderer.type).toBe('unique');
        if (doc?.renderer.type === 'unique') {
            expect(doc.renderer.field).toBe('fill');
            expect(doc.renderer.values.map((v) => v.value)).toEqual(['#22c55e', '#f97316']);
        }
    });

    it('stages raster in step 3 without auto-download and reuses raster_id in step 4 with zero re-upload', async () => {
        const onRestoreReady = vi.fn();
        const message = makeMessage();
        const editedFile = ref<File | null>(new File([new Uint8Array([1, 2, 3])], 'edited.png', { type: 'image/png' }));
        const sidecarFile = ref<File | null>(null);
        const fileError = ref('');
        const imageInput = ref<HTMLInputElement | null>(null);
        const progressText = ref('');

        const restore = useGeorefRestore({
            editedFile,
            sidecarFile,
            fileError,
            imageInput,
            progressText,
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onRestoreReady,
            message: message as any,
            t,
        });

        expect(restore.restoreModes.map((m) => m.value)).toEqual(['raster', 'model3d']);

        apiRestoreStaged.mockResolvedValueOnce({
            status: 'success',
            raster_id: 'a'.repeat(32),
            filename: 'edited_restored.tif',
            size_bytes: 20480,
            width: 512,
            height: 512,
            band_count: 3,
            alpha_preserved: false,
            aspect_warning: false,
            downscaled: false,
            expires_in_sec: 1200,
        });
        await restore.restoreTif();
        expect(triggerDownload).not.toHaveBeenCalled();
        expect(onRestoreReady).not.toHaveBeenCalled();
        expect(restore.lastRestoredRaster.value?.rasterId).toBe('a'.repeat(32));

        // 主动下载暂存 GeoTIFF
        const tifBlob = new Blob([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], { type: 'image/tiff' });
        apiDownloadStaged.mockResolvedValueOnce({ data: tifBlob, headers: {} });
        await restore.downloadStagedRaster();
        expect(triggerDownload).toHaveBeenCalledWith(tifBlob, 'edited_restored.tif');

        // 主动加载到地图（复用 cachedBlob，不再二次请求后端）
        await restore.loadStagedRasterToMap();
        expect(apiDownloadStaged).toHaveBeenCalledTimes(1);
        expect(onRestoreReady).toHaveBeenCalledTimes(1);

        // 步骤 4 直接绑定 raster_id：inspect 与 vectorize 均不附带 image 二进制
        const onVectorReady = vi.fn();
        const vec = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady,
            message: message as any,
            t,
        });
        vec.applyPromptPresetDefaults('croplandParcel');
        expect(vec.extractMode.value).toBe('parcel_instances');

        apiInspect.mockResolvedValueOnce({
            width: 512,
            height: 512,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1, 1],
            has_alpha: false,
            transparent_ratio: 0,
            parcel_candidate_ratio: 0.32,
            suggested_mode: 'color_classes',
            palette: [],
        });
        vec.loadFromStagedRaster({
            rasterId: 'a'.repeat(32),
            filename: 'edited_restored.tif',
            sizeBytes: 20480,
            width: 512,
            height: 512,
        });
        await vi.waitFor(() => expect(vec.canVectorize.value).toBe(true));

        const inspectForm = apiInspect.mock.calls[0][0] as FormData;
        expect(inspectForm.get('raster_id')).toBe('a'.repeat(32));
        expect(inspectForm.get('image')).toBeNull();
        expect(vec.extractMode.value).toBe('parcel_instances');

        const vecBlob = new Blob([JSON.stringify({
            type: 'FeatureCollection',
            features: [{
                type: 'Feature',
                id: 'parcel_001',
                geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                properties: { parcel_id: 1, class: 'cropland', class_cn: '耕地地块', source_color: '#22c55e', fill: '#22c55e', 'fill-opacity': 0.78, stroke: '#111827' },
            }],
        })], { type: 'application/geo+json' });
        apiVectorize.mockResolvedValueOnce({
            data: vecBlob,
            headers: {
                'content-disposition': "attachment; filename*=UTF-8''parcels.geojson",
                'x-georef-feature-count': '1',
                'x-georef-vectorize-mode': 'parcel_instances',
                'x-georef-vectorize-total-area': '1200.00',
                'x-georef-vectorize-classes': encodeURIComponent(JSON.stringify([
                    { class: 'cropland', class_cn: '耕地地块', color: '#22c55e', count: 1, area_m2: 1200 },
                ])),
            },
        });
        await vec.executeVectorize();
        const vecForm = apiVectorize.mock.calls[0][0] as FormData;
        expect(vecForm.get('raster_id')).toBe('a'.repeat(32));
        expect(vecForm.get('image')).toBeNull();
        expect(onVectorReady).toHaveBeenCalledTimes(1);
        expect(onVectorReady.mock.calls[0][0].presentation?.renderer?.type).toBe('unique');
        vec.dispose();
    });

    it('builds unique-renderer StyleDocument without shadowing symbolOverrides', () => {
        const doc = buildVectorizedPresentation([
            { class: 'building', class_cn: '建筑', color: '#d9534f', count: 3, area_m2: 1200 },
            { class: 'road', class_cn: '道路', color: '#4e79a7', count: 2, area_m2: 800 },
        ]);
        expect(doc).toBeTruthy();
        expect(doc!.renderer.type).toBe('unique');
        expect(doc!.symbolOverrides).toEqual({});
        expect(doc!.label.field).toBe('class_cn');
        expect(doc!.label.enabled).toBe(false);
    });

    it('mounts and switches GeorefVectorizeWorkbench across all 4 modes without warnings', async () => {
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

        ctrl.stagedRaster.value = {
            rasterId: 'b'.repeat(32),
            filename: 'staged.tif',
            sizeBytes: 10240,
            width: 64,
            height: 64,
        };
        ctrl.inspectResult.value = {
            width: 64, height: 64, source_format: 'geotiff',
            has_georef: true, georef_source: 'geotiff', crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81], pixel_size_m: [1, 1],
            has_alpha: true, transparent_ratio: 0.5, parcel_candidate_ratio: 0.25,
            suggested_mode: 'alpha', palette: [{ hex: '#facc15', rgb: [250, 204, 21], ratio: 0.5, pixel_count: 2048 }],
        };

        // 切换全部 4 种模式
        ctrl.setExtractMode('rgb_direct');
        await nextTick();
        ctrl.setExtractMode('parcel_instances');
        await nextTick();
        ctrl.setExtractMode('alpha');
        await nextTick();
        ctrl.setExtractMode('color_classes');
        ctrl.swatchGroups.value = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.5, pixel_count: 2000 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.3, pixel_count: 1200 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 800 },
        ]);
        ctrl.mergeGroupInto(ctrl.swatchGroups.value[2].id, ctrl.swatchGroups.value[1].id);
        ctrl.advancedOpen.value = true;
        await nextTick();

        app.unmount();
        ctrl.dispose();

        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('clears incompatible editedFile when switching between raster and model3d', () => {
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

        restore.onRestoreModeChange('model3d');
        expect(restore.restoreMode.value).toBe('model3d');
        expect(editedFile.value).toBeNull();
        expect(imageInput.value?.value).toBe('');

        editedFile.value = new File(['glb'], 'building.glb', { type: 'model/gltf-binary' });
        restore.onRestoreModeChange('raster');
        expect(restore.restoreMode.value).toBe('raster');
        expect(editedFile.value).toBeNull();
    });

    it('assigns smallest unused class_N on split and deduplicates/clamps config payload', () => {
        const groups = buildSwatchGroupsFromPalette([
            { hex: '#fcf9f2', rgb: [252, 249, 242], ratio: 0.45, pixel_count: 4500 },
            { hex: '#dce9ef', rgb: [220, 233, 239], ratio: 0.35, pixel_count: 3500 },
            { hex: '#eff1ec', rgb: [239, 241, 236], ratio: 0.2, pixel_count: 2000 },
        ], '类别');
        const merged = mergeSwatchGroups(groups, groups[1].id, groups[0].id);
        const split = splitColorFromGroup(merged, merged[0].id, '#dce9ef', '类别');
        expect(split.map((g) => g.classId)).toEqual(['class_1', 'class_2', 'class_3']);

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

    it('syncs single-class chroma-key overlay presets to rgb_direct with tolerance 32', () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() };
        const vec = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady: vi.fn(),
            message: message as any,
            t: (key: string) => key,
        });

        vec.applyPromptPresetDefaults('roadExtract');
        expect(vec.extractMode.value).toBe('rgb_direct');
        expect(vec.colorTolerance.value).toBe(32);
        expect(vec.morphClean.value).toBe(false);
        expect(vec.seamless.value).toBe(false);
        expect(vec.directRgbRules.value).toHaveLength(1);
        expect(vec.directRgbRules.value[0].classId).toBe('road');
        expect(vec.directRgbRules.value[0].hex).toBe('#ff00ff');

        vec.applyPromptPresetDefaults('landCoverClassify');
        expect(vec.extractMode.value).toBe('rgb_direct');
        expect(vec.seamless.value).toBe(true);
        const lcCfg = buildVectorizeConfigPayload({
            mode: vec.extractMode.value,
            alphaThreshold: vec.alphaThreshold.value,
            alphaClassId: vec.alphaClassId.value,
            alphaClassCn: vec.alphaClassCn.value,
            swatchGroups: [],
            directRgbRules: vec.directRgbRules.value,
            colorTolerance: vec.colorTolerance.value,
            morphClean: vec.morphClean.value,
            smoothContour: vec.smoothContour.value,
            keepHoles: vec.keepHoles.value,
            seamless: vec.seamless.value,
            minAreaM2: vec.minAreaM2.value,
            simplifyPx: vec.simplifyPx.value,
            connectivity: vec.connectivity.value,
        });
        expect(lcCfg.seamless).toBe(true);

        vec.applyPromptPresetDefaults('buildingExtract');
        expect(vec.extractMode.value).toBe('rgb_direct');
        expect(vec.colorTolerance.value).toBe(32);
        expect(vec.seamless.value).toBe(false);
        expect(vec.directRgbRules.value[0].classId).toBe('building');
        expect(vec.directRgbRules.value[0].hex).toBe('#ff0080');

        vec.applyPromptPresetDefaults('superResolution');
        expect(vec.seamless.value).toBe(false);
        expect(vec.colorTolerance.value).toBe(DEFAULT_VECTORIZE_COLOR_TOLERANCE);
    });
});
