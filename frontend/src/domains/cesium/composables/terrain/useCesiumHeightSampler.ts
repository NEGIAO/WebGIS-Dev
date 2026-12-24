/**
 * useCesiumHeightSampler.ts
 *
 * Cesium 高度采样增强器 —— 参考 tellux 项目 HeightSampler + CartographicPicker
 *
 * 核心功能：
 *  1. 地形高度查询（单点同步采样）
 *  2. 批量异步"最详细"高度采样（sampleHeightMostDetailed）
 *  3. 屏幕坐标 → 地理坐标转换（CartographicPicker）
 *  4. 带重试和 tile 细化等待的采样逻辑
 *  5. 结果缓存与过期策略
 *  6. 高度采样进度回调
 *
 * 设计模式参考 tellux：
 *  - HeightSampler：核心采样引擎，区分同步/异步两种模式
 *  - CartographicPicker：屏幕坐标 → 地理坐标（raycast）
 *  - 重试机制：等待 3D Tiles 加载后再采样
 *
 * @module useCesiumHeightSampler
 */

import { ref } from 'vue'
import { sampleTerrainBatch } from './terrainSampling'

// ======================== 辅助工具 ========================

/**
 * Cartographic 坐标标准化
 * 将 Cesium.Cartographic 对象转为纯数据对象
 *
 * @param {Object} Cesium
 * @param {Object} carto - Cesium.Cartographic
 * @returns {{ longitude: number, latitude: number, height: number }}
 *           经纬度为度，高度为米
 */
function cartoToPlain(Cesium: any, carto: any): PlainCartographic {
    return {
        longitude: Cesium.Math.toDegrees(carto.longitude),
        latitude: Cesium.Math.toDegrees(carto.latitude),
        height: carto.height,
    }
}

/**
 * 将各种坐标格式统一为 Cesium.Cartographic（弧度）
 *
 * 支持格式：
 *  - [lng, lat, height?] — 数组
 *  - { longitude, latitude, height } — 度制对象
 *  - { lng, lat, height } — 简写
 *  - Cesium.Cartographic — 直接返回
 *
 * @param {Object} Cesium
 * @param {*} input
 * @returns {Object|null} Cesium.Cartographic 或 null
 */
function toCartographic(Cesium: any, input: any) {
    if (!input) return null

    // 已经是 Cartographic
    if (input instanceof Cesium.Cartographic) return input

    // 数组格式 [lng, lat, height?]
    if (Array.isArray(input)) {
        const [lng, lat, height = 0] = input
        return Cesium.Cartographic.fromDegrees(lng, lat, height)
    }

    // 对象格式
    const lng = input.longitude ?? input.lng
    const lat = input.latitude ?? input.lat
    if (typeof lng === 'number' && typeof lat === 'number') {
        return Cesium.Cartographic.fromDegrees(lng, lat, input.height ?? 0)
    }

    return null
}

/**
 * 纯数据地理坐标（经纬度为度，高度为米）
 */
interface PlainCartographic {
    longitude: number
    latitude: number
    height: number
}

/**
 * pickCartographicWithRetry 选项
 */
interface PickRetryOptions {
    /** 最大重试次数 */
    maxRetries?: number
    /** 重试间隔（毫秒） */
    retryDelay?: number
}

/**
 * sampleHeight 选项
 */
interface SampleHeightOptions {
    /** 地形细节级别（0=默认, 17=最详细） */
    terrainDetailLevel?: number
    /** 是否使用缓存 */
    useCache?: boolean
}

/**
 * sampleHeightMostDetailed 选项
 */
interface SampleMostDetailedOptions {
    /** 是否使用缓存 */
    useCache?: boolean
    /** 跳过已缓存的点（仅采样新点） */
    skipCached?: boolean
    /** 进度回调 (completed, total) */
    onProgress?: (completed: number, total: number) => void
}

/**
 * queryHeightRange 选项
 */
interface HeightRangeOptions {
    /** 采样点数量（取平方根作为每边点数） */
    sampleCount?: number
}

/**
 * 缓存条目
 */
class CacheEntry {


    /** 采样结果 { longitude, latitude, height } */
    data: PlainCartographic

