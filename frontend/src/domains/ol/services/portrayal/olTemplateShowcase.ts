/**
 * OpenLayers 10 符号与标注模板实景渲染器（任务一预览专用）
 *
 * 职责：
 * - 使用 OpenLayers 10 原生 Icon（消费 SymbolForge DPR=2 Canvas 2D）、双层 Stroke 外衬线、
 *   透底 Fill 与 Text（含光晕、胶囊底板、细边框与点外缘安全偏移）真实渲染 9 套点+线+面 + 4 套标注；
 * - 通过既有 createManagedVectorLayer / removeUserLayer 接入 OL TOC，完整支持显隐、透明度、定位与移除。
 */

import type { Ref } from 'vue';
import type OlMap from 'ol/Map';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import LineString from 'ol/geom/LineString';
import Polygon from 'ol/geom/Polygon';
import { fromLonLat } from 'ol/proj';
import { Fill, Icon, Stroke, Style, Text } from 'ol/style';
import type { FeatureLike } from 'ol/Feature';
import {
    buildShowcaseSamples,
    computeSafePointLabelOffset,
    forgePillLabel,
    forgePointSymbol,
    getCartographicFontPreset,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    getDashArray,
    notifyPortrayalShowcaseChanged,
    registerPortrayalShowcasePort,
    SHOWCASE_LAYER_NAME,
    type CartographicFontId,
    type LabelPresetId,
    type ShowcaseLoadOptions,
    type ShowcaseSampleFeature,
} from '@common/portrayal';
import { olColorWithOpacity, olLabelGeometry } from './olPresentationCompiler';

export interface OlTemplateShowcaseDeps {
    mapInstanceRef: Ref<OlMap | null>;
    userDataLayers: any[];
    createManagedVectorLayer: (options: any) => Promise<string | null>;
    removeUserLayer: (layerId: string) => Promise<unknown> | unknown;
    zoomToUserLayer: (layerId: string) => Promise<unknown> | unknown;
}

/** 将 WGS-84 样板要素转换为 OpenLayers EPSG:3857 要素。 */
function buildOlShowcaseFeatures(samples: ShowcaseSampleFeature[]): Feature[] {
    return samples.map((sample) => {
        let geometry: Point | LineString | Polygon;
        if (sample.geometryType === 'Point') {
            geometry = new Point(fromLonLat(sample.coordinates as number[]));
        } else if (sample.geometryType === 'LineString') {
            geometry = new LineString((sample.coordinates as number[][]).map((coord) => fromLonLat(coord)));
        } else {
            geometry = new Polygon((sample.coordinates as number[][][]).map((ring) => ring.map((coord) => fromLonLat(coord))));
        }
        const feature = new Feature({
            geometry,
            name: sample.label,
            subtitle: sample.subtitle,
            templateId: sample.templateId,
            geometryType: sample.geometryType,
        });
        feature.setId(sample.id);
        return feature;
    });
}

/** 为单条样板要素编译 OpenLayers 10 几何符号 Style[]（不含文字，供主图层渲染）。 */
function compileShowcaseGeometryStyle(feature: FeatureLike): Style[] {
    const templateId = String(feature.get('templateId') || 'eco_forest');
    const geomType = String(feature.get('geometryType') || feature.getGeometry()?.getType() || 'Point');
    const tpl = getCartographicSymbolTemplate(templateId);

    if (geomType === 'Point') {
        const forged = forgePointSymbol(tpl.point);
        if (!forged.dataUrl) return [];
        return [
            new Style({
                zIndex: 30,
                image: new Icon({
                    src: forged.dataUrl,
                    width: forged.width,
                    height: forged.height,
                    anchor: [forged.anchorX, forged.anchorY],
                    anchorXUnits: 'fraction',
                    anchorYUnits: 'fraction',
                }),
            }),
        ];
    }

    if (geomType === 'LineString') {
        const styles: Style[] = [];
        if (tpl.line.casingWidth > 0) {
            styles.push(
                new Style({
                    zIndex: 18,
                    stroke: new Stroke({
                        color: tpl.line.casingColor,
                        width: tpl.line.strokeWidth + tpl.line.casingWidth * 2,
                        lineCap: tpl.line.lineCap,
                        lineJoin: tpl.line.lineJoin,
                    }),
                }),
            );
        }
        styles.push(
            new Style({
                zIndex: 20,
                stroke: new Stroke({
                    color: olColorWithOpacity(tpl.line.strokeColor, tpl.line.strokeOpacity),
                    width: tpl.line.strokeWidth,
                    lineDash: getDashArray(tpl.line.lineDash),
                    lineCap: tpl.line.lineCap,
                    lineJoin: tpl.line.lineJoin,
                }),
            }),
        );
        return styles;
    }

    // Polygon：透底填充 + 外衬线 + 主描边
    const styles: Style[] = [];
    if (tpl.polygon.casingWidth > 0) {
        styles.push(
            new Style({
                zIndex: 8,
                stroke: new Stroke({
                    color: tpl.polygon.casingColor,
                    width: tpl.polygon.strokeWidth + tpl.polygon.casingWidth * 2,
                    lineCap: 'round',
                    lineJoin: 'round',
                }),
            }),
        );
    }
    styles.push(
        new Style({
            zIndex: 10,
            fill: new Fill({
                color: olColorWithOpacity(tpl.polygon.fillColor, tpl.polygon.fillOpacity),
            }),
            stroke: new Stroke({
                color: olColorWithOpacity(tpl.polygon.strokeColor, tpl.polygon.strokeOpacity),
                width: tpl.polygon.strokeWidth,
                lineDash: getDashArray(tpl.polygon.lineDash),
                lineCap: 'round',
                lineJoin: 'round',
            }),
        }),
    );
    return styles;
}

