/**
 * Cesium 1.146 符号与标注模板实景渲染器（任务一预览专用）
 *
 * 职责：
 * - 使用 Cesium 1.146 原生 CustomDataSource、BillboardGraphics（消费 SymbolForge DPR=2 Canvas 2D）、
 *   双层贴地 PolylineGraphics 外衬线、PolygonGraphics 透底填充 + 派生闭环描边、以及 LabelGraphics
 *   真实渲染 9 套点+线+面 + 4 套标注；
 * - 注册进入 loadedDataSources（type: 'geojson'），遵守 TOC 显隐、透明度、定位与移除闭环。
 */

import type * as Cesium from 'cesium';
import { toRaw } from 'vue';
import {
    buildShowcaseSamples,
    computeSafePointLabelOffset,
    computeShowcaseBounds,
    createStyleDocument,
    forgePillLabel,
    forgePointSymbol,
    getCartographicFontPreset,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    notifyPortrayalShowcaseChanged,
    registerPortrayalShowcasePort,
    SHOWCASE_LAYER_NAME,
    type CartographicFontId,
    type LabelPresetId,
    type LineDash,
    type ShowcaseLoadOptions,
    type ShowcaseSampleFeature,
} from '@common/portrayal';

export interface CesiumTemplateShowcaseDeps {
    getCesium: () => typeof Cesium | undefined;
    getViewer: () => Cesium.Viewer | undefined;
    loadedDataSources: { value: any[] };
    nextId: { current: number };
    removeDataSource: (id: string) => void;
}

/** 将语义线型映射为 Cesium 16 位虚线位图模式与段长。 */
function createLineMaterial(C: typeof Cesium, cssColor: string, opacity: number, lineDash: LineDash): Cesium.MaterialProperty {
    const base = C.Color.fromCssColorString(cssColor) ?? C.Color.WHITE.clone();
    base.alpha *= opacity;
    if (lineDash === 'solid') return new C.ColorMaterialProperty(base);
    const patternMap: Record<Exclude<LineDash, 'solid'>, { pattern: number; dashLength: number }> = {
        dash: { pattern: 0xff00, dashLength: 18 },
        dot: { pattern: 0x8888, dashLength: 12 },
        'dash-dot': { pattern: 0xf088, dashLength: 22 },
    };
    const cfg = patternMap[lineDash];
    return new C.PolylineDashMaterialProperty({
        color: base,
        gapColor: C.Color.TRANSPARENT,
        dashLength: cfg.dashLength,
        dashPattern: cfg.pattern,
    });
}

/** 解析 CSS 颜色并叠加额外透明度。 */
function cesiumColor(C: typeof Cesium, cssColor: string, opacity = 1): Cesium.Color {
    const color = C.Color.fromCssColorString(cssColor) ?? C.Color.WHITE.clone();
    color.alpha *= opacity;
    return color;
}

/** 计算标注偏移与缩放后字号。 */
function resolveLabelLayout(
    templateId: string,
    geomType: ShowcaseSampleFeature['geometryType'],
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
) {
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
        offsetY = 34;
    }
    return { labelTpl, spec, fontFamily, fontSize, offsetX, offsetY };
}

const NEAR_DIST = 1500;
const NEAR_SCALE = 1.08;
const FAR_DIST = 16000;
const FAR_SCALE = 0.52;

/** 计算当前相机距离下的 3D 透视缩放系数（近大远小）。 */
function interpolateScale(distance: number): number {
    if (distance <= NEAR_DIST) return NEAR_SCALE;
    if (distance >= FAR_DIST) return FAR_SCALE;
    const t = (distance - NEAR_DIST) / (FAR_DIST - NEAR_DIST);
    return NEAR_SCALE + (FAR_SCALE - NEAR_SCALE) * t;
}

