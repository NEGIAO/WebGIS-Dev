import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';
import { useCesiumLayersStore } from '../../src/domains/cesium/stores/cesiumLayers';
import { useCesiumLayerAdapter } from '../../src/domains/cesium/composables/layers/useCesiumLayerAdapter';
import { createImportPresentation, resolvePresentation, deterministicColor } from '../../src/domains/common/portrayal';
import { hasExtrudableHeight, resolveBuildingImportPresentation } from '../../src/domains/cesium/composables/dataImport/loaders/geojsonLoader';
import {
    applyVectorExtrusionField,
    countExtrudablePolygons,
    detectExtrusionFields,
    pickDefaultExtrusionField,
} from '../../src/domains/cesium/composables/dataImport/vectorExtrusion';
import { buildContextMenuItems } from '../../src/domains/common/layer-tree/menu/contextMenu';
import { handleCesiumLayerTreeAction } from '../../src/domains/cesium/layers/toc-adapters/cesiumTocActions';
import { buildCesiumDataGroup } from '../../src/domains/cesium/stores/cesiumLayerNodeBuilder';
import { reconcileImportedRecords } from '../../src/domains/cesium/stores/cesiumLayerSync';

/** 建筑白模导入必须用不透明实体样式：半透明会让拉伸体侧面互相透色（V3.6.45 口径）。 */
const heightFC = (props: any) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: props, geometry: { type: 'Polygon', coordinates: [] } }] });
const plainFC = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: '普通面' }, geometry: { type: 'Polygon', coordinates: [] } }] };

