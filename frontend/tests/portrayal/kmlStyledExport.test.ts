import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStyleDocument, deserializePresentation, resolvePresentation } from '../../src/domains/common/portrayal';
import {
    buildKmlStyleInnerXml,
    buildPresentationSidecarXml,
    cssColorToKml,
    cssColorWithAlpha,
    parseCssColor,
    KML_PRESENTATION_DATA_NAME,
} from '../../src/domains/common/portrayal/kmlStyleExchange';
import { buildStyledKmlDocument, exportFeaturesAsStyledKmz } from '../../src/domains/common/layer-tree/actions/styledKmlExport';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** XML 实体反转义（sidecar value 经 escapeXml 写出，回读需还原）。 */
function unescapeXml(text: string): string {
    return text
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** 从 KML 文本中按 Data name 提取 sidecar 原文（Node 环境无 DOMParser，用正则等价提取）。 */
function extractSidecarJson(kml: string): unknown {
    const match = kml.match(new RegExp(`<Data name="${KML_PRESENTATION_DATA_NAME}">\\s*<value>([\\s\\S]*?)</value>`));
    expect(match).not.toBeNull();
    return JSON.parse(unescapeXml(match![1]));
}

describe('KML 颜色与样式 XML（导出侧）', () => {
    it('CSS 颜色 + 透明度转 KML AABBGGRR', () => {
        expect(cssColorToKml('#FF0000', 0.5)).toBe('800000FF');
        expect(cssColorToKml('#00FF00', 1)).toBe('FF00FF00');
        expect(cssColorToKml('rgba(0, 0, 255, 0.25)', 1)).toBe('40FF0000');
        expect(cssColorWithAlpha('#FF0000', 0.28)).toBe('rgba(255, 0, 0, 0.280)');
    });

    it('所有协议颜色格式保留颜色自身 alpha，透明色不会变成实心黑色', () => {
        const cases = [
            ['transparent', '00000000'],
            ['#f008', '880000FF'],
            ['rgb(100% 0% 0% / 50%)', '800000FF'],
            ['rgba(0 0 255 / 0.25)', '40FF0000'],
            ['hsl(120, 100%, 50%)', 'FF00FF00'],
            ['hsla(-120, 100%, 50%, 0.25)', '40FF0000'],
            ['hsl(480 100% 50% / 50%)', '8000FF00'],
        ];
        for (const [color, expected] of cases) {
            const document = createStyleDocument({ fillColor: color });
            expect(cssColorToKml(resolvePresentation(document).symbol.fillColor)).toBe(expected);
        }
        expect(cssColorWithAlpha('hsl(120 100% 50% / 50%)', 0.5)).toBe('rgba(0, 255, 0, 0.250)');
        expect(cssColorWithAlpha('transparent', 1)).toBe('rgba(0, 0, 0, 0.000)');
        expect(parseCssColor('rgb(255 0 0 / invalid)')).toBeNull();
        expect(parseCssColor('rgb(255, 0, 0, 0.5, 1)')).toBeNull();
    });

    it('线样式写 LineStyle 颜色与宽度', () => {
        const resolved = resolvePresentation(createStyleDocument({ strokeColor: '#0000FF', strokeWidth: 4 }));
        const xml = buildKmlStyleInnerXml(resolved.symbol, resolved.label, { geometryKind: 'line' });
        expect(xml).toContain('<LineStyle>');
        expect(xml).toContain('<width>4</width>');
        expect(xml).toContain('FFFF0000'); // 蓝色 strokeColor #0000FF → AABBGGRR（alpha FF + B FF + G 00 + R 00）
    });

    it('已烘焙图标用白色调制，不能再次乘符号颜色与透明度', () => {
        const resolved = resolvePresentation(createStyleDocument({ fillColor: '#4080c0', fillOpacity: 0.5 }));
        const generated = buildKmlStyleInnerXml(resolved.symbol, resolved.label, {
            geometryKind: 'point', iconHref: 'images/symbol-1.png', bakedIcon: true,
        });
        expect(generated.match(/<IconStyle>[\s\S]*?<color>(.*?)<\/color>/)?.[1]).toBe('FFFFFFFF');
        const raw = buildKmlStyleInnerXml(resolved.symbol, resolved.label, {
            geometryKind: 'point', iconHref: 'https://example.com/icon.png',
        });
        expect(raw.match(/<IconStyle>[\s\S]*?<color>(.*?)<\/color>/)?.[1]).toBe('80C08040');
    });
});

describe('KML/KMZ 带符号系统导出与往返', () => {
    const document = createStyleDocument({
        sourcePolicy: 'replace',
        fillColor: '#FF0000',
        fillOpacity: 0.5,
        strokeColor: '#00FF00',
        strokeWidth: 3,
        label: { enabled: true, fontSize: 18, color: '#102030' },
    });

    it('面要素导出含标准 PolyStyle/LineStyle、业务属性与 Placemark id', () => {
        const built = buildStyledKmlDocument({
            layerName: '测试面',
            features: [{
                id: 'feat-1',
                name: '面1',
                geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
                properties: { height_m: '10', _sourcePresentation: { secret: true } },
            }],
            presentation: document,
        }, false);
        expect(built.featureCount).toBe(1);
        expect(built.styleCount).toBe(1);
        expect(built.content).toContain('<Placemark id="feat-1">');
        expect(built.content).toContain('<PolyStyle>');
        expect(built.content).toContain('<LineStyle>');
        expect(built.content).toContain('<Data name="height_m">');
        // 内部键（_ 前缀）不得作为业务属性带出
        expect(built.content).not.toContain('_sourcePresentation');
        expect(built.content).toContain('<styleUrl>#wg-s1</styleUrl>');
    });

    it('Document 级 sidecar 可无损还原 StyleDocument', () => {
        const built = buildStyledKmlDocument({
            layerName: '往返',
            features: [{ id: 'f1', name: '要素', geometry: { type: 'Point', coordinates: [116.3, 39.9] } }],
            presentation: document,
        }, false);
        const recovered = deserializePresentation(extractSidecarJson(built.content));
        expect(recovered).toEqual(createStyleDocument(document));
        expect(recovered.symbolOverrides).toMatchObject({ fillColor: '#FF0000', fillOpacity: 0.5, strokeWidth: 3 });
        expect(recovered.label).toMatchObject({ enabled: true, fontSize: 18 });
    });

    it('点要素在 Node 环境（无 Canvas）安全降级仍写 IconStyle', () => {
        const built = buildStyledKmlDocument({
            layerName: '点',
            features: [{ id: 'p1', name: '点1', geometry: { type: 'Point', coordinates: [0, 0] } }],
            presentation: document,
        }, false);
        expect(built.featureCount).toBe(1);
        expect(built.content).toContain('<IconStyle>');
        expect(built.content).toContain('<Placemark id="p1">');
    });

    it('相同样式去重为共享 Style，多样要素复用 styleUrl', () => {
        const built = buildStyledKmlDocument({
            layerName: '去重',
            features: [
                { id: 'a', name: 'A', geometry: { type: 'Point', coordinates: [0, 0] } },
                { id: 'b', name: 'B', geometry: { type: 'Point', coordinates: [1, 1] } },
            ],
            presentation: document,
        }, false);
        expect(built.featureCount).toBe(2);
        expect(built.styleCount).toBe(1);
        expect(built.content.match(/<Style id="wg-s1">/g)?.length).toBe(1);
    });

    it('无 presentation 时不写 sidecar，仍按导入预设产出标准样式', () => {
        const built = buildStyledKmlDocument({
            layerName: '无文档',
            features: [{ id: 'x', name: 'X', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }],
        }, false);
        expect(built.featureCount).toBe(1);
        expect(built.content).not.toContain(KML_PRESENTATION_DATA_NAME);
        expect(built.content).toContain('<LineStyle>');
        expect(buildPresentationSidecarXml(null)).toBe('');
    });

    it('XYZ 几何保留高程和绝对高度语义，二维几何仍默认贴地', () => {
        const built = buildStyledKmlDocument({
            features: [
                { id: 'p', name: '高点', geometry: { type: 'Point', coordinates: [110, 30, 125.5] } },
                { id: 'l', name: '高线', geometry: { type: 'LineString', coordinates: [[110, 30, 50], [111, 31, -12]] } },
                { id: 'a', name: '高面', geometry: { type: 'Polygon', coordinates: [[[110, 30, 5], [111, 30, 10], [111, 31, 15]]] } },
                { id: 'flat', name: '平面', geometry: { type: 'Point', coordinates: [112, 32] } },
            ],
        });
        expect(built.featureCount).toBe(4);
        expect(built.content).toContain('<Point><altitudeMode>absolute</altitudeMode><coordinates>110.000000,30.000000,125.5</coordinates>');
        expect(built.content).toContain('110.000000,30.000000,50 111.000000,31.000000,-12');
        expect(built.content).toContain('110.000000,30.000000,5 111.000000,30.000000,10 111.000000,31.000000,15 110.000000,30.000000,5');
        expect(built.content).toContain('<Point><coordinates>112.000000,32.000000,0</coordinates>');
        expect(built.content.match(/<altitudeMode>absolute<\/altitudeMode>/g)).toHaveLength(3);
    });

    it('坏坐标和不足以构成几何的点数不能导出为破损 Placemark', () => {
        const built = buildStyledKmlDocument({ features: [
            { id: 'p', name: '越界', geometry: { type: 'Point', coordinates: [181, 30] } },
            { id: 'z', name: '坏高度', geometry: { type: 'Point', coordinates: [110, 30, NaN] } },
            { id: 'l', name: '单点线', geometry: { type: 'LineString', coordinates: [[110, 30]] } },
            { id: 'a', name: '不足三点面', geometry: { type: 'Polygon', coordinates: [[[110, 30], [111, 30], [110, 30]]] } },
            { id: 'broken', name: '断线', geometry: { type: 'LineString', coordinates: [[110, 30], [NaN, 31], [112, 32]] } },
        ] });
        expect(built.featureCount).toBe(0);
        expect(built.content).not.toContain('<Placemark');
        expect(built.content).not.toContain('NaN');
    });

    it('KMZ 图标读取失败必须拒绝整次导出，不能把缺图标文件误报成功', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 410 })));
        await expect(exportFeaturesAsStyledKmz({
            presentation: createStyleDocument({ iconUrl: 'data:image/png;base64,broken' }),
            features: [{ id: 'p', name: '点', geometry: { type: 'Point', coordinates: [110, 30] } }],
        })).rejects.toThrow('图标资源读取失败: 410');
    });
});