/** 构造圆角胶囊标牌 BillboardGraphics 选项（用于 pill_light_card / pill_dark_hud）。 */
function buildPillBillboardOptions(
    C: typeof Cesium,
    text: string,
    templateId: string,
    geomType: ShowcaseSampleFeature['geometryType'],
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
): Cesium.BillboardGraphics.ConstructorOptions | undefined {
    const { labelTpl, spec, fontFamily, fontSize, offsetX, offsetY } = resolveLabelLayout(
        templateId,
        geomType,
        labelPresetId,
        fontId,
    );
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
    if (!pill.dataUrl) return undefined;
    return {
        image: pill.dataUrl,
        width: pill.width,
        height: pill.height,
        pixelOffset: new C.Cartesian2(offsetX, offsetY),
        eyeOffset: new C.Cartesian3(0, 0, -4),
        horizontalOrigin: C.HorizontalOrigin.CENTER,
        verticalOrigin: C.VerticalOrigin.CENTER,
        heightReference: C.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: 100_000,
        scaleByDistance: new C.NearFarScalar(NEAR_DIST, NEAR_SCALE, FAR_DIST, FAR_SCALE),
    };
}

/** 构造单条标注的 Cesium LabelGraphics 选项（保证点外缘安全偏移、较大字号与多套中英混排字体栈）。 */
function buildLabelOptions(
    C: typeof Cesium,
    text: string,
    templateId: string,
    geomType: ShowcaseSampleFeature['geometryType'],
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
): Cesium.LabelGraphics.ConstructorOptions {
    const { labelTpl, spec, fontFamily, fontSize, offsetX, offsetY } = resolveLabelLayout(
        templateId,
        geomType,
        labelPresetId,
        fontId,
    );

    return {
        text,
        show: true,
        font: `${spec.fontWeight} ${fontSize}px ${fontFamily}`,
        fillColor: cesiumColor(C, spec.color),
        outlineColor: cesiumColor(C, spec.haloColor),
        outlineWidth: spec.haloWidth,
        style: spec.haloWidth > 0 ? C.LabelStyle.FILL_AND_OUTLINE : C.LabelStyle.FILL,
        showBackground: spec.backgroundEnabled,
        backgroundColor: cesiumColor(C, spec.backgroundColor),
        backgroundPadding: spec.backgroundEnabled
            ? new C.Cartesian2(labelTpl.paddingX, labelTpl.paddingY)
            : new C.Cartesian2(5, 4),
        pixelOffset: new C.Cartesian2(offsetX, offsetY),
        eyeOffset: new C.Cartesian3(0, 0, -4),
        horizontalOrigin: C.HorizontalOrigin.CENTER,
        verticalOrigin: C.VerticalOrigin.CENTER,
        heightReference: C.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: 100_000,
        scaleByDistance: new C.NearFarScalar(NEAR_DIST, NEAR_SCALE, FAR_DIST, FAR_SCALE),
    };
}

/** 计算多边形简单内点（样板为凸/近凸六边形，顶点均值稳落面内）。 */
function ringCentroid(ring: number[][]): [number, number] {
    const count = Math.max(1, ring.length - 1);
    let lon = 0;
    let lat = 0;
    for (let i = 0; i < count; i++) {
        lon += ring[i][0];
        lat += ring[i][1];
    }
    return [lon / count, lat / count];
}