/** 为单条样板要素编译 OpenLayers 10 标注 Style（按几何类型分别计算安全偏移，严禁压点圆心）。 */
function compileShowcaseLabelStyle(
    feature: FeatureLike,
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
): Style | undefined {
    const text = String(feature.get('name') || '').trim();
    if (!text) return undefined;
    const templateId = String(feature.get('templateId') || 'eco_forest');
    const geomType = String(feature.get('geometryType') || feature.getGeometry()?.getType() || 'Point');
    const tpl = getCartographicSymbolTemplate(templateId);
    const labelTpl = getCartographicLabelTemplate(labelPresetId);
    const spec = labelTpl.label;
    const fontFamily = fontId ? getCartographicFontPreset(fontId).fontFamily : spec.fontFamily;

    let offsetX = 0;
    let offsetY: number;
    let fontSize = spec.fontSize;
    if (geomType === 'Point') {
        const safe = computeSafePointLabelOffset(tpl.point, labelTpl);
        offsetX = safe.offsetX;
        offsetY = safe.offsetY;
    } else if (geomType === 'LineString') {
        fontSize = Math.max(13.5, spec.fontSize - 1.5);
        offsetY = 16;
    } else {
        // Polygon 内点标签居中偏下，避免与上半区点符号重叠
        offsetY = 34;
    }

    if (spec.backgroundEnabled) {
        const pill = forgePillLabel({
            text,
            fontFamily,
            fontSize,
            fontWeight: spec.fontWeight,
            textColor: spec.color,
            backgroundColor: spec.backgroundColor,
            borderColor: labelTpl.borderColor,
            borderWidth: labelTpl.borderWidth,
            paddingX: labelTpl.paddingX,
            paddingY: labelTpl.paddingY,
            haloColor: spec.haloColor,
            haloWidth: spec.haloWidth,
        });
        if (pill.dataUrl) {
            return new Style({
                zIndex: geomType === 'Point' ? 40 : 35,
                geometry: (f) => olLabelGeometry(f as { getGeometry: () => any }, 'point'),
                image: new Icon({
                    src: pill.dataUrl,
                    width: pill.width,
                    height: pill.height,
                    anchor: [0.5, 0.5],
                    anchorXUnits: 'fraction',
                    anchorYUnits: 'fraction',
                    displacement: [offsetX, -offsetY],
                }),
            });
        }
    }

    return new Style({
        zIndex: geomType === 'Point' ? 40 : 35,
        geometry: (f) => olLabelGeometry(f as { getGeometry: () => any }, 'point'),
        text: new Text({
            text,
            font: `${spec.fontWeight} ${fontSize}px ${fontFamily}`,
            fill: new Fill({ color: spec.color }),
            stroke: spec.haloWidth > 0 ? new Stroke({ color: spec.haloColor, width: spec.haloWidth }) : undefined,
            backgroundFill: spec.backgroundEnabled ? new Fill({ color: spec.backgroundColor }) : undefined,
            backgroundStroke:
                spec.backgroundEnabled && labelTpl.borderWidth > 0 && labelTpl.borderColor
                    ? new Stroke({ color: labelTpl.borderColor, width: labelTpl.borderWidth })
                    : undefined,
            padding: spec.backgroundEnabled
                ? [labelTpl.paddingY, labelTpl.paddingX, labelTpl.paddingY, labelTpl.paddingX]
                : [2, 4, 2, 4],
            offsetX,
            offsetY,
            textAlign: 'center',
            textBaseline: 'middle',
            overflow: true,
            declutterMode: 'none',
        }),
    });
}

