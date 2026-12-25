/**
 * 行政区划管理功能
 * 负责行政区边界加载、聚焦、可见性控制
 */

/**
 * 创建行政区划管理功能
 * @param {Object} deps - 依赖注入
 * @param {import('vue').Ref} deps.mapInstance - 地图实例
 * @param {Object} deps.tocStore - TOC Store
 * @param {Array} deps.userDataLayers - 用户图层数据
 * @param {Function} deps.emitUserLayersChange - 发射图层变更事件
 * @param {Function} deps.emitGraphicsOverview - 发射图形概览事件
 * @param {Function} deps.serializeManagedFeatures - 序列化托管要素
 */
export function createDistrictManagerFeature({
    mapInstance,
    tocStore,
    userDataLayers,
    emitUserLayersChange,
    emitGraphicsOverview,
    serializeManagedFeatures,
}: Record<string, any>) {
    let districtManagerRef: any = null;
    let districtManagerPromise: Promise<any> | null = null;
    let disposed = false;

    /**
     * 按需懒加载并确保行政区划管理器已初始化（避免 2D 首屏同步拉入 DistrictManager）。
     */
    async function ensureDistrictManager() {
        if (disposed || !mapInstance.value) return null;
        if (districtManagerRef) return districtManagerRef;
        if (!districtManagerPromise) {
            districtManagerPromise = import('@ol/services/DistrictManager')
                .then(({ DistrictManager }) => {
                    if (disposed || !mapInstance.value) return null;
                    districtManagerRef = new DistrictManager({
                        map: mapInstance.value,
                        tocStore,
                        userDataLayers,
                        emitUserLayersChange,
                        emitGraphicsOverview,
                        serializeManagedFeatures,
                    });
                    return districtManagerRef;
                })
                .catch((error) => {
                    districtManagerPromise = null;
                    throw error;
                });
        }
        return districtManagerPromise;
    }

    /**
     * 根据 adcode 加载行政区边界
     * @param {Object} payload - 参数对象
     * @param {string} payload.adcode - 6 位（省市县）或 12 位（乡镇村）行政区划代码
     * @param {string} payload.name - 行政区名称
     * @param {boolean} payload.fit - 是否自动聚焦
     */
    async function focusDistrictByAdcode(payload: any = {}) {
        const adcode = String(payload?.adcode || payload?.value || '').trim();
        // 五级：前三级 6 位，乡镇 / 村 12 位
        if (!/^\d{6}(\d{6})?$/.test(adcode)) {
            throw new Error('行政区 adcode 必须是 6 位（省市县）或 12 位（乡镇村）数字');
        }

        const manager = await ensureDistrictManager();
        if (!manager) {
            throw new Error('地图尚未初始化');
        }

        return manager.loadBoundary({
            adcode,
            name: String(payload?.name || payload?.label || '').trim(),
            fit: payload?.fit !== false,
        });
    }

    /**
     * 设置行政区图层可见性
     * @param {string} adcode - 行政区划代码
     * @param {boolean} visible - 是否可见
     */
    function setDistrictLayerVisibility(adcode: any, visible: boolean) {
        if (districtManagerRef) {
            districtManagerRef.setDistrictLayerVisibility(adcode, visible);
        }
    }

    /**
     * 设置行政区标注可见性
     * 区划文字烘焙在图层 style 函数内，必须由 DistrictManager 自持状态驱动
     * @param {string} adcode - 行政区划代码
     * @param {boolean} visible - 是否显示标注
     */
    function setDistrictLabelVisibility(adcode: any, visible: boolean) {
        if (districtManagerRef) {
            districtManagerRef.setDistrictLabelVisibility(adcode, visible);
        }
    }

    /**
     * 移除行政区图层
     * @param {string} adcode - 行政区划代码
     */
    function removeDistrictLayer(adcode: any) {
        if (districtManagerRef) {
            districtManagerRef.removeDistrictLayer(adcode);
        }
    }

    /**
     * 销毁行政区划管理器，释放资源
     * 组件卸载时调用，避免内存泄漏
     */
    function disposeDistrictManager() {
        disposed = true;
        districtManagerPromise = null;
        if (districtManagerRef) {
            districtManagerRef.dispose?.();
            districtManagerRef = null;
        }
    }

    return {
        ensureDistrictManager,
        focusDistrictByAdcode,
        setDistrictLayerVisibility,
        setDistrictLabelVisibility,
        removeDistrictLayer,
        disposeDistrictManager,
    };
}
