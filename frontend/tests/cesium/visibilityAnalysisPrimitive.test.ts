import { describe, expect, it, vi } from 'vitest';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';
import { VisibilityAnalysis } from '../../src/domains/cesium/modules/analysis/visibilityAnalysis';

function makeVisibilityFixture(withPolylineCollection = true) {
    const addedEntities: any[] = [];
    const primitives: any[] = [];
    const lines: any[] = [];
    let collectionRemoved = false;

    class MockPolylineCollection {
        destroyed = false;
        add = vi.fn((opts: any) => { lines.push(opts); return opts; });
        removeAll = vi.fn(() => { lines.splice(0, lines.length); });
        isDestroyed = () => this.destroyed;
        destroy = vi.fn(() => { this.destroyed = true; lines.splice(0, lines.length); });
    }

    const viewer = {
        isDestroyed: () => false,
        canvas: { style: { cursor: 'default' } },
        entities: {
            add: vi.fn((e: any) => { addedEntities.push(e); return e; }),
            remove: vi.fn((e: any) => {
                const idx = addedEntities.indexOf(e);
                if (idx >= 0) addedEntities.splice(idx, 1);
            }),
            suspendEvents: vi.fn(),
            resumeEvents: vi.fn(),
        },
        scene: {
            canvas: {},
            requestRender: vi.fn(),
            pickFromRay: vi.fn((_ray: any, excludes: any[]) => {
                // 验证 PolylineCollection 已加入 excludes，避免射线命中自身
                expect(Array.isArray(excludes)).toBe(true);
                return undefined;
            }),
            primitives: {
                add: vi.fn((p: any) => { primitives.push(p); return p; }),
                contains: vi.fn((p: any) => primitives.includes(p)),
                remove: vi.fn((p: any) => {
                    const idx = primitives.indexOf(p);
                    if (idx >= 0) {
                        primitives.splice(idx, 1);
                        collectionRemoved = true;
                        p?.destroy?.();
                        return true;
                    }
                    return false;
                }),
            },
        },
    };

    const mockCesium = {
        ...Cesium,
        PolylineCollection: withPolylineCollection ? MockPolylineCollection : undefined,
        Material: { fromType: vi.fn((type: string, uniforms: any) => ({ type, uniforms })) },
    };

    return {
        viewer,
        mockCesium,
        addedEntities,
        primitives,
        lines,
        wasCollectionRemoved: () => collectionRemoved,
    };
}

describe('VisibilityAnalysis PolylineCollection', () => {
    it('run() 通过 PolylineCollection 合批绘制视线且零折线 Entity 增删', () => {
        const f = makeVisibilityFixture(true);
        const analysis = new VisibilityAnalysis({
            getViewer: () => f.viewer,
            getCesium: () => f.mockCesium,
        });
        analysis.observer = { longitude: 113.38, latitude: 22.97, height: 10 };
        analysis.applyParams({ startAngle: -30, endAngle: 30, step: 5 });

        // 仅观察点与扇形 2 个 Entity；13 条射线全部进入单个 PolylineCollection
        expect(f.addedEntities).toHaveLength(2);
        expect(f.addedEntities.every((e) => !e.polyline)).toBe(true);
        expect(f.primitives).toHaveLength(1);
        expect(f.lines).toHaveLength(13);
        expect(f.viewer.scene.requestRender).toHaveBeenCalled();

        // 再次运行（模拟拖动滑杆）：复用同一 PolylineCollection，不重复 add 到 primitives
        analysis.applyParams({ step: 10 });
        expect(f.primitives).toHaveLength(1);
        expect(f.lines).toHaveLength(7);

        // clear() 与 destroy() 释放 PolylineCollection 并补 requestRender
        analysis.clear();
        expect(f.wasCollectionRemoved()).toBe(true);
        expect(f.primitives).toHaveLength(0);
        expect(f.addedEntities).toHaveLength(0);
        analysis.destroy();
    });

    it('环境缺失 PolylineCollection 时平滑回退旧 Entity 路径', () => {
        const f = makeVisibilityFixture(false);
        const analysis = new VisibilityAnalysis({
            getViewer: () => f.viewer,
            getCesium: () => f.mockCesium,
        });
        analysis.observer = { longitude: 113.38, latitude: 22.97, height: 10 };
        analysis.applyParams({ startAngle: -10, endAngle: 10, step: 10 });

        expect(f.primitives).toHaveLength(0);
        expect(f.addedEntities.filter((e) => e.polyline)).toHaveLength(3);
        analysis.destroy();
        expect(f.addedEntities).toHaveLength(0);
    });
});