/**
 * 注册 OpenLayers 10 符号模板实景预览端口。
 * @param deps OL 地图实例与托管图层创建/移除/缩放能力
 * @returns 注销清理函数
 */
export function registerOlTemplateShowcase(deps: OlTemplateShowcaseDeps): () => void {
    let activeLayerId: string | null = null;
    let currentTemplateIds: string[] | undefined;

    function findRecord(): any | null {
        if (!activeLayerId) return null;
        const found = deps.userDataLayers.find((item) => String(item.id) === activeLayerId) ?? null;
        if (!found) activeLayerId = null;
        return found;
    }

    function applyShowcaseStyles(record: any, labelPresetId: LabelPresetId, fontId?: CartographicFontId): void {
        const geomCache = new Map<string, Style[]>();
        const labelCache = new Map<string, Style | undefined>();

        const geomFn = (feature: FeatureLike) => {
            const key = `${feature.get('templateId')}:${feature.get('geometryType')}`;
            let cached = geomCache.get(key);
            if (!cached) {
                cached = compileShowcaseGeometryStyle(feature);
                geomCache.set(key, cached);
            }
            return cached;
        };

        const labelFn = (feature: FeatureLike) => {
            const key = `${feature.getId()}:${labelPresetId}:${fontId ?? ''}`;
            if (!labelCache.has(key)) {
                labelCache.set(key, compileShowcaseLabelStyle(feature, labelPresetId, fontId));
            }
            return labelCache.get(key);
        };

        record.layer?.setStyle(geomFn);
        if (record.labelLayer) {
            record.labelLayer.setStyle(labelFn);
            record.labelVisible = true;
            record.labelLayer.setVisible(record.visible !== false);
        }
        record.layer?.changed?.();
        record.labelLayer?.changed?.();
    }

    async function clearShowcase(): Promise<boolean> {
        const record = findRecord();
        if (!record || !activeLayerId) {
            activeLayerId = null;
            notifyPortrayalShowcaseChanged();
            return true;
        }
        const id = activeLayerId;
        activeLayerId = null;
        await deps.removeUserLayer(id);
        notifyPortrayalShowcaseChanged();
        return true;
    }

    async function loadShowcase(options: ShowcaseLoadOptions): Promise<string | null> {
        if (!deps.mapInstanceRef.value) return null;
        await clearShowcase();

        currentTemplateIds = options.templateIds;
        const samples = buildShowcaseSamples(options.templateIds);
        const features = buildOlShowcaseFeatures(samples);

        const layerId = await deps.createManagedVectorLayer({
            name: SHOWCASE_LAYER_NAME,
            type: 'geojson',
            sourceType: 'portrayal-showcase',
            features,
            autoLabel: true,
            labelVisible: true,
            metadata: {
                showcase: true,
                labelPresetId: options.labelPresetId,
                templateCount: options.templateIds?.length ?? 9,
            },
            fitView: false,
        });
        if (!layerId) return null;

        activeLayerId = String(layerId);
        const record = findRecord();
        if (record) {
            applyShowcaseStyles(record, options.labelPresetId, options.fontId);
            if (options.fitView) {
                deps.zoomToUserLayer(activeLayerId);
            }
        }
        notifyPortrayalShowcaseChanged();
        return activeLayerId;
    }

    async function updateShowcase(options: Omit<ShowcaseLoadOptions, 'fitView'>): Promise<boolean> {
        const record = findRecord();
        if (!record) return false;
        const idsChanged = JSON.stringify(options.templateIds ?? []) !== JSON.stringify(currentTemplateIds ?? []);
        if (idsChanged) {
            const loaded = await loadShowcase({ ...options, fitView: false });
            return Boolean(loaded);
        }
        applyShowcaseStyles(record, options.labelPresetId, options.fontId);
        notifyPortrayalShowcaseChanged();
        return true;
    }

    const unregister = registerPortrayalShowcasePort({
        engine: 'openlayers',
        isReady: () => Boolean(deps.mapInstanceRef.value),
        loadShowcase,
        updateShowcase,
        clearShowcase,
        isLoaded: () => Boolean(findRecord()),
        getLayerId: () => (findRecord() ? activeLayerId : null),
    });

    return () => {
        unregister();
    };
}
