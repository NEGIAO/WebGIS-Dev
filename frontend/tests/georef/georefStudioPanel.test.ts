import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { computed, createRenderer, nextTick, ref } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiEstimate = vi.hoisted(() => vi.fn());
const apiExport = vi.hoisted(() => vi.fn());
const apiInspect = vi.hoisted(() => vi.fn());
const apiVectorize = vi.hoisted(() => vi.fn());
const apiRestoreStaged = vi.hoisted(() => vi.fn());
const apiDownloadStaged = vi.hoisted(() => vi.fn());
const apiFromGeoTiff = vi.hoisted(() => vi.fn());
const apiAiConfig = vi.hoisted(() => vi.fn().mockResolvedValue({
    status: 'success',
    data: { is_configured: false, model: '', protocol: 'auto', api_host: '' },
}));
const apiAiGenerate = vi.hoisted(() => vi.fn());
const apiDownloadStagedSource = vi.hoisted(() => vi.fn());
const apiPipelineStart = vi.hoisted(() => vi.fn());
const apiPipelineStatus = vi.hoisted(() => vi.fn());
const apiPipelineCancel = vi.hoisted(() => vi.fn());
const apiDownloadStagedVector = vi.hoisted(() => vi.fn());
const triggerDownload = vi.hoisted(() => vi.fn());
const copyClipboard = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('../../src/api/georef', () => ({
    apiGeorefEstimate: apiEstimate,
    apiGeorefExport: apiExport,
    apiGeorefRestoreStaged: apiRestoreStaged,
    apiGeorefDownloadStaged: apiDownloadStaged,
    apiGeorefRestoreModel3d: vi.fn(),
    apiGeorefVectorizeInspect: apiInspect,
    apiGeorefVectorize: apiVectorize,
    apiGeorefFromGeoTiff: apiFromGeoTiff,
    apiGeorefAiConfig: apiAiConfig,
    apiGeorefAiGenerate: apiAiGenerate,
    apiGeorefDownloadStagedSourceImage: apiDownloadStagedSource,
    apiGeorefPipelineStart: apiPipelineStart,
    apiGeorefPipelineStatus: apiPipelineStatus,
    apiGeorefPipelineCancel: apiPipelineCancel,
    apiGeorefDownloadStagedVector: apiDownloadStagedVector,
}));

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload: triggerDownload,
}));

vi.mock('@common/utils/clipboard', () => ({
    copyToClipboard: copyClipboard,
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

vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({
        success: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    }),
}));

vi.mock('@common/services/runtimeMapTokens', () => ({
    loadRuntimeMapTokens: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/constants', () => ({
    BASEMAP_OPTIONS: [],
    createLayerConfigs: () => [],
}));

vi.mock('@common/map-adapter', () => ({
    getActiveMapEngineAdapter: () => null,
}));

vi.mock('@common/components/ExtentPicker.vue', () => ({
    default: {
        name: 'ExtentPicker',
        props: ['aspectRatio'],
        emits: ['extent-change', 'extent-clear'],
        template: '<div class="extent-picker-stub"></div>',
    },
}));

