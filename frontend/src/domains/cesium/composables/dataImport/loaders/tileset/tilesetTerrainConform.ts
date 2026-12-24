/**
 * 功能名称：3D Tiles 逐顶点地形贴合（贴地 3.0）
 * 日    期：2026/12/14
 *
 * 背景：整体 `modelMatrix` 只能做一次刚性垂直平移。当一整套 Tileset 共享同一底部
 * 高度、而地形起伏达到数百米时，数学上不存在能同时贴合的单一平移量（p75 配准必然
 * 留下一半悬空或一半埋入）。本模块把「配准」从刚体变换升级为顶点位移：
 *
 *   1. 按 Tileset 足迹构建 ENU 规则网格，经统一地形网关采样地面高程；
 *   2. 把 `地形高程 - 数据底部高程` 编码成单通道浮点纹理；
 *   3. 用 Cesium 官方 `CustomShader` 在顶点着色器里双线性采样该位移量，
 *      沿当地法线（ECEF 径向）推动顶点，从而逐顶点贴合地形。
 *
 * 约束与边界（与 Docs/Architecture/cesium-rendering-and-ground-placement.md 一致）：
 * - 只适用于「底部近似平坦」的模型类数据（建筑白膜 / 分块城市模型）。倾斜摄影等
 *   连续表面若逐顶点拉平会破坏真实几何，调用方必须先用 `isConformEligible` 判断；
 * - 位移量是低频（网格间距 100~1000m）校正，不能消除单体建筑自身的高程错误；
 * - 网格纹理常驻显存（33×33×4B ≈ 4KB），切换地形时重建，删除图层时释放。
 *
 * 不使用任何瓦片私有字段或 GPU Buffer 回读，仅依赖公开 API：
 * `Cesium3DTileset.customShader`、`Cesium.CustomShader`、`Cesium.Texture`。
 */

import { sampleTerrainBatch } from '../../../terrain/terrainSampling';

/** 默认网格边长（采样点数 = size²）。33² = 1089 点，与既有配准采样预算同量级。 */
export const DEFAULT_CONFORM_GRID_SIZE = 33;
/** 网格上限：65² = 4225 点，仅在极大范围且用户显式要求时使用。 */
export const MAX_CONFORM_GRID_SIZE = 65;
/** 单边最大覆盖范围（米）：超过此值网格间距过粗，逐顶点校正失去意义。 */
export const MAX_CONFORM_SPAN = 40000;
/** 有效采样覆盖率下限：地形空洞过多时不得用半张图位移整幅模型。 */
export const MIN_CONFORM_COVERAGE = 0.7;
/** 位移量钳位（米）：超出量级基本意味着垂直基准错误，不应靠顶点位移掩盖。 */
export const MAX_CONFORM_DELTA = 1200;

export interface TerrainConformGrid {
    /** 网格边长（每边采样点数） */
    size: number;
    /** 行主序位移量（米），index = row * size + col，row 沿北、col 沿东 */
    deltas: Float32Array;
    /** 有效采样数 */
    validCount: number;
    /** 有效采样占比 0~1 */
    coverage: number;
    /** ENU 覆盖半边长（米） */
    halfSpanX: number;
    halfSpanY: number;
    /** 位移统计，用于提示与诊断 */
    minDelta: number;
    maxDelta: number;
    maxAbsDelta: number;
    /** 网格间距（米），等于 2*halfSpan/(size-1) */
    spacing: number;
    /** 数据底部高程（米），位移基准 */
    baseH: number;
}

export interface TerrainConformState {
    grid: TerrainConformGrid;
    /** ECEF → 网格 ENU 的逆变换 */
    fixedToEnu: any;
    /** 材质模块合成的 shader（仅记录引用，便于诊断） */
    shader: any;
}

/** tileset → 当前生效的贴合状态。WeakMap 保证图层删除后随对象一起回收。 */
const conformStates = new WeakMap<object, TerrainConformState>();

/**
 * 判断数据形态是否适合逐顶点贴合。
 *
 * 判据是「数据自身底部是否近似一个平面」：把整幅数据的底部采样高度取极差，
 * 极差远小于地形起伏时，才说明数据是「同一高度的一层建筑」，逐顶点位移
 * 等价于把它按地形起伏摆放。倾斜摄影/连续地表的底部采样极差通常与地形同量级，
 * 此时必须放弃（会破坏真实几何）。
 *
 * @param baseHeights 数据底部采样高度（米）
 * @param terrainRelief 地形高差跨度（米）
 * @returns 是否可用逐顶点贴合
 */
