/**
 * dataSourceDisplay.ts
 * 导入数据的显隐 / 透明度类型适配器（统一图层管理·句柄侧实现）。
 *
 * 输入为 loadedDataSources 中的记录（含 entity 句柄），按类型分派：
 * - 显隐：各类句柄统一走 .show；TIF 需同步 heightMesh 伴生 primitive
 * - 透明度：tif → ImageryLayer.alpha；拉伸到高程后（entity 为三角网
 *   Primitive）→ MaterialAppearance 材质 color.a 缩放；gltf → Model.color alpha；
 *   3dtiles → 由材质模式与alpha二元状态合成外观，避免互相覆盖；
 *   矢量类（geojson/kml/czml/shp/wayline）→ per-entity 材质 alpha 缩放：
 *   首次调节时以 WeakMap 快照原始颜色（新 alpha = 原始 alpha × 系数，可反复调节
 *   不衰减）；时间动态颜色属性（isConstant=false）包装为缩放 CallbackProperty
 *   （每次求值对原始结果缩放，保留时间动态语义），
 *   大数据源经 rAF 合并（滑杆高频拖动一帧只重算一次）。
 */

import { toRaw } from 'vue';
import { applyTilesetBrightness, applyTilesetMaterial } from './loaders/tileset/tilesetMaterial';

import {
    applyVectorDataSourceOpacity,
} from './display/vectorColorScaling';

/**
 * tileset 外观二元状态：WeakMap<Cesium3DTileset, { mode, alpha }>
 * P1-2 单点合成——材质模式与透明度任一变化都以完整二元组重建外观，互不覆盖。
 */
const tilesetAppearanceState = new WeakMap();

/**
 * 获取 tileset 外观状态，不存在时按 record 当前值初始化（避免默认 'none' 与 UI 脱节）
 * @param {object} tileset - Cesium3DTileset 实例
 * @param {object} [record] - loadedDataSources 记录（用于读取初始 materialMode）
 * @returns {{ mode: string, alpha: number }}
 */
function getTilesetState(tileset: any, record?: any): { mode: string; alpha: number } {
    let state = tilesetAppearanceState.get(tileset);
    if (!state) {
        // 初值以 record 为准（materialMode 与 opacity）：避免「首次拖拽即回弹」与 UI 脱节
        const fromRecord = Number(record?.opacity);
        state = {
            mode: record?.materialMode || 'none',
            alpha: Number.isFinite(fromRecord) ? Math.min(1, Math.max(0, fromRecord)) : 1,
        };
        tilesetAppearanceState.set(tileset, state);
    }
    return state;
}

/**
 * 设置 tileset 材质模式（保留当前透明度合成应用）
 * @param {object} Cesium - Cesium 命名空间
 * @param {object} record - loadedDataSources 记录（type='3dtiles'）
 * @param {string} mode - MATERIAL_MODES 的 key
 */
export function setTilesetMaterialMode(Cesium: any, record: any, mode: string): void {
    const entity = toRaw(record?.tileset || record?.entity);
    if (!Cesium || !entity) return;
    const state = getTilesetState(entity, record);
    state.mode = String(mode || 'none');
    applyTilesetMaterial(entity, state.mode, Cesium, state.alpha);
}

/**
 * 设置 3D Tiles 环境光亮度系数（ImageBasedLighting）
 */
export function setTilesetBrightness(Cesium: any, record: any, brightness: number): void {
    const entity = toRaw(record?.tileset || record?.entity);
    if (!Cesium || !entity) return;
    applyTilesetBrightness(entity, brightness, Cesium);
}

/** rAF 合并挂起表：WeakMap<DataSource, { alpha, scheduled }> */
const vectorOpacityPending = new WeakMap();

/**
 * 高程网格原始材质快照：WeakMap<Primitive, { baseAlpha }>。
 * 首次调透明度时记录 material.uniforms.color 的原始 alpha，
 * 之后 alpha = baseAlpha × 滑杆系数，反复拖动不衰减（与矢量 per-entity
 * 快照缩放同一策略）。Primitive 移除后由 GC 自然回收，无需清理钩子。
 */
const heightMeshBaseAlpha = new WeakMap();

/**
 * 判断 tif 记录的 entity 是否为「拉伸到高程」生成的三角网 Primitive
 * （rasterHeightMesh 拉伸后 record.entity 被替换，type 仍为 'tif'）。
 * 判据：有 appearance.material 且材质含 color uniform（Image/Color 两种
 * 材质的 shader alpha 都乘 uniforms.color.a）。
 */