vi.mock('@common/ui/ThemedSelect.vue', () => ({
    default: {
        name: 'ThemedSelect',
        props: ['modelValue', 'options', 'placeholder', 'ariaLabel', 'searchable', 'compact'],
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

vi.mock('../../src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue', () => ({
    default: {
        name: 'GeorefVectorizeWorkbench',
        props: ['controller', 'disabled', 'hideActionBar', 'availableStagedRaster'],
        emits: ['use-staged', 'clear-staged'],
        template: '<div class="vec-workbench-stub"></div>',
    },
}));

vi.mock('../../src/domains/common/data-import/components/GeorefAiGenerateWorkbench.vue', () => ({
    default: {
        name: 'GeorefAiGenerateWorkbench',
        props: [
            'controller',
            'sidecarFile',
            'sidecarAutoFilled',
            'sidecarAutoReadyTitle',
            'sidecarDragging',
            'presetLabel',
            'disabled',
        ],
        emits: [
            'go-step1',
            'go-step2',
            'switch-channel',
            'open-sidecar-picker',
            'remove-sidecar',
            'sidecar-drag-over',
            'sidecar-drag-leave',
            'sidecar-drop',
        ],
        template: '<div class="ai-workbench-stub"></div>',
    },
}));

vi.mock('../../src/domains/common/data-import/components/GeorefOneClickWorkbench.vue', () => ({
    default: {
        name: 'GeorefOneClickWorkbench',
        props: ['pipeline', 'aiGenerate', 'vectorize', 'exportState', 'tiffSource', 'activePromptPresetId', 'disabled'],
        emits: ['select-preset', 'switch-manual'],
        template: '<div class="oc-workbench-stub"></div>',
    },
}));

vi.mock('../../src/domains/common/data-import/components/GeorefPipelineProgress.vue', () => ({
    default: {
        name: 'GeorefPipelineProgress',
        props: ['pipeline', 'paramsExpanded'],
        emits: ['toggle-setup', 'fine-tune-step4'],
        template: '<div class="pp-card-stub"></div>',
    },
}));

import { useGeorefExport } from '../../src/domains/common/data-import/composables/useGeorefExport';
import { useGeorefVectorize } from '../../src/domains/common/data-import/composables/useGeorefVectorize';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const t = (key: string, params?: Record<string, any>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;

function createNodeOps() {
    return {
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
                tag,
                props: {},
                style: {},
                children: [],
                parentNode: null,
                value: '',
                checked: false,
                scrollTo: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
                click: vi.fn(),
                focus: vi.fn(),
                setAttribute: vi.fn(),
                removeAttribute: vi.fn(),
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
}

function compileSfcRender(vueRelPath: string, id: string) {
    const vuePath = resolve(__dirname, vueRelPath);
    const { descriptor } = parse(readFileSync(vuePath, 'utf-8'));
    const compiled = compileTemplate({
        source: descriptor.template!.content,
        filename: vueRelPath,
        id,
    });
    expect(compiled.errors).toEqual([]);
    const impLine = compiled.code.split('\n')[0];
    const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
    return new Function(
        ...bindings.map((b) => b[0]),
        compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
    )(...bindings.map((b) => b[1]));
}

describe('useGeorefExport', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('tracks extent, quality tiers, estimate metrics, output badge and ZIP/PNG export', async () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;
        const onAutoFillSidecar = vi.fn();
        const ctrl = useGeorefExport({
            tileTemplate: computed(() => 'https://tiles.example.com/{z}/{x}/{y}.png'),
            activePreset: computed(() => ({ id: 'osm', label: 'OSM', template: 'https://tiles.example.com/{z}/{x}/{y}.png' } as any)),
            isBusyExternal: ref(false),
            isUnmounted: () => false,
            onAutoFillSidecar,
            message,
            t,
        });

        expect(ctrl.canExport.value).toBe(false);
        expect(ctrl.outputSummaryBadge.value).toContain('georef.formatTagZip');
        expect(ctrl.outputSummaryBadge.value).toContain('georef.autoNameTag');

        ctrl.outputName.value = 'my campus!';
        ctrl.selectExportFormat('png');
        expect(ctrl.outputSummaryBadge.value).toContain('georef.formatTagPng');
        expect(ctrl.outputSummaryBadge.value).toContain('my-campus');

        apiEstimate.mockResolvedValueOnce({
            status: 'success',
            zoom: 16,
            tile_count: 12,
            out_w: 1536,
            out_h: 1024,
            resolution_m: 1.25,
            ground_width_m: 1920,
            ground_height_m: 1280,
            clipped: false,
        });
        ctrl.applyExtentFromPicker({ extent: [113.9, 34.8, 113.92, 34.81] });
        ctrl.onEdgeChange(1536);
        ctrl.selectAspectRatio('16:9');
        expect(ctrl.canExport.value).toBe(true);
        await vi.waitFor(() => expect(ctrl.estimateMetrics.value?.zoom).toBe(16));
        expect(ctrl.estimateMetrics.value?.tiles).toBe(12);

        apiExport.mockResolvedValueOnce({
            status: 'success',
            image_base64: SAMPLE_PNG_BASE64,
            image_filename: 'out.png',
            metadata: {
                version: 1,
                crs: 'EPSG:3857',
                crs_wkt: '',
                x0: 0,
                y0: 0,
                width_m: 100,
                height_m: 100,
                out_w: 1536,
                out_h: 864,
                bbox_4326: [113.9, 34.8, 113.92, 34.81],
                basemap_name: 'OSM',
                exported_at: '2026-12-26T10:00:00Z',
            },
            info: { zoom: 16, planned_zoom: 16 },
        });
        ctrl.selectExportFormat('zip');
        await ctrl.exportPng();
        expect(ctrl.exported.value?.zipBlob).toBeInstanceOf(Blob);
        expect(onAutoFillSidecar).toHaveBeenCalledTimes(1);
        expect(triggerDownload).toHaveBeenCalledTimes(1);
        expect(triggerDownload.mock.calls[0][1]).toMatch(/\.zip$/);

        ctrl.clearExtent();
        expect(ctrl.hasExtent.value).toBe(false);
        expect(ctrl.estimateMetrics.value).toBeNull();
        ctrl.dispose();
    });

    it('intercepts z19+ export for default imagery presets and allows Google imagery', async () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;
        const activePreset = ref<any>({
            id: 'imagery_tianditu_preset',
            label: '天地图影像',
            template: 'https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
        });
        const ctrl = useGeorefExport({
            tileTemplate: computed(() => activePreset.value.template),
            activePreset: computed(() => activePreset.value),
            isBusyExternal: ref(false),
            isUnmounted: () => false,
            onAutoFillSidecar: vi.fn(),
            message,
            t,
        });

        apiEstimate.mockResolvedValueOnce({
            status: 'success',
            zoom: 19,
            tile_count: 81,
            out_w: 1024,
            out_h: 1024,
            resolution_m: 0.52,
            ground_width_m: 599,
            ground_height_m: 599,
            clipped: false,
        });
        ctrl.applyExtentFromPicker({ extent: [112.306139, 27.477413, 112.311521, 27.482188] });
        await vi.waitFor(() => expect(ctrl.estimateMetrics.value?.zoom).toBe(19));

        expect(ctrl.supportedMaxZoom.value).toBe(18);
        expect(ctrl.isZoomUnsupported.value).toBe(true);
        expect(ctrl.zoomUnsupportedMessage.value).toContain('georef.zoomUnsupportedWarn');
        expect(ctrl.canExport.value).toBe(false);

        await ctrl.exportPng();
        expect(apiExport).not.toHaveBeenCalled();
        expect(message.warning).toHaveBeenCalledTimes(1);

        // Switching to Google imagery lifts the z19 interception
        activePreset.value = {
            id: 'imagery_gac_preset',
            label: '谷歌影像(gac)',
            template: 'https://gac-geo.googlecnapps.club/maps/vt?lyrs=s&x={x}&y={y}&z={z}',
            maxZoom: 20,
        };
        expect(ctrl.supportedMaxZoom.value).toBe(20);
        expect(ctrl.isZoomUnsupported.value).toBe(false);
        expect(ctrl.canExport.value).toBe(true);

        // Google preset without explicit maxZoom still supports z19
        activePreset.value = {
            id: 'google_Backend_Proxy_preset',
            label: 'Google卫星影像(后端代理)',
            template: 'https://proxy.example.com/{z}/{x}/{y}',
        };
        expect(ctrl.supportedMaxZoom.value).toBe(20);
        expect(ctrl.isZoomUnsupported.value).toBe(false);
        expect(ctrl.canExport.value).toBe(true);

        ctrl.dispose();
    });

    it('suppresses error toast when export is canceled via AbortError', async () => {
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;
        const ctrl = useGeorefExport({
            tileTemplate: computed(() => 'https://gac-geo.googlecnapps.club/maps/vt?lyrs=s&x={x}&y={y}&z={z}'),
            activePreset: computed(() => ({
                id: 'imagery_gac_preset',
                label: '谷歌影像(gac)',
                template: 'https://gac-geo.googlecnapps.club/maps/vt?lyrs=s&x={x}&y={y}&z={z}',
                maxZoom: 20,
            } as any)),
            isBusyExternal: ref(false),
            isUnmounted: () => false,
            onAutoFillSidecar: vi.fn(),
            message,
            t,
        });
        apiEstimate.mockResolvedValueOnce({
            status: 'success',
            zoom: 16,
            tile_count: 4,
            out_w: 1024,
            out_h: 1024,
            resolution_m: 1.0,
            ground_width_m: 1024,
            ground_height_m: 1024,
            clipped: false,
        });
        ctrl.applyExtentFromPicker({ extent: [113.9, 34.8, 113.91, 34.81] });
        const cancelErr = Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', name: 'CanceledError' });
        apiExport.mockRejectedValueOnce(cancelErr);

        await ctrl.exportPng();
        expect(message.error).not.toHaveBeenCalled();
        expect(ctrl.exporting.value).toBe(false);
        ctrl.dispose();
    });

    it('maps structured backend export error codes to clear localized messages', async () => {
        const { resolveGeorefExportErrorMessage } = await import(
            '../../src/domains/common/data-import/composables/useGeorefExport'
        );
        expect(
            resolveGeorefExportErrorMessage(
                { detailCode: 'GEOREF_TIANDITU_BACKEND_BLOCKED', status: 502, message: 'raw' },
                t,
            ),
        ).toBe('georef.errTiandituBackendBlocked');
        expect(
            resolveGeorefExportErrorMessage(
                {
                    detailCode: 'GEOREF_UPSTREAM_BLOCKED',
                    status: 502,
                    originalError: { response: { data: { detail: { upstream_status: 403 } } } },
                },
                t,
            ),
        ).toBe('georef.errUpstreamBlocked:{"status":403}');
        expect(
            resolveGeorefExportErrorMessage({ detailCode: 'GEOREF_UPSTREAM_UNREACHABLE', status: 504 }, t),
        ).toBe('georef.errUpstreamUnreachable');
        expect(
            resolveGeorefExportErrorMessage({ detailCode: 'GEOREF_NO_IMAGERY', status: 422 }, t),
        ).toBe('georef.errNoImagery');
    });
});

describe('GeorefStudio 4-step wizard & GeorefVectorizeWorkbench UI', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('mounts GeorefStudio without warnings and handles step navigation, copy feedback, staged handoff and cleanup', async () => {
        const { default: GeorefStudioDef } = await import(
            '../../src/domains/common/data-import/components/GeorefStudio'
        );
        const render = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefStudio.vue',
            'gs-test',
        );
        const warnings: string[] = [];
        const errors: unknown[] = [];
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        let vm: any = null;

        const app = renderer.createApp({
            ...GeorefStudioDef,
            render,
            setup(props: any, ctx: any) {
                vm = GeorefStudioDef.setup!(props, ctx);
                return vm;
            },
        });
        app.config.warnHandler = (msg) => warnings.push(msg);
        app.config.errorHandler = (err) => errors.push(err);

        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();
        expect(errors).toEqual([]);
        expect(vm).not.toBeNull();

        // Dual-mode defaults: 'auto' one-click mode keeps ExtentPicker active & shows 3-step readiness
        expect(vm.studioMode.value).toBe('auto');
        expect(vm.isExtentPickerActive.value).toBe(true);
        expect(vm.autoSteps.value.map((s: any) => s.status)).toEqual(['active', 'done', 'warn']);
        expect(vm.showAutoSetup.value).toBe(true);

        // Running collapses setup cards to focus on top progress hero; failed re-expands setup
        vm.pipeline.running.value = true;
        await nextTick();
        expect(vm.autoParamsExpanded.value).toBe(false);
        expect(vm.showAutoSetup.value).toBe(false);
        expect(vm.autoSteps.value[2].status).toBe('running');
        vm.jumpToAutoStep(1);
        expect(vm.autoParamsExpanded.value).toBe(true);
        vm.pipeline.running.value = false;
        vm.pipeline.snapshot.value = { state: 'completed' } as any;
        await nextTick();
        expect(vm.autoParamsExpanded.value).toBe(false);
        vm.pipeline.snapshot.value = { state: 'failed' } as any;
        await nextTick();
        expect(vm.autoParamsExpanded.value).toBe(true);
        vm.pipeline.snapshot.value = null;
        await nextTick();

        vm.setStudioMode('manual');
        expect(vm.studioMode.value).toBe('manual');
        expect(vm.isExtentPickerActive.value).toBe(true);

        // 4-step wizard navigation & keyboard wrapping
        expect(vm.activeStep.value).toBe(1);
        vm.nextStep();
        expect(vm.activeStep.value).toBe(2);
        expect(vm.isExtentPickerActive.value).toBe(false);
        vm.onStepKeydown({ key: 'ArrowRight', preventDefault: vi.fn() } as unknown as KeyboardEvent);
        expect(vm.activeStep.value).toBe(3);
        vm.onStepKeydown({ key: 'End', preventDefault: vi.fn() } as unknown as KeyboardEvent);
        expect(vm.activeStep.value).toBe(4);
        vm.onStepKeydown({ key: 'ArrowRight', preventDefault: vi.fn() } as unknown as KeyboardEvent);
        expect(vm.activeStep.value).toBe(1);
        vm.onStepKeydown({ key: 'ArrowLeft', preventDefault: vi.fn() } as unknown as KeyboardEvent);
        expect(vm.activeStep.value).toBe(4);
        vm.onStepKeydown({ key: 'Home', preventDefault: vi.fn() } as unknown as KeyboardEvent);
        expect(vm.activeStep.value).toBe(1);
        vm.jumpToStep(2);
        expect(vm.activeStep.value).toBe(2);
        vm.prevStep();
        expect(vm.activeStep.value).toBe(1);

        // Prompt preset switch & temporary copied feedback timer
        await vm.selectPromptPreset('landCoverClassify');
        expect(copyClipboard).toHaveBeenCalledTimes(1);
        expect(vm.promptCopiedOnce.value).toBe(true);
        expect(vm.promptJustCopied.value).toBe(true);
        vi.advanceTimersByTime(1900);
        expect(vm.promptJustCopied.value).toBe(false);

        await vm.copyPrompt();
        expect(copyClipboard).toHaveBeenCalledTimes(2);
        expect(vm.promptJustCopied.value).toBe(true);
        vm.togglePromptExpanded();
        expect(vm.promptExpanded.value).toBe(true);

        // Step 3 staged raster handoff to step 4
        apiInspect.mockResolvedValueOnce({
            width: 256,
            height: 256,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1, 1],
            has_alpha: false,
            transparent_ratio: 0,
            parcel_candidate_ratio: 0.1,
            suggested_mode: 'color_classes',
            palette: [],
        });
        vm.lastRestoredRaster.value = {
            rasterId: 'c'.repeat(32),
            filename: 'staged.tif',
            sizeBytes: 4096,
            width: 256,
            height: 256,
            bandCount: 3,
            alphaPreserved: false,
            aspectWarning: false,
            downscaledWarning: false,
            cachedBlob: null,
            sidecarFile: null,
        };
        await nextTick();
        expect(vm.contextPills.value.some((p: any) => p.id === 'staged')).toBe(true);
        vm.continueToVectorize();
        expect(vm.studioMode.value).toBe('manual');
        expect(vm.activeStep.value).toBe(4);
        expect(vm.vectorize.stagedRaster.value?.rasterId).toBe('c'.repeat(32));
        expect(apiInspect).toHaveBeenCalledTimes(1);

        // Switching back to auto mode restores ExtentPicker active and fine-tune hands off cleanly
        vm.setStudioMode('auto');
        expect(vm.isExtentPickerActive.value).toBe(true);
        vm.continueToVectorize();
        expect(vm.studioMode.value).toBe('manual');
        expect(vm.activeStep.value).toBe(4);

        // Footer CTA delegates to step 4 vectorize when ready
        await nextTick();
        expect(vm.footerPrimaryLabel.value).toBe('georef.vectorizeBtn');

        app.unmount();
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('auto-handoffs step-3 staged raster via nextStep/tab, respects dismiss, preserves local file and upgrades newer rasterId', async () => {
        const { default: GeorefStudioDef } = await import(
            '../../src/domains/common/data-import/components/GeorefStudio'
        );
        const render = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefStudio.vue',
            'gs-staged-sync-test',
        );
        const warnings: string[] = [];
        const errors: unknown[] = [];
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        let vm: any = null;

        const app = renderer.createApp({
            ...GeorefStudioDef,
            render,
            setup(props: any, ctx: any) {
                vm = GeorefStudioDef.setup!(props, ctx);
                return vm;
            },
        });
        app.config.warnHandler = (msg) => warnings.push(msg);
        app.config.errorHandler = (err) => errors.push(err);
        app.mount(nodeOps.createElement('div'));
        await nextTick();

        const inspectPayload = {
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
            parcel_candidate_ratio: 0.1,
            suggested_mode: 'color_classes',
            palette: [],
        };
        apiInspect.mockResolvedValue(inspectPayload);

        const makeStaged = (ch: string, name: string) => ({
            rasterId: ch.repeat(32),
            filename: name,
            sizeBytes: 8192,
            width: 512,
            height: 512,
            bandCount: 3,
            alphaPreserved: false,
            aspectWarning: false,
            downscaledWarning: false,
            cachedBlob: null,
            sidecarFile: null,
        });

        // Entering step 4 via footer nextStep() auto-binds step-3 raster once
        vm.lastRestoredRaster.value = makeStaged('a', 'first.tif');
        vm.jumpToStep(3);
        await nextTick();
        expect(vm.vectorize.stagedRaster.value).toBeNull();
        vm.nextStep();
        await nextTick();
        expect(vm.activeStep.value).toBe(4);
        expect(vm.vectorize.stagedRaster.value?.rasterId).toBe('a'.repeat(32));
        expect(apiInspect).toHaveBeenCalledTimes(1);

        // Dismissing keeps step-3 raster available but blocks forced re-bind on step round-trip
        vm.vectorize.clearStagedRaster();
        vm.onDismissStagedRaster();
        expect(vm.vectorize.stagedRaster.value).toBeNull();
        expect(vm.availableStep3StagedRaster.value?.rasterId).toBe('a'.repeat(32));
        vm.jumpToStep(3);
        vm.jumpToStep(4);
        await nextTick();
        expect(vm.vectorize.stagedRaster.value).toBeNull();
        expect(apiInspect).toHaveBeenCalledTimes(1);

        // Explicit reuse re-binds immediately
        vm.reuseStep3StagedRaster();
        await nextTick();
        expect(vm.vectorize.stagedRaster.value?.rasterId).toBe('a'.repeat(32));
        expect(apiInspect).toHaveBeenCalledTimes(2);

        // Rebuilding a newer rasterId while staying on step 4 upgrades automatically
        vm.lastRestoredRaster.value = makeStaged('b', 'second.tif');
        await nextTick();
        expect(vm.vectorize.stagedRaster.value?.rasterId).toBe('b'.repeat(32));
        expect(apiInspect).toHaveBeenCalledTimes(3);

        // Local file already selected in step 4 is NOT clobbered when re-entering step 4
        vm.vectorize.clearStagedRaster();
        vm.onDismissStagedRaster();
        vm.vectorize.imageFile.value = new File([new Uint8Array([1, 2, 3])], 'local.png', { type: 'image/png' });
        vm.lastRestoredRaster.value = makeStaged('d', 'third.tif');
        vm.jumpToStep(3);
        vm.jumpToStep(4);
        await nextTick();
        expect(vm.vectorize.stagedRaster.value).toBeNull();
        expect(vm.vectorize.imageFile.value?.name).toBe('local.png');
        expect(vm.availableStep3StagedRaster.value?.rasterId).toBe('d'.repeat(32));

        app.unmount();
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('renders explicit reuse button in GeorefVectorizeWorkbench when availableStagedRaster is unbound', async () => {
        const { default: WorkbenchDef } = await import(
            '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench'
        );
        const render = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue',
            'vw-reuse-card-test',
        );
        apiInspect.mockResolvedValueOnce({
            width: 128,
            height: 128,
            source_format: 'geotiff',
            has_georef: true,
            georef_source: 'geotiff',
            crs: 'EPSG:3857',
            bbox_4326: [113.9, 34.8, 113.91, 34.81],
            pixel_size_m: [1, 1],
            has_alpha: false,
            transparent_ratio: 0,
            parcel_candidate_ratio: 0.05,
            suggested_mode: 'color_classes',
            palette: [],
        });

        const warnings: string[] = [];
        const errors: unknown[] = [];
        const onUseStaged = vi.fn();
        const nodeOps = createNodeOps();
        const ctrl = useGeorefVectorize({
            outputBase: computed(() => ''),
            isUnmounted: () => false,
            onVectorReady: vi.fn(),
            message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any,
            t,
        });
        const available = {
            rasterId: 'e'.repeat(32),
            filename: 'step3.tif',
            sizeBytes: 2048,
            width: 128,
            height: 128,
        };
        const renderer = createRenderer<any, any>(nodeOps);
        let vm: any = null;
        const app = renderer.createApp({
            ...WorkbenchDef,
            render,
            setup(props: any, ctx: any) {
                vm = WorkbenchDef.setup!(props, ctx);
                return vm;
            },
        }, {
            controller: ctrl,
            disabled: false,
            hideActionBar: true,
            availableStagedRaster: available,
            onUseStaged,
        });
        app.config.warnHandler = (msg) => warnings.push(msg);
        app.config.errorHandler = (err) => errors.push(err);

        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const hasClass = (node: any, cls: string): boolean => {
            if (typeof node?.props?.class === 'string' && node.props.class.includes(cls)) return true;
            return Array.isArray(node?.children) && node.children.some((child: any) => hasClass(child, cls));
        };
        expect(hasClass(root, 'vw-reuse-btn')).toBe(true);
        expect(vm.hasReusableStagedRaster.value).toBe(true);

        vm.onUseStagedRaster();
        await nextTick();
        expect(onUseStaged).toHaveBeenCalledTimes(1);
        expect(ctrl.stagedRaster.value?.rasterId).toBe('e'.repeat(32));
        expect(apiInspect).toHaveBeenCalledTimes(1);
        expect(vm.hasReusableStagedRaster.value).toBe(false);
        expect(hasClass(root, 'vw-reuse-btn')).toBe(false);

        app.unmount();
        ctrl.dispose();
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('mounts GeorefVectorizeWorkbench cleanly with hideActionBar true and false', async () => {
        const { default: WorkbenchDef } = await import(
            '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench'
        );
        const render = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefVectorizeWorkbench.vue',
            'vw-hide-bar-test',
        );

        for (const hideActionBar of [false, true]) {
            const warnings: string[] = [];
            const errors: unknown[] = [];
            const nodeOps = createNodeOps();
            const ctrl = useGeorefVectorize({
                outputBase: computed(() => ''),
                isUnmounted: () => false,
                onVectorReady: vi.fn(),
                message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any,
                t,
            });
            ctrl.inspectResult.value = {
                width: 64,
                height: 64,
                source_format: 'geotiff',
                has_georef: true,
                georef_source: 'geotiff',
                crs: 'EPSG:3857',
                bbox_4326: [113.9, 34.8, 113.91, 34.81],
                pixel_size_m: [1, 1],
                has_alpha: true,
                transparent_ratio: 0.4,
                parcel_candidate_ratio: 0.2,
                suggested_mode: 'color_classes',
                palette: [],
            };

            const renderer = createRenderer<any, any>(nodeOps);
            let vm: any = null;
            const app = renderer.createApp({
                ...WorkbenchDef,
                render,
                setup(props: any, ctx: any) {
                    vm = WorkbenchDef.setup!(props, ctx);
                    return vm;
                },
            }, { controller: ctrl, disabled: false, hideActionBar });
            app.config.warnHandler = (msg) => warnings.push(msg);
            app.config.errorHandler = (err) => errors.push(err);

            const root = nodeOps.createElement('div');
            app.mount(root);
            await nextTick();

            vm.onAdvancedModelUpdate(true);
            expect(ctrl.advancedOpen.value).toBe(true);
            expect(vm.sliderFillStyle(50, 0, 100)).toEqual({ '--fill': '50.0%' });
            const hasClass = (node: any, cls: string): boolean => {
                if (typeof node?.props?.class === 'string' && node.props.class.includes(cls)) return true;
                return Array.isArray(node?.children) && node.children.some((child: any) => hasClass(child, cls));
            };
            const hasPrimaryBtn = hasClass(root, 'vw-run-btn');
            expect(hasPrimaryBtn).toBe(!hideActionBar);

            app.unmount();
            ctrl.dispose();
            expect(errors).toEqual([]);
            expect(warnings).toEqual([]);
        }
    });
});
