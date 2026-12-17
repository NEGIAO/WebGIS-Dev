/**
 * terrainHelper.ts
 * 统一地形 Provider 检测工具
 *
 * 解决 ArcGISTiledElevationTerrainProvider 没有 availability 属性
 * 导致被误判为"无地形"的问题。
 */

/**
 * 判断 terrainProvider 是否提供了真实的高程数据
 *
 * 三种地形 provider 对比：
 * - CesiumTerrainProvider (Ion)：有 availability 属性 ✓
 * - GeoTerrainProvider (天地图自定义)：有 availability 属性 ✓
 * - ArcGISTiledElevationTerrainProvider：无 availability，但有 requestWaterMask/requestVertexNormals
 * - EllipsoidTerrainProvider（默认无地形）：无 availability、无 requestWaterMask
 *
 * @param provider - viewer.terrainProvider
 * @returns true 表示有可用高程数据，false 表示椭球平面（无高程）
 */
export function hasRealTerrain(provider: any): boolean {
    if (!provider) return false;

    // 显式排除 EllipsoidTerrainProvider（部分版本/mock 可能挂载占位属性）
    if (provider.constructor?.name === 'EllipsoidTerrainProvider') return false;

    // 有 availability 属性 → 一定是真实地形（CesiumTerrainProvider / GeoTerrainProvider）
    if (provider.availability) return true;

    // 有 requestWaterMask 或 requestVertexNormals → ArcGISTiledElevationTerrainProvider
    if (provider.requestWaterMask !== undefined || provider.requestVertexNormals !== undefined) return true;

    // 其他情况视为无地形（EllipsoidTerrainProvider）
    return false;
}