export function isConformEligible(baseHeights: number[], terrainRelief: number) {
    const heights = (Array.isArray(baseHeights) ? baseHeights : [])
        .map(Number)
        .filter((v) => Number.isFinite(v));
    if (heights.length < 2) return false;
    const relief = Number(terrainRelief);
    if (!Number.isFinite(relief) || relief <= 0) return false;
    let min = Infinity;
    let max = -Infinity;
    for (const h of heights) {
        if (h < min) min = h;
        if (h > max) max = h;
    }
    const dataRelief = max - min;
    // 数据底部自身高差必须明显小于地形高差；同时给一个绝对上限，
    // 防止「地形高差 800m、数据高差 300m」这种半连续数据被误判。
    return dataRelief <= Math.max(8, Math.min(30, relief * 0.1));
}

/**
 * 构建 ENU 地形高度网格。
 *
 * @param options.viewer Cesium Viewer
 * @param options.Cesium Cesium 命名空间
 * @param options.center 数据包围球中心（ECEF，米）
 * @param options.radius 数据包围球半径（米）
 * @param options.baseH 数据底部高程（米），位移 = 地形高程 - baseH
 * @param options.size 网格边长，缺省 33
 * @returns 网格；采样覆盖不足/地形不可用时返回 null
 */
export async function buildTerrainConformGrid({
    viewer,
    Cesium,
    center,
    radius,
    baseH,
    size = DEFAULT_CONFORM_GRID_SIZE,
}: {
    viewer: any;
    Cesium: any;
    center: any;
    radius: number;
    baseH: number;
    size?: number;
}): Promise<TerrainConformGrid | null> {
    if (!viewer?.terrainProvider || !Cesium?.Cartographic || !center) return null;
    const provider = viewer.terrainProvider;
    if (provider.constructor === Cesium.EllipsoidTerrainProvider) return null;

    const n = Math.max(5, Math.min(MAX_CONFORM_GRID_SIZE, Math.round(Number(size) || DEFAULT_CONFORM_GRID_SIZE)));
    const halfSpan = Math.max(50, Math.min(MAX_CONFORM_SPAN / 2, Number(radius) || 0));
    const base = Number(baseH);
    if (!Number.isFinite(base)) return null;

    const carto = Cesium.Cartographic.fromCartesian(center);
    if (!carto) return null;
    const origin = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0.0);
    const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(origin);

    const denom = n - 1;
    const positions: any[] = [];
    // 行沿北（+y）、列沿东（+x）；行主序上传，v 轴与北向一致。
    for (let row = 0; row < n; row++) {
        const north = ((row / denom) - 0.5) * halfSpan * 2;
        for (let col = 0; col < n; col++) {
            const east = ((col / denom) - 0.5) * halfSpan * 2;
            const world = Cesium.Matrix4.multiplyByPoint(
                enuToFixed, new Cesium.Cartesian3(east, north, 0), new Cesium.Cartesian3(),
            );
            positions.push(Cesium.Cartographic.fromCartesian(world));
        }
    }

    const results = await sampleTerrainBatch(viewer, Cesium, positions);
    if (!Array.isArray(results) || results.length !== positions.length) return null;

    const deltas = new Float32Array(n * n);
    const validMask = new Uint8Array(n * n);
    let validCount = 0;
    let minDelta = Infinity;
    let maxDelta = -Infinity;
    for (let i = 0; i < results.length; i++) {
        const h = Number(results[i]?.height);
        if (!Number.isFinite(h)) continue;
        validCount++;
        validMask[i] = 1;
        const delta = Math.max(-MAX_CONFORM_DELTA, Math.min(MAX_CONFORM_DELTA, h - base));
        deltas[i] = delta;
        if (delta < minDelta) minDelta = delta;
        if (delta > maxDelta) maxDelta = delta;
    }
    const coverage = validCount / positions.length;
    if (coverage < MIN_CONFORM_COVERAGE || !Number.isFinite(minDelta)) return null;

    // 空洞点用邻域均值补齐：留 0 会在模型上留下一个「钉住」的顶点。
    fillHoles(deltas, validMask, n);

    let maxAbsDelta = 0;
    for (let i = 0; i < deltas.length; i++) {
        const abs = Math.abs(deltas[i]);
        if (abs > maxAbsDelta) maxAbsDelta = abs;
    }

    return {
        size: n,
        deltas,
        validCount,
        coverage,
        halfSpanX: halfSpan,
        halfSpanY: halfSpan,
        minDelta,
        maxDelta,
        maxAbsDelta,
        spacing: (halfSpan * 2) / denom,
        baseH: base,
    };
}

