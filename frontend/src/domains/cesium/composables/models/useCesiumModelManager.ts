/**
 * useCesiumModelManager.ts
 *
 * Cesium 3D 模型管理器 —— 参考 tellux 项目 ModelManager + GltfModelLayer 架构
 *
 * 核心功能：
 *  1. glTF/GLB 模型的加载、定位、缩放
 *  2. 基于地理坐标的模型放置（经纬度 + heading/pitch/roll）
 *  3. 模型动画的播放与控制
 *  4. 模型生命周期管理（加载 → 就绪 → 错误 → 移除）
 *  5. 响应式模型列表，便于 Vue UI 绑定
 *  6. Object URL 管理，支持用户上传文件
 *
 * 设计模式参考 tellux：
 *  - Manager 持有 Map<string, LayerInstance> 统一管理生命周期
 *  - LayerInstance 封装原始 Cesium 对象 + 元数据
 *  - 分离响应式元数据与底层 Cesium 对象引用
 *
 * @module useCesiumModelManager
 */

import { ref, computed } from 'vue'

// ======================== 常量与枚举 ========================

/** 模型加载状态枚举 */
export const ModelState = Object.freeze({
    LOADING: 'loading',
    READY: 'ready',
    ERROR: 'error',
})

// ======================== 辅助函数 ========================

/**
 * 解析坐标输入为标准格式 { lng, lat, height }
 * 支持两种格式：[lng, lat, height?] 和 { longitude, latitude, height }
 *
 * @param {Array|Object} coordinates - 坐标输入
 * @returns {{ lng: number, lat: number, height: number }|null}
 */
function parseCoordinates(coordinates: any) {
    if (!coordinates) return null
    if (Array.isArray(coordinates)) {
        const [lng, lat, height = 0] = coordinates
        if (typeof lng !== 'number' || typeof lat !== 'number') return null
        return { lng, lat, height }
    }
    const lng = coordinates.longitude ?? coordinates.lng
    const lat = coordinates.latitude ?? coordinates.lat
    if (typeof lng !== 'number' || typeof lat !== 'number') return null
    return { lng, lat, height: coordinates.height ?? 0 }
}

/**
 * 归一化缩放入参：Entity ModelGraphics.scale 仅接受 number（等比缩放）。
 * 旧 primitive 方案支持 {x,y,z} 非均匀缩放（矩阵叠加），Entity 化后不再可用——
 * 传入对象时取 x 分量退化并告警，避免非法值透传导致渲染异常。
 * @param {number|{x?:number,y?:number,z?:number}|undefined} scale
 * @returns {number}
 */
function normalizeScale(scale: any) {
    if (scale !== undefined && scale !== null && typeof scale === 'object') {
        console.warn('[ModelManager] Entity 模型不支持非均匀缩放 {x,y,z}，已退化为等比缩放')
        const s = scale.x ?? scale.y ?? scale.z ?? 1
        return typeof s === 'number' && Number.isFinite(s) ? s : 1
    }
    return typeof scale === 'number' && Number.isFinite(scale) ? scale : 1
}

// ======================== 主 Composable ========================

/**
 * Cesium 模型管理器 Composable
 *
 * 使用方式（与 tellux Viewer.addModel 对齐）：
 * ```js
 * const modelManager = useCesiumModelManager({ getViewer, getCesium, message })
 * await modelManager.addModel({
 *   url: '/models/building.glb',
 *   coordinates: [116.39, 39.9, 50],
 *   heading: 45, scale: 1.5,
 * })
 * ```
 *
 * @param {Object} deps
 * @param {Function} deps.getViewer  - 返回 Cesium.Viewer 实例的闭包
 * @param {Function} deps.getCesium  - 返回 Cesium 全局对象的闭包
 * @param {Object}   [deps.message]  - useMessage 实例（可选）
 * @returns {Object} 模型管理器 API
 */
