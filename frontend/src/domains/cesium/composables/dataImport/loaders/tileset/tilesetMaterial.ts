/**
 * 功能名称：3D Tiles 材质模式（白模/高度伪色/自定义 shader）
 * 日    期：2026/11/13
 *
 * 从 tilesetLoader 拆出：MATERIAL_MODES 注册表、高度样式与自定义 GLSL 构建、
 * applyTilesetMaterial 应用入口（translucencyMode 跨 1.0 重建 shader）。
 *
 * 与逐顶点地形贴合的关系：`tileset.customShader` 是**单一所有者字段**，
 * 材质模式与地形位移必须由本模块合成（见 `buildCustomShader` 的 `conform` 参数），
 * 否则贴地结果会在下一次材质切换时被静默丢弃。
 */

import {
    TERRAIN_CONFORM_GLSL,
    buildTerrainConformUniforms,
    clearTilesetTerrainConform,
    getTilesetTerrainConform,
} from './tilesetTerrainConform';

// ============================================================
// 材质切换（5 种模式）
// ============================================================

/** 5 种材质模式的显示名称映射 */
export const MATERIAL_MODES = {
    pureWhite: '纯白膜',
    baimo: '贴图',
    heightStyle: '高度分层',
    gradient: '高度渐变',
    none: '原始材质',
};

/** 坐标回注 3D Tiles（保留 PBR 原始材质）的默认环境光亮度系数 */
export const DEFAULT_GEOREF_TILESET_BRIGHTNESS = 1.8;

/**
 * 调节 3D Tiles 模型的环境补光亮度（ImageBasedLighting）。
 * 主要作用于保留原始 PBR 材质（materialMode === 'none'）的 GLB / glTF 模型，
 * 避免低太阳高度角或背光面过暗，且不破坏原始贴图色相。
 */
export function applyTilesetBrightness(tileset: any, brightness: number, Cesium: any): void {
    if (!tileset || !Cesium) return;
    const raw = Number(brightness);
    const factor = Number.isFinite(raw) ? Math.min(4, Math.max(0.2, raw)) : 1;
    const ibl = tileset.imageBasedLighting;
    if (ibl && Cesium.Cartesian2) {
        ibl.imageBasedLightingFactor = new Cesium.Cartesian2(factor, factor);
    } else if (Cesium.ImageBasedLighting && Cesium.Cartesian2) {
        tileset.imageBasedLighting = new Cesium.ImageBasedLighting({
            imageBasedLightingFactor: new Cesium.Cartesian2(factor, factor),
        });
    }
}

/**
 * 每个 tileset 上一次应用的材质状态。
 * 用途：区分「必须重建（换模式 / 跨半透明边界）」与「只改 alpha（更新 uniform）」。
 */
const tilesetMaterialState = new WeakMap();

/** 回收本模块为 tileset 创建的 GPU 资源；由图层移除/清空生命周期调用。 */
export function disposeTilesetMaterial(tileset: any): void {
    if (!tileset || typeof tileset !== 'object') return;
    const shader = tilesetMaterialState.get(tileset)?.shader;
    const conformShader = getTilesetTerrainConform(tileset)?.shader;
    tilesetMaterialState.delete(tileset);
    if (shader && !shader.isDestroyed?.()) {
        try { shader.destroy?.(); } catch { /* ignore */ }
    }
    if (tileset.customShader === shader) tileset.customShader = undefined;
    if (conformShader && conformShader !== shader && !conformShader.isDestroyed?.()) {
        try { conformShader.destroy?.(); } catch { /* ignore */ }
    }
    if (conformShader && tileset.customShader === conformShader) tileset.customShader = undefined;
    // 逐顶点位移纹理随图层一起释放，避免 WeakMap 键失效后 Cesium.Texture 泄漏
    clearTilesetTerrainConform(tileset);
}

/**
 * 对 tileset 应用「材质模式 × 透明度」合成外观（P1-2 单点合成，互不覆盖）。
 *
 * 性能约定：同模式且未跨半透明边界时，只 setUniform('u_alpha') 不重建 shader。
 * 给 tileset.customShader 赋值会让 Cesium 为每个瓦片重新编译着色器，大瓦片集
 * 单次可达数秒——历史上透明度滑杆「一动就卡死」即源于此。
 *
 * @param {Cesium.Cesium3DTileset} tileset
 * @param {string} mode - MATERIAL_MODES 的 key
 * @param {Cesium} Cesium
 * @param {number} [alpha=1] - 透明度 0~1（统一图层管理注入；1 = 完全不透明）
 */