/**
 * 用邻域均值补齐采样失败点。只有 `validMask === 0` 的点会被改写，
 * 合法的高程（含真实 0 位移）不受影响；边缘无效点保持 0（不位移），避免外扩。
 * @param deltas 行主序位移量（原地修改）
 * @param validMask 行主序有效位（1 = 采样成功）
 * @param n 边长
 */
function fillHoles(deltas: Float32Array, validMask: Uint8Array, n: number) {
    for (let pass = 0; pass < 2; pass++) {
        let changed = false;
        for (let row = 1; row < n - 1; row++) {
            for (let col = 1; col < n - 1; col++) {
                const idx = row * n + col;
                if (validMask[idx]) continue;
                let sum = 0;
                let count = 0;
                for (let dr = -1; dr <= 1; dr++) {
                    for (let dc = -1; dc <= 1; dc++) {
                        if (!dr && !dc) continue;
                        const nIdx = (row + dr) * n + (col + dc);
                        if (!validMask[nIdx]) continue;
                        sum += deltas[nIdx];
                        count++;
                    }
                }
                if (count >= 3) {
                    deltas[idx] = sum / count;
                    validMask[idx] = 1;
                    changed = true;
                }
            }
        }
        if (!changed) break;
    }
}

/**
 * 逐顶点位移的 GLSL 前奏。
 *
 * **不要在此声明 uniform**：Cesium 的 `CustomShaderPipelineStage` 会按
 * `uniforms` 选项为每个 uniform 自动 `addUniform()`（无去重），手写声明会变成
 * 重复定义导致着色器编译失败。这里只提供函数，uniform 由 Cesium 生成。
 *
 * 位移在 ECEF 世界空间沿径向（当地法线）施加，再换算回模型空间：
 * 瓦片级 `modelMatrix` 含 RTC 平移与朝向，因此「世界向上」在模型空间的方向
 * 必须用 `transpose(mat3(czm_model))` 逐瓦片求解，不能当作常量。
 */
export const TERRAIN_CONFORM_GLSL = `
// R32F 纹理在 WebGL2 中默认不可线性过滤，这里手工做 4 抽头双线性。
float conformSample(vec2 uv) {
    vec2 res = u_conformTexSize;
    vec2 p = clamp(uv, vec2(0.0), vec2(1.0)) * res - 0.5;
    vec2 base = floor(p);
    vec2 f = p - base;
    vec2 t00 = (base + 0.5) / res;
    vec2 t11 = (base + 1.5) / res;
    float h00 = texture(u_conformHeight, t00).r;
    float h10 = texture(u_conformHeight, vec2(t11.x, t00.y)).r;
    float h01 = texture(u_conformHeight, vec2(t00.x, t11.y)).r;
    float h11 = texture(u_conformHeight, t11).r;
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

vec3 terrainConformDisplace(vec3 positionMC) {
    vec3 positionWC = (czm_model * vec4(positionMC, 1.0)).xyz;
    vec3 enu = (u_conformFixedToEnu * vec4(positionWC, 1.0)).xyz;
    vec2 uv = enu.xy * u_conformUvScale + u_conformUvOffset;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        return positionMC;
    }
    float delta = conformSample(uv) * u_conformStrength;
    if (abs(delta) < 0.005) {
        return positionMC;
    }
    vec3 upWC = normalize(positionWC);
    mat3 modelBasis = mat3(czm_model);
    vec3 upMC = normalize(transpose(modelBasis) * upWC);
    float modelScale = max(length(modelBasis[0]), 1e-6);
    return positionMC + upMC * (delta / modelScale);
}
`;

/** 仅含逐顶点位移的顶点着色器（无材质 shader 时使用）。 */
export function buildTerrainConformShaderSource() {
    return `${TERRAIN_CONFORM_GLSL}
void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
    vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);
}
`;
}

