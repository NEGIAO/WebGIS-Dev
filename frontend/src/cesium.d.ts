/**
 * cesium.d.ts — Cesium 官方 TypeScript 类型桥接与 shim 扩展声明
 *
 * 运行时 Cesium 通过 CDN + `cesium-shim.ts` 惰性加载（Vite alias: `cesium -> ./src/cesium-shim.ts`），
 * 编译期通过 `devDependencies` 安装的 `cesium@^1.146.0` 官方 `Source/Cesium.d.ts` 提供全量强类型，
 * 本文件仅补充 `cesium-shim.ts` 额外导出的 CDN 加载原语与 `import Cesium from 'cesium'` 默认命名空间。
 */
import type * as CesiumNS from 'cesium';

declare module 'cesium' {
    // Shim 运行时加载控制导出（见 src/cesium-shim.ts）
    export const cesiumReady: Promise<void>;
    export function ensureCesiumLoaded(): Promise<void>;
    export const CESIUM_BASE_URL: string;
    export function getActiveCesiumBaseUrl(): string;

    // 默认导出（cesium-shim 的默认导出为 window.Cesium Proxy，供 import Cesium from 'cesium' 使用）
    const _default: typeof CesiumNS;
    export default _default;
}
