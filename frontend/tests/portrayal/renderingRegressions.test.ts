import { describe, expect, it } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import Style from 'ol/style/Style';
import { forceEntityClampToGround } from '../../src/domains/cesium/composables/dataImport/loaders/utils';
import { applyTilesetMaterial, buildHeightStyle, disposeTilesetMaterial, getTilesetGradientFrame } from '../../src/domains/cesium/composables/dataImport/loaders/tileset/tilesetMaterial';
import { buildCesiumDataGroup } from '../../src/domains/cesium/stores/cesiumLayerNodeBuilder';
import { buildContextMenuItems } from '../../src/domains/common/layer-tree/menu/contextMenu';
import { resolveBuildingMaterialModeId } from '../../src/domains/cesium/composables/dataImport/buildingBatchStyling';
import { createOlDistrictStyle } from '../../src/domains/ol/services/portrayal/olDistrictStyle';
import { olColorWithOpacity, compileOlGeometry } from '../../src/domains/ol/services/portrayal/olPresentationCompiler';
import { applyCesiumEntityPresentation, disposeCesiumEntityPresentation } from '../../src/domains/cesium/services/portrayal/cesiumEntityCompiler';
import { createStyleDocument, mergePresentation, resolvePresentation } from '../../src/domains/common/portrayal';

const time = C.JulianDate.fromIso8601('2026-12-13T00:00:00Z');