/**
 * 构造 CustomShader 的 uniform 表。
 *
 * 位移纹理必须用 `Cesium.TextureUniform`（而不是直接传 `Cesium.Texture`）：
 * `CustomShader` 的 `SAMPLER_2D` uniform 会走 `TextureManager.loadTexture2D`，
 * 它只接受 `TextureUniform`（url 或 typedArray），不识别外部 Texture 实例。
 * 由 `TextureUniform` 承载后，纹理生命周期归 shader 所有，重建/销毁自动回收。
 */
export function buildTerrainConformUniforms(Cesium: any, state: TerrainConformState) {
    const { grid } = state;
    const heightTexture = new Cesium.TextureUniform({
        typedArray: grid.deltas,
        width: grid.size,
        height: grid.size,
        pixelFormat: Cesium.PixelFormat.RED,
        pixelDatatype: Cesium.PixelDatatype.FLOAT,
        // 位移图必须钳边且不插值：R32F 在 WebGL2 默认不可线性过滤，
        // 双线性由着色器手工完成（见 conformSample）。
        repeat: false,
        minificationFilter: Cesium.TextureMinificationFilter.NEAREST,
        magnificationFilter: Cesium.TextureMagnificationFilter.NEAREST,
    });
    return {
        u_conformHeight: { type: Cesium.UniformType.SAMPLER_2D, value: heightTexture },
        u_conformTexSize: {
            type: Cesium.UniformType.VEC2,
            value: new Cesium.Cartesian2(grid.size, grid.size),
        },
        u_conformUvScale: {
            type: Cesium.UniformType.VEC2,
            value: new Cesium.Cartesian2(1 / (grid.halfSpanX * 2), 1 / (grid.halfSpanY * 2)),
        },
        u_conformUvOffset: {
            type: Cesium.UniformType.VEC2,
            value: new Cesium.Cartesian2(0.5, 0.5),
        },
        u_conformFixedToEnu: { type: Cesium.UniformType.MAT4, value: state.fixedToEnu },
        u_conformStrength: { type: Cesium.UniformType.FLOAT, value: 1.0 },
    };
}

/**
 * 登记位移网格（幂等）。
 *
 * 注意：本函数**不**写 `tileset.customShader`——材质模式（白模/高度渐变/贴图）
 * 同样拥有该字段，两者必须由 `tilesetMaterial` 统一合成。调用方在成功后应
 * 调用 `syncTilesetTerrainConformShader` 重建 shader。
 *
 * @returns 成功时返回状态；上下文/包围球不可用时返回 null（调用方回退刚性配准）
 */
export function applyTilesetTerrainConform({
    tileset,
    viewer,
    Cesium,
    grid,
}: {
    tileset: any;
    viewer: any;
    Cesium: any;
    grid: TerrainConformGrid;
}): TerrainConformState | null {
    if (!tileset || !viewer || !Cesium || !grid) return null;
    const context = viewer.scene?.context;
    if (!context || !Cesium.TextureUniform || !Cesium.CustomShader) return null;

    clearTilesetTerrainConform(tileset);

    let fixedToEnu: any;
    try {
        const carto = Cesium.Cartographic.fromCartesian(tileset.boundingSphere.center);
        if (!carto) return null;
        const origin = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0.0);
        const enuToFixed = Cesium.Transforms.eastNorthUpToFixedFrame(origin);
        fixedToEnu = Cesium.Matrix4.inverse(enuToFixed, new Cesium.Matrix4());
    } catch (error) {
        console.warn('[贴地] ENU 帧构建失败，回退刚性配准:', error instanceof Error ? error.message : error);
        return null;
    }

    const state: TerrainConformState = { grid, fixedToEnu, shader: null };
    conformStates.set(tileset, state);
    return state;
}

/**
 * 解除逐顶点贴合登记（纹理归 shader 所有，随 shader 重建/销毁回收）。
 * 不触碰 customShader，由材质模块重建。
 * @param tileset Cesium3DTileset
 * @returns 是否曾经生效
 */
export function clearTilesetTerrainConform(tileset: any) {
    if (!tileset) return false;
    return conformStates.delete(tileset);
}

/** 读取当前生效的贴合网格（诊断/UI 用）。 */
export function getTilesetTerrainConform(tileset: any): TerrainConformState | undefined {
    return tileset ? conformStates.get(tileset) : undefined;
}