export function applyTilesetMaterial(tileset: any, mode: string, Cesium: any, alpha = 1): void {
    if (!tileset) return;
    const safeAlpha = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
    const needsTranslucent = safeAlpha < 1;
    const prev = tilesetMaterialState.get(tileset);
    // 贴地位移是否存在属于编译期状态（决定 vertexShaderText 与 uniform 表），
    // 变化时必须重建；否则快路径会把新加的逐顶点位移静默丢掉。
    const hasConform = getTilesetTerrainConform(tileset) !== undefined;

    // ── 快路径：同模式 + 半透明通道未变 + 贴地状态未变 + 已有 shader → 只更新 u_alpha ──
    // 这是「拖透明度滑杆卡死」的根治点：给 tileset.customShader 赋值会让 Cesium
    // 为每个瓦片重新编译着色器（大瓦片集单次可达数秒），而 setUniform 零编译。
    // translucencyMode 是编译期参数，故仅在跨 1.0 边界时才允许走重建。
    if (
        prev
        && prev.mode === mode
        && prev.translucent === needsTranslucent
        && prev.hasConform === hasConform
        && mode !== 'none'
        && mode !== 'heightStyle'
        && tileset.customShader
        && typeof tileset.customShader.setUniform === 'function'
    ) {
        try {
            tileset.customShader.setUniform('u_alpha', safeAlpha);
            prev.alpha = safeAlpha;
            return;
        } catch {
            // 旧 shader 无 u_alpha uniform：落到下面的完整重建
        }
    }

    // 仅回收本入口创建的 shader；调用方持有的来源材质不由本模块销毁。
    const previousShader = prev?.shader;
    // 清空之前的状态（style 与 customShader 均由本函数统一重建）
    tileset.customShader = undefined;
    tileset.style = undefined;

    // 逐顶点地形贴合是几何修正，必须叠加在任意材质模式之上（单一 customShader 所有者）
    const conform = getTilesetTerrainConform(tileset) ?? null;

    if (mode === 'heightStyle') {
        tileset.style = buildHeightStyle(Cesium, safeAlpha);
        // 高度分层靠 style 上色；贴地位移用「只改顶点、不改片元」的 shader 承载，
        // 否则会覆盖 style 的颜色语义。
        if (conform) tileset.customShader = buildCustomShader('none', Cesium, safeAlpha, null, conform);
    } else if (mode !== 'none') {
        // 高度渐变需要包围球信息来计算动态高度范围
        const bs = tileset.boundingSphere;
        const bsInfo = bs ? {
            center: Cesium.Cartesian3.clone(bs.center),
            radius: bs.radius,
        } : null;
        tileset.customShader = buildCustomShader(mode, Cesium, safeAlpha, bsInfo, conform);
    } else if (safeAlpha < 1) {
        // 原始材质 + 半透明：白色乘 alpha 的 style（不改变色相）
        tileset.style = new Cesium.Cesium3DTileStyle({
            color: `color('rgb(255, 255, 255)', ${safeAlpha.toFixed(3)})`,
        });
        if (conform) tileset.customShader = buildCustomShader('none', Cesium, safeAlpha, null, conform);
    } else if (conform) {
        // 原始材质 + 不透明：仅叠加顶点位移，片元保持原材质
        tileset.customShader = buildCustomShader('none', Cesium, safeAlpha, null, conform);
    }
    // 'none' 且 alpha=1 且无贴合：保持无 shader + 无 style

    if (conform) conform.shader = tileset.customShader;

    tilesetMaterialState.set(tileset, {
        mode, alpha: safeAlpha, translucent: needsTranslucent, shader: tileset.customShader, hasConform,
    });
    if (previousShader && previousShader !== tileset.customShader && !previousShader.isDestroyed?.()) {
        previousShader.destroy?.();
    }
}

/**
 * 用已记录的材质模式重建 shader。
 * 贴地模块在创建/清除位移网格后调用：`customShader` 由本模块独占，
 * 贴地模块不得直接赋值，否则两者互相覆盖。
 * @returns 是否曾经应用过材质（false 表示调用方需自行设置 shader）
 */
