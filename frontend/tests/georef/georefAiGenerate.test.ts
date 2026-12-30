import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { computed, createRenderer, nextTick, ref } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiAiConfig = vi.hoisted(() => vi.fn());
const apiAiGenerate = vi.hoisted(() => vi.fn());
const apiDownloadStagedSource = vi.hoisted(() => vi.fn());
const triggerDownload = vi.hoisted(() => vi.fn());
const notifyQuotaExhausted = vi.hoisted(() => vi.fn());
const setCachedQuotaSnapshot = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/georef', () => ({
    apiGeorefAiConfig: apiAiConfig,
    apiGeorefAiGenerate: apiAiGenerate,
    apiGeorefDownloadStagedSourceImage: apiDownloadStagedSource,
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
        template: '<section class="acc-stub"><slot></slot></section>',
    },
}));

import { useGeorefAiGenerate } from '../../src/domains/common/data-import/composables/useGeorefAiGenerate';

const SAMPLE_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const t = (key: string) => key;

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

describe('useGeorefAiGenerate & GeorefAiGenerateWorkbench', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('localStorage', createMemoryStorage());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('auto-binds step-1 reference image, syncs step-2 prompt, persists/clears custom config, and hands off staged raster', async () => {
        const exported = ref<any>(null);
        const step2Prompt = ref('initial prompt');
        const sidecarFile = ref<File | null>(null);
        const onStagedRestored = vi.fn();
        const onRawGenerated = vi.fn();
        const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any;

        const ctrl = useGeorefAiGenerate({
            exported,
            step2PromptText: computed(() => step2Prompt.value),
            sidecarFile,
            aspectRatioId: ref('1:1'),
            outputBase: computed(() => 'demo-area'),
            isBusyExternal: computed(() => false),
            isUnmounted: () => false,
            onStagedRestored,
            onRawGenerated,
            message,
            t,
        });

        // Prompt syncs until user edits
        expect(ctrl.promptDraft.value).toBe('initial prompt');
        step2Prompt.value = 'updated step2 prompt';
        await nextTick();
        expect(ctrl.promptDraft.value).toBe('updated step2 prompt');
        ctrl.onPromptInput('custom prompt');
        step2Prompt.value = 'later step2 prompt';
        await nextTick();
        expect(ctrl.promptDraft.value).toBe('custom prompt');
        ctrl.resetPromptFromStep2();
        expect(ctrl.promptDraft.value).toBe('later step2 prompt');

        // Step-1 export auto-fills reference image
        expect(ctrl.activeRefFile.value).toBeNull();
        exported.value = {
            pngBlob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
            metaBlob: new Blob(['{}'], { type: 'application/json' }),
            zipBlob: null,
            meta: {} as any,
            imageFilename: 'campus_map',
            metaFilename: 'campus_map',
        };
        await nextTick();
        expect(ctrl.isRefAutoFromStep1.value).toBe(true);
        expect(ctrl.activeRefFile.value?.name).toBe('campus_map.png');

        // Replace with custom reference then restore step-1
        const customFile = new File([new Uint8Array([1, 2, 3])], 'custom.png', { type: 'image/png' });
        ctrl.acceptRefFile(customFile);
        expect(ctrl.isRefAutoFromStep1.value).toBe(false);
        expect(ctrl.activeRefFile.value?.name).toBe('custom.png');
        ctrl.restoreStep1Ref();
        expect(ctrl.isRefAutoFromStep1.value).toBe(true);

        // Custom config persists to localStorage
        ctrl.apiUrl.value = 'https://api.example.com/v1';
        ctrl.apiToken.value = 'sk-test-token';
        ctrl.model.value = 'gpt-image-1';
        await nextTick();
        expect(localStorage.getItem('webgis.georef.customAiConfig')).toContain('sk-test-token');

        // Platform config auto-select when unconfigured vs configured
        apiAiConfig.mockResolvedValueOnce({
            status: 'success',
            data: { is_configured: true, model: 'gemini-2.5-flash-image', protocol: 'gemini', api_host: 'img.example.com' },
        });
        await ctrl.loadPlatformConfig();
        expect(ctrl.channel.value).toBe('platform');
        expect(ctrl.platformConfig.value.is_configured).toBe(true);

        // Generate & auto-restore
        sidecarFile.value = new File(['{}'], 'campus.georef.json', { type: 'application/json' });
        apiAiGenerate.mockResolvedValueOnce({
            status: 'success',
            restored: true,
            protocol_used: 'gemini',
            quota_cost: 10,
            quota: { allowed: true, limit: 100, used: 10, remaining: 90 },
            generated: {
                width: 1024,
                height: 1024,
                mime_type: 'image/png',
                size_bytes: 2048,
                preview_data_url: `data:image/png;base64,${SAMPLE_PNG_B64}`,
                text_note: 'done',
            },
            staged: {
                status: 'success',
                raster_id: 'f'.repeat(32),
                filename: 'campus_ai_restored.tif',
                size_bytes: 4096,
                width: 1024,
                height: 1024,
                band_count: 3,
                alpha_preserved: false,
                aspect_warning: false,
                downscaled: false,
                expires_in_sec: 1200,
                has_source_image: true,
            },
        });
        await ctrl.generateAndRestore();
        expect(onStagedRestored).toHaveBeenCalledTimes(1);
        expect(onStagedRestored.mock.calls[0][1]).toBe('demo-area.tif');
        expect(ctrl.lastGeneration.value?.restored).toBe(true);
        expect(setCachedQuotaSnapshot).toHaveBeenCalledWith({ allowed: true, limit: 100, used: 10, remaining: 90 });

        // Download raw image fetches staged source-image endpoint
        apiDownloadStagedSource.mockResolvedValueOnce({ data: new Blob(['raw'], { type: 'image/png' }) });
        await ctrl.downloadGeneratedImage();
        expect(apiDownloadStagedSource).toHaveBeenCalledWith('f'.repeat(32));
        expect(triggerDownload).toHaveBeenCalledTimes(1);

        // Generate without metadata returns raw image and calls onRawGenerated
        ctrl.setChannel('custom');
        sidecarFile.value = null;
        apiAiGenerate.mockResolvedValueOnce({
            status: 'success',
            restored: false,
            protocol_used: 'openai_edits',
            generated: {
                width: 512,
                height: 512,
                mime_type: 'image/png',
                size_bytes: 1024,
                preview_data_url: `data:image/png;base64,${SAMPLE_PNG_B64}`,
                text_note: '',
                image_base64: SAMPLE_PNG_B64,
            },
            staged: null,
        });
        await ctrl.generateAndRestore();
        expect(onRawGenerated).toHaveBeenCalledTimes(1);

        // 402 quota exceeded triggers unified quota notice without duplicate error toast
        const quotaPayload = { limit: 100, used: 95, remaining: 5, role: 'guest', can_upgrade: true };
        apiAiGenerate.mockRejectedValueOnce(Object.assign(new Error('quota exceeded'), {
            status: 402,
            isQuotaExceeded: true,
            quota: quotaPayload,
        }));
        message.error.mockClear();
        await ctrl.generateAndRestore();
        expect(notifyQuotaExhausted).toHaveBeenCalledWith(quotaPayload);
        expect(message.error).not.toHaveBeenCalled();

        // AbortError stays silent
        apiAiGenerate.mockRejectedValueOnce(Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' }));
        message.error.mockClear();
        await ctrl.generateAndRestore();
        expect(message.error).not.toHaveBeenCalled();

        // Clear wipes storage
        ctrl.clearSavedCustomConfig();
        expect(ctrl.apiUrl.value).toBe('');
        expect(ctrl.apiToken.value).toBe('');
        expect(localStorage.getItem('webgis.georef.customAiConfig')).toBeNull();
        ctrl.dispose();
    });

    it('mounts GeorefAiGenerateWorkbench cleanly across platform and custom channels', async () => {
        const { default: WorkbenchDef } = await import(
            '../../src/domains/common/data-import/components/GeorefAiGenerateWorkbench'
        );
        const render = compileSfcRender(
            '../../src/domains/common/data-import/components/GeorefAiGenerateWorkbench.vue',
            'ai-wb-test',
        );
        const warnings: string[] = [];
        const errors: unknown[] = [];
        const nodeOps = createNodeOps();
        const ctrl = useGeorefAiGenerate({
            exported: ref(null),
            step2PromptText: computed(() => 'prompt'),
            sidecarFile: ref(null),
            aspectRatioId: ref('1:1'),
            outputBase: computed(() => ''),
            isBusyExternal: computed(() => false),
            isUnmounted: () => false,
            onStagedRestored: vi.fn(),
            onRawGenerated: vi.fn(),
            message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } as any,
            t,
        });

        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            ...WorkbenchDef,
            render,
        }, {
            controller: ctrl,
            sidecarFile: null,
            sidecarAutoFilled: false,
            sidecarAutoReadyTitle: '',
            sidecarDragging: false,
            presetLabel: '超分重建',
            disabled: false,
        });
        app.config.warnHandler = (msg) => warnings.push(msg);
        app.config.errorHandler = (err) => errors.push(err);
        app.mount(nodeOps.createElement('div'));
        await nextTick();

        ctrl.setChannel('platform');
        await nextTick();
        ctrl.setChannel('custom');
        await nextTick();

        app.unmount();
        ctrl.dispose();
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
    });
});
