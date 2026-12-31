import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { computed, createRenderer, nextTick, reactive, ref } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiPipelineStart = vi.hoisted(() => vi.fn());
const apiPipelineStatus = vi.hoisted(() => vi.fn());
const apiPipelineResume = vi.hoisted(() => vi.fn());
const apiPipelineCancel = vi.hoisted(() => vi.fn());
const apiDownloadStagedVector = vi.hoisted(() => vi.fn());
const apiDownloadStaged = vi.hoisted(() => vi.fn());
const apiDownloadStagedSource = vi.hoisted(() => vi.fn());
const apiAiConfig = vi.hoisted(() => vi.fn());
const apiAiGenerate = vi.hoisted(() => vi.fn());
const triggerDownload = vi.hoisted(() => vi.fn());
const notifyQuotaExhausted = vi.hoisted(() => vi.fn());
const setCachedQuotaSnapshot = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/georef', () => ({
    apiGeorefPipelineStart: apiPipelineStart,
    apiGeorefPipelineStatus: apiPipelineStatus,
    apiGeorefPipelineResume: apiPipelineResume,
    apiGeorefPipelineCancel: apiPipelineCancel,
    apiGeorefDownloadStagedVector: apiDownloadStagedVector,
    apiGeorefDownloadStaged: apiDownloadStaged,
    apiGeorefDownloadStagedSourceImage: apiDownloadStagedSource,
    apiGeorefAiConfig: apiAiConfig,
    apiGeorefAiGenerate: apiAiGenerate,
}));

vi.mock('@/api/quotaNotice', () => ({
    notifyQuotaExhausted,
    setCachedQuotaSnapshot,
}));

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload: triggerDownload,
}));

vi.mock('@common/data-import/yieldUi', () => ({
    withImportMask: (_label: string, fn: (signal: AbortSignal) => Promise<any>) =>
        fn(new AbortController().signal),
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
        props: ['modelValue', 'options', 'ariaLabel'],
        emits: ['update:modelValue'],
        template: '<div class="themed-select-stub"></div>',
    },
}));

vi.mock('@common/ui/AccordionCard.vue', () => ({
    default: {
        name: 'AccordionCard',
        props: ['title', 'defaultOpen', 'variant'],
        template: '<section class="acc-stub"><slot name="badge"></slot><slot></slot></section>',
    },
}));

import { useGeorefAiGenerate } from '../../src/domains/common/data-import/composables/useGeorefAiGenerate';
import { useGeorefPipeline } from '../../src/domains/common/data-import/composables/useGeorefPipeline';
import { useGeorefVectorize } from '../../src/domains/common/data-import/composables/useGeorefVectorize';
import type { GeorefPromptPresetId } from '../../src/domains/common/data-import/utils/georefPromptPresets';

const t = (key: string, params?: Record<string, any>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;

function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, String(v)); },
        removeItem: (k: string) => { map.delete(k); },
        clear: () => { map.clear(); },
    };
}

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
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                dispatchEvent: vi.fn(),
                click: vi.fn(),
                focus: vi.fn(),
                getRootNode: () => ({}),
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