export function reapplyTilesetMaterial(tileset: any, Cesium: any): boolean {
    const prev = tilesetMaterialState.get(tileset);
    if (!prev) return false;
    applyTilesetMaterial(tileset, prev.mode, Cesium, prev.alpha);
    return true;
}

/**
 * 贴地位移网格变化后同步 `customShader`。
 * 有材质记录时交由材质模式合成；外部注册、从未应用材质的 tileset 直接挂
 * 「只改顶点」的位移 shader。清除贴合时把该 shader 摘掉。
 */
export function syncTilesetTerrainConformShader(tileset: any, Cesium: any): void {
    if (!tileset || !Cesium) return;
    if (reapplyTilesetMaterial(tileset, Cesium)) return;
    const conform = getTilesetTerrainConform(tileset);
    if (conform) {
        const previousShader = tileset.customShader;
        const shader = buildCustomShader('none', Cesium, 1, null, conform);
        tileset.customShader = shader;
        conform.shader = shader;
        if (previousShader && previousShader !== shader && !previousShader.isDestroyed?.()) {
            try { previousShader.destroy?.(); } catch { /* ignore */ }
        }
        return;
    }
    // 仅在「刚刚清除贴合」时走到这里：当前 shader 必然是上一轮的位移 shader。
    // 必须显式销毁，否则其持有的位移纹理不会随 tileset.customShader 赋值而释放。
    const stale = tileset.customShader;
    tileset.customShader = undefined;
    try { stale?.destroy?.(); } catch { /* ignore */ }
}

/** 建立包围球中心处的局部 ENU up 轴；高度沿椭球法向，避免 ECEF Z 把南北方向当作高度。 */
export function getTilesetGradientFrame(
    Cesium: any,
    bsInfo: { center: { x: number; y: number; z: number }; radius: number } | null,
    conform: any = null,
) {
    const origin = bsInfo?.center ? Cesium.Cartesian3.clone(bsInfo.center) : new Cesium.Cartesian3();
    const magnitude = Cesium.Cartesian3.magnitude(origin);
    const up = magnitude > 1
        ? Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(origin, new Cesium.Cartesian3())
        : Cesium.Cartesian3.clone(Cesium.Cartesian3.UNIT_Z);
    // 若开启逐顶点地形贴合，优先取真实地形残差范围（+建筑余量）；
    // 否则按建筑垂直尺度收敛（而非 boundingSphere.radius*0.6，避免大范围城市全变同一泥色）。
    const grid = conform?.grid;
    if (grid && Number.isFinite(grid.minDelta) && Number.isFinite(grid.maxDelta)) {
        const base = Number(grid.baselineOffset) || 0;
        const bottom = grid.minDelta - base;
        const top = grid.maxDelta - base + 40;
        return { origin, up, bottom, range: Math.max(40, top - bottom) };
    }
    const radius = bsInfo && Number.isFinite(bsInfo.radius) ? bsInfo.radius : 200;
    const halfSpan = Math.min(Math.max(radius * 0.25, 25), 180);
    return { origin, up, bottom: -halfSpan * 0.3, range: halfSpan * 1.3 };
}

/** 高度分层样式（修复 Cesium 1.146 不支持 has_property() 的报错，并适配中低层城市尺度） */
export function buildHeightStyle(Cesium: any, alpha = 1) {
    const a = Math.min(1, Math.max(0, alpha)).toFixed(3);
    const tint = (rgb: string) => `color('rgb(${rgb})', ${a})`;
    const missing = tint('112, 128, 148');
    return new Cesium.Cesium3DTileStyle({
        color: {
            conditions: [
                ['${height} === undefined || ${height} === null', missing],
                ['Number(${height}) >= 80', tint('209, 73, 91')],
                ['Number(${height}) >= 45', tint('237, 174, 73')],
                ['Number(${height}) >= 24', tint('84, 152, 208')],
                ['Number(${height}) >= 12', tint('122, 178, 198')],
                ['true', tint('176, 201, 214')],
            ],
        },
    });
}

