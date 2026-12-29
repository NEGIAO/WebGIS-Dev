import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => readFileSync(`${root}${rel}`, 'utf8');

describe('Phase 3 包体积、CSS 与资源瘦身守卫', () => {
    it('App.vue 不再全局引入仅 /home 与账号中心使用的样式表', () => {
        const appVue = read('src/App.vue');
        const homeVue = read('src/app/HomeView.vue');
        const accountVue = read('src/domains/common/user/components/FloatingAccountPanel.vue');
        expect(appVue).toContain('theme.css');
        expect(appVue).toContain('skeleton.css');
        for (const sheet of ['ui-panel-theme.css', 'toc-theme.css', 'tool-panel-theme.css', 'user-center-theme.css']) {
            expect(appVue).not.toContain(sheet);
        }
        expect(homeVue).toContain('ui-panel-theme.css');
        expect(homeVue).toContain('toc-theme.css');
        expect(homeVue).toContain('tool-panel-theme.css');
        expect(homeVue.indexOf('toc-theme.css')).toBeLessThan(homeVue.indexOf('tool-panel-theme.css'));
        expect(accountVue).toContain('user-center-theme.css');
    });

    it('HomeView 与 CesiumContainer 已切断关键静态重依赖', () => {
        const homeTs = read('src/app/HomeView.ts');
        const cesiumTs = read('src/domains/cesium/components/CesiumContainer.ts');
        const bootstrapTs = read('src/domains/cesium/composables/core/useCesiumBootstrap.ts');
        const crsRedeclareTs = read('src/domains/ol/layer/composables/useLayerCrsRedeclare.ts');
        const dataImportTs = read('src/domains/cesium/composables/dataImport/useCesiumDataImport.ts');
        expect(homeTs).not.toMatch(/import\s+FloatingAccountPanel\s+from/);
        expect(homeTs).not.toMatch(/import\s+MagicCursor\s+from/);
        expect(cesiumTs).not.toMatch(/import\s+FengShuiCompassSvg\s+from/);
        expect(cesiumTs).not.toMatch(/import\s+PalaceExplanationPanel\s+from/);
        expect(cesiumTs).not.toMatch(/import\s+CesiumToolPanel\s+from/);
        expect(bootstrapTs).not.toContain('GeoTerrainProvider');
        expect(bootstrapTs).toContain('destroyRegisteredTerrainDecodePools');
        expect(crsRedeclareTs).not.toMatch(/^import\s+.*proj4|^import\s+.*crs-engine/m);
        expect(dataImportTs).not.toMatch(/^import\s+.*geojsonLoader|^import\s+.*kmlLoader|^import\s+.*shpLoader/m);
        expect(read('src/domains/cesium/composables/dataImport/useCesiumCrsRedeclare.ts')).not.toMatch(/^import\s+.*(?:geojsonLoader|crsUtils)/m);
        expect(read('src/domains/cesium/composables/dataImport/rasterNoData.ts')).not.toMatch(/^import\s+.*(?:crsUtils|rasterColorRamp|rasterReproject|geoTiffUtils)/m);
        expect(read('src/domains/cesium/composables/layers/useCesiumLayerAdapter.ts')).not.toMatch(/^import\s+\{[^}]*exportFeaturesAsStyled/m);
        expect(read('src/domains/ol/tile-source/wmtsSource.ts')).not.toMatch(/^import\s+WMTSCapabilities\s+from/m);
    });

    it('locales/core 已迁出 importCrs*/importLarge*，并在异步 misc.common 中保持 1:1 对齐', () => {
        const coreZh = read('src/locales/core/zh-CN.ts');
        const coreEn = read('src/locales/core/en-US.ts');
        const miscZh = read('src/locales/zh-CN/misc.ts');
        const miscEn = read('src/locales/en-US/misc.ts');
        expect(coreZh).not.toMatch(/importCrs|importLarge/);
        expect(coreEn).not.toMatch(/importCrs|importLarge/);
        expect(miscZh).toContain('importCrsConfirmTitle');
        expect(miscEn).toContain('importCrsConfirmTitle');
        expect(miscZh).toContain('importLargeTitleWarning');
        expect(miscEn).toContain('importLargeTitleWarning');
    });

    it('死图已清理且 d-bg2_1 已切为无损 WebP，_headers 含缓存策略', () => {
        expect(existsSync(`${root}public/images/njnu-media/d-bg2_1.webp`)).toBe(true);
        expect(existsSync(`${root}public/images/njnu-media/d-bg2_1.png`)).toBe(false);
        expect(existsSync(`${root}public/images/njnu-media/raw.png`)).toBe(false);
        expect(existsSync(`${root}public/images/njnu-media/d-bg2_1-mobile_old.png`)).toBe(false);
        expect(existsSync(`${root}public/images/院徽.webp`)).toBe(false);
        expect(read('src/app/composables/useRingPatternStyle.ts')).toContain('d-bg2_1.webp');
        const headers = read('public/_headers');
        expect(headers).toContain('/assets/*');
        expect(headers).toContain('immutable');
        expect(headers).toContain('/cesium/*');
        expect(headers).toContain('/images/*');
    });

    it('TurnstileWidget 不再静态依赖 api/backend/runtime（axios 链路）', () => {
        const turnstileTs = read('src/domains/common/user/components/TurnstileWidget.ts');
        expect(turnstileTs).not.toContain('@/api/backend/runtime');
        expect(turnstileTs).toContain('/api/config/public');
    });
});
