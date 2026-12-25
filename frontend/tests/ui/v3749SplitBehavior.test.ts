import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

vi.mock('@common/app/useLocale', () => ({
    useLocale: () => ({ t: (k: string) => k }),
}));
vi.mock('@common/shell/useMessage', () => ({
    useMessage: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock('@common/user/composables/useAdminSettings', async () => {
    const { ref: vueRef } = await import('vue');
    return {
        useAdminSettings: () => ({
            overview: vueRef(null),
            agentConfigDraft: vueRef<Record<string, any>>({ model: 'old-model', temperature: 0.2 }),
            loadOverview: vi.fn(),
            loadAgentConfig: vi.fn(),
            loadDefaultBasemapIndex: vi.fn(),
            loadDownloadTtl: vi.fn(),
            loadAgentTokensPerUnit: vi.fn(),
            loadProxyRateLimit: vi.fn(),
        }),
    };
});
vi.mock('@common/user/composables/useAdminTable', async () => {
    const { ref: vueRef } = await import('vue');
    return {
        useAdminTable: () => ({
            insertRowData: vueRef<Record<string, any>>({ name: '' }),
            showInsertRow: vueRef(false),
            loadTables: vi.fn(),
            loadRows: vi.fn(),
        }),
    };
});
vi.mock('@common/user/components/admin/AdminOverviewTab.vue', () => ({ default: {} }));
vi.mock('@common/user/components/admin/AdminSystemTab.vue', () => ({ default: {} }));
vi.mock('@common/user/components/admin/AdminAgentTab.vue', () => ({ default: {} }));
vi.mock('@common/user/components/admin/AdminDatabaseTab.vue', () => ({ default: {} }));
vi.mock('@common/user/components/admin/admin-panel-shared.css', () => ({}));
vi.mock('vue', async (orig) => {
    const actual = await orig<typeof import('vue')>();
    return { ...actual, onMounted: vi.fn(), onBeforeUnmount: vi.fn() };
});

import { Instance as AdminControlPanelInstance } from '@common/user/components/AdminControlPanel';
import {
    buildGeorefPromptText,
    formatGeorefFileSize,
    MAX_IMAGE_BYTES,
    validateGeorefUploadFile,
} from '@common/data-import/utils/georefPromptBuilder';
import {
    formatMapContextBadge,
    stableToolSignature,
    summarizeToolArgs,
} from '@common/chat/composables/chatStreamHelpers';
import { useLayerPanelExpand } from '@ol/layer/composables/useLayerPanelExpand';

beforeEach(() => {
    setActivePinia(createPinia());
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('V3.7.49 split modules behavioral regression', () => {
    it('mutates AdminControlPanel agentConfigDraft and insertRowData through Ref .value', () => {
        const panel = new AdminControlPanelInstance({}, {} as any);
        panel.updateAgentDraftField('model', 'gpt-4o');
        panel.updateAgentDraftField('temperature', 0.7);
        expect(panel.settings.agentConfigDraft.value.model).toBe('gpt-4o');
        expect(panel.settings.agentConfigDraft.value.temperature).toBe(0.7);

        panel.updateInsertField('name', 'beijing');
        expect(panel.table.insertRowData.value.name).toBe('beijing');

        expect(panel.activeTab.value).toBe('overview');
        panel.selectTab('database');
        expect(panel.activeTab.value).toBe('database');
        panel.selectTab('nonexistent');
        expect(panel.activeTab.value).toBe('database');
    });

    it('formats sizes, validates upload limits, and builds georef prompt text', () => {
        expect(formatGeorefFileSize(512)).toBe('512 B');
        expect(formatGeorefFileSize(2048)).toBe('2.0 KB');
        expect(formatGeorefFileSize(2 * 1024 * 1024)).toBe('2.0 MB');

        const tooBig = validateGeorefUploadFile({
            file: { name: 'huge.png', size: MAX_IMAGE_BYTES + 1, type: 'image/png' } as File,
            kind: 'image',
            restoreMode: 'raster',
            t: (k) => k,
        });
        expect(tooBig).toEqual({ ok: false, error: 'georef.errImageSize' });

        const ok = validateGeorefUploadFile({
            file: { name: 'scene.png', size: 1024, type: 'image/png' } as File,
            kind: 'image',
            restoreMode: 'raster',
            t: (k) => k,
        });
        expect(ok).toEqual({ ok: true });

        const prompt = buildGeorefPromptText({
            estimate: null,
            expectedSize: { width: 1024, height: 768 },
            aspectRatioId: '4:3' as any,
            bbox: { minLat: 30, maxLat: 31 },
            taskKey: 'test-task-1',
            t: (k) => k,
        });
        expect(typeof prompt).toBe('string');
        expect(prompt.length).toBeGreaterThan(0);
    });

    it('computes stable tool signatures, summarizes args, and formats map context badge', () => {
        expect(
            stableToolSignature([{ name: 'zoom_to', arguments: { z: 10 } }]),
        ).toBe(stableToolSignature([{ name: 'zoom_to', arguments: { z: 10 } }]));
        expect(summarizeToolArgs({ query: 'beijing', zoom: 12, mode: 'ol' })).toBe('query=beijing, zoom=12, mode=ol');
        expect(formatMapContextBadge(null)).toBe('');
        expect(
            formatMapContextBadge({ view: 'ol', center: [114.3, 30.5], zoom: 12 }),
        ).toBeTruthy();
    });

    it('controls layer panel expand/collapse state cleanly without leaking timers', () => {
        vi.useFakeTimers();
        const mobileRef = ref(false);
        const onCollapse = vi.fn();
        const expand = useLayerPanelExpand({
            isMobileViewport: mobileRef,
            onCollapse,
            loadLocationSearch: () => Promise.resolve(),
            isLocationSearchLoaded: () => true,
        } as any);
        expect(expand.isPanelExpanding.value).toBe(false);
        expand.togglePanelCollapse();
        expect(onCollapse).toHaveBeenCalledTimes(1);
        expand.cancelPendingExpand();
        expect(expand.isPanelExpanding.value).toBe(false);
    });
});