function makeHarness() {
    const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;
    const sourceMode = ref<'basemap' | 'localTif'>('basemap');
    const localTifFile = ref<File | null>(null);
    const hasExtent = ref(true);
    const activePromptPresetId = ref<GeorefPromptPresetId>('superResolution');
    const outputName = ref('');
    const outputBase = computed(() => outputName.value.trim());
    const onPipelineCompleted = vi.fn();
    const onLoadToMap = vi.fn();

    const aiGenerate = useGeorefAiGenerate({
        exported: ref(null),
        step2PromptText: computed(() => 'prompt for test'),
        sidecarFile: ref(null),
        aspectRatioId: ref('1:1'),
        outputBase,
        isBusyExternal: computed(() => false),
        isUnmounted: () => false,
        onStagedRestored: vi.fn(),
        onRawGenerated: vi.fn(),
        message,
        t,
    });
    aiGenerate.platformConfig.value = {
        is_configured: true,
        model: 'workbuddy-ai/hy-image-3.5',
        protocol: 'openai_edits',
        api_host: 'ai.example.com',
        quota_cost: 10,
    };
    aiGenerate.setChannel('platform');

    const vectorize = useGeorefVectorize({
        outputBase,
        isUnmounted: () => false,
        onVectorReady: vi.fn(),
        message,
        t,
    });

    const pipeline = useGeorefPipeline({
        sourceMode,
        tileTemplate: computed(() => 'https://tiles.example.com/{z}/{x}/{y}.png'),
        activePreset: computed(() => ({ id: 'imagery_gac_preset', label: 'Google', maxZoom: 20 } as any)),
        bbox: reactive({ minLon: 113.9, minLat: 34.8, maxLon: 113.91, maxLat: 34.81 }),
        hasExtent,
        maxEdge: ref(1024),
        aspectRatioId: ref('1:1'),
        isZoomUnsupported: computed(() => false),
        localTifFile,
        localTifMaxEdge: ref(2048),
        outputBase,
        activePromptPresetId,
        aiGenerate,
        vectorize,
        isBusyExternal: computed(() => false),
        isUnmounted: () => false,
        onPipelineCompleted,
        onLoadToMap,
        message,
        t,
    });

    return {
        message,
        sourceMode,
        localTifFile,
        hasExtent,
        activePromptPresetId,
        outputName,
        aiGenerate,
        vectorize,
        pipeline,
        onPipelineCompleted,
        onLoadToMap,
    };
}