/** 将样板集写入 Cesium CustomDataSource（按点/线/面分别生成主图形、外衬线与标注）。 */
function populateDataSource(
    C: typeof Cesium,
    dataSource: Cesium.CustomDataSource,
    samples: ShowcaseSampleFeature[],
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
): void {
    const collection = dataSource.entities;
    collection.suspendEvents();
    try {
        collection.removeAll();
        for (const sample of samples) {
            const tpl = getCartographicSymbolTemplate(sample.templateId);
            const usePill = getCartographicLabelTemplate(labelPresetId).label.backgroundEnabled;

            if (sample.geometryType === 'Polygon') {
                const ring = (sample.coordinates as number[][][])[0];
                const positions = C.Cartesian3.fromDegreesArray(ring.flat());
                const [cx, cy] = ringCentroid(ring);
                const pillBillboard = usePill
                    ? buildPillBillboardOptions(C, sample.label, sample.templateId, 'Polygon', labelPresetId, fontId)
                    : undefined;

                // 1. 透底面填充 + 面内标签（胶囊模式使用圆角 Billboard，光晕模式使用 LabelGraphics）
                collection.add({
                    id: sample.id,
                    name: sample.label,
                    position: C.Cartesian3.fromDegrees(cx, cy),
                    polygon: {
                        hierarchy: new C.PolygonHierarchy(positions),
                        material: new C.ColorMaterialProperty(cesiumColor(C, tpl.polygon.fillColor, tpl.polygon.fillOpacity)),
                        outline: false,
                        classificationType: C.ClassificationType.BOTH,
                    },
                    billboard: pillBillboard,
                    label: pillBillboard
                        ? undefined
                        : buildLabelOptions(C, sample.label, sample.templateId, 'Polygon', labelPresetId, fontId),
                });

                // 2. 贴地多边形外衬闭环描边（规避 Windows WebGL polygon.outline 失效）
                if (tpl.polygon.casingWidth > 0) {
                    collection.add({
                        id: `${sample.id}:casing`,
                        polyline: {
                            positions,
                            width: tpl.polygon.strokeWidth + tpl.polygon.casingWidth * 2,
                            material: new C.ColorMaterialProperty(cesiumColor(C, tpl.polygon.casingColor)),
                            clampToGround: true,
                            zIndex: 1,
                        },
                    });
                }

                // 3. 贴地多边形主描边
                collection.add({
                    id: `${sample.id}:outline`,
                    polyline: {
                        positions,
                        width: tpl.polygon.strokeWidth,
                        material: createLineMaterial(C, tpl.polygon.strokeColor, tpl.polygon.strokeOpacity, tpl.polygon.lineDash),
                        clampToGround: true,
                        zIndex: 2,
                    },
                });
                continue;
            }

            if (sample.geometryType === 'LineString') {
                const coords = sample.coordinates as number[][];
                const positions = C.Cartesian3.fromDegreesArray(coords.flat());
                const mid = coords[Math.floor(coords.length / 2)];
                const pillBillboard = usePill
                    ? buildPillBillboardOptions(C, sample.label, sample.templateId, 'LineString', labelPresetId, fontId)
                    : undefined;

                // 1. 贴地线外衬线
                if (tpl.line.casingWidth > 0) {
                    collection.add({
                        id: `${sample.id}:casing`,
                        polyline: {
                            positions,
                            width: tpl.line.strokeWidth + tpl.line.casingWidth * 2,
                            material: new C.ColorMaterialProperty(cesiumColor(C, tpl.line.casingColor)),
                            clampToGround: true,
                            zIndex: 3,
                        },
                    });
                }

                // 2. 贴地主线 + 线中点标签
                collection.add({
                    id: sample.id,
                    name: sample.label,
                    position: C.Cartesian3.fromDegrees(mid[0], mid[1]),
                    polyline: {
                        positions,
                        width: tpl.line.strokeWidth,
                        material: createLineMaterial(C, tpl.line.strokeColor, tpl.line.strokeOpacity, tpl.line.lineDash),
                        clampToGround: true,
                        zIndex: 4,
                    },
                    billboard: pillBillboard,
                    label: pillBillboard
                        ? undefined
                        : buildLabelOptions(C, sample.label, sample.templateId, 'LineString', labelPresetId, fontId),
                });
                continue;
            }

            // Point：DPR=2 Canvas 2D 高清广告牌 + 外缘安全偏移标注（胶囊模式挂独立 :label-pill 广告牌）
            const [lon, lat] = sample.coordinates as number[];
            const forged = forgePointSymbol(tpl.point);
            const verticalOrigin = tpl.point.archetype === 'pin' ? C.VerticalOrigin.BOTTOM : C.VerticalOrigin.CENTER;
            const pillBillboard = usePill
                ? buildPillBillboardOptions(C, sample.label, sample.templateId, 'Point', labelPresetId, fontId)
                : undefined;

            collection.add({
                id: sample.id,
                name: sample.label,
                position: C.Cartesian3.fromDegrees(lon, lat),
                billboard: forged.dataUrl
                    ? {
                          image: forged.dataUrl,
                          width: forged.width,
                          height: forged.height,
                          horizontalOrigin: C.HorizontalOrigin.CENTER,
                          verticalOrigin,
                          heightReference: C.HeightReference.CLAMP_TO_GROUND,
                          disableDepthTestDistance: 100_000,
                          eyeOffset: new C.Cartesian3(0, 0, -4),
                          scaleByDistance: new C.NearFarScalar(NEAR_DIST, NEAR_SCALE, FAR_DIST, FAR_SCALE),
                      }
                    : undefined,
                label: pillBillboard
                    ? undefined
                    : buildLabelOptions(C, sample.label, sample.templateId, 'Point', labelPresetId, fontId),
            });

            if (pillBillboard) {
                collection.add({
                    id: `${sample.id}:label-pill`,
                    position: C.Cartesian3.fromDegrees(lon, lat),
                    billboard: pillBillboard,
                });
            }
        }
    } finally {
        collection.resumeEvents();
    }
}

