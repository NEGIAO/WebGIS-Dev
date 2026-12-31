import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import zhCN from '@/locales/zh-CN';
import enUS from '@/locales/en-US';

const SRC_ROOT = resolve(process.cwd(), 'src');

function flattenKeys(obj: Record<string, any>, prefix = ''): Map<string, string> {
    const out = new Map<string, string>();
    for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [ck, cv] of flattenKeys(v, key)) {
                out.set(ck, cv);
            }
        } else {
            out.set(key, String(v ?? ''));
        }
    }
    return out;
}

const COARSE_POINTER_PANELS = [
    'domains/common/shell/SidePanel.vue',
    'domains/common/user/components/FloatingAccountPanel.vue',
    'domains/ol/layer/components/AttributeTable.vue',
    'domains/ol/components/DrawPanel.vue',
    'domains/ol/components/MeasurePanel.vue',
    'domains/ol/components/MapSwipeController.vue',
    'domains/ol/components/LogMonitor.vue',
    'domains/ol/components/MyDownloadTasks.vue',
    'domains/common/chat/components/ChatConfigPanel.vue',
    'domains/common/layer-tree/components/LayerPanel.vue',
    // CesiumDataImportDialog 已迁移至 GlobalLoading 统一遮罩渲染，触控热区由 GlobalLoading.vue 承担
    'domains/common/shell/GlobalLoading.vue',
];

const CLEANED_I18N_PANELS = [
    'domains/common/layer-tree/components/TOCTreeItem.vue',
    'domains/common/layer-tree/components/LayerPanel.vue',
    'domains/ol/components/AdministrativeDivisionPanel.vue',
    'domains/ol/components/AdministrativeDivisionTreeNode.vue',
    'domains/ol/components/MapSwipeController.vue',
    'domains/cesium/components/CesiumDataImportDialog.vue',
    'domains/ol/components/LogMonitor.vue',
    'domains/common/chat/components/ChatConfigPanel.vue',
    'domains/common/user/components/admin/AdminDatabaseTab.vue',
    'domains/common/user/components/admin/AdminAgentTab.vue',
    'domains/common/user/components/admin/AdminSystemTab.vue',
    'domains/common/user/components/ApiKeysManagementPanel.vue',
];

const R2_W4_I18N_PANELS = [
    'domains/cesium/modules/player-controller/NavTargetPicker.vue',
    'domains/cesium/modules/player-controller/PlayerGuidePanel.vue',
    'domains/cesium/modules/fluid-simulation/FluidSimulationPanel.vue',
    'domains/common/data-import/components/GeorefStudio.vue',
    'domains/common/user/components/admin/AdminDatabaseInsertForm.vue',
    'domains/common/compass/svg/feng-shui-compass-svg.vue',
    'domains/common/user/components/ApiManagementPanel.vue',
    'domains/common/user/components/AdminControlPanel.vue',
    'domains/common/layer-tree/components/SharedResourceTreeItem.vue',
    'domains/cesium/components/CesiumAdvancedEffects.vue',
];

const R2_W4_TYPED_BUTTON_PANELS = [
    'domains/common/user/components/ApiKeysManagementPanel.vue',
    'domains/common/shell/TopBar.vue',
    'domains/cesium/components/CesiumDrawMeasurePanel.vue',
    'domains/common/layer-tree/components/TOCPanel.vue',
    'domains/ol/components/DrawPanel.vue',
    'domains/common/chat/components/ChatConfigPanel.vue',
    'domains/common/user/components/ApiManagementPanel.vue',
    'domains/common/layer-tree/components/TOCTreeItem.vue',
    'domains/common/shell/ControlsPanel.vue',
    'domains/cesium/modules/player-controller/NavTargetPicker.vue',
    'domains/ol/layer/components/LayerControlPanel.vue',
    'domains/cesium/modules/fluid-simulation/FluidSimulationPanel.vue',
    'domains/ol/components/MapSwipeController.vue',
    'domains/ol/components/MeasurePanel.vue',
    'domains/ol/components/LogMonitor.vue',
];