function isHeightMeshPrimitive(entity: any): boolean {
    const material = entity?.appearance?.material;
    return !!material?.uniforms?.color;
}

/**
 * 设置高程网格 Primitive 的透明度：缩放 appearance.material 的 color
 * uniform alpha。
 *
 * Cesium 侧已确认（@cesium/engine Scene/Material.js）：
 * - Image 材质 shader：alpha = texture(image,...).a * color.a —— 缩放
 *   color.a 可整层调透明，同时保留 NoData 掩膜像元的透明度；
 * - Color 材质 shader：alpha = color.a；
 * - Appearance.isTranslucent() 取决于 material.isTranslucent()
 *   （color.a < 1），Primitive.update 检测到该值翻转时会重建带
 *   ALPHA_BLEND 的 render state，无需额外改 appearance。
 *
 * 更新方式用「新 Color 换引用」而非原地写 alpha：uniform 可能是 frozen
 * 常量（如 Cesium.Color.WHITE）传入的原对象，Cesium 每帧经
 * _uniforms 函数读 material.uniforms.color，换引用下一帧即生效。
 *
 * @param {object} Cesium - Cesium 命名空间
 * @param {object} primitive - 高程网格 Primitive（record.entity）
 * @param {number} alpha - 0~1 滑杆系数
 */
function setHeightMeshOpacity(Cesium: any, primitive: any, alpha: number): void {
    const material = primitive?.appearance?.material;
    const color = material?.uniforms?.color;
    if (!color) return;
    let base = heightMeshBaseAlpha.get(primitive);
    if (base === undefined || !Number.isFinite(base?.alpha)) {
        // 合法 0 alpha 不应被 || 1 吞掉；仅 undefined/NaN 才回退 1
        base = { alpha: color.alpha === undefined || color.alpha === null || !Number.isFinite(Number(color.alpha)) ? 1 : Number(color.alpha) };
        heightMeshBaseAlpha.set(primitive, base);
    }
    const next = Math.min(1, Math.max(0, base.alpha * alpha));
    if (color.alpha === next) return;
    if (typeof Cesium?.Color === 'function') {
        material.uniforms.color = new Cesium.Color(color.red, color.green, color.blue, next);
    } else {
        // 防御分支：无 Color 构造器时退回原地改（非 frozen 对象可用）
        color.alpha = next;
    }
}

/**
 * 设置记录显隐
 * @param {object} Cesium - Cesium 命名空间（未用到保留签名一致性）
 * @param {object} record - loadedDataSources 记录 { type, entity, heightMesh? }
 * @param {boolean} visible - 目标可见性
 */
export function setRecordVisible(_Cesium: any, record: any, visible: boolean): void {
    const next = !!visible;
    if (typeof record?.vectorBatch?.setVisible === 'function') {
        record.vectorBatch.setVisible(next);
        return;
    }
    if (typeof record?.buildingBatch?.setVisible === 'function') {
        record.buildingBatch.setVisible(next);
        return;
    }
    const entity = toRaw(record?.entity);
    if (!entity) return;

    // DataSource / Cesium3DTileset / Model / ImageryLayer / Entity 均支持 .show
    entity.show = next;
    // Entity 形态 GLTF：ModelGraphics.show 同步，避免 Entity.show 与 model.show 不一致
    if (entity.model) {
        try { entity.model.show = next; } catch { /* ignore */ }
    }

    // TIF 伴生的高程拉伸网格需同步
    const heightMesh = toRaw(record?.heightMesh);
    if (heightMesh) heightMesh.show = next;
}

/**
 * 设置记录透明度（仅 tif / gltf / 3dtiles）
 * @param {object} Cesium - Cesium 命名空间
 * @param {object} record - loadedDataSources 记录
 * @param {number} opacity - 0~1
 * @param {Function} [onApplied] - 矢量类 rAF 合并应用后的回调（用于补 requestRender）
 */
