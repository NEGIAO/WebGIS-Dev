/** 统一文本配置到 Cesium LabelGraphics 的无场景编译。 */
import type * as Cesium from 'cesium';
import type { LabelSpec } from '@common/portrayal/types';
import { forgePillLabel, PortrayalValidationError } from '@common/portrayal';

/** 圆角胶囊标牌：Cesium LabelGraphics 底板恒为直角矩形，故改由 SymbolForge 位图承载。 */
export interface CesiumPillBillboard {
    options: Cesium.BillboardGraphics.ConstructorOptions;
    width: number;
    height: number;
}

/** 校验最终合成的距离范围，防稀疏覆盖在后续 Visualizer 帧触发不可恢复的 SDK 异常。 */
export function validateCesiumLabelDistance(label: LabelSpec): void {
    if (!Number.isFinite(label.nearDistance) || !Number.isFinite(label.farDistance)
        || label.nearDistance < 0 || label.farDistance <= label.nearDistance) {
        throw new PortrayalValidationError('label.farDistance', '最远距离必须为有限数且严格大于最近距离');
    }
}

/**
 * 从共享文字配方生成原生选项。
 * 贴地标注（CLAMP_TO_GROUND）须关闭硬件深度测试：Cesium 1.132 下屏幕偏移的字形仍沿用锚点常数对数深度，
 * 在 curved ellipsoid / terrain 上会被部分裁切（与 terrainClampService / raiseClampedBillboards 契约一致）；
 * 非贴地三维标注仍遵循 label.depthTest。背面地平线剔除由 cesiumLabelLayout 的 EllipsoidalOccluder 负责。
 */
export function cesiumLabelOptions(C: typeof Cesium, label: LabelSpec, text: string, clamp = false): Cesium.LabelGraphics.ConstructorOptions {
    validateCesiumLabelDistance(label);
    const padX = label.paddingX ?? label.padding;
    const padY = label.paddingY ?? label.padding;
    return {
        text,
        show: label.enabled,
        font: `${label.fontWeight} ${label.fontSize}px ${label.fontFamily}`,
        fillColor: C.Color.fromCssColorString(label.color),
        outlineColor: C.Color.fromCssColorString(label.haloColor),
        outlineWidth: label.haloWidth,
        style: label.haloWidth > 0 ? C.LabelStyle.FILL_AND_OUTLINE : C.LabelStyle.FILL,
        showBackground: label.backgroundEnabled,
        backgroundColor: C.Color.fromCssColorString(label.backgroundColor),
        backgroundPadding: new C.Cartesian2(padX, padY),
        pixelOffset: new C.Cartesian2(label.offsetX, label.offsetY),
        horizontalOrigin: C.HorizontalOrigin.CENTER,
        verticalOrigin: C.VerticalOrigin.CENTER,
        heightReference: clamp ? C.HeightReference.CLAMP_TO_GROUND : C.HeightReference.NONE,
        distanceDisplayCondition: new C.DistanceDisplayCondition(label.nearDistance, label.farDistance),
        disableDepthTestDistance: clamp || !label.depthTest ? Number.POSITIVE_INFINITY : 0,
        scaleByDistance: label.scaleByDistance ? new C.NearFarScalar(500, 1, 300000, 0.5) : undefined,
    };
}

/**
 * 生成圆角胶囊标牌的 Billboard 选项（底板 + 文字一体位图）。
 * 仅在开启底板、圆角 > 0 且有文本时可用，其余情况返回 null 由调用方回退原生 LabelGraphics。
 * @param C Cesium 命名空间
 * @param label 解析后的标注规格
 * @param text 标注文本
 * @param clamp 是否贴地
 * @returns 胶囊 Billboard 选项与位图尺寸；不适用圆角时返回 null
 */
export function cesiumPillBillboard(C: typeof Cesium, label: LabelSpec, text: string, clamp = false): CesiumPillBillboard | null {
    if (!label.backgroundEnabled || !(Number(label.borderRadius) > 0) || !text) return null;
    validateCesiumLabelDistance(label);
    const pill = forgePillLabel({
        text, fontFamily: label.fontFamily, fontSize: label.fontSize, fontWeight: label.fontWeight,
        textColor: label.color, backgroundColor: label.backgroundColor,
        borderColor: label.borderColor ?? '', borderWidth: label.borderWidth ?? 0,
        paddingX: label.paddingX ?? label.padding, paddingY: label.paddingY ?? label.padding,
        haloColor: label.haloColor, haloWidth: label.haloWidth, borderRadius: label.borderRadius,
    });
    if (!pill.dataUrl) return null;
    return {
        width: pill.width,
        height: pill.height,
        options: {
            image: pill.dataUrl,
            width: pill.width,
            height: pill.height,
            show: label.enabled,
            pixelOffset: new C.Cartesian2(label.offsetX, label.offsetY),
            horizontalOrigin: C.HorizontalOrigin.CENTER,
            verticalOrigin: C.VerticalOrigin.CENTER,
            heightReference: clamp ? C.HeightReference.CLAMP_TO_GROUND : C.HeightReference.NONE,
            distanceDisplayCondition: new C.DistanceDisplayCondition(label.nearDistance, label.farDistance),
            disableDepthTestDistance: clamp || !label.depthTest ? Number.POSITIVE_INFINITY : 0,
            scaleByDistance: label.scaleByDistance ? new C.NearFarScalar(500, 1, 300000, 0.5) : undefined,
        },
    };
}