/** 原地刷新已有实体的标注（支持在原生 LabelGraphics 与圆角胶囊 Billboard 之间无损切换）。 */
function updateLabelsInPlace(
    C: typeof Cesium,
    dataSource: Cesium.CustomDataSource,
    samples: ShowcaseSampleFeature[],
    labelPresetId: LabelPresetId,
    fontId?: CartographicFontId,
): boolean {
    const collection = dataSource.entities;
    const usePill = getCartographicLabelTemplate(labelPresetId).label.backgroundEnabled;
    let updated = 0;
    collection.suspendEvents();
    try {
        for (const sample of samples) {
            const entity = collection.getById(sample.id);
            if (!entity) return false;
            const pillId = `${sample.id}:label-pill`;
            const existingPill = collection.getById(pillId);
            const pillOpts = usePill
                ? buildPillBillboardOptions(C, sample.label, sample.templateId, sample.geometryType, labelPresetId, fontId)
                : undefined;

            if (sample.geometryType === 'Point') {
                if (pillOpts) {
                    entity.label = undefined;
                    if (existingPill) {
                        existingPill.billboard = new C.BillboardGraphics(pillOpts);
                    } else {
                        const [lon, lat] = sample.coordinates as number[];
                        collection.add({
                            id: pillId,
                            position: C.Cartesian3.fromDegrees(lon, lat),
                            billboard: pillOpts,
                        });
                    }
                } else {
                    if (existingPill) collection.remove(existingPill);
                    entity.label = new C.LabelGraphics(
                        buildLabelOptions(C, sample.label, sample.templateId, 'Point', labelPresetId, fontId),
                    );
                }
            } else if (pillOpts) {
                entity.label = undefined;
                entity.billboard = new C.BillboardGraphics(pillOpts);
            } else {
                entity.billboard = undefined;
                entity.label = new C.LabelGraphics(
                    buildLabelOptions(C, sample.label, sample.templateId, sample.geometryType, labelPresetId, fontId),
                );
            }
            updated += 1;
        }
    } finally {
        collection.resumeEvents();
    }
    return updated > 0;
}

/** 同步推进 DataSourceDisplay 并触发按需渲染，确保 requestRenderMode 下立即刷新画面。 */
function flushCesiumRender(viewer: Cesium.Viewer): void {
    try {
        viewer.dataSourceDisplay?.update(viewer.clock.currentTime);
    } catch {
        /* ignore */
    }
    viewer.scene.requestRender();
}