export function setRecordOpacity(
    Cesium: any,
    record: any,
    opacity: number,
    onApplied?: () => void,
): void {
    const entity = toRaw(record?.tileset || record?.entity);
    if (!Cesium || !entity) return;
    const alpha = Math.min(1, Math.max(0, Number(opacity) || 0));

    // 场景内模块自管的特殊句柄（如风水罗盘）：记录 type='imagery' 但 entity 是
    // Cesium.Entity（polygon + ImageMaterialProperty），ImageryLayer.alpha 分支对其
    // 赋值完全无效。此类记录由登记方附带 setOpacity 回调，把 TOC 滑杆值回写到
    // 模块状态（compassStore.opacity），由模块自己的 watch 重建材质才真正改场景。
    if (typeof record?.setOpacity === 'function') {
        record.setOpacity(alpha);
        return;
    }

    // GPU 合批矢量 Primitive/Collection：直接更新颜色/材质（零实体遍历）
    if (record?.vectorBatch && typeof record.vectorBatch.setOpacity === 'function') {
        record.vectorBatch.setOpacity(alpha);
        onApplied?.();
        return;
    }

    // GPU 合批建筑 Primitive：直接更新 u_color uniform（0.001ms，零实体遍历）
    if (record?.buildingBatch && typeof record.buildingBatch.setOpacity === 'function') {
        record.buildingBatch.setOpacity(alpha);
        onApplied?.();
        return;
    }

    switch (record.type) {
        case 'tif':
        case 'imagery':
            // 「拉伸到高程」后 record.entity 是三角网 Primitive（type 仍为 'tif'），
            // ImageryLayer.alpha 语义失效，走 MaterialAppearance 材质缩放
            if (isHeightMeshPrimitive(entity)) {
                setHeightMeshOpacity(Cesium, entity, alpha);
                break;
            }
            // ImageryLayer 原生 alpha（tif 栅格与 Ion/在线影像同型句柄）
            entity.alpha = alpha;
            break;
        case 'gltf':
            // Model 颜色乘白：仅调透明不改色相。
            // Entity 化后句柄是 Entity（ModelGraphics 在 entity.model 上），
            // 直接对 Entity 赋 color 是无效属性——必须写入 model.color
            // （未显式设色的 ModelGraphics 其 color 读取为 undefined，故只以
            //   entity.model 存在性判型，勿加 color 存在性条件）；
            // 历史裸 primitive（Cesium.Model）保持原路径
            if (entity.model) {
                entity.model.color = Cesium.Color.WHITE.withAlpha(alpha);
            } else {
                entity.color = Cesium.Color.WHITE.withAlpha(alpha);
            }
            break;
        case '3dtiles': {
            // P1-2 单点合成：透明度变化时保留当前材质模式一并重建外观
            const state = getTilesetState(entity, record);
            state.alpha = alpha;
            applyTilesetMaterial(entity, state.mode, Cesium, state.alpha);
            break;
        }
        default:
            // 矢量类（geojson/kml/czml/shp）：per-entity 材质 alpha 缩放
            scheduleVectorOpacity(Cesium, entity, alpha, onApplied);
            break;
    }
}

/**
 * 矢量透明度最小重算间隔（ms）。
 *
 * 单次重算要对「实体数 × 10 个颜色目标」逐个写 Cesium 属性，大 GeoJSON 下是
 * 数百毫秒级的主线程占用。仅用 rAF 合并等于允许 60 次/秒，拖动滑杆时主线程被
 * 连续占满 → 界面卡死。此处再叠一层时间节流：拖动过程中约 11 次/秒，且**保证
 * 末值一定落地**（拖拽松手后不会停在中间值）。
 */
const VECTOR_OPACITY_MIN_INTERVAL_MS = 90;

/** rAF + 时间节流合并：滑杆高频拖动时限制重算频率，但最终值必达 */
function scheduleVectorOpacity(Cesium: any, dataSource: any, alpha: number, onApplied?: () => void): void {
    let pending = vectorOpacityPending.get(dataSource);
    if (!pending) {
        pending = { alpha, scheduled: false, onApplied: null, timer: null, lastRun: 0 };
        vectorOpacityPending.set(dataSource, pending);
    }
    pending.alpha = alpha;
    pending.onApplied = typeof onApplied === 'function' ? onApplied : null;
    // 已有排队（rAF 或定时器）时只更新目标值，不重复排队
    if (pending.scheduled) return;
    pending.scheduled = true;

    const run = () => {
        pending.scheduled = false;
        pending.timer = null;
        pending.lastRun = performance.now();
        if (dataSource?.isDestroyed?.()) return;
        applyVectorDataSourceOpacity(Cesium, dataSource, pending.alpha);
        pending.onApplied?.();
    };

    const elapsed = performance.now() - pending.lastRun;
    if (elapsed >= VECTOR_OPACITY_MIN_INTERVAL_MS) {
        requestAnimationFrame(run);
        return;
    }
    // 节流窗口内：延后一次执行（读取的是最新的 pending.alpha，故末值必达）
    pending.timer = setTimeout(run, VECTOR_OPACITY_MIN_INTERVAL_MS - elapsed);
}
