import { describe, expect, it } from 'vitest';
import {
    ExtentFileError,
    bboxFromGeoJSON,
    insetExtent,
    readExtentFromFile,
} from '../../src/domains/common/data-import/utils/extentFromFile';

/**
 * 「从文件读取范围」纯函数回归。
 *
 * 背景：坐标往返与瓦片下载面板原先只能在地图上框选，用户手里的行政边界/红线
 * 无法直接复用。本模块负责把文件转成 4326 包围盒，是共享组件 ExtentPicker
 * 「上传边界」入口的唯一数据来源，因此其边界行为必须锁死。
 *
 * 注：KML 分支依赖 OL 的 DOMParser，在 node 测试环境不可用，故此处只覆盖
 * GeoJSON 分支与错误分支；KML/KMZ/SHP 走实机验证。
 */

const square = (x0: number, y0: number, x1: number, y1: number) => ({
    type: 'FeatureCollection',
    features: [
        {
            type: 'Feature',
            properties: {},
            geometry: {
                type: 'Polygon',
                coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]],
            },
        },
    ],
});

describe('bboxFromGeoJSON', () => {
    it('取 Polygon 的外环包围盒', () => {
        const result = bboxFromGeoJSON(square(113.9, 34.8, 113.93, 34.82), 'a.geojson');
        expect(result.bbox).toEqual([113.9, 34.8, 113.93, 34.82]);
        expect(result.featureCount).toBe(1);
        expect(result.geometryKinds).toBe('Polygon');
        expect(result.sourceLabel).toBe('a.geojson');
    });

    it('多要素取并集，且跳过 null 空洞不污染包围盒', () => {
        const geojson = {
            type: 'FeatureCollection',
            features: [
                square(100, 30, 101, 31).features[0],
                {
                    type: 'Feature',
                    properties: {},
                    geometry: {
                        type: 'MultiPolygon',
                        // 第二段含 null 坐标：GeoJSON 允许，遍历时须跳过
                        coordinates: [[[[110, 40], [111, 40], [111, 41], [110, 41], [110, 40]]], [[[null, null]]]],
                    },
                },
            ],
        };
        const result = bboxFromGeoJSON(geojson, 'multi.geojson');
        expect(result.bbox).toEqual([100, 30, 111, 41]);
        expect(result.featureCount).toBe(2);
        expect(result.geometryKinds).toContain('MultiPolygon');
    });

    it('裸几何（非 FeatureCollection）同样可用', () => {
        const result = bboxFromGeoJSON({
            type: 'Polygon',
            coordinates: [[[1, 2], [3, 2], [3, 4], [1, 4], [1, 2]]],
        });
        expect(result.bbox).toEqual([1, 2, 3, 4]);
    });

    it('空集合报 empty，而不是返回一个无效范围', () => {
        expect(() => bboxFromGeoJSON({ type: 'FeatureCollection', features: [] }))
            .toThrowError(ExtentFileError);
        try {
            bboxFromGeoJSON({ type: 'FeatureCollection', features: [] });
        } catch (error) {
            expect((error as ExtentFileError).reason).toBe('empty');
        }
    });

    it('投影坐标被当成经纬度读入时按 range 拒绝（避免得到地图外的假范围）', () => {
        // Web 墨卡托量级的坐标
        const projected = square(12680000, 4080000, 12690000, 4090000);
        try {
            bboxFromGeoJSON(projected);
            throw new Error('应当抛错');
        } catch (error) {
            expect(error).toBeInstanceOf(ExtentFileError);
            expect((error as ExtentFileError).reason).toBe('range');
            expect((error as ExtentFileError).message).toContain('EPSG:4326');
        }
    });
});

describe('insetExtent', () => {
    it('按中心向内缩放并保持中心不变', () => {
        const result = insetExtent([100, 20, 110, 30], 0.5);
        expect(result).toEqual([102.5, 22.5, 107.5, 27.5]);
    });

    it('保留原比例（宽高同比缩放）', () => {
        const [minX, minY, maxX, maxY] = insetExtent([0, 0, 4, 2], 0.5);
        expect(maxX - minX).toBeCloseTo(2);
        expect(maxY - minY).toBeCloseTo(1);
    });

    it('默认 92%：不等于四至，四周都留出边距', () => {
        const raw: [number, number, number, number] = [113, 34, 114, 35];
        const result = insetExtent(raw);
        expect(result[0]).toBeGreaterThan(raw[0]);
        expect(result[1]).toBeGreaterThan(raw[1]);
        expect(result[2]).toBeLessThan(raw[2]);
        expect(result[3]).toBeLessThan(raw[3]);
        expect(result[2] - result[0]).toBeCloseTo(0.92);
    });

    it('非法 keep 回落 92%，不会把范围缩成 0 或反向放大', () => {
        const raw: [number, number, number, number] = [0, 0, 10, 10];
        expect(insetExtent(raw, 0)).toEqual(insetExtent(raw, 0.92));
        expect(insetExtent(raw, 5)).toEqual(insetExtent(raw, 0.92));
        expect(insetExtent(raw, Number.NaN)).toEqual(insetExtent(raw, 0.92));
    });
});

describe('readExtentFromFile', () => {
    it('读取 GeoJSON 文件得到范围与要素数', async () => {
        const file = new File(
            [JSON.stringify(square(113.9, 34.8, 113.93, 34.82))],
            'boundary.geojson',
            { type: 'application/json' },
        );
        const result = await readExtentFromFile([file]);
        expect(result.bbox).toEqual([113.9, 34.8, 113.93, 34.82]);
        expect(result.featureCount).toBe(1);
        expect(result.sourceLabel).toBe('boundary.geojson');
    });

    it('非法 JSON 报 parse，而不是抛出原始 SyntaxError', async () => {
        const file = new File(['{ not json'], 'broken.geojson', { type: 'application/json' });
        await expect(readExtentFromFile([file])).rejects.toMatchObject({ reason: 'parse' });
    });

    it('不支持的扩展名报 unsupported 并提示可用格式', async () => {
        const file = new File(['x'], 'note.txt', { type: 'text/plain' });
        await expect(readExtentFromFile([file])).rejects.toMatchObject({ reason: 'unsupported' });
    });

    it('空选择报 empty', async () => {
        await expect(readExtentFromFile([])).rejects.toMatchObject({ reason: 'empty' });
    });
});