    /** 创建时间戳 */
    timestamp: number

    /**
     * @param data - 采样结果 { longitude, latitude, height }
     * @param timestamp - 创建时间戳
     */
    constructor(data: PlainCartographic, timestamp: number) {
        this.data = data
        this.timestamp = timestamp
    }

    /**
     * 条目是否过期
     * @param {number} ttl - 过期时间（毫秒）
     * @returns {boolean}
     */
    isExpired(ttl: any) {
        return Date.now() - this.timestamp > ttl
    }
}

// ======================== 主 Composable ========================

/**
 * Cesium 高度采样增强器
 *
 * @param {Object} deps
 * @param {Function} deps.getViewer - 返回 Cesium.Viewer 实例的闭包
 * @param {Function} deps.getCesium - 返回 Cesium 全局对象的闭包
 * @returns {Object} 高度采样 API
 */
export function useCesiumHeightSampler({ getViewer, getCesium }: { getViewer: () => any; getCesium: () => any }) {
    // ---- 缓存 ----
    /** @type {Map<string, CacheEntry>} 经纬度 → 缓存条目 */
    const _cache = new Map()
    const CACHE_TTL = 5 * 60 * 1000 // 5 分钟过期
    const CACHE_KEY_PRECISION = 5 // 经纬度小数位
    const CACHE_MAX_SIZE = 500
    let _lastTerrainProvider: any = null

    function ensureCacheMatchesProvider(viewer: any) {
        const provider = viewer?.terrainProvider ?? null
        if (provider !== _lastTerrainProvider) {
            _lastTerrainProvider = provider
            _cache.clear()
        }
    }

    // ---- 响应式状态 ----
    /** 是否正在采样 */
    const isSampling = ref(false)
    /** 最后一次采样的进度 [0, 1] */
    const samplingProgress = ref(0)

    // ======================== 缓存工具 ========================

    /**
     * 生成缓存键
     * @param {number} lng - 经度（度）
     * @param {number} lat - 纬度（度）
     * @returns {string}
     */
    function cacheKey(lng: number, lat: number) {
        return `${lng.toFixed(CACHE_KEY_PRECISION)},${lat.toFixed(CACHE_KEY_PRECISION)}`
    }

    /**
     * 从缓存中查询
     * @param {number} lng
     * @param {number} lat
     * @returns {Object|null} 采样结果或 null
     */
    function getFromCache(lng: number, lat: number): PlainCartographic | null {
        const key = cacheKey(lng, lat)
        const entry = _cache.get(key)
        if (entry && !entry.isExpired(CACHE_TTL)) {
            return { ...entry.data }
        }
        if (entry) _cache.delete(key)
        return null
    }

    /**
     * 写入缓存
     * @param {Object} data
     */
    function setCache(data: PlainCartographic) {
        const key = cacheKey(data.longitude, data.latitude)
        if (_cache.has(key)) _cache.delete(key)
        else if (_cache.size >= CACHE_MAX_SIZE) {
            const oldestKey = _cache.keys().next().value
            if (oldestKey !== undefined) _cache.delete(oldestKey)
        }
        _cache.set(key, new CacheEntry({ ...data }, Date.now()))
    }

    /**
     * 清空缓存
     */
    function clearCache() {
        _cache.clear()
    }

    // ======================== 屏幕坐标拾取 ========================

    /**
     * 屏幕坐标 → 地理坐标
     * 参考 tellux CartographicPicker，通过 raycast 将屏幕点转换为地表坐标。
     *
     * @param {Object} screenPosition - { x: number, y: number } 屏幕像素坐标
     * @returns {{ longitude: number, latitude: number, height: number }|null}
     */
    function pickCartographic(screenPosition: any) {
        const viewer = getViewer?.()
        const Cesium = getCesium?.()
        if (!viewer || !Cesium || !screenPosition) return null

        const { x, y } = screenPosition
        const ray = viewer.camera.getPickRay(new Cesium.Cartesian2(x, y))
        if (!ray) return null

        // 优先尝试拾取地形/3DTiles 上的精确位置
        const cartesian = viewer.scene.pickPositionSupported
            ? viewer.scene.pickPosition(new Cesium.Cartesian2(x, y))
            : viewer.scene.globe.pick(ray, viewer.scene)

        if (!cartesian) {
            // 降级：射线与椭球体相交
            const ellipsoid = viewer.scene.globe.ellipsoid
            const ellipsoidCartesian = viewer.scene.camera.pickEllipsoid(
                new Cesium.Cartesian2(x, y),
                ellipsoid
            )
            if (!ellipsoidCartesian) return null
            const carto = Cesium.Cartographic.fromCartesian(ellipsoidCartesian)
            return carto ? cartoToPlain(Cesium, carto) : null
        }

        const carto = Cesium.Cartographic.fromCartesian(cartesian)
        return carto ? cartoToPlain(Cesium, carto) : null
    }

    /**
     * 多次尝试拾取（增加精度，适用于地形瓦片未完全加载时）
     *
     * @param {Object} screenPosition - { x, y }
     * @param {Object} [options={}]
     * @param {number} [options.maxRetries=3]    - 最大重试次数
     * @param {number} [options.retryDelay=200]  - 重试间隔（毫秒）
     * @returns {Promise<Object|null>} { longitude, latitude, height }
     */
    async function pickCartographicWithRetry(screenPosition: any, options: PickRetryOptions = {}) {
        const { maxRetries = 3, retryDelay = 200 } = options

        for (let i = 0; i < maxRetries; i++) {
            const result = pickCartographic(screenPosition)
            if (result) return result

            if (i < maxRetries - 1) {
                await new Promise(r => setTimeout(r, retryDelay))
            }
        }
        return null
    }

    // ======================== 单点高度采样 ========================

    /**
     * 同步采样单点地形高度
     * 参考 tellux HeightSampler.sampleHeight（同步模式）。
     *
     * 使用 Cesium.sampleTerrain 进行采样，结果精度取决于当前加载的地形 LOD。
     *
     * @param {*} position - 位置（数组 / 对象 / Cartographic）
     * @param {Object} [options={}]
     * @param {number} [options.terrainDetailLevel=0] - 地形细节级别（0=默认, 17=最详细）
     * @param {boolean} [options.useCache=true] - 是否使用缓存
     * @returns {{ longitude: number, latitude: number, height: number }|null}
     */
    function sampleHeight(position: any, options: SampleHeightOptions = {}) {
        const viewer = getViewer?.()
        const Cesium = getCesium?.()
        if (!viewer || viewer.isDestroyed?.() || !Cesium) return null
        ensureCacheMatchesProvider(viewer)

        const carto = toCartographic(Cesium, position)
        if (!carto) return null

        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)

        // 缓存查询
        if (options.useCache !== false) {
            const cached = getFromCache(lng, lat)
            if (cached) return cached
        }

        try {
            const sampledHeight = viewer.scene?.globe?.getHeight?.(carto)
            if (Number.isFinite(sampledHeight)) {
                const result = {
                    longitude: lng,
                    latitude: lat,
                    height: sampledHeight as number,
                }
                setCache(result)
                return result
            }
        } catch (e) {
            console.warn('[HeightSampler] 采样失败:', e)
        }
        return null
    }

    // ======================== 批量异步采样 ========================

    /**
     * 批量异步"最详细"高度采样
     * 参考 tellux HeightSampler.sampleHeightMostDetailed。
     *
     * 核心逻辑：
     *  1. 将输入位置列表转换为 Cartographic 数组
     *  2. 调用 Cesium.sampleTerrainMostDetailed（触发 tile 请求）
     *  3. 返回带高度的结果列表
     *
     * @param {Array<*>} positions - 位置列表（每个元素支持 sampleHeight 的格式）
     * @param {Object} [options={}]
     * @param {boolean} [options.useCache=true]    - 是否使用缓存
     * @param {boolean} [options.skipCached=false]  - 跳过已缓存的点（仅采样新点）
     * @param {Function} [options.onProgress]       - 进度回调 (completed, total)
     * @returns {Promise<Array<{ longitude: number, latitude: number, height: number }>>}
     */
    async function sampleHeightMostDetailed(positions: any, options: SampleMostDetailedOptions = {}) {
        const viewer = getViewer?.()
        const Cesium = getCesium?.()
        if (!viewer || !Cesium || !positions?.length) return []

        isSampling.value = true
        samplingProgress.value = 0

        try {
            const results = []
            const toSample = []
            const toSampleIndices = []

            // 分离已缓存和待采样的点
            for (let i = 0; i < positions.length; i++) {
                const carto = toCartographic(Cesium, positions[i])
                if (!carto) {
                    results.push(null)
                    continue
                }

                const lng = Cesium.Math.toDegrees(carto.longitude)
                const lat = Cesium.Math.toDegrees(carto.latitude)

                if (options.useCache !== false && !options.skipCached) {
                    const cached = getFromCache(lng, lat)
                    if (cached) {
                        results.push(cached)
                        continue
                    }
                }

                results.push(null)
                toSample.push(carto)
                toSampleIndices.push(i)
            }

            // 无待采样点
            if (toSample.length === 0) {
                samplingProgress.value = 1
                return results
            }

            // 执行批量采样（统一走 terrainSampling 采样网关：
            // mostDetailed 优先 + 层级阶梯防御性降级，不再依赖 provider 私有字段；
            // 网关内部已容错，全失败返回 null）
            const resolved = await sampleTerrainBatch(viewer, Cesium, toSample)

            if (resolved) {
                for (let j = 0; j < resolved.length; j++) {
                    // 无效高程点保持 null 结果，但进度照常推进
                    if (Number.isFinite(Number(resolved[j]?.height))) {
                        const result = cartoToPlain(Cesium, resolved[j])
                        results[toSampleIndices[j]] = result
                        setCache(result)
                    }

                    // 进度回调
                    if (options.onProgress) {
                        options.onProgress(j + 1, toSample.length)
                    }
                    samplingProgress.value = (j + 1) / toSample.length
                }
            } else {
                console.warn('[HeightSampler] 批量地形采样全部失败')
                options.onProgress?.(toSample.length, toSample.length)
                samplingProgress.value = 1
            }

            return results
        } finally {
            isSampling.value = false
        }
    }

    // ======================== 区域高度查询 ========================

    /**
     * 查询指定矩形区域内的地形高度范围
     * 通过在区域内均匀采样点来估算最小/最大高度。
     *
     * @param {Object} rectangle - { west, south, east, north }（度）
     * @param {Object} [options={}]
     * @param {number} [options.sampleCount=9] - 采样点数量（取平方根作为每边点数）
     * @returns {Promise<{ min: number, max: number, avg: number }|null>}
     *           高度值（米）
     */
    async function queryHeightRange(rectangle: any, options: HeightRangeOptions = {}) {
        const Cesium = getCesium?.()
        if (!Cesium) return null

        const { west, south, east, north } = rectangle
        const gridSide = Math.max(2, Math.ceil(Math.sqrt(options.sampleCount ?? 9)))
        const positions = []

        // 生成网格采样点
        for (let yi = 0; yi < gridSide; yi++) {
            for (let xi = 0; xi < gridSide; xi++) {
                const lng = west + (east - west) * (xi / (gridSide - 1))
                const lat = south + (north - south) * (yi / (gridSide - 1))
                positions.push([lng, lat])
            }
        }

        const results = await sampleHeightMostDetailed(positions, { useCache: true })
        const validHeights = results
            .filter(r => r !== null)
            .map(r => r.height)

        if (validHeights.length === 0) return null

        const min = Math.min(...validHeights)
        const max = Math.max(...validHeights)
        const avg = validHeights.reduce((s, h) => s + h, 0) / validHeights.length

        return { min, max, avg }
    }

    // ======================== 清理 ========================

    /** 清理缓存和状态 */
    function cleanup() {
        clearCache()
        isSampling.value = false
        samplingProgress.value = 0
    }

    // ======================== 返回 ========================
    return {
        // 状态
        isSampling,
        samplingProgress,

        // 屏幕坐标拾取
        pickCartographic,
        pickCartographicWithRetry,

        // 单点采样
        sampleHeight,

        // 批量采样
        sampleHeightMostDetailed,

        // 区域查询
        queryHeightRange,

        // 缓存管理
        clearCache,
        cleanup,
    }
}