export function useCesiumModelManager({
    getViewer,
    getCesium,
    message,
}: {
    getViewer: () => any;
    getCesium: () => any;
    message?: any;
}) {
    // ---- 内部存储 ----
    /** @type {Map<string, { entity: Object|null, objectUrl: string|null, entry: Object }>} */
    const modelStore = new Map()
    let nextId = 0

    // ---- 响应式状态 ----
    /** 模型元数据列表（浅拷贝，不含 Cesium 原始对象） */
    const models = ref<any[]>([])
    /** 正在加载的模型数量 */
    const loadingCount = computed(() => models.value.filter(m => m.state === ModelState.LOADING).length)
    /** 已就绪的模型数量 */
    const readyCount = computed(() => models.value.filter(m => m.state === ModelState.READY).length)
    /** 模型总数 */
    const modelCount = computed(() => models.value.length)

    // ---- 内部工具 ----

    /** 将 modelStore 的元数据同步到响应式 models 列表 */
    function syncModels() {
        models.value = Array.from(modelStore.values()).map(s => ({ ...s.entry }))
    }

    /** 生成不重复的自增 ID */
    function createId() {
        do { nextId++ } while (modelStore.has(`model-${nextId}`))
        return `model-${nextId}`
    }

    // ======================== 核心 API ========================

    /**
     * 加载并添加 3D 模型到场景
     *
     * @param {Object} options
     * @param {string}  [options.id]                  - 唯一标识（默认自动生成 model-N）
     * @param {string}  [options.name]                - 显示名称
     * @param {string}   options.url                  - glTF / GLB 文件 URL
     * @param {Array|Object} options.coordinates      - [lng, lat, height?] 或 {longitude, latitude, height}
     * @param {number}  [options.heading=0]           - 航向角（度）
     * @param {number}  [options.pitch=0]             - 俯仰角（度）
     * @param {number}  [options.roll=0]              - 横滚角（度）
     * @param {number|Object} [options.scale=1]       - 缩放比例（标量；{x,y,z} 非均匀缩放已废弃，退化为等比）
     * @param {number}  [options.minimumPixelSize=0]  - 最小像素尺寸（LOD 控制；默认 0 =
     *                                        地理保真，不虚放。标记类恒显模型再显式传入）
     * @param {boolean} [options.autoPlayAnimation=true] - 加载完成后自动播放动画
     * @param {Object}  [options.metadata]            - 自定义元数据（可存储任意业务数据）
     * @returns {Promise<Object|null>} 模型元数据条目，失败返回 null
     */
    async function addModel(options: any) {
        const viewer = getViewer?.()
        const Cesium = getCesium?.()
        if (!viewer || !Cesium) {
            message?.error?.('Cesium 尚未初始化，无法加载模型')
            return null
        }

        const id = options.id ?? createId()
        if (modelStore.has(id)) {
            message?.error?.(`模型 "${id}" 已存在，请使用其他 ID`)
            return null
        }

        // 构建元数据条目
        const coord = parseCoordinates(options.coordinates)
        const entry: any = {
            id,
            name: options.name ?? id,
            url: options.url,
            coordinates: coord,
            heading: options.heading ?? 0,
            pitch: options.pitch ?? 0,
            roll: options.roll ?? 0,
            scale: normalizeScale(options.scale),
            state: ModelState.LOADING,
            metadata: options.metadata ?? {},
            addedAt: Date.now(),
            errorMessage: null,
        }

        // 占位（先写入 store 再异步加载）
        modelStore.set(id, { entity: null, objectUrl: null, entry })
        syncModels()

        try {
            if (!coord) throw new Error('坐标无效')

            // 1. Entity 模型（ModelGraphics）：贴地走官方 heightReference=CLAMP_TO_GROUND，
            //    Cesium 内部采样地表并随地形切换自动跟随；姿态用 headingPitchRoll 四元数。
            //    ⚠️ HeadingPitchRoll 期望弧度：对外契约是度（见 JSDoc），此处必须显式转换
            //    （对齐 cesium-skills demo 2.4.1 的 Cesium.Math.toRadians 惯例）
            const position = Cesium.Cartesian3.fromDegrees(coord.lng, coord.lat, coord.height ?? 0)
            const hpr = new Cesium.HeadingPitchRoll(
                Cesium.Math.toRadians(entry.heading),
                Cesium.Math.toRadians(entry.pitch),
                Cesium.Math.toRadians(entry.roll),
            )
            const orientation = Cesium.Transforms.headingPitchRollQuaternion(position, hpr)

            const entity = viewer.entities.add({
                id,
                name: entry.name,
                position,
                orientation,
                model: {
                    uri: options.url,
                    scale: entry.scale,
                    // 地理保真优先：默认不做"最小像素"虚放（见 gltfLoader 同名注释），
                    // 小模型远看不可见、放大后按真实投影尺寸显现才是正确 LOD；
                    // 标记类屏幕恒显模型由调用方显式传 minimumPixelSize 开启
                    ...(options.minimumPixelSize > 0
                        ? { minimumPixelSize: options.minimumPixelSize }
                        : {}),
                    maximumScale: 20000,
                    show: true,
                    runAnimations: options.autoPlayAnimation !== false,
                    heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                },
            })

            // 2. 挂载到 store
            const store = modelStore.get(id)
            store.entity = entity
            // 已知取舍：ModelGraphics 无 errorEvent/readyEvent，glTF 资源异步加载失败
            // 不会回调到本层（仅控制台报错），此处乐观置 READY；如需精确状态需回退 primitive 方案
            entry.state = ModelState.READY

            syncModels()
            return { ...entry }
        } catch (error: any) {
            // 失败清理
            const store = modelStore.get(id)
            if (store?.objectUrl) URL.revokeObjectURL(store.objectUrl)
            modelStore.delete(id)
            syncModels()

            message?.error?.(`模型加载失败: ${error?.message || error}`)
            // console.error('[ModelManager] addModel error:', error)
            return null
        }
    }

    /**
     * 从本地 File 对象加载模型（适用于拖拽上传 / 文件选择场景）
     *
     * @param {File} file - glTF / GLB 文件
     * @param {Object} [options={}] - 模型配置（同 addModel，不需要 url）
     * @returns {Promise<Object|null>}
     */
    async function addModelFromFile(file: any, options: any = {}) {
        const objectUrl = URL.createObjectURL(file)
        const result = await addModel({
            ...options,
            url: objectUrl,
            name: options.name ?? file.name.replace(/\.(glb|gltf)$/i, ''),
        })

        if (result) {
            const store = modelStore.get(result.id)
            if (store) store.objectUrl = objectUrl
        } else {
            URL.revokeObjectURL(objectUrl)
        }
        return result
    }

    /**
     * 移除模型并释放所有关联资源
     * @param {string} id - 模型 ID
     */
    function removeModel(id: any) {
        const viewer = getViewer?.()
        const store = modelStore.get(id)
        if (!store) return

        // 清理事件监听器（避免内存泄漏与僵尸回调）
        if (store.readyDisposer) {
            try { store.readyDisposer() } catch { /* 忽略 */ }
        }
        if (store.errorDisposer) {
            try { store.errorDisposer() } catch { /* 忽略 */ }
        }

        // 从场景移除
        if (store.entity && viewer) {
            try { viewer.entities.remove(store.entity) } catch (e) {
                console.warn(`[ModelManager] 移除 "${id}" 时场景报错:`, e)
            }
        }

        // 释放 Object URL
        if (store.objectUrl) URL.revokeObjectURL(store.objectUrl)

        modelStore.delete(id)
        syncModels()
    }

    /**
     * 更新模型属性（位置 / 姿态 / 缩放 / 名称 / 元数据）
     * 仅传入的字段会被更新，未传入的保持原值。
     *
     * @param {string} id - 模型 ID
     * @param {Object} updates - 待更新字段
     * @returns {boolean} 是否成功
     */
    function updateModel(id: any, updates: any = {}) {
        const Cesium = getCesium?.()
        const store = modelStore.get(id)
        if (!store || !Cesium) return false

        const entry: any = store.entry

        // 合并字段
        if (updates.coordinates) entry.coordinates = parseCoordinates(updates.coordinates)
        if (updates.heading !== undefined) entry.heading = updates.heading
        if (updates.pitch !== undefined) entry.pitch = updates.pitch
        if (updates.roll !== undefined) entry.roll = updates.roll
        if (updates.scale !== undefined) entry.scale = normalizeScale(updates.scale)
        if (updates.name) entry.name = updates.name
        if (updates.metadata) entry.metadata = { ...entry.metadata, ...updates.metadata }

        // 重新计算位置与姿态（Entity：更新 position + orientation，
        // 贴地仍由 heightReference=CLAMP_TO_GROUND 自动承担）
        if (store.entity) {
            const coord = entry.coordinates
            if (coord) {
                const position = Cesium.Cartesian3.fromDegrees(coord.lng, coord.lat, coord.height ?? 0)
                store.entity.position = position
                // 对外契约是度，HeadingPitchRoll 期望弧度（同 addModel）
                const hpr = new Cesium.HeadingPitchRoll(
                    Cesium.Math.toRadians(entry.heading),
                    Cesium.Math.toRadians(entry.pitch),
                    Cesium.Math.toRadians(entry.roll),
                )
                store.entity.orientation = Cesium.Transforms.headingPitchRollQuaternion(position, hpr)
            }
            if (updates.name) store.entity.name = entry.name
            if (updates.scale !== undefined && store.entity.model) {
                store.entity.model.scale = entry.scale
            }
        }

        syncModels()
        return true
    }

    /**
     * 相机飞行到指定模型附近
     *
     * @param {string} id - 模型 ID
     * @param {Object} [options={}]
     * @param {number} [options.duration=2]       - 飞行时长（秒）
     * @param {number} [options.range=200]        - 观察距离（米）
     * @param {number} [options.heading=0]        - 观察航向角（度）
     * @param {number} [options.pitch=-30]        - 观察俯仰角（度，负值 = 俯视）
     */
    function flyToModel(id: any, options: any = {}) {
        const viewer = getViewer?.()
        const Cesium = getCesium?.()
        const store = modelStore.get(id)
        if (!store || !viewer || !Cesium) return

        const coord = store.entry.coordinates
        if (!coord) return

        const { range = 200, heading = 0, pitch = -30, duration = 2 } = options
        const targetHeight = coord.height + range * 0.3

        viewer.camera.flyTo({
            destination: Cesium.Cartesian3.fromDegrees(coord.lng, coord.lat, targetHeight),
            orientation: {
                heading: Cesium.Math.toRadians(heading),
                pitch: Cesium.Math.toRadians(pitch),
                roll: 0,
            },
            duration,
        })
    }

    // ======================== 动画控制 ========================

    /**
     * 播放模型动画
     *
     * ⚠️ Entity 化后仅支持整体开/关（runAnimations）：animationName 与 options.speedup
     * 已不再生效（保留形参仅为兼容旧签名）；具名动画/速率控制需底层 Model primitive，
     * 如有硬需求需回退 primitive 加载方案。
     *
     * @param {string}  id - 模型 ID
     * @param {string}  [animationName] - @deprecated 不再生效（Entity ModelGraphics 无具名动画控制）
     * @param {Object}  [options={}]
     * @param {boolean} [options.loop=true]    - 是否循环播放
     * @param {number}  [options.speedup=1.0]  - @deprecated 不再生效
     */
    function playAnimation(id: any, _animationName?: any, options: any = {}) {
        const store = modelStore.get(id)
        if (!store?.entity) return

        try {
            // Entity ModelGraphics 仅支持整体开关（runAnimations），
            // 具名动画控制需底层 primitive，Entity 化后不再暴露
            store.entity.model.runAnimations = options.loop !== false
        } catch (e) {
            console.warn(`[ModelManager] 播放动画失败 "${id}":`, e)
        }
    }

    /**
     * 停止模型的所有动画
     * @param {string} id - 模型 ID
     */
    function stopAnimation(id: any) {
        const store = modelStore.get(id)
        if (!store?.entity) return

        try {
            store.entity.model.runAnimations = false
        } catch (e) {
            console.warn(`[ModelManager] 停止动画失败 "${id}":`, e)
        }
    }

    // ======================== 查询 ========================

    /**
     * 获取模型元数据（浅拷贝）
     * @param {string} id
     * @returns {Object|null}
     */
    function getModel(id: any) {
        const store = modelStore.get(id)
        return store ? { ...store.entry } : null
    }

    /**
     * 获取模型 Entity 的 ModelGraphics（高级用法，谨慎操作）
     *
     * ⚠️ 返回值语义已随 Entity 化变更：不再是底层 Cesium.Model primitive，
     * 而是 ModelGraphics 描述对象（无 activeAnimations/errorEvent 等能力）。
     * @param {string} id
     * @returns {Object|null} Cesium ModelGraphics 或 null
     */
    function getModelPrimitive(id: any) {
        return modelStore.get(id)?.entity?.model ?? null
    }

    // ======================== 生命周期 ========================

    /** 销毁所有模型，释放全部资源 */
    function dispose() {
        const ids = Array.from(modelStore.keys())
        for (const id of ids) removeModel(id)
        modelStore.clear()
        syncModels()
    }

    // ======================== 返回 ========================
    return {
        // 响应式状态
        models,
        loadingCount,
        readyCount,
        modelCount,

        // 核心操作
        addModel,
        addModelFromFile,
        removeModel,
        updateModel,
        flyToModel,

        // 动画控制
        playAnimation,
        stopAnimation,

        // 查询
        getModel,
        getModelPrimitive,

        // 生命周期
        dispose,
    }
}