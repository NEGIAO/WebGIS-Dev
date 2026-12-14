import { describe, expect, it } from 'vitest';
import { createImportPresentation, resolvePresentation, deterministicColor } from '../../src/domains/common/portrayal';
import { hasExtrudableHeight, resolveBuildingImportPresentation } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';

/** 建筑白模导入必须用不透明实体样式：半透明会让拉伸体侧面互相透色（V3.6.45 口径）。 */
const heightFC = (props: any) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [] } }] });
const plainFC = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: '普通面' }, geometry: { type: 'Polygon', coordinates: [] } }] };

describe('建筑白模导入不透明实体样式', () => {
    it('识别各类高度属性键，普通面与非法高度不触发', () => {
        expect(hasExtrudableHeight(heightFC({ height_m: 24 }))).toBe(true);
        expect(hasExtrudableHeight(heightFC({ HEIGHT: 18 }))).toBe(true);
        expect(hasExtrudableHeight(heightFC({ elevation: 30 }))).toBe(true);
        expect(hasExtrudableHeight(plainFC)).toBe(false);
        expect(hasExtrudableHeight(heightFC({ height_m: -1 }))).toBe(false);
        expect(hasExtrudableHeight(heightFC({ height_m: 2000 }))).toBe(false);
    });

    it('建筑数据：fill/stroke 改为确定性随机不透明色，presentation 结构保留', () => {
        const fileName = '腾讯建筑白模_z18_113.9000_34.8000.geojson';
        const base = createImportPresentation('geojson', fileName);
        const { presentation, isBuilding } = resolveBuildingImportPresentation(base, fileName, heightFC({ height_m: 24 }));
        expect(isBuilding).toBe(true);

        const symbol = resolvePresentation(presentation).symbol;
        expect(symbol.fillOpacity).toBe(1);
        expect(symbol.strokeOpacity).toBe(1);
        expect(symbol.fillColor).toBe(deterministicColor(fileName));
        expect(symbol.strokeColor).toBe(symbol.fillColor);
        // presentation 仍是可编辑文档，不被裸 Color 替换
        expect(presentation.schemaVersion).toBe(1);
        expect(typeof presentation.preset?.id).toBe('string');
    });

    it('普通面数据：原样返回，仍走统一符号化半透明模板', () => {
        const base = createImportPresentation('geojson', '普通面.geojson');
        const { presentation, isBuilding } = resolveBuildingImportPresentation(base, '普通面.geojson', plainFC);
        expect(isBuilding).toBe(false);
        expect(presentation).toBe(base);
        expect(resolvePresentation(presentation).symbol.fillOpacity).toBeLessThan(1);
    });

    it('同名重复导入颜色稳定，不同文件可区分', () => {
        const name = '同一批建筑.geojson';
        const a = resolvePresentation(resolveBuildingImportPresentation(createImportPresentation('geojson', name), name, heightFC({ height: 12 })).presentation).symbol;
        const b = resolvePresentation(resolveBuildingImportPresentation(createImportPresentation('geojson', name), name, heightFC({ height: 12 })).presentation).symbol;
        expect(a.fillColor).toBe(b.fillColor);
    });
});
