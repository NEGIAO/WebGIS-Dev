/**
 * 地图交互选点功能
 * 包括公交选点、逆地理编码选点、天气取点
 */

import { ref } from 'vue';

/**
 * 创建地图交互选点功能
 * @param {Object} deps - 依赖注入
 * @param {import('vue').Ref} deps.mapInstance - 地图实例
 */
export function createMapInteractionPickers({ mapInstance }: { mapInstance: any }) {
    // ========== 公交/逆地理编码/天气取点 ==========
    const pendingBusPickRef = ref<any>(null);
    const pendingReverseGeocodePickRef = ref<any>(null);
    const pendingWeatherPickRef = ref<any>(null);

    // ==================== 公交选点 ====================

    /**
     * 启动公交站点选点
     * 会自动取消进行中的逆地理编码选点
     * @param {string} type - 选点类型 ('start' | 'end')
     * @returns {Promise} 选点结果
     */
    function startBusPointPick(type: any) {
        if (!mapInstance.value) {
            return Promise.reject(new Error('地图尚未初始化'));
        }

        if (pendingReverseGeocodePickRef.value?.reject) {
            pendingReverseGeocodePickRef.value.reject(new Error('逆地理编码选点已取消'));
            pendingReverseGeocodePickRef.value = null;
        }

        // 起终点保持 'start'/'end'；途经点/避让区域等传入其它标识（如 'waypoint'、'avoid-area'）时原样保留，
        // 使地图上的临时选点标记按 busPickType 分组隔离，不覆盖起点标记（'start'）。
        const pickType =
            type === 'end' ? 'end' : type === 'start' || !type ? 'start' : String(type);

        if (pendingBusPickRef.value?.reject) {
            pendingBusPickRef.value.reject(new Error('上一次选点已取消'));
            pendingBusPickRef.value = null;
        }
        if (pendingWeatherPickRef.value?.reject) {
            pendingWeatherPickRef.value.reject(new Error('公交选点已启动，天气取点已取消'));
            pendingWeatherPickRef.value = null;
        }

        return new Promise((resolve, reject) => {
            pendingBusPickRef.value = { type: pickType, resolve, reject };
        });
    }

    // ==================== 逆地理编码选点 ====================

    /**
     * 启动逆地理编码选点
     * 会自动取消进行中的公交选点与天气取点（三通道互斥，避免 singleclick 被先行通道抢占消费）
     * @returns {Promise} 选点结果 { lng, lat }
     */
    function startReverseGeocodePick() {
        if (!mapInstance.value) {
            return Promise.reject(new Error('地图尚未初始化'));
        }

        if (pendingBusPickRef.value?.reject) {
            pendingBusPickRef.value.reject(new Error('逆地理编码选点已启动，公交选点已取消'));
            pendingBusPickRef.value = null;
        }
        if (pendingReverseGeocodePickRef.value?.reject) {
            pendingReverseGeocodePickRef.value.reject(new Error('上一次逆地理编码选点已取消'));
            pendingReverseGeocodePickRef.value = null;
        }
        if (pendingWeatherPickRef.value?.reject) {
            pendingWeatherPickRef.value.reject(new Error('逆地理编码选点已启动，天气取点已取消'));
            pendingWeatherPickRef.value = null;
        }

        return new Promise((resolve, reject) => {
            pendingReverseGeocodePickRef.value = { resolve, reject };
        });
    }

    // ==================== 天气取点 ====================

    /**
     * 启动天气取点（V3.7.26）
     * 与公交/逆地理编码选点同构：进入取点态后，下一次 singleclick 被本通道优先消费，
     * 不会触发要素属性查询 / 栅格点查；取点完成后自动退出取点态。
     * @returns {Promise<{lng:number,lat:number}>} 选点结果（WGS-84 经纬度）
     */
    function startWeatherPointPick() {
        if (!mapInstance.value) {
            return Promise.reject(new Error('地图尚未初始化'));
        }

        // 与其他选点通道互斥：同一时刻只允许一种选点态，避免一次点击被多方消费
        if (pendingBusPickRef.value?.reject) {
            pendingBusPickRef.value.reject(new Error('天气取点已启动，公交选点已取消'));
            pendingBusPickRef.value = null;
        }
        if (pendingReverseGeocodePickRef.value?.reject) {
            pendingReverseGeocodePickRef.value.reject(
                new Error('天气取点已启动，逆地理编码选点已取消'),
            );
            pendingReverseGeocodePickRef.value = null;
        }
        if (pendingWeatherPickRef.value?.reject) {
            pendingWeatherPickRef.value.reject(new Error('上一次天气取点已取消'));
            pendingWeatherPickRef.value = null;
        }

        return new Promise<{ lng: number; lat: number }>((resolve, reject) => {
            pendingWeatherPickRef.value = { resolve, reject };
        });
    }

    /**
     * 取消进行中的天气取点（面板关闭 / 用户主动取消时调用）
     * @returns {boolean} 是否确实取消了一次进行中的取点
     */
    function cancelWeatherPointPick(): boolean {
        const pending = pendingWeatherPickRef.value;
        if (!pending?.reject) return false;
        pendingWeatherPickRef.value = null;
        pending.reject(new Error('天气取点已取消'));
        return true;
    }

    // ==================== 销毁 ====================

    /**
     * 销毁所有交互选点状态
     * 组件卸载时调用，清理未完成的 Promise
     */
    function disposeAll() {
        // 清理公交选点
        if (pendingBusPickRef.value?.reject) {
            pendingBusPickRef.value.reject(new Error('地图已卸载'));
            pendingBusPickRef.value = null;
        }
        // 清理逆地理编码选点
        if (pendingReverseGeocodePickRef.value?.reject) {
            pendingReverseGeocodePickRef.value.reject(new Error('地图已卸载'));
            pendingReverseGeocodePickRef.value = null;
        }
        // 清理天气取点
        if (pendingWeatherPickRef.value?.reject) {
            pendingWeatherPickRef.value.reject(new Error('地图已卸载'));
            pendingWeatherPickRef.value = null;
        }
    }

    return {
        // 公交/逆地理编码
        pendingBusPickRef,
        pendingReverseGeocodePickRef,
        startBusPointPick,
        startReverseGeocodePick,
        // 天气取点
        pendingWeatherPickRef,
        startWeatherPointPick,
        cancelWeatherPointPick,
        // 生命周期
        disposeAll,
    };
}