describe('W4-B UX interaction closure', () => {
    it('keeps zh-CN and en-US locale keys symmetric for panelUx and admin W4-B entries', () => {
        const zh = flattenKeys(zhCN);
        const en = flattenKeys(enUS);
        const zhPanelKeys = [...zh.keys()].filter((k) => k.startsWith('panelUx.'));
        const enPanelKeys = [...en.keys()].filter((k) => k.startsWith('panelUx.'));
        expect(zhPanelKeys.sort()).toEqual(enPanelKeys.sort());
        expect(zhPanelKeys.length).toBeGreaterThanOrEqual(70);
        for (const key of zhPanelKeys) {
            expect(zh.get(key)?.trim().length).toBeGreaterThan(0);
            expect(en.get(key)?.trim().length).toBeGreaterThan(0);
        }

        const adminKeys = [
            'admin.dbSubtitle',
            'admin.dbSelectTableLabel',
            'admin.dbActionsCol',
            'admin.dbSave',
            'admin.dbCancel',
            'admin.dbEditJsonTitle',
            'admin.dbJsonPlaceholder',
            'admin.dbSaveUpdate',
            'admin.agentEndpointSection',
            'admin.agentModelLabel',
            'admin.agentHyperSection',
            'admin.agentPromptSection',
            'admin.agentSystemPromptLabel',
            'admin.agentExtraBodyLabel',
            'admin.sysAnnouncementTitle',
            'admin.sysAnnouncementSubtitle',
            'admin.sysLimitsTitle',
            'admin.sysLimitsSubtitle',
            'admin.apiStreamModeLabel',
            'admin.apiStreamModeHint',
        ];
        for (const key of adminKeys) {
            expect(zh.get(key)?.trim().length, `missing zh ${key}`).toBeGreaterThan(0);
            expect(en.get(key)?.trim().length, `missing en ${key}`).toBeGreaterThan(0);
        }
    });

    it('declares @media (pointer: coarse) with >=40px touch targets in all 11 high-frequency panels', () => {
        for (const rel of COARSE_POINTER_PANELS) {
            const text = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
            expect(text, `${rel} missing @media (pointer: coarse)`).toMatch(/@media\s*\(\s*pointer:\s*coarse\s*\)/);
            const blockStart = text.search(/@media\s*\(\s*pointer:\s*coarse\s*\)/);
            const block = text.slice(blockStart);
            const pxValues = [...block.matchAll(/min-(?:height|width)\s*:\s*(\d+)px/g)].map((m) => Number(m[1]));
            expect(pxValues.length, `${rel} missing min-height/min-width in coarse block`).toBeGreaterThan(0);
            expect(Math.max(...pxValues), `${rel} touch target < 40px`).toBeGreaterThanOrEqual(40);
        }
    });

    it('keeps zero hardcoded CJK visible text in templates of all 12 cleaned operational panels', () => {
        for (const rel of CLEANED_I18N_PANELS) {
            const text = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
            const match = text.match(/<template>([\s\S]*)<\/template>/);
            expect(match, `${rel} missing template`).toBeTruthy();
            const stripped = (match?.[1] || '').replace(/<!--[\s\S]*?-->/g, '');
            const cjkLines = stripped
                .split(/\r?\n/)
                .map((ln, idx) => ({ idx: idx + 1, ln }))
                .filter(({ ln }) => /[\u4e00-\u9fff]/.test(ln));
            expect(cjkLines, `${rel} still contains CJK in template: ${JSON.stringify(cjkLines)}`).toEqual([]);
        }
    });

    it('keeps zero hardcoded CJK in R2-W4 10 business templates, zero untyped buttons in top 15 panels, and hex baseline <= 180', () => {
        for (const rel of R2_W4_I18N_PANELS) {
            const text = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
            const match = text.match(/<template[^>]*>([\s\S]*)<\/template>/);
            expect(match, `${rel} missing template`).toBeTruthy();
            const stripped = (match?.[1] || '').replace(/<!--[\s\S]*?-->/g, '');
            const cjkLines = stripped
                .split(/\r?\n/)
                .map((ln, idx) => ({ idx: idx + 1, ln }))
                .filter(({ ln }) => /[\u4e00-\u9fff]/.test(ln));
            expect(cjkLines, `${rel} still contains CJK in template: ${JSON.stringify(cjkLines)}`).toEqual([]);
        }

        const untypedBtnRe = /<button\b(?![^>]*\btype\s*=)[^>]*>/g;
        for (const rel of R2_W4_TYPED_BUTTON_PANELS) {
            const text = readFileSync(resolve(SRC_ROOT, rel), 'utf-8');
            const match = text.match(/<template[^>]*>([\s\S]*)<\/template>/);
            const stripped = (match?.[1] || '').replace(/<!--[\s\S]*?-->/g, '');
            const matches = stripped.match(untypedBtnRe) || [];
            expect(matches, `${rel} has untyped <button>`).toEqual([]);
        }

        const baseline = JSON.parse(
            readFileSync(resolve(process.cwd(), '..', 'Scripts', 'ui-conventions-baseline.json'), 'utf-8'),
        );
        expect(baseline.hardcoded_hex).toBeLessThanOrEqual(180);
    });
});