describe('symbol rendering regressions', () => {
    it('ground placement can run repeatedly without destroying extrusion or dynamic heights', () => {
        const data = new C.CustomDataSource();
        const base = new C.ConstantProperty(0), extrusion = new C.ConstantProperty(36);
        const volume = data.entities.add({ polygon: { height: base, extrudedHeight: extrusion } });
        const dynamic = data.entities.add({ polygon: { height: 18, perPositionHeight: true,
            extrudedHeight: new C.CallbackProperty(() => undefined, false) } });
        const flat = data.entities.add({ polygon: { height: 18, perPositionHeight: true } });
        for (const entity of data.entities.values) forceEntityClampToGround(entity, C);
        for (const entity of data.entities.values) forceEntityClampToGround(entity, C);
        expect(volume.polygon?.height).toBe(base);
        expect(volume.polygon?.extrudedHeight).toBe(extrusion);
        expect(dynamic.polygon?.height?.getValue(time)).toBe(18);
        expect(dynamic.polygon?.perPositionHeight?.getValue(time)).toBe(true);
        expect(flat.polygon?.height).toBeUndefined();
        expect(flat.polygon?.perPositionHeight?.getValue(time)).toBe(false);
    });

    it('ENU gradient measures up consistently at equator, middle latitude and near poles', () => {
        for (const latitude of [0, 35, 89.9, -70]) {
            const center = C.Cartesian3.fromDegrees(116, latitude, 60);
            const frame = getTilesetGradientFrame(C, { center, radius: 100 });
            const elevated = C.Cartesian3.fromDegrees(116, latitude, 90);
            const rise = C.Cartesian3.dot(C.Cartesian3.subtract(elevated, center, new C.Cartesian3()), frame.up);
            expect(rise).toBeCloseTo(30, 4);
            const north = C.Cartesian3.fromDegrees(116, latitude + .00001, 60);
            expect(Math.abs(C.Cartesian3.dot(C.Cartesian3.subtract(north, center, new C.Cartesian3()), frame.up))).toBeLessThan(.001);
        }
    });

    it('gradient alpha changes reuse shader and mode changes dispose owned resources', () => {
        const tileset = { boundingSphere: new C.BoundingSphere(C.Cartesian3.fromDegrees(116, 35), 100), customShader: undefined as C.CustomShader | undefined };
        applyTilesetMaterial(tileset, 'gradient', C, .7);
        const shader = tileset.customShader!;
        expect(shader.fragmentShaderText).toContain('positionEC');
        expect(shader.fragmentShaderText).not.toContain('positionWC.z');
        applyTilesetMaterial(tileset, 'gradient', C, .5);
        expect(tileset.customShader).toBe(shader);
        expect(shader.uniforms.u_alpha.value).toBe(.5);
        applyTilesetMaterial(tileset, 'none', C, 1);
        expect(shader.isDestroyed()).toBe(true);
        applyTilesetMaterial(tileset, 'gradient', C, 1);
        const final = tileset.customShader!;
        disposeTilesetMaterial(tileset);
        expect(final.isDestroyed()).toBe(true);
        expect(tileset.customShader).toBeUndefined();
    });

    it('heightStyle evaluates cleanly in Cesium 1.146 without has_property errors and tiers low-rise buildings', () => {
        const style = buildHeightStyle(C, 1);
        const evalColor = (h: number | undefined) => style.color.evaluateColor({
            getProperty: (k: string) => (k === 'height' ? h : undefined),
            getPropertyInherited: (k: string) => (k === 'height' ? h : undefined),
            getPropertyIds: () => (h === undefined ? [] : ['height']),
            hasProperty: (k: string) => k === 'height' && h !== undefined,
        })?.toCssColorString();
        expect(evalColor(undefined)).toBe('rgb(112,128,148)');
        expect(evalColor(6)).toBe('rgb(176,201,214)');
        expect(evalColor(18)).toBe('rgb(122,178,198)');
        expect(evalColor(30)).toBe('rgb(84,152,208)');
        expect(evalColor(60)).toBe('rgb(237,174,73)');
        expect(evalColor(120)).toBe('rgb(209,73,91)');
    });

    it('gradient frame uses conform terrain range instead of giant sphere diameter and pureWhite has daylight shading', () => {
        const center = C.Cartesian3.fromDegrees(108.42, 27.04, 0);
        const largeNonConform = getTilesetGradientFrame(C, { center, radius: 12315 });
        expect(largeNonConform.range).toBeLessThanOrEqual(240);
        const conformFrame = getTilesetGradientFrame(
            C,
            { center, radius: 12315 },
            { grid: { minDelta: 420, maxDelta: 780, baselineOffset: 600 } },
        );
        expect(conformFrame.bottom).toBeCloseTo(-180, 4);
        expect(conformFrame.range).toBeCloseTo(400, 4);

        const tileset = { boundingSphere: new C.BoundingSphere(center, 100), customShader: undefined as C.CustomShader | undefined };
        applyTilesetMaterial(tileset, 'pureWhite', C, 1);
        expect(tileset.customShader!.vertexShaderText).toContain('v_shade');
        disposeTilesetMaterial(tileset);
    });

    it('enables materialMode TOC action for extruded vector layers and maps all 5 mode ids', () => {
        const [group] = buildCesiumDataGroup([
            { id: 'b1', name: '建筑拉伸', type: 'geojson', engine: 'cesium', visible: true, opacity: 1, supportsOpacity: true, createdAt: 0, extrusionField: 'HEIGHT_M', extrusionFields: ['HEIGHT_M'] },
            { id: 'b2', name: '平面面', type: 'geojson', engine: 'cesium', visible: true, opacity: 1, supportsOpacity: true, createdAt: 0, extrusionField: '', extrusionFields: ['HEIGHT_M'] },
        ]);
        expect(group.children[0].actions.setMaterial).toBe(true);
        expect(group.children[0].materialMode).toBe('gradient');
        expect(group.children[1].actions.setMaterial).toBe(false);
        expect(resolveBuildingMaterialModeId('none')).toBe(0);
        expect(resolveBuildingMaterialModeId('pureWhite')).toBe(1);
        expect(resolveBuildingMaterialModeId('baimo')).toBe(2);
        expect(resolveBuildingMaterialModeId('heightStyle')).toBe(3);
        expect(resolveBuildingMaterialModeId('gradient')).toBe(4);
        const menu = buildContextMenuItems({
            node: group.children[0],
            capabilities: {
                canZoom: true,
                canRemove: true,
                canSetMaterial: true,
                canSetExtrusionField: true,
                extrusionField: 'HEIGHT_M',
                extrusionFields: ['HEIGHT_M'],
                canFitTerrain: true,
            },
        });
        expect(menu.find((item) => item.key === 'section_3d')?.sectionLabel).toBe('三维设置');
        expect(menu.at(-1)?.key).toBe('remove');
        expect(menu.find((item) => item.key === 'set-material')?.value).toBe('gradient');
    });

    it('district and named station styles reuse objects, invalidate on text/state changes', () => {
        let visible = true;
        const district = createOlDistrictStyle((feature) => String(feature.get('name')), () => visible);
        const feature = new Feature({ geometry: new Point([0, 0]), name: '城关镇' });
        const first = district(feature, 1) as Style[];
        expect(district(feature, 1)).toBe(first);
        visible = false;
        expect((district(feature, 1) as Style[]).every((style) => !style.getText())).toBe(true);
        visible = true;
        feature.set('name', '城区');
        const renamed = district(feature, 1) as Style[];
        expect(renamed).not.toBe(first);
        expect(renamed.at(-1)?.getText()?.getText()).toBe('城区');
        // 路线改由统一 StyleDocument 驱动：同文档解析缓存与 mergePresentation 后重解析符合统一语义
        const baseDoc = createStyleDocument({ symbolOverrides: { strokeColor: 'rgb(37, 99, 235)', strokeWidth: 4 } });
        const stopProps = { routeRole: 'stop', legKind: 'bus', name: '站一' };
        const firstResolved = resolvePresentation(baseDoc, { properties: stopProps, featureId: 'f1' });
        expect(resolvePresentation(baseDoc, { properties: stopProps, featureId: 'f1' })).toEqual(firstResolved);
        const editedDoc = mergePresentation(baseDoc, { symbolOverrides: { strokeWidth: 9 } });
        const editedResolved = resolvePresentation(editedDoc, { properties: stopProps, featureId: 'f1' });
        expect(editedResolved.symbol.strokeWidth).toBe(9);
        expect(compileOlGeometry(editedResolved)[0].getStroke()?.getWidth()).toBe(9);
        expect(olColorWithOpacity('#fff', .5)).toBe('rgba(255,255,255,0.5)');
        const lineStyles = compileOlGeometry(resolvePresentation(baseDoc, { properties: { routeRole: 'leg', legKind: 'drive' } }));
        expect(String(lineStyles[0].getStroke()?.getColor())).not.toContain('NaN');
    });

    it('preserve retains KML icon and native label appearance through captured sidecar replay', () => {
        const data = new C.CustomDataSource();
        const label = new C.LabelGraphics({ text: 'KML', font: 'italic 20px serif', scale: 1.4, fillColor: C.Color.RED,
            pixelOffset: new C.Cartesian2(7, -21), outlineWidth: 4, show: true });
        const entity = data.entities.add({ id: 'kml', position: C.Cartesian3.fromDegrees(116, 35),
            billboard: { image: 'https://example.com/kml.png', scale: .7 }, label });
        const doc = createStyleDocument({ sourcePolicy: 'preserve' });
        const first = applyCesiumEntityPresentation(C, data.entities, doc, { time });
        applyCesiumEntityPresentation(C, data.entities, { ...doc, sourceStyles: first.sourceStyles }, { time });
        expect(entity.label?.font?.getValue(time)).toBe('italic 20px serif');
        expect(entity.label?.scale?.getValue(time)).toBe(1.4);
        expect(entity.label?.pixelOffset?.getValue(time)).toEqual(new C.Cartesian2(7, -21));
        expect(entity.billboard?.image?.getValue(time)).toBe('https://example.com/kml.png');
        expect(entity.billboard?.scale?.getValue(time)).toBe(.7);
        expect(first.labels[0].spec.enabled).toBe(true);
        disposeCesiumEntityPresentation(data.entities);
    });

    it('preserve exposes dynamic source label visibility to layout without pinning its time value', () => {
        const data = new C.CustomDataSource();
        const show = new C.CallbackProperty((at) => C.JulianDate.secondsDifference(at!, time) > 10, false);
        const entity = data.entities.add({ position: C.Cartesian3.fromDegrees(116, 35), label: { text: '时间标注', show } });
        const result = applyCesiumEntityPresentation(C, data.entities, createStyleDocument({ sourcePolicy: 'preserve' }), { time });
        expect(result.labels[0].spec.enabled).toBe(true);
        expect(result.labels[0].sourceShow).toBe(show);
        expect(entity.label?.show?.getValue(C.JulianDate.addSeconds(time, 20, new C.JulianDate()))).toBe(true);
        disposeCesiumEntityPresentation(data.entities);
    });
});
