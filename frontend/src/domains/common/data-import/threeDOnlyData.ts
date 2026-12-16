/**
 * threeDOnlyData.ts — 三维专用数据（3D Tiles / 坐标重建 ZIP / GLB）在二维导入链的识别与提示
 *
 * 功能：识别 `tileset.json` 根文件（含 GeorefMetadata 坐标重建产物）与 `.glb/.gltf`，
 *       统一生成「请切换到三维视图」的明确提示，避免二维链路把 `tileset.json` 当 GeoJSON
 *       解析而抛出底层错误 `Unsupported GeoJSON type: undefined`。
 * 参数：各函数见下方注释。
 * 返回：提示对象 / 布尔判定 / 带稳定 code 的 Error。
 * 核心逻辑：仅依据 JSON 根结构与文件名/扩展名判定，不依赖 OL / Cesium / Vue。
 */

export const THREE_D_ONLY_ERROR_CODE = 'CESIUM_ONLY';

export type ThreeDOnlyKind = 'georef-tileset' | '3dtiles' | 'gltf';

export interface ThreeDOnlyDataHint {
    kind: ThreeDOnlyKind;
    message: string;
}

const TILESET_HINT_GENERIC =
    '检测到 3D Tiles 数据（tileset.json），该数据仅支持三维场景加载，请切换到三维视图后拖入浏览。';
const TILESET_HINT_GEOREF =
    '检测到坐标重建 3D Tiles 数据包（tileset.json + GLB），该数据仅支持三维场景加载，请切换到三维视图后拖入浏览。';
const GLTF_HINT =
    '检测到三维模型（.glb/.gltf），该模型仅支持三维场景加载，请切换到三维视图后拖入浏览。';

/**
 * 判断 JSON 值是否为 3D Tiles 根文件（`tileset.json` 结构：同时含 `asset` 与 `root` 对象）。
 * @param value 已解析的 JSON 值
 * @returns 是否 3D Tiles 根文件
 */
export function isTilesetRootJson(value: any): boolean {
    return !!value && typeof value === 'object'
        && !!value.asset && typeof value.asset === 'object'
        && !!value.root && typeof value.root === 'object';
}

/**
 * 判断是否为坐标回注（GeorefMetadata v1）产出的 3D Tiles 根 JSON。
 * 口径与 Cesium 侧 `isGeoreferencedTileset()` 一致：`asset.extras.georef` 为对象。
 * @param value 已解析的 JSON 值
 * @returns 是否坐标重建 3D Tiles
 */
export function isGeorefTilesetRootJson(value: any): boolean {
    const georef = value?.asset?.extras?.georef;
    return !!georef && typeof georef === 'object';
}

/**
 * 判断路径/文件名是否为 `tileset.json`（忽略目录与大小写）。
 * @param name 文件路径或文件名
 * @returns 是否 tileset.json
 */
export function isTilesetJsonName(name: any): boolean {
    const base = String(name || '').replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
    return base === 'tileset.json';
}

/**
 * 判断是否三维模型（`.glb` / `.gltf`），可传扩展名（`glb` / `.glb`）或文件名（`model.glb`）。
 * @param ext 扩展名或文件名/路径
 * @returns 是否 glb/gltf
 */
export function is3DModelExtension(ext: any): boolean {
    const normalized = String(ext || '').trim().toLowerCase();
    if (!normalized) return false;
    const base = normalized.replace(/\\/g, '/').split('/').pop() || '';
    const suffix = base.split('.').pop() || '';
    return suffix === 'glb' || suffix === 'gltf';
}

/**
 * 根据 3D Tiles 根 JSON（或文件名）生成二维视图提示。
 * @param value 已解析的 JSON 值
 * @param name 可选文件路径/文件名（`tileset.json` 即使结构不完整也按 3D Tiles 处理）
 * @returns 提示对象；非 3D Tiles 返回 null
 */
export function describeTilesetHint(value: any, name = ''): ThreeDOnlyDataHint | null {
    if (!isTilesetRootJson(value) && !isTilesetJsonName(name)) return null;
    if (isGeorefTilesetRootJson(value)) {
        return { kind: 'georef-tileset', message: TILESET_HINT_GEOREF };
    }
    return { kind: '3dtiles', message: TILESET_HINT_GENERIC };
}

/**
 * 三维模型（GLB/GLTF）在二维视图的提示。
 * @returns 提示对象
 */
export function describe3DModelHint(): ThreeDOnlyDataHint {
    return { kind: 'gltf', message: GLTF_HINT };
}

/**
 * 构造带稳定 code 的导入错误，供公共导入管线归一化与 UI 展示。
 * @param hint 三维专用数据提示
 * @returns 带 code / userMessage 的 Error
 */
export function createThreeDOnlyError(hint: ThreeDOnlyDataHint): Error & { code: string; userMessage: string } {
    return Object.assign(new Error(hint.message), {
        code: THREE_D_ONLY_ERROR_CODE,
        userMessage: hint.message,
    });
}
