import { describe, expect, it } from 'vitest';
import {
    createImportPresentation,
    createRandomTemplatePresentation,
    createTemplatePresentation,
    resolvePresentation,
} from '../../src/domains/common/portrayal';

describe('新建图层标注默认关闭', () => {
    it('模板配方不再泄漏 enabled: true，缺省标注关闭', () => {
        // 标注模板自身 label.enabled 为 true（供样式页预览），但用于新建图层时必须由调用方决定显隐。
        const doc = createTemplatePresentation('eco_forest', { labelPresetId: 'carto_light_halo' });
        expect(Object.hasOwn(doc.label, 'enabled')).toBe(false);
        expect(resolvePresentation(doc).label.enabled).toBe(false);
    });

    it('随机模板缺省关闭，显式开启仍生效', () => {
        const off = createRandomTemplatePresentation({ sourcePolicy: 'replace' });
        expect(resolvePresentation(off).label.enabled).toBe(false);

        const on = createRandomTemplatePresentation({ sourcePolicy: 'replace', labelEnabled: true });
        expect(resolvePresentation(on).label.enabled).toBe(true);
    });

    it('导入表达默认关闭标注', () => {
        const doc = createImportPresentation('geojson', 'k1');
        expect(resolvePresentation(doc).label.enabled).toBe(false);
    });

    it('测量预设保持开启（数值即功能产出，不被默认关闭波及）', () => {
        const measure = resolvePresentation(createTemplatePresentation('eco_forest', { labelEnabled: true }));
        expect(measure.label.enabled).toBe(true);
    });
});
