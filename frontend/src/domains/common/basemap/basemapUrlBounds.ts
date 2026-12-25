/**
 * 底图 URL 编号边界常量（纯数值，零依赖）。
 *
 * 供入口路由守卫与 useUrlParamStore 校验 URL 参数 `l` 使用，避免首屏入口为读取
 * 两个整数边界而静态引入 44 kB 的 basemapPresets.ts 定义表。
 * 与 ALL_BASEMAP_PRESETS 的一致性由 frontend/scripts/check-basemap-catalog.mjs
 * 与单测共同校验，禁止手工偏离。
 */
export const DEFAULT_BASEMAP_URL_LAYER_NUMBER = 29;
export const MAX_URL_LAYER_NUMBER = 294;