interface DeclutterBox {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/**
 * 基于相机距离（近前远后）+ 几何层级（点 > 线 > 面）执行 3D 屏幕空间避让：
 * 近处且高优先级的标注优先显示，重叠的远处/低优先级标注自动隐藏，解决 3D 倾斜视角下互相遮盖的问题。
 */
function runShowcaseDeclutter(C: typeof Cesium, viewer: Cesium.Viewer, dataSource: Cesium.CustomDataSource): void {
    if (viewer.isDestroyed()) return;
    const time = viewer.clock.currentTime;
    const cameraPos = viewer.camera.positionWC;
    const scene = viewer.scene;
    const ellipsoid = scene.globe?.ellipsoid;
    const occluder = typeof C.EllipsoidalOccluder === 'function' && ellipsoid && cameraPos
        ? new C.EllipsoidalOccluder(ellipsoid, cameraPos) : null;
    const showTrue = new C.ConstantProperty(true);
    const showFalse = new C.ConstantProperty(false);
    type Candidate = { target: Cesium.LabelGraphics | Cesium.BillboardGraphics; priority: number; distance: number; box: DeclutterBox };
    const candidates: Candidate[] = [];

    for (const entity of dataSource.entities.values) {
        const id = String(entity.id || '');
        if (!id.startsWith('showcase:') || id.endsWith(':casing') || id.endsWith(':outline')) continue;
        const isPointPill = id.endsWith(':label-pill');
        const isPointGeom = id.endsWith(':point');
        const worldPos = entity.position?.getValue(time);
        const occluded = Boolean(occluder && worldPos && !occluder.isPointVisible(worldPos));
        // 点位符号 billboard 同步做地球背面地平线剔除，防止穿透显示
        if (isPointGeom && entity.billboard && entity.billboard.show?.getValue?.(time) !== !occluded) {
            entity.billboard.show = occluded ? showFalse : showTrue;
        }
        const target = isPointPill ? entity.billboard
            : isPointGeom ? entity.label
                : id.endsWith(':line') || id.endsWith(':polygon') ? (entity.label ?? entity.billboard) : undefined;
        const priority = isPointPill || isPointGeom ? 30 : id.endsWith(':line') ? 20 : 10;
        if (!target || !worldPos) continue;
        if (occluded) { target.show = showFalse; continue; }
        const screen = C.SceneTransforms.worldToWindowCoordinates(scene, worldPos);
        if (!screen) { target.show = showFalse; continue; }

        const distance = C.Cartesian3.distance(cameraPos, worldPos);
        const scale = interpolateScale(distance);
        const pixelOffset = target.pixelOffset?.getValue(time) as Cesium.Cartesian2 | undefined;
        const cx = screen.x + (pixelOffset?.x ?? 0) * scale;
        const cy = screen.y + (pixelOffset?.y ?? 0) * scale;

        let halfW = 68 * scale;
        let halfH = 14 * scale;
        if ('width' in target && target.width) {
            const w = Number(target.width.getValue(time) ?? 136);
            const h = Number(target.height?.getValue(time) ?? 28);
            halfW = (w * scale) / 2;
            halfH = (h * scale) / 2;
        } else if ('text' in target && target.text) {
            const txt = String(target.text.getValue(time) ?? '');
            halfW = Math.max(36, txt.length * 6.2) * scale;
            halfH = 13 * scale;
        }

        candidates.push({
            target,
            priority,
            distance,
            box: {
                left: cx - halfW - 4,
                right: cx + halfW + 4,
                top: cy - halfH - 3,
                bottom: cy + halfH + 3,
            },
        });
    }

    // 排序：距离近的优先 + 高优先级（点 > 线 > 面）优先
    candidates.sort((a, b) => {
        if (a.priority !== b.priority) return b.priority - a.priority;
        return a.distance - b.distance;
    });

    const placed: DeclutterBox[] = [];
    dataSource.entities.suspendEvents();
    try {
        for (const item of candidates) {
            const hit = placed.some(
                (b) =>
                    item.box.left < b.right &&
                    item.box.right > b.left &&
                    item.box.top < b.bottom &&
                    item.box.bottom > b.top,
            );
            const nextShow = !hit;
            if (item.target.show?.getValue?.(time) !== nextShow) {
                item.target.show = nextShow ? showTrue : showFalse;
            }
            if (!hit) placed.push(item.box);
        }
    } finally {
        dataSource.entities.resumeEvents();
    }
}

/**
 * 注册 Cesium 1.146 符号模板实景预览端口。
 * @param deps Cesium 命名空间、Viewer 与 loadedDataSources 管理能力
 * @returns 注销清理函数
 */
export function registerCesiumTemplateShowcase(deps: CesiumTemplateShowcaseDeps): () => void {
    let activeId: string | null = null;
    let removeCameraListener: (() => void) | null = null;
    let declutterTimer: ReturnType<typeof setTimeout> | null = null;

    function detachCameraListener(): void {
        if (declutterTimer) {
            clearTimeout(declutterTimer);
            declutterTimer = null;
        }
        if (removeCameraListener) {
            try {
                removeCameraListener();
            } catch {
                /* ignore */
            }
            removeCameraListener = null;
        }
    }

    function attachCameraListener(C: typeof Cesium, viewer: Cesium.Viewer, dataSource: Cesium.CustomDataSource): void {
        detachCameraListener();
        const handler = () => {
            if (!findRecord() || viewer.isDestroyed?.()) {
                detachCameraListener();
                return;
            }
            if (declutterTimer !== null) return;
            declutterTimer = setTimeout(() => {
                declutterTimer = null;
                if (!findRecord() || viewer.isDestroyed?.()) {
                    detachCameraListener();
                    return;
                }
                runShowcaseDeclutter(C, viewer, dataSource);
                viewer.scene.requestRender();
            }, 80);
        };
        removeCameraListener = viewer.camera.changed.addEventListener(handler);
    }

    function findRecord(): any | null {
        if (!activeId) return null;
        const found = (deps.loadedDataSources.value || []).find((item) => item.id === activeId) ?? null;
        if (!found) activeId = null;
        return found;
    }

    async function clearShowcase(): Promise<boolean> {
        detachCameraListener();
        const record = findRecord();
        if (!record || !activeId) {
            activeId = null;
            notifyPortrayalShowcaseChanged();
            return true;
        }
        const id = activeId;
        activeId = null;
        deps.removeDataSource(id);
        notifyPortrayalShowcaseChanged();
        return true;
    }

    async function loadShowcase(options: ShowcaseLoadOptions): Promise<string | null> {
        const C = deps.getCesium();
        const viewer = deps.getViewer();
        if (!C || !viewer || viewer.isDestroyed()) return null;

        await clearShowcase();

        const samples = buildShowcaseSamples(options.templateIds);
        const dataSource = new C.CustomDataSource(SHOWCASE_LAYER_NAME);
        populateDataSource(C, dataSource, samples, options.labelPresetId, options.fontId);

        await viewer.dataSources.add(dataSource);
        const id = `portrayal_showcase_${++deps.nextId.current}`;
        const record = {
            id,
            name: SHOWCASE_LAYER_NAME,
            type: 'geojson',
            entity: dataSource,
            labelVisible: true,
            isShowcase: true,
            presentation: createStyleDocument({ sourcePolicy: 'preserve' }, 'import'),
        };
        deps.loadedDataSources.value = [...deps.loadedDataSources.value, record];
        activeId = id;

        if (options.fitView) {
            const [minLon, minLat, maxLon, maxLat] = computeShowcaseBounds(samples);
            const padLon = (maxLon - minLon) * 0.25 + 0.004;
            const padLat = (maxLat - minLat) * 0.25 + 0.004;
            const rect = C.Rectangle.fromDegrees(minLon - padLon, minLat - padLat, maxLon + padLon, maxLat + padLat);
            const sphere = C.BoundingSphere.fromRectangle3D(rect);
            viewer.camera.flyToBoundingSphere(sphere, {
                duration: 1.2,
                offset: new C.HeadingPitchRange(0, C.Math.toRadians(-56), sphere.radius * 2.4),
            });
        }

        attachCameraListener(C, viewer, dataSource);
        runShowcaseDeclutter(C, viewer, dataSource);
        flushCesiumRender(viewer);
        notifyPortrayalShowcaseChanged();
        return id;
    }

    async function updateShowcase(options: Omit<ShowcaseLoadOptions, 'fitView'>): Promise<boolean> {
        const C = deps.getCesium();
        const viewer = deps.getViewer();
        const record = findRecord();
        if (!C || !viewer || viewer.isDestroyed() || !record?.entity) return false;

        const dataSource = toRaw(record.entity) as Cesium.CustomDataSource;
        const samples = buildShowcaseSamples(options.templateIds);
        const inPlace = updateLabelsInPlace(C, dataSource, samples, options.labelPresetId, options.fontId);
        if (!inPlace) {
            populateDataSource(C, dataSource, samples, options.labelPresetId, options.fontId);
        }
        runShowcaseDeclutter(C, viewer, dataSource);
        flushCesiumRender(viewer);
        notifyPortrayalShowcaseChanged();
        return true;
    }

    const unregister = registerPortrayalShowcasePort({
        engine: 'cesium',
        isReady: () => {
            const viewer = deps.getViewer();
            return Boolean(deps.getCesium() && viewer && !viewer.isDestroyed());
        },
        loadShowcase,
        updateShowcase,
        clearShowcase,
        isLoaded: () => Boolean(findRecord()),
        getLayerId: () => (findRecord() ? activeId : null),
    });

    return () => {
        detachCameraListener();
        unregister();
    };
}
