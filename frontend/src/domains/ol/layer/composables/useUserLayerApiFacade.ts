/**
 * useUserLayerApiFacade.js
 *
 * [作用] 提取所有用户图层 API 委托函数，统一管理动态导入和 API 调用
 * [特点] 提供一致的异步 API 接口，隐藏动态导入细节，支持 API 缓存和延迟加载
 * [模式] Factory 函数，依赖注入 ensureXxxApi 确保函数
 *
 * 中文注释遵循原有约定，保持代码可读性。
 */

export interface UserLayerApiFacadeDeps {
    ensureLayerDataImportApi: () => Promise<any>;
    ensureUserLayerActionsApi: () => Promise<any>;
}

/**
 * 创建用户图层 API 门面工厂函数
 *
 * @param {UserLayerApiFacadeDeps} options - 工厂选项
 *
 * @returns {Object} 返回所有 API 委托函数
 */
export function createUserLayerApiFacadeFeature({
    ensureLayerDataImportApi,
    ensureUserLayerActionsApi,
}: UserLayerApiFacadeDeps) {
    /**
     * 添加用户数据图层
     */
    async function addUserDataLayer(payload: any, context?: import('@common/data-import/pipeline').ImportContext) {
        const api = await ensureLayerDataImportApi();
        return api.addUserDataLayer(payload, context);
    }

    /**
     * 只读解析图层范围（4326），供「把边框作为面数据加入图层树」使用
     */
    async function resolveUserLayerExtent4326(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.resolveUserLayerExtent4326(...args);
    }

    /**
     * 列出可作范围来源的图层（权威口径，供选择器实时读取）
     */
    async function listExtentSources(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.listExtentSources(...args);
    }

    /**
     * 查询栅格值在指定坐标处的值
     */
    async function queryRasterValueAtCoordinate(coordinate: any) {
        const api = await ensureLayerDataImportApi();
        return api.queryRasterValueAtCoordinate(coordinate);
    }

    /**
     * 设置用户图层可见性
     */
    async function setUserLayerVisibility(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.setUserLayerVisibility(...args);
    }

    /**
     * 设置用户图层不透明度
     */
    async function setUserLayerOpacity(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.setUserLayerOpacity(...args);
    }

    /**
     * 设置栅格图层 NoData（背景透明）
     */
    async function setUserLayerNodata(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.setUserLayerNodata(...args);
    }

    /**
     * 计算并切换显示影像/瓦片图层边框
     */
    async function toggleUserLayerExtent(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.toggleUserLayerExtent(...args);
    }

    /**
     * 移除用户图层
     */
    async function removeUserLayer(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.removeUserLayer(...args);
    }

    /**
     * 重新排序用户图层
     */
    async function reorderUserLayers(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.reorderUserLayers(...args);
    }

    /**
     * 设置图层为单一显示（隐藏其他图层）
     */
    async function soloUserLayer(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.soloUserLayer(...args);
    }

    /**
     * 设置用户图层样式
     */
    async function setUserLayerStyle(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.setUserLayerStyle(...args);
    }

    /**
     * 设置用户图层标签可见性
     */
    async function setUserLayerLabelVisibility(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.setUserLayerLabelVisibility(...args);
    }

    /**
     * 计算图层几何属性（面算面积、线算长度）
     */
    async function calcLayerGeometry(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.calcLayerGeometry(...args);
    }

    /**
     * 应用样式模板
     */
    async function applyStyleTemplate(...args: any[]) {
        const api = await ensureUserLayerActionsApi();
        return api.applyStyleTemplate(...args);
    }

    return {
        addUserDataLayer,
        queryRasterValueAtCoordinate,
        setUserLayerVisibility,
        setUserLayerOpacity,
        setUserLayerNodata,
        toggleUserLayerExtent,
        resolveUserLayerExtent4326,
        listExtentSources,
        removeUserLayer,
        reorderUserLayers,
        soloUserLayer,
        setUserLayerStyle,
        setUserLayerLabelVisibility,
        calcLayerGeometry,
        applyStyleTemplate,
    };
}