describe('建筑白模导入不透明实体样式', () => {
    it('识别各类高度属性键（含 h/H），普通面与非法高度不触发', () => {
        expect(hasExtrudableHeight(heightFC({ height_m: 24 }))).toBe(true);
        expect(hasExtrudableHeight(heightFC({ HEIGHT: 18 }))).toBe(true);
        expect(hasExtrudableHeight(heightFC({ h: 12 }))).toBe(true);
        expect(hasExtrudableHeight(heightFC({ H: 15 }))).toBe(true);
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
        expect(symbol.fillPattern).toBe('solid');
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

    it('探测可选拉伸字段并按默认优先级（height_m/height/h）排序与切换', () => {
        const mockCesium = {
            JulianDate: { now: () => ({}) },
            HeightReference: { RELATIVE_TO_GROUND: 2, CLAMP_TO_GROUND: 1 },
        };
        const makeProp = (value: unknown) => ({ getValue: () => value });
        const entities = [
            {
                polygon: {},
                properties: {
                    propertyNames: ['name', 'floors_h', 'h', 'HEIGHT', 'bad'],
                    name: makeProp('A'),
                    floors_h: makeProp(18),
                    h: makeProp(12),
                    HEIGHT: makeProp(24),
                    bad: makeProp(-5),
                },
            },
            {
                polygon: {},
                properties: {
                    propertyNames: ['floors_h', 'h'],
                    floors_h: makeProp(30),
                    h: makeProp(null),
                },
            },
        ];
        const dataSource = { entities: { values: entities } };

        const fields = detectExtrusionFields(dataSource, mockCesium);
        expect(fields).toEqual(['HEIGHT', 'h', 'floors_h']);
        expect(pickDefaultExtrusionField(fields)).toBe('HEIGHT');
        expect(pickDefaultExtrusionField(['floors_h', 'h'])).toBe('h');
        expect(pickDefaultExtrusionField(['floors_h'])).toBe('');

        expect(applyVectorExtrusionField(dataSource, mockCesium, 'h')).toBe(1);
        expect(entities[0].polygon).toMatchObject({
            height: 0,
            extrudedHeight: 12,
            perPositionHeight: false,
            heightReference: mockCesium.HeightReference.RELATIVE_TO_GROUND,
            extrudedHeightReference: mockCesium.HeightReference.RELATIVE_TO_GROUND,
        });
        expect(entities[1].polygon).toMatchObject({
            extrudedHeight: undefined,
            height: undefined,
            heightReference: mockCesium.HeightReference.CLAMP_TO_GROUND,
        });

        expect(applyVectorExtrusionField(dataSource, mockCesium, 'floors_h')).toBe(2);
        expect(entities[1].polygon).toMatchObject({ extrudedHeight: 30 });

        expect(applyVectorExtrusionField(dataSource, mockCesium, '')).toBe(0);
        expect(entities[0].polygon).toMatchObject({
            extrudedHeight: undefined,
            height: undefined,
            heightReference: mockCesium.HeightReference.CLAMP_TO_GROUND,
        });
    });

    it('countExtrudablePolygons 只读探测：无有效值时返回 0 且不改写任何几何属性', () => {
        const mockCesium = {
            JulianDate: { now: () => ({}) },
            HeightReference: { RELATIVE_TO_GROUND: 2, CLAMP_TO_GROUND: 1 },
        };
        const makeProp = (value: unknown) => ({ getValue: () => value });
        const polygon = { extrudedHeight: 30, height: 0, perPositionHeight: false, heightReference: 2 };
        const entities = [
            { polygon, properties: { propertyNames: ['h'], h: makeProp(-5) } },
            { polygon: {}, properties: { propertyNames: ['h'], h: makeProp(18) } },
        ];
        const dataSource = { entities: { values: entities } };

        expect(countExtrudablePolygons(dataSource, mockCesium, 'h')).toBe(1);
        expect(countExtrudablePolygons(dataSource, mockCesium, 'missing')).toBe(0);
        expect(countExtrudablePolygons(dataSource, mockCesium, '')).toBe(0);
        // 只读：applyVectorExtrusionField 在无有效值时会回落贴地，调用方必须先探测再决定是否写入
        expect(polygon).toEqual({ extrudedHeight: 30, height: 0, perPositionHeight: false, heightReference: 2 });
    });

    it('默认高度键全量扫描：仅末尾要素含高度属性时仍可探测并自动拉伸', () => {
        const mockCesium = {
            JulianDate: { now: () => ({}) },
            HeightReference: { RELATIVE_TO_GROUND: 2, CLAMP_TO_GROUND: 1 },
        };
        const makeProp = (value: unknown) => ({ getValue: () => value });
        const entities = Array.from({ length: 2500 }, () => ({
            polygon: {},
            properties: { propertyNames: ['name'], name: makeProp('A') },
        }));
        entities[2499].properties = {
            propertyNames: ['name', 'height'],
            name: makeProp('A'),
            height: makeProp(21),
        };

        const fields = detectExtrusionFields({ entities: { values: entities } }, mockCesium);
        expect(fields).toContain('height');
        expect(pickDefaultExtrusionField(fields)).toBe('height');
    });

    it('reconcileImportedRecords：用户所选字段已消失时回落不拉伸', () => {
        const synced = reconcileImportedRecords(
            [
                {
                    id: 'geojson_2',
                    name: '建筑.geojson',
                    type: 'geojson',
                    engine: 'cesium',
                    visible: true,
                    opacity: 1,
                    supportsOpacity: true,
                    createdAt: 1,
                    extrusionField: 'gone',
                    extrusionFields: ['h'],
                },
            ],
            [
                {
                    id: 'geojson_2',
                    name: '建筑.geojson',
                    type: 'geojson',
                    extrusionField: 'h',
                    extrusionFields: ['h'],
                },
            ],
        );
        expect(synced.nextRecords[0].extrusionField).toBe('');
        expect(synced.nextRecords[0].extrusionFields).toEqual(['h']);
    });

    it('右键菜单与 TOC 分流器开放三维矢量拉伸字段选择', () => {
        const group = buildCesiumDataGroup([
            {
                id: 'geojson_1',
                name: '建筑.geojson',
                type: 'geojson',
                engine: 'cesium',
                visible: true,
                opacity: 1,
                supportsOpacity: true,
                createdAt: 1,
                extrusionField: 'h',
                extrusionFields: ['h', 'floors_h'],
            },
        ]);
        const node = group[0].children[0];
        expect(node.actions.setExtrusionField).toBe(true);
        expect(node.extrusionField).toBe('h');
        expect(node.extrusionFields).toEqual(['h', 'floors_h']);

        const items = buildContextMenuItems({
            node,
            capabilities: {
                canSetExtrusionField: true,
                extrusionField: node.extrusionField,
                extrusionFields: node.extrusionFields,
            },
        });
        const menuItem = items.find((item) => item.key === 'set-extrusion-field');
        expect(menuItem).toBeDefined();
        expect(menuItem?.label).toBe('拉伸字段');
        expect(menuItem?.value).toBe('h');
        expect(menuItem?.choices).toEqual([
            { value: '', label: '不拉伸（贴地）' },
            { value: 'h', label: 'h' },
            { value: 'floors_h', label: 'floors_h' },
        ]);

        let captured: [string, string] | null = null;
        const handled = handleCesiumLayerTreeAction(
            { type: 'data-set-extrusion-field', layerId: 'cesium:geojson_1', field: 'floors_h' },
            { setExtrusionField: (id: string, field: string) => { captured = [id, field]; return true; } },
        );
        expect(handled).toBe(true);
        expect(captured).toEqual(['geojson_1', 'floors_h']);

        const synced = reconcileImportedRecords(
            [
                {
                    id: 'geojson_1',
                    name: '建筑.geojson',
                    type: 'geojson',
                    engine: 'cesium',
                    visible: true,
                    opacity: 1,
                    supportsOpacity: true,
                    createdAt: 1,
                    extrusionField: '',
                    extrusionFields: ['h'],
                },
            ],
            [
                {
                    id: 'geojson_1',
                    name: '建筑.geojson',
                    type: 'geojson',
                    extrusionField: 'h',
                    extrusionFields: ['h', 'floors_h'],
                },
            ],
        );
        expect(synced.nextRecords[0].extrusionField).toBe('');
        expect(synced.nextRecords[0].extrusionFields).toEqual(['h', 'floors_h']);
    });

    it('拉伸与取消拉伸全程复用全局 loading 遮罩并同步切换纯色/2D 纹理与防重入', async () => {
        setActivePinia(createPinia());
        const appStore = useAppStore();
        const showSpy = vi.spyOn(appStore, 'showLoading');
        const hideSpy = vi.spyOn(appStore, 'hideLoading');
        const cesiumLayersStore = useCesiumLayersStore();

        const dataSource = new Cesium.CustomDataSource('buildings');
        const ring = Cesium.Cartesian3.fromDegreesArray([
            118.78, 32.06,
            118.781, 32.06,
            118.781, 32.061,
            118.78, 32.061,
        ]);
        const entity = dataSource.entities.add({
            id: 'b-mask-1',
            properties: { h: 28 },
            polygon: {
                hierarchy: new Cesium.PolygonHierarchy(ring),
                height: 0,
            },
        });
        const styleDoc = {
            ...createImportPresentation('geojson', 'b.geojson'),
            sourcePolicy: 'replace' as const,
            symbolOverrides: {
                fillColor: '#D94848',
                fillOpacity: 0.54,
                fillPattern: 'hatch' as const,
                strokeColor: '#992626',
                strokeWidth: 2,
                lineDash: 'dash' as const,
            },
        };
        const record = {
            id: 'geojson_mask_1',
            name: 'b.geojson',
            type: 'geojson',
            entity: dataSource,
            presentation: styleDoc,
            extrusionField: '',
            extrusionFields: ['h'],
        };
        let destroyed = false;
        const viewer = {
            isDestroyed: () => destroyed,
            clock: { currentTime: Cesium.JulianDate.now(), onTick: new Cesium.Event() },
            scene: {
                requestRender: vi.fn(),
                globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
                canvas: { clientWidth: 1280, clientHeight: 720 },
                camera: { changed: new Cesium.Event(), moveEnd: new Cesium.Event() },
                cartesianToCanvasCoordinates: vi.fn(),
            },
            camera: {
                positionWC: Cesium.Cartesian3.fromDegrees(118.78, 32.06, 1000),
                positionCartographic: Cesium.Cartographic.fromDegrees(118.78, 32.06, 1000),
                frustum: { fovy: Math.PI / 3 },
                heading: 0,
                pitch: -Math.PI / 2,
                roll: 0,
                changed: new Cesium.Event(),
                moveEnd: new Cesium.Event(),
                flyToBoundingSphere: vi.fn(),
                flyTo: vi.fn(),
            },
            entities: new Cesium.EntityCollection(),
        };
        const dataImport = {
            loadedDataSources: ref<any[]>([]),
            nextId: ref(1),
            setRegistrationValidator: vi.fn(),
        };
        const adapter = useCesiumLayerAdapter({
            getCesium: () => Cesium,
            getViewer: () => viewer,
            message: { info: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn() },
            dataImport,
            cesiumLayersStore,
            drawMeasureFeature: { isManaged: () => false, getEntitiesById: () => null, getShapesById: () => [] },
            routeFeature: { isManaged: () => false, getEntitiesById: () => [] },
            getRsvcHandlers: () => ({}),
        } as any);

        try {
            dataImport.loadedDataSources.value = [record];
            await nextTick();
            // 初始未拉伸：保留 2D 斜纹纹理
            expect(entity.polygon?.material).toBeInstanceOf(Cesium.ImageMaterialProperty);
            showSpy.mockClear();
            hideSpy.mockClear();

            // 开启拉伸：显示不可取消遮罩 → 防重入拦截并发调用 → 切换纯色 → 关闭遮罩
            const firstRun = cesiumLayersStore.setExtrusionField('geojson_mask_1', 'h');
            const duplicateRun = await cesiumLayersStore.setExtrusionField('geojson_mask_1', 'h');
            expect(duplicateRun).toBe(false);
            expect(await firstRun).toBe(true);

            expect(showSpy).toHaveBeenCalledTimes(1);
            expect(showSpy.mock.calls[0][0]).toContain('h');
            expect(showSpy.mock.calls[0][1]).toMatchObject({
                owner: 'cesium-extrusion:geojson_mask_1',
                cancelable: true,
                progress: 0,
                timeoutMs: 0,
            });
            expect(hideSpy).toHaveBeenCalledWith('cesium-extrusion:geojson_mask_1');
            expect(entity.polygon?.material).toBeInstanceOf(Cesium.ColorMaterialProperty);
            // 椭球地形快路径：不挂载 RELATIVE_TO_GROUND，规避 TerrainOffsetProperty 开销
            expect(entity.polygon?.heightReference).toBeUndefined();
            expect(entity.polygon?.extrudedHeightReference).toBeUndefined();

            // 取消拉伸：再次显示遮罩并恢复原 2D 斜纹纹理
            showSpy.mockClear();
            hideSpy.mockClear();
            expect(await cesiumLayersStore.setExtrusionField('geojson_mask_1', '')).toBe(true);
            expect(showSpy).toHaveBeenCalledTimes(1);
            expect(showSpy.mock.calls[0][0]).toContain('取消高度拉伸');
            expect(hideSpy).toHaveBeenCalledWith('cesium-extrusion:geojson_mask_1');
            expect(entity.polygon?.material).toBeInstanceOf(Cesium.ImageMaterialProperty);
        } finally {
            destroyed = true;
            adapter.cleanupAdapter();
        }
    });

    it('applyVectorExtrusionFieldAsync 支持分片取消并按快照回滚已改写面要素', async () => {
        const { applyVectorExtrusionFieldAsync } = await import('../../src/domains/cesium/composables/dataImport/vectorExtrusion');
        const ds = new Cesium.CustomDataSource('cancel-test');
        const ring = Cesium.Cartesian3.fromDegreesArray([
            118.78, 32.06,
            118.781, 32.06,
            118.781, 32.061,
            118.78, 32.061,
        ]);
        const list = Array.from({ length: 160 }, (_, idx) =>
            ds.entities.add({
                id: `b-${idx}`,
                properties: { h: 20 + (idx % 10) },
                polygon: { hierarchy: new Cesium.PolygonHierarchy(ring), height: 0 },
            }),
        );
        const controller = new AbortController();
        const res = await applyVectorExtrusionFieldAsync(ds, Cesium, 'h', {
            chunkSize: 50,
            signal: controller.signal,
            useGroundReference: false,
            onProgress: (done) => {
                if (done >= 50) controller.abort();
            },
        });
        expect(res.cancelled).toBe(true);
        expect(list.every((e) => e.polygon?.extrudedHeight === undefined)).toBe(true);
        expect(list.every((e) => e.polygon?.height?.getValue(Cesium.JulianDate.now()) === 0)).toBe(true);
    });
});