describe('useGeorefPipeline & GeorefOneClickWorkbench', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.stubGlobal('localStorage', createMemoryStorage());
        vi.stubGlobal('sessionStorage', createMemoryStorage());
        vi.stubGlobal('Document', class {});
        vi.stubGlobal('ShadowRoot', class {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('toggles autoVectorize smart defaults and runs full basemap flow with zero forced downloads', async () => {
        const h = makeHarness();

        expect(h.pipeline.autoVectorize.value).toBe(false);
        h.activePromptPresetId.value = 'croplandParcel';
        await nextTick();
        expect(h.pipeline.autoVectorize.value).toBe(true);
        h.activePromptPresetId.value = 'styleTransfer';
        await nextTick();
        expect(h.pipeline.autoVectorize.value).toBe(false);
        h.activePromptPresetId.value = 'roadExtract';
        await nextTick();
        expect(h.pipeline.autoVectorize.value).toBe(true);

        const rasterId = 'a'.repeat(32);
        const startSnap = {
            job_id: 'b'.repeat(32),
            state: 'queued',
            current_stage: 'prepare',
            auto_vectorize: true,
            elapsed_ms: 0,
            stages: [
                { id: 'prepare', status: 'pending', detail: '', elapsed_ms: 0 },
                { id: 'generate', status: 'pending', detail: '', elapsed_ms: 0 },
                { id: 'restore', status: 'pending', detail: '', elapsed_ms: 0 },
                { id: 'vectorize', status: 'pending', detail: '', elapsed_ms: 0 },
            ],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: '',
            error_code: '',
            quota: null,
            quota_cost: 10,
            result: null,
        };
        const runningSnap = {
            ...startSnap,
            state: 'running',
            current_stage: 'generate',
            ref_preview_data_url: 'data:image/jpeg;base64,ref',
            stages: [
                { id: 'prepare', status: 'done', detail: 'z16 · 4 瓦片', elapsed_ms: 400 },
                { id: 'generate', status: 'running', detail: '调用中', elapsed_ms: 0 },
                { id: 'restore', status: 'pending', detail: '', elapsed_ms: 0 },
                { id: 'vectorize', status: 'pending', detail: '', elapsed_ms: 0 },
            ],
        };
        const completedSnap = {
            ...startSnap,
            state: 'completed',
            current_stage: 'vectorize',
            elapsed_ms: 5200,
            ref_preview_data_url: 'data:image/jpeg;base64,ref',
            ai_preview_data_url: 'data:image/jpeg;base64,ai',
            quota: { limit: 100, used: 10, remaining: 90 },
            stages: [
                { id: 'prepare', status: 'done', detail: 'z16 · 4 瓦片', elapsed_ms: 400 },
                { id: 'generate', status: 'done', detail: '1024×1024', elapsed_ms: 3500 },
                { id: 'restore', status: 'done', detail: '1024×1024', elapsed_ms: 500 },
                { id: 'vectorize', status: 'done', detail: '12 个要素', elapsed_ms: 800 },
            ],
            result: {
                protocol_used: 'openai_edits',
                text_note: '',
                metadata: { version: 1, crs: 'EPSG:3857', crs_wkt: '', x0: 0, y0: 0, width_m: 100, height_m: 100, out_w: 1024, out_h: 1024, bbox_4326: [113.9, 34.8, 113.91, 34.81], basemap_name: 'Google', exported_at: '' },
                staged: {
                    status: 'success',
                    raster_id: rasterId,
                    filename: 'demo_ai_restored.tif',
                    size_bytes: 20480,
                    width: 1024,
                    height: 1024,
                    band_count: 3,
                    alpha_preserved: false,
                    aspect_warning: false,
                    downscaled: false,
                    expires_in_sec: 1200,
                    has_source_image: true,
                    has_vector: true,
                },
                vector: {
                    filename: 'demo_vectorized.geojson',
                    size_bytes: 4096,
                    feature_count: 12,
                    repaired_count: 0,
                    total_area_m2: 12345,
                    mode: 'rgb_direct',
                    classes: [{ class: 'road', class_cn: '道路交通', color: '#ff00ff', count: 12, area_m2: 12345 }],
                },
            },
        };

        apiPipelineStart.mockResolvedValueOnce(startSnap);
        apiPipelineStatus.mockResolvedValueOnce(runningSnap).mockResolvedValueOnce(completedSnap);
        const geojsonText = JSON.stringify({
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: { class: 'road', class_cn: '道路交通', source_color: '#ff00ff', area_m2: 100 }, geometry: { type: 'Polygon', coordinates: [[[113.9, 34.8], [113.91, 34.8], [113.91, 34.81], [113.9, 34.8]]] } }],
        });
        const vecBlob = new Blob([geojsonText], { type: 'application/geo+json' });
        apiDownloadStagedVector.mockResolvedValueOnce({ data: vecBlob });

        await h.pipeline.startPipeline();
        expect(h.pipeline.running.value).toBe(true);
        const sentForm = apiPipelineStart.mock.calls[0][0] as FormData;
        expect(sentForm.get('source_mode')).toBe('basemap');
        expect(sentForm.get('ai_mode')).toBe('platform');
        expect(sentForm.get('auto_vectorize')).toBe('true');

        await vi.advanceTimersByTimeAsync(950);
        expect(h.pipeline.snapshot.value?.current_stage).toBe('generate');
        expect(h.pipeline.running.value).toBe(true);

        await vi.advanceTimersByTimeAsync(950);
        expect(h.pipeline.running.value).toBe(false);
        expect(setCachedQuotaSnapshot).toHaveBeenCalledWith({ limit: 100, used: 10, remaining: 90 });
        expect(h.onPipelineCompleted).toHaveBeenCalledTimes(1);
        expect(h.onLoadToMap).toHaveBeenCalledTimes(1);
        expect(h.onLoadToMap.mock.calls[0][0].kind).toBe('geojson');
        expect(h.onLoadToMap.mock.calls[0][0].presentation).toBeDefined();
        expect(triggerDownload).not.toHaveBeenCalled();

        // Explicit downloads reuse cached vector blob and fetch raster/raw on demand
        await h.pipeline.downloadVector();
        expect(apiDownloadStagedVector).toHaveBeenCalledTimes(1);
        expect(triggerDownload).toHaveBeenCalledTimes(1);
        expect(triggerDownload.mock.calls[0][1]).toBe('demo_vectorized.geojson');

        apiDownloadStaged.mockResolvedValueOnce({ data: new Blob(['tif'], { type: 'image/tiff' }) });
        await h.pipeline.downloadRaster();
        expect(apiDownloadStaged).toHaveBeenCalledWith(rasterId);
        expect(triggerDownload.mock.calls[1][1]).toBe('demo_ai_restored.tif');

        apiDownloadStagedSource.mockResolvedValueOnce({ data: new Blob(['png'], { type: 'image/png' }) });
        await h.pipeline.downloadRawAiImage();
        expect(apiDownloadStagedSource).toHaveBeenCalledWith(rasterId);
        expect(triggerDownload.mock.calls[2][1]).toBe('demo_ai_restored_ai.png');

        h.pipeline.dispose();
        h.aiGenerate.dispose();
        h.vectorize.dispose();
    });

    it('handles 402 quota errors on start/poll without duplicate toast, supports cancel and local GeoTIFF mode', async () => {
        const h = makeHarness();

        // 402 on start
        const quotaPayload = { limit: 100, used: 95, remaining: 5, role: 'guest', can_upgrade: true };
        apiPipelineStart.mockRejectedValueOnce(Object.assign(new Error('quota'), {
            status: 402,
            isQuotaExceeded: true,
            quota: quotaPayload,
        }));
        await h.pipeline.startPipeline();
        expect(notifyQuotaExhausted).toHaveBeenCalledWith(quotaPayload);
        expect(h.message.error).not.toHaveBeenCalled();
        expect(h.pipeline.running.value).toBe(false);

        // Local GeoTIFF mode + QUOTA_EXCEEDED on poll
        h.sourceMode.value = 'localTif';
        h.localTifFile.value = new File([new Uint8Array([73, 73, 42, 0])], 'local.tif', { type: 'image/tiff' });
        apiPipelineStart.mockResolvedValueOnce({
            job_id: 'c'.repeat(32),
            state: 'queued',
            current_stage: 'prepare',
            auto_vectorize: false,
            elapsed_ms: 0,
            stages: [],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: '',
            error_code: '',
            quota: null,
            quota_cost: 10,
            result: null,
        });
        apiPipelineStatus.mockResolvedValueOnce({
            job_id: 'c'.repeat(32),
            state: 'failed',
            current_stage: 'generate',
            auto_vectorize: false,
            elapsed_ms: 200,
            stages: [{ id: 'generate', status: 'error', detail: 'quota', elapsed_ms: 50 }],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: 'quota exceeded',
            error_code: 'QUOTA_EXCEEDED',
            quota: quotaPayload,
            quota_cost: 10,
            result: null,
        });
        notifyQuotaExhausted.mockClear();
        h.message.error.mockClear();
        await h.pipeline.startPipeline();
        const tifForm = apiPipelineStart.mock.calls[1][0] as FormData;
        expect(tifForm.get('source_mode')).toBe('geotiff');
        expect(tifForm.get('geotiff_file')).toBeTruthy();
        await vi.advanceTimersByTimeAsync(950);
        expect(notifyQuotaExhausted).toHaveBeenCalledWith(quotaPayload);
        expect(h.message.error).not.toHaveBeenCalled();

        // Cancel running job
        apiPipelineStart.mockResolvedValueOnce({
            job_id: 'd'.repeat(32),
            state: 'running',
            current_stage: 'generate',
            auto_vectorize: false,
            elapsed_ms: 100,
            stages: [],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: '',
            error_code: '',
            quota: null,
            quota_cost: 10,
            result: null,
        });
        apiPipelineCancel.mockResolvedValueOnce({
            job_id: 'd'.repeat(32),
            state: 'cancelled',
            current_stage: 'generate',
            auto_vectorize: false,
            elapsed_ms: 120,
            stages: [{ id: 'generate', status: 'cancelled', detail: '', elapsed_ms: 120 }],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: '',
            error_code: '',
            quota: null,
            quota_cost: 10,
            result: null,
        });
        await h.pipeline.startPipeline();
        expect(h.pipeline.running.value).toBe(true);
        await h.pipeline.cancelPipeline();
        expect(apiPipelineCancel).toHaveBeenCalledWith('d'.repeat(32));
        expect(h.pipeline.running.value).toBe(false);
        expect(h.pipeline.snapshot.value?.state).toBe('cancelled');

        h.pipeline.dispose();
        h.aiGenerate.dispose();
        h.vectorize.dispose();
    });

    it('mounts GeorefOneClickWorkbench and GeorefPipelineProgress cleanly across all states', async () => {
        const { default: WorkbenchDef } = await import(
            '../../src/domains/common/data-import/components/GeorefOneClickWorkbench'
        );
        const { default: ProgressDef } = await import(
            '../../src/domains/common/data-import/components/GeorefPipelineProgress'
        );
        const renderWb = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefOneClickWorkbench.vue',
            'oc-wb-test',
        );
        const renderProgress = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefPipelineProgress.vue',
            'pp-card-test',
        );
        const h = makeHarness();
        const mockExportState = {
            aspectRatioId: ref('1:1'),
            aspectRatioPresets: [
                { id: '1:1', badge: '1:1', labelKey: 'georef.ratioSquare', ratio: 1 },
                { id: 'free', badge: 'Free', labelKey: 'georef.ratioFree', ratio: null },
            ],
            maxEdge: ref(1024),
            outputName: h.outputName,
            selectAspectRatio: vi.fn(),
            onEdgeChange: vi.fn(),
        };
        const mockTiffSource = {
            sourceMode: h.sourceMode,
            localTifMaxEdge: ref(2048),
            onMaxEdgeChange: vi.fn(),
        };
        const warnings: string[] = [];
        const errors: unknown[] = [];
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        let wbVm: any = null;
        const wbApp = renderer.createApp({
            ...WorkbenchDef,
            render: renderWb,
            setup(props: any, ctx: any) {
                wbVm = WorkbenchDef.setup!(props, ctx);
                return wbVm;
            },
        }, {
            pipeline: h.pipeline,
            aiGenerate: h.aiGenerate,
            vectorize: h.vectorize,
            exportState: mockExportState,
            tiffSource: mockTiffSource,
            activePromptPresetId: 'croplandParcel',
            disabled: false,
        });
        wbApp.config.warnHandler = (msg) => warnings.push(msg);
        wbApp.config.errorHandler = (err) => errors.push(err);
        wbApp.mount(nodeOps.createElement('div'));
        await nextTick();

        // Grouped task hierarchy: 6 extract + 3 enhance
        expect(wbVm.extractPresets).toHaveLength(6);
        expect(wbVm.enhancePresets).toHaveLength(3);
        expect(wbVm.isPlatformReady.value).toBe(true);

        // Platform unconfigured warning -> Custom API required/optional -> back to Platform
        h.aiGenerate.platformConfig.value = { ...h.aiGenerate.platformConfig.value, is_configured: false };
        await nextTick();
        expect(wbVm.isPlatformReady.value).toBe(false);
        h.pipeline.setEngineMode('custom');
        await nextTick();
        expect(wbVm.customUrlMissing.value).toBe(true);
        expect(wbVm.customTokenMissing.value).toBe(true);
        h.aiGenerate.apiUrl.value = 'https://ai.example.com/v1/images/edits';
        h.aiGenerate.apiToken.value = 'sk-test';
        await nextTick();
        expect(wbVm.customUrlMissing.value).toBe(false);
        expect(wbVm.customTokenMissing.value).toBe(false);
        h.sourceMode.value = 'localTif';
        await nextTick();
        expect(wbVm.isLocalTifMode.value).toBe(true);
        h.sourceMode.value = 'basemap';
        h.pipeline.setEngineMode('platform');
        await nextTick();

        // Mount GeorefPipelineProgress across idle, running, completed, and failed states
        const onToggleSetup = vi.fn();
        const onFineTuneStep4 = vi.fn();
        let ppVm: any = null;
        const ppApp = renderer.createApp({
            ...ProgressDef,
            render: renderProgress,
            setup(props: any, ctx: any) {
                ppVm = ProgressDef.setup!(props, ctx);
                return ppVm;
            },
        }, {
            pipeline: h.pipeline,
            paramsExpanded: false,
            onToggleSetup,
            onFineTuneStep4,
        });
        ppApp.config.warnHandler = (msg) => warnings.push(msg);
        ppApp.config.errorHandler = (err) => errors.push(err);
        ppApp.mount(nodeOps.createElement('div'));
        await nextTick();
        expect(ppVm.showCard.value).toBe(false);

        // Running state with segmented progress bar & stage counter
        h.pipeline.running.value = true;
        h.pipeline.snapshot.value = {
            job_id: 'e'.repeat(32),
            state: 'running',
            current_stage: 'generate',
            auto_vectorize: true,
            elapsed_ms: 1500,
            stages: [
                { id: 'prepare', status: 'done', detail: 'z16', elapsed_ms: 300 },
                { id: 'generate', status: 'running', detail: 'AI', elapsed_ms: 0 },
                { id: 'restore', status: 'pending', detail: '', elapsed_ms: 0 },
                { id: 'vectorize', status: 'pending', detail: '', elapsed_ms: 0 },
            ],
            ref_preview_data_url: 'data:image/jpeg;base64,ref',
            ai_preview_data_url: '',
            warning: '',
            error: '',
            error_code: '',
            quota: null,
            quota_cost: 10,
            result: null,
        };
        await nextTick();
        expect(ppVm.showCard.value).toBe(true);
        expect(ppVm.activeStagePosition.value).toBe('2/4');

        // Completed state with compact timing chips & delivery actions
        h.pipeline.running.value = false;
        h.pipeline.snapshot.value = {
            ...h.pipeline.snapshot.value,
            state: 'completed',
            ai_preview_data_url: 'data:image/jpeg;base64,ai',
            warning: 'minor warning',
            result: {
                protocol_used: 'openai_edits',
                text_note: '',
                metadata: {} as any,
                staged: {
                    status: 'success',
                    raster_id: 'f'.repeat(32),
                    filename: 'done.tif',
                    size_bytes: 10240,
                    width: 1024,
                    height: 1024,
                    band_count: 3,
                    alpha_preserved: false,
                    aspect_warning: false,
                    downscaled: false,
                    expires_in_sec: 1200,
                    has_source_image: true,
                    has_vector: true,
                },
                vector: {
                    filename: 'done.geojson',
                    size_bytes: 2048,
                    feature_count: 5,
                    repaired_count: 0,
                    total_area_m2: 9999,
                    mode: 'parcel_instances',
                    classes: [{ class: 'cropland', class_cn: '耕地地块', color: '#22c55e', count: 5, area_m2: 9999 }],
                },
            },
        };
        await nextTick();
        expect(ppVm.isCompleted.value).toBe(true);
        ppVm.onToggleSetup();
        ppVm.onFineTuneStep4();
        expect(onToggleSetup).toHaveBeenCalledTimes(1);
        expect(onFineTuneStep4).toHaveBeenCalledTimes(1);

        // Failed state
        h.pipeline.snapshot.value = {
            ...h.pipeline.snapshot.value,
            state: 'failed',
            result: null,
            error: 'boom',
        };
        h.pipeline.errorMessage.value = 'boom';
        await nextTick();
        expect(ppVm.isStopped.value).toBe(true);

        ppApp.unmount();
        wbApp.unmount();
        h.pipeline.dispose();
        h.aiGenerate.dispose();
        h.vectorize.dispose();
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });

    it('supports checkpoint resume, session recovery, transient poll backoff, and resume button state', async () => {
        const h = makeHarness();
        const jobId = '1'.repeat(32);
        const resumedJobId = '2'.repeat(32);
        const failedResumableSnap = {
            job_id: jobId,
            state: 'failed' as const,
            current_stage: 'restore' as const,
            auto_vectorize: false,
            elapsed_ms: 4000,
            stages: [
                { id: 'prepare' as const, status: 'done' as const, detail: 'z16', elapsed_ms: 300 },
                { id: 'generate' as const, status: 'done' as const, detail: '1024', elapsed_ms: 3000 },
                { id: 'restore' as const, status: 'error' as const, detail: 'timeout', elapsed_ms: 700 },
                { id: 'vectorize' as const, status: 'pending' as const, detail: '', elapsed_ms: 0 },
            ],
            ref_preview_data_url: '',
            ai_preview_data_url: '',
            warning: '',
            error: 'restore timed out',
            error_code: '',
            quota: null,
            quota_cost: 10,
            resumable: true,
            resume_from_stage: 'restore' as const,
            resume_expires_in_sec: 1800,
            result: null,
        };

        // 轮询瞬时抖动连续 4 次后仍可恢复（阈值已放宽至 10 次退避）
        apiPipelineStart.mockResolvedValueOnce({ ...failedResumableSnap, state: 'running', resumable: false });
        apiPipelineStatus
            .mockRejectedValueOnce(new Error('net 1'))
            .mockRejectedValueOnce(new Error('net 2'))
            .mockRejectedValueOnce(new Error('net 3'))
            .mockRejectedValueOnce(new Error('net 4'))
            .mockResolvedValueOnce(failedResumableSnap);

        await h.pipeline.startPipeline();
        for (let i = 0; i < 6; i++) {
            await vi.advanceTimersByTimeAsync(7000);
        }
        expect(h.pipeline.running.value).toBe(false);
        expect(h.pipeline.canResume.value).toBe(true);
        expect(h.pipeline.resumeExpiresMinutes.value).toBe(30);

        // 触发断点续跑
        apiPipelineResume.mockResolvedValueOnce({
            ...failedResumableSnap,
            job_id: resumedJobId,
            state: 'running',
            resumable: false,
            resumed_from_job_id: jobId,
        });
        apiPipelineStatus.mockResolvedValueOnce({
            ...failedResumableSnap,
            job_id: resumedJobId,
            state: 'completed',
            resumable: false,
            result: {
                protocol_used: 'openai_edits',
                text_note: '',
                metadata: {} as any,
                staged: {
                    status: 'success', raster_id: '3'.repeat(32), filename: 'ok.tif',
                    size_bytes: 1024, width: 64, height: 64, band_count: 3,
                    alpha_preserved: false, aspect_warning: false, downscaled: false,
                    expires_in_sec: 2400, has_source_image: true, has_vector: false,
                },
                vector: null,
            },
        });
        apiDownloadStaged.mockResolvedValueOnce({ data: new Blob(['tif'], { type: 'image/tiff' }) });

        await h.pipeline.resumePipeline();
        expect(apiPipelineResume).toHaveBeenCalledTimes(1);
        expect(apiPipelineResume.mock.calls[0][0]).toBe(jobId);
        expect((apiPipelineResume.mock.calls[0][1] as FormData).get('from_stage')).toBe('restore');
        await vi.advanceTimersByTimeAsync(1000);
        expect(h.pipeline.snapshot.value?.state).toBe('completed');
        expect(h.pipeline.jobId.value).toBe(resumedJobId);

        // 新实例 recoverSavedJob 可从 sessionStorage 恢复状态
        const h2 = makeHarness();
        apiPipelineStatus.mockResolvedValueOnce(failedResumableSnap);
        await h2.pipeline.recoverSavedJob();
        expect(h2.pipeline.jobId.value).toBe(jobId);
        expect(h2.pipeline.canResume.value).toBe(true);

        h.pipeline.dispose();
        h2.pipeline.dispose();
        h.aiGenerate.dispose();
        h2.aiGenerate.dispose();
        h.vectorize.dispose();
        h2.vectorize.dispose();
    });
});
