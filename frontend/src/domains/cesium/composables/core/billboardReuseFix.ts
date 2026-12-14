import type * as Cesium from 'cesium';

/** EntityCluster 的图元分配入口在 SDK 中存在，但未包含在公开类型声明里。 */
interface BillboardAllocator {
    getBillboard(entity: Cesium.Entity): Cesium.Billboard;
}

const patchedPrototypes = new WeakSet<object>();

/**
 * 修复贴地点复用标签 Billboard 后被拉伸、偏移的问题。
 *
 * Cesium 的 EntityCluster 回收 Billboard 时只清理 show/id/image；PointVisualizer
 * 把贴地点画成 Billboard，却不覆写标签遗留的宽高、偏移等属性。因此相同 pixelSize
 * 的顶点可能变成胶囊标签大小的椭圆。只在分配给新实体时恢复这些属性的原生默认值，
 * 点的颜色/尺寸/贴地仍由原生 Visualizer 处理，标签也可正常重新设置自己的属性。
 *
 * 保留 position/heightReference：PointVisualizer 会据此判断是否需要重新注册地形回调。
 * 此处集中兼容自托管 SDK，升级 SDK 时须用 billboardReuse 回归测试核对分配行为。
 */
export function installBillboardReuseFix(C: typeof Cesium): void {
    const prototype = C.EntityCluster.prototype as Cesium.EntityCluster & BillboardAllocator;
    if (patchedPrototypes.has(prototype)) return;

    const getBillboard = prototype.getBillboard;
    prototype.getBillboard = function (entity: Cesium.Entity): Cesium.Billboard {
        const billboard = getBillboard.call(this, entity);
        // 已分配的同一实体可能再次取图元；不能清掉正在使用的标签样式。
        if (billboard.id === entity) return billboard;

        billboard.width = undefined;
        billboard.height = undefined;
        billboard.color = C.Color.WHITE;
        billboard.pixelOffset = C.Cartesian2.ZERO;
        billboard.eyeOffset = C.Cartesian3.ZERO;
        billboard.rotation = 0;
        billboard.alignedAxis = C.Cartesian3.ZERO;
        billboard.horizontalOrigin = C.HorizontalOrigin.CENTER;
        billboard.verticalOrigin = C.VerticalOrigin.CENTER;
        billboard.sizeInMeters = false;
        // SDK setter 接受 undefined 来关闭距离偏移缩放，类型声明却未标为可选。
        (billboard as { pixelOffsetScaleByDistance: Cesium.NearFarScalar | undefined })
            .pixelOffsetScaleByDistance = undefined;
        return billboard;
    };
    patchedPrototypes.add(prototype);
}