/** 构建 CustomShader（纯白膜 / 白膜贴图 / 高度渐变；alpha 走 uniform，拖动滑杆不重编译） */
export function buildCustomShader(
    mode: string,
    Cesium: any,
    alpha = 1,
    bsInfo: { center: { x: number; y: number; z: number }; radius: number } | null = null,
    conform: any = null,
) {
    const alphaValue = Math.min(1, Math.max(0, Number(alpha) || 0));
    // alpha<1 必须显式声明 TRANSLUCENT，否则不透明通道下 material.alpha 不生效。
    // 注意：translucencyMode 是编译期参数，跨 1.0 边界时必须重建（见 applyTilesetMaterial）；
    // 区间内（0,1) 的连续变化只更新 u_alpha，不触发重编译。
    const translucencyMode = alphaValue < 1
        ? Cesium.CustomShaderTranslucencyMode.TRANSLUCENT
        : Cesium.CustomShaderTranslucencyMode.INHERIT;

    /** alpha uniform 声明（三个模式共用，value 为初始值） */
    const alphaUniform = {
        u_alpha: {
            type: Cesium.UniformType.FLOAT,
            value: alphaValue,
        },
    };

    // 逐顶点地形贴合：位移 uniform + 顶点位移函数由贴地模块提供，这里只做合成。
    const conformUniforms = conform ? buildTerrainConformUniforms(Cesium, conform) : null;
    const conformVertexPrelude = conform ? TERRAIN_CONFORM_GLSL : '';
    /** 无自定义顶点逻辑的模式直接由位移构成 vertexMain */
    const conformOnlyVertex = conform
        ? `${conformVertexPrelude}
                void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
                    vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);
                }`
        : undefined;

    if (mode === 'pureWhite') {
        return new Cesium.CustomShader({
            lightingModel: Cesium.LightingModel.UNLIT,
            translucencyMode,
            varyings: { v_shade: Cesium.VaryingType.FLOAT },
            uniforms: { ...alphaUniform, ...conformUniforms },
            vertexShaderText: `
                ${conformVertexPrelude}
                void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
                    vec3 posWC = (czm_model * vec4(vsOutput.positionMC, 1.0)).xyz;
                    vec3 upWC = normalize(posWC);
                    vec3 refAxis = abs(upWC.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
                    vec3 eastWC = normalize(cross(refAxis, upWC));
                    vec3 northWC = cross(upWC, eastWC);
                    vec3 rawNormalWC = mat3(czm_model) * vsInput.attributes.normalMC;
                    vec3 normalWC = dot(rawNormalWC, rawNormalWC) > 1e-6 ? normalize(rawNormalWC) : upWC;
                    vec3 sunWC = normalize(eastWC * 0.42 - northWC * 0.28 + upWC * 0.86);
                    v_shade = 0.72 + 0.28 * max(dot(normalWC, sunWC), 0.0);
                    ${conform ? 'vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);' : ''}
                }`,
            fragmentShaderText: `
                void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
                    material.diffuse = vec3(0.94, 0.95, 0.96) * v_shade;
                    material.alpha = u_alpha;
                }`,
        });
    }

    if (mode === 'baimo') {
        return new Cesium.CustomShader({
            lightingModel: Cesium.LightingModel.UNLIT,
            translucencyMode,
            varyings: {
                v_upDot: Cesium.VaryingType.FLOAT,
                v_wallUv: Cesium.VaryingType.VEC2,
                v_shade: Cesium.VaryingType.FLOAT,
            },
            uniforms: {
                u_texture: {
                    value: new Cesium.TextureUniform({
                        url: './textures/building7.png',
                    }),
                    type: Cesium.UniformType.SAMPLER_2D,
                },
                ...alphaUniform,
                ...conformUniforms,
            },
            vertexShaderText: `
                ${conformVertexPrelude}
                void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
                    vec3 rawPosMC = vsOutput.positionMC;
                    vec3 posWC = (czm_model * vec4(rawPosMC, 1.0)).xyz;
                    vec3 upWC = normalize(posWC);
                    vec3 rawNormalWC = mat3(czm_model) * vsInput.attributes.normalMC;
                    vec3 normalWC = dot(rawNormalWC, rawNormalWC) > 1e-6 ? normalize(rawNormalWC) : upWC;
                    v_upDot = dot(normalWC, upWC);
                    // 用世界局部 ENU 基向量做立面 UV 投影，同时兼容 glTF Y-up 与 Z-up 3D Tiles；
                    // 在地形贴合位移前计算 UV，避免贴图随顶点位移滑动。
                    vec3 refAxis = abs(upWC.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
                    vec3 eastWC = normalize(cross(refAxis, upWC));
                    vec3 northWC = cross(upWC, eastWC);
                    vec3 relWC = mat3(czm_model) * rawPosMC;
                    float projE = dot(relWC, eastWC);
                    float projN = dot(relWC, northWC);
                    float projU = dot(relWC, upWC);
                    float useE = step(abs(dot(normalWC, northWC)), abs(dot(normalWC, eastWC)));
                    // 纹理含 6 跨 × 6 层，按 24m × 18m 真实尺度平铺（4m 开间 × 3m 层高）。
                    v_wallUv = vec2(mix(projE, projN, useE) / 24.0, projU / 18.0);
                    vec3 sunWC = normalize(eastWC * 0.42 - northWC * 0.28 + upWC * 0.86);
                    v_shade = 0.80 + 0.20 * max(dot(normalWC, sunWC), 0.0);
                    ${conform ? 'vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);' : ''}
                }`,
            fragmentShaderText: `
                void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
                    if (v_upDot > 0.85) {
                        material.diffuse = vec3(0.84, 0.86, 0.88) * v_shade;
                    } else {
                        material.diffuse = texture(u_texture, v_wallUv).rgb * v_shade;
                    }
                    material.alpha = u_alpha;
                }`,
        });
    }

    if (mode === 'gradient') {
        const frame = getTilesetGradientFrame(Cesium, bsInfo, conform);

        return new Cesium.CustomShader({
            lightingModel: Cesium.LightingModel.UNLIT,
            translucencyMode,
            varyings: { v_shade: Cesium.VaryingType.FLOAT },
            uniforms: {
                ...alphaUniform,
                ...conformUniforms,
                u_originWC: { type: Cesium.UniformType.VEC3, value: frame.origin },
                u_upWC: { type: Cesium.UniformType.VEC3, value: frame.up },
                u_bottomHeight: { type: Cesium.UniformType.FLOAT, value: frame.bottom },
                u_heightRange: { type: Cesium.UniformType.FLOAT, value: frame.range },
            },
            vertexShaderText: `
                ${conformVertexPrelude}
                void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
                    vec3 posWC = (czm_model * vec4(vsOutput.positionMC, 1.0)).xyz;
                    vec3 upWC = normalize(posWC);
                    vec3 refAxis = abs(upWC.z) < 0.99 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
                    vec3 eastWC = normalize(cross(refAxis, upWC));
                    vec3 northWC = cross(upWC, eastWC);
                    vec3 rawNormalWC = mat3(czm_model) * vsInput.attributes.normalMC;
                    vec3 normalWC = dot(rawNormalWC, rawNormalWC) > 1e-6 ? normalize(rawNormalWC) : upWC;
                    vec3 sunWC = normalize(eastWC * 0.42 - northWC * 0.28 + upWC * 0.86);
                    v_shade = 0.78 + 0.22 * max(dot(normalWC, sunWC), 0.0);
                    ${conform ? 'vsOutput.positionMC = terrainConformDisplace(vsOutput.positionMC);' : ''}
                }`,
            fragmentShaderText: `
                void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
                    vec3 originEC = (czm_view * vec4(u_originWC, 1.0)).xyz;
                    vec3 upEC = czm_viewRotation * u_upWC;
                    float localHeight = dot(fsInput.attributes.positionEC - originEC, upEC);
                    float t = clamp((localHeight - u_bottomHeight) / max(u_heightRange, 1.0), 0.0, 1.0);
                    vec3 c0 = vec3(0.24, 0.42, 0.68);
                    vec3 c1 = vec3(0.32, 0.68, 0.74);
                    vec3 c2 = vec3(0.93, 0.74, 0.34);
                    vec3 c3 = vec3(0.84, 0.31, 0.34);
                    vec3 grad = t < 0.33
                        ? mix(c0, c1, t / 0.33)
                        : (t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34));
                    material.diffuse = grad * v_shade;
                    material.alpha = u_alpha;
                }`,
        });
    }

    if (mode === 'none') {
        // 原始材质：只有存在贴地位移时才需要 shader，且必须只改顶点、不改片元，
        // 否则 style / 原始材质颜色会被覆盖。
        if (!conform) return null;
        return new Cesium.CustomShader({
            translucencyMode,
            uniforms: { ...conformUniforms },
            vertexShaderText: conformOnlyVertex,
        });
    }

    return null;
}
