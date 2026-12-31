/**
 * GISCommander - Agent-facing GIS tool facade.
 *
 * It owns geocoding and fixed tool-to-command mappings while all map mutations
 * go through MapCommandBus. No arbitrary URL or command path is exposed.
 */

import { apiAddressGeocode, apiReverseGeocodeWithFallback, apiWeather } from '@/api/index';
import { geocodeTool, reverseGeocodeTool } from '@common/chat/agent/agentGeocodingTools';

/**
 * @param {Object} deps
 * @param {Object} deps.commandBus 地图命令总线
 * @param {Function} [deps.getMapContext] 返回当前地图上下文快照（含 center），
 *   用于「附近的餐馆」这类需要圆心的周边检索；缺省时该类查询退化为文本检索。
 */
export interface GISCommanderDeps {
    /** 地图命令总线（所有地图变更都经它下发） */
    commandBus?: any;
    /** 返回当前地图上下文快照（含 center），用于「附近的餐馆」这类周边检索 */
    getMapContext?: () => any;
    /**
     * 只读图层清单（V3.7.9）。由宿主注入，聚合 2D 受管图层与 3D 图层记录；
     * 缺失时 `list_layers` / `get_layer_info` 返回结构化失败，不谎报空列表。
     */
    getLayers?: () => Array<Record<string, any>>;
    /**
     * 只读测量结果（V3.7.9 引入，V3.7.10 补齐 2D）。
     * 2D 与 3D 均有落库，返回值带 `view` 说明来源引擎。
     */
    getMeasureResult?: () => Record<string, any>;
    /**
     * 罗盘控制（V3.7.10）：由宿主注入，因为罗盘属于独立 store 域。
     * 缺失时 enable_compass 返回结构化不可用，而不是静默失败。
     */
    compassEnable?: (params?: any) => Promise<any>;
    /** AI 影像地理重建 Skill 工具集合（由宿主注入，纯前端执行） */
    georefTools?: {
        inspectGeorefPipeline: (params?: any) => Promise<any>;
        runGeorefPipeline: (params?: any, ctx?: any) => Promise<any>;
        resumeGeorefPipeline: (params?: any, ctx?: any) => Promise<any>;
        exportGeorefRasterById: (rasterId: string) => Promise<any>;
    };
}

export function createGISCommander({
    commandBus,
    getMapContext,
    getLayers,
    getMeasureResult,
    compassEnable,
    georefTools,
}: GISCommanderDeps = {}) {
    /**
     * 当前视图中心所在城市（用于文本检索的 city 限定），按约 1km 网格缓存。
     *
     * 必须声明在工厂作用域而非 searchAndZoom 内部：放在函数体内时每次调用都会重建，
     * 而单次调用里 resolveCurrentCity() 最多执行一次，缓存永远不会命中（等于没有）。
     */
    function getErrorMessage(error: unknown, fallback = 'unknown'): string {
        if (error instanceof Error && error.message) return error.message;
        if (typeof error === 'object' && error !== null && 'message' in error) {
            const msg = (error as { message?: unknown }).message;
            if (typeof msg === 'string' && msg) return msg;
        }
        return fallback;
    }

    function execute(command: string, params?: Record<string, any>) {
        if (!commandBus || typeof commandBus.execute !== 'function') {
            return Promise.resolve({
                success: false,
                code: 'MAP_COMMAND_BUS_NOT_READY',
                command,
                message: 'Map command bus is not ready',
            });
        }
        return commandBus.execute(command, params || {});
    }

    function setMapView(params: any = {}) {
        return execute('setMapView', params);
    }

    function setViewCenter(params: any = {}) {
        return execute('setViewCenter', params);
    }

    function setCameraOrientation(params: any = {}) {
        return execute('setCameraOrientation', params);
    }

    function zoomToExtent(params: any = {}) {
        return execute('zoomToExtent', params);
    }

    /**
     * 搜索地名并缩放到目标位置。
     *
     * @param {Object} params
     * @param {string} params.query - 地名、地址或 POI
     * @param {string} [params.city=''] - 城市限定（仅 Amap 生效）
     * @param {number} [params.zoom=DEFAULT_SEARCH_ZOOM] - 目标缩放级别（单源见 @common/utils/mapDefaults）
     * @param {'auto'|'amap'|'nominatim'} [params.engine='auto'] - 地理编码引擎：
     *   - 'auto': 优先 Amap（国内），无结果时降级到 Nominatim（国际）
     *   - 'amap': 强制使用高德（仅国内有效）
     *   - 'nominatim': 强制使用 Nominatim（国际地名推荐）
     * @returns {Promise<Object>}
     */
    let searchAndZoomPromise: Promise<ReturnType<(typeof import('./gisCommanderSearch'))['createSearchAndZoomHandler']>> | null = null;
    async function searchAndZoom(params: any = {}) {
        if (!searchAndZoomPromise) {
            searchAndZoomPromise = import('./gisCommanderSearch').then(({ createSearchAndZoomHandler }) =>
                createSearchAndZoomHandler({
                    getMapContext,
                    execute,
                    addSearchResultLayer: (layerParams) => addSearchResultLayer(layerParams),
                }),
            );
        }
        const handler = await searchAndZoomPromise;
        return handler(params);
    }

    function switchBasemap(params: any = {}) {
        return execute('switchBasemap', params);
    }

    // ────────────────── 图层管理（V3.7.9） ──────────────────

    /** 读取宿主注入的图层清单；宿主未提供时返回 null 由调用方判定失败 */
    function readLayers(): Array<Record<string, any>> | null {
        if (typeof getLayers !== 'function') return null;
        try {
            return getLayers() || [];
        } catch (error: unknown) {
            console.warn(`[GISCommander] 图层清单读取失败：${getErrorMessage(error)}`);
            return null;
        }
    }

    /**
     * 读取当前地图状态（引擎、中心、缩放/相机、底图、图层计数）。
     * 纯读，不改画布，因此不走 commandBus。
     *
     * @param {Object} params
     * @param {boolean} [params.includeLayerNames=false] - 是否附带图层名称清单（图层多时会变长）
     */
    function getMapState({ includeLayerNames = false } = {} as { includeLayerNames?: boolean }) {
        const context = typeof getMapContext === 'function' ? getMapContext() : null;
        if (!context) {
            return {
                success: false,
                code: 'MAP_CONTEXT_UNAVAILABLE',
                message: 'Map context is not available yet',
            };
        }

        const layers = readLayers();
        const list = layers || [];
        const cameraHeight = Number(context?.cesium?.cameraHeight);

        return {
            success: true,
            code: 'OK',
            message: `${context.view === 'cesium' ? '3D' : '2D'} 视图，当前图层 ${
                layers ? list.length : '未知'
            } 个`,
            view: context.view,
            center: context.center,
            zoom: Number.isFinite(Number(context?.ol?.zoom)) ? Number(context.ol.zoom) : null,
            camera: Number.isFinite(cameraHeight)
                ? {
                      height: cameraHeight,
                      heading: context.cesium.heading,
                      pitch: context.cesium.pitch,
                      roll: context.cesium.roll,
                  }
                : null,
            basemap: context.basemap || null,
            layerCount: layers ? list.length : null,
            visibleLayerCount: layers ? list.filter((l) => l?.visible !== false).length : null,
            ...(includeLayerNames ? { layerNames: list.map((l) => l?.name).filter(Boolean) } : {}),
        };
    }

    /**
     * 列出可被操作的图层（只读）。
     *
     * @param {Object} params
     * @param {'all'|'ol'|'cesium'} [params.engine='all'] - 按引擎过滤
     * @param {boolean} [params.visibleOnly=false] - 仅返回可见图层
     * @param {string} [params.keyword=''] - 按名称/id 模糊匹配
     * @param {number} [params.limit=50] - 返回条数上限（1~200），超出部分用 total 提示
     */
    function listLayers({
        engine = 'all',
        visibleOnly = false,
        keyword = '',
        limit = 50,
    } = {} as { engine?: string; visibleOnly?: boolean; keyword?: string; limit?: number }) {
        const layers = readLayers();
        if (!layers) {
            return {
                success: false,
                code: 'LAYER_LIST_UNAVAILABLE',
                message: 'Layer listing is not available in the current runtime',
            };
        }

        let filtered = layers;
        if (engine === 'ol' || engine === 'cesium') {
            filtered = filtered.filter((l) => l?.engine === engine);
        }
        if (visibleOnly) {
            filtered = filtered.filter((l) => l?.visible !== false);
        }
        const kw = String(keyword || '').trim().toLowerCase();
        if (kw) {
            filtered = filtered.filter(
                (l) =>
                    String(l?.name || '').toLowerCase().includes(kw) ||
                    String(l?.id || '').toLowerCase().includes(kw),
            );
        }

        const total = filtered.length;
        const cap = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Number(limit))) : 50;
        return {
            success: true,
            code: 'OK',
            message: `共 ${total} 个图层${total > cap ? `，返回前 ${cap} 个` : ''}`,
            total,
            returned: Math.min(total, cap),
            truncated: total > cap,
            layers: filtered.slice(0, cap),
        };
    }

    /**
     * 读取单个图层的详情（只读）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id（`list_layers` 返回的 id 或 rawId）
     */
    function getLayerInfo({ layerId } = {} as { layerId?: string }) {
        const id = String(layerId || '').trim();
        if (!id) {
            return { success: false, code: 'INVALID_ARGUMENT', message: 'layerId is required' };
        }
        const layers = readLayers();
        if (!layers) {
            return {
                success: false,
                code: 'LAYER_LIST_UNAVAILABLE',
                message: 'Layer listing is not available in the current runtime',
            };
        }
        const hit = layers.find((l) => l?.id === id || l?.rawId === id);
        if (!hit) {
            return {
                success: false,
                code: 'LAYER_NOT_FOUND',
                message: `No layer matches id "${id}"`,
            };
        }
        return { success: true, code: 'OK', message: `图层「${hit.name || hit.id}」详情已读取`, layer: hit };
    }

    /** 读取 3D 最近一次测量结果（只读） */
    function readMeasureResult() {
        if (typeof getMeasureResult !== 'function') {
            return {
                success: false,
                code: 'MEASURE_UNAVAILABLE',
                message: 'Measurement results are not available in the current runtime',
            };
        }
        try {
            return getMeasureResult() || {
                success: false,
                code: 'NO_MEASUREMENT',
                message: 'No measurement result recorded yet',
            };
        } catch (error: unknown) {
            return {
                success: false,
                code: 'MEASURE_UNAVAILABLE',
                message: `Failed to read measurement result: ${getErrorMessage(error)}`,
            };
        }
    }

    /**
     * 设置图层可见性（走 commandBus）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     * @param {boolean} params.visible - 目标可见性
     */
    async function setLayerVisibility(params: any = {}) {
        const result = await execute('setLayerVisibility', params);
        if (result?.success && !result.message) {
            result.message = `图层「${result.layerId}」已${result.visible ? '显示' : '隐藏'}`;
        }
        return result;
    }

    /**
     * 设置图层透明度（走 commandBus）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     * @param {number} params.opacity - 0~1
     */
    async function setLayerOpacity(params: any = {}) {
        const result = await execute('setLayerOpacity', params);
        if (result?.success && !result.message) {
            const pct = Math.round(Number(result.opacity ?? params?.opacity ?? 0) * 100);
            result.message = `图层「${result.layerId}」透明度已设为 ${pct}%`;
        }
        return result;
    }

    /**
     * 缩放到指定图层范围（走 commandBus）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     */
    async function zoomToLayer(params: any = {}) {
        const result = await execute('zoomToLayer', params);
        if (result?.success && !result.message) {
            result.message = `已缩放到图层「${result.layerId}」范围`;
        }
        return result;
    }

    /** 修改已注册图层/要素符号，经固定地图总线进入统一表达事务。 */
    function setLayerStyle(params: Record<string, unknown> = {}) {
        return execute('setLayerStyle', params);
    }

    /** 修改标注显隐与外观，不组装引擎对象或执行文本脚本。 */
    function setLayerLabel(params: Record<string, unknown> = {}) {
        return execute('setLayerLabel', params);
    }

    /**
     * 单独显示指定图层（隐藏其余用户图层，走 commandBus；仅 2D）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     */
    async function soloLayer(params: any = {}) {
        const result = await execute('soloLayer', params);
        if (result?.success && !result.message) {
            const hidden = Array.isArray(result.hiddenLayers) ? result.hiddenLayers : [];
            result.message = hidden.length
                ? `已只显示图层「${result.layerId}」，隐藏了 ${hidden.length} 个图层：${hidden.join('、')}`
                : `已只显示图层「${result.layerId}」`;
        }
        return result;
    }

    /**
     * 删除图层（不可撤销，走 commandBus）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     */
    async function removeLayer(params: any = {}) {
        const result = await execute('removeLayer', params);
        if (result?.success && !result.message) {
            const name = result.name || result.layerId;
            const count = Number(result.featureCount ?? 0);
            // 3D 场景未挂载时只删了记录，数据源可能残留在 dataSources 里，必须说明
            const sceneNote =
                result.sceneApplied === false ? '（3D 场景未挂载，仅移除了图层记录，场景数据可能残留）' : '';
            result.message = `已删除图层「${name}」${count > 0 ? `（${count} 个要素）` : ''}${sceneNote}`;
        }
        return result;
    }

    /**
     * 导出图层要素为 GeoJSON 文本（不写文件，走 commandBus；支持 2D 与 3D 矢量图层）。
     * @param {Object} params
     * @param {string} params.layerId - 图层 id
     * @param {number} [params.limit=500] - 最大返回要素数（1~2000）
     */
    async function exportLayerGeoJson(params: any = {}) {
        const result = await execute('exportLayerGeoJson', params);
        if (result?.success && !result.message) {
            const total = Number(result.featureCount ?? 0);
            const returned = Number(result.returnedFeatures ?? 0);
            result.message = result.truncated
                ? `图层「${result.layerName || result.layerId}」共 ${total} 个要素，已返回前 ${returned} 个（已截断）`
                : `图层「${result.layerName || result.layerId}」共 ${returned} 个要素，已全部返回`;
        }
        return result;
    }

    /** 导出 GeoTIFF 栅格（支持暂存 rasterId 或已加载 2D/3D 图层 layerId）。 */
    async function exportLayerTif(params: any = {}) {
        const rasterId = String(params?.rasterId || '').trim();
        if (rasterId) {
            if (!georefTools?.exportGeorefRasterById) {
                return { success: false, code: 'GEOREF_TOOLS_UNAVAILABLE', message: '当前会话尚未挂载影像重建导出工具' };
            }
            return georefTools.exportGeorefRasterById(rasterId);
        }
        return execute('exportLayerTif', params);
    }

    function inspectGeorefPipeline(params: any = {}) {
        if (!georefTools?.inspectGeorefPipeline) {
            return Promise.resolve({ success: false, code: 'GEOREF_TOOLS_UNAVAILABLE', message: '当前会话尚未挂载 AI 影像重建工具' });
        }
        return georefTools.inspectGeorefPipeline(params);
    }

    function runGeorefPipeline(params: any = {}, execCtx?: any) {
        if (!georefTools?.runGeorefPipeline) {
            return Promise.resolve({ success: false, code: 'GEOREF_TOOLS_UNAVAILABLE', message: '当前会话尚未挂载 AI 影像重建工具' });
        }
        return georefTools.runGeorefPipeline(params, execCtx);
    }

    function resumeGeorefPipeline(params: any = {}, execCtx?: any) {
        if (!georefTools?.resumeGeorefPipeline) {
            return Promise.resolve({ success: false, code: 'GEOREF_TOOLS_UNAVAILABLE', message: '当前会话尚未挂载 AI 影像重建工具' });
        }
        return georefTools.resumeGeorefPipeline(params, execCtx);
    }

    /**
     * 把搜索命中的地点作为图层落到 TOC（符号化沿用各引擎的默认样式）。
     *
     * 刻意不做成独立的 LLM 工具：落图是 search_and_zoom 的附带效果，
     * 让模型自己决定「要不要建图层」只会多一轮 token，还容易漏。
     *
     * @param {Object} params
     * @param {string} params.name - 图层名（通常为地址或 POI 名）
     * @param {number} params.lng - WGS-84 经度
     * @param {number} params.lat - WGS-84 纬度
     * @param {string} [params.address] - 可选地址说明，写入要素属性
     * @returns {Promise<Object>}
     */
    function addSearchResultLayer(params: any = {}) {
        return execute('addSearchResultLayer', params);
    }

    /**
     * 查询中国境内城市的天气（实况 / 多日预报）。
     *
     * 与其它工具不同，本方法只读外部数据、不改动画布状态，因此**不走 MapCommandBus**，
     * 而是直接复用天气模块既有的解析链路，保证 Agent 与天气面板拿到同一份归一化结果：
     *   城市名 → 正地理编码取 adcode → 取不到时用逆地理编码兜底。
     * 高德天气接口只接受 6 位 adcode，不接受城市名，故这一步不可省。
     *
     * @param {Object} params
     * @param {string} [params.city=''] - 城市名或「省+市/区县」全称
     * @param {string} [params.adcode=''] - 6 位行政区划编码，与 city 二者至少其一
     * @param {'base'|'all'} [params.type='base'] - base=实况，all=未来 4 天预报
     * @returns {Promise<Object>} 结构化结果，失败时返回 success:false + code
     */
    async function getWeather({ city = '', adcode = '', type = 'base' } = {}) {
        const normalizedType = type === 'all' ? 'all' : 'base';
        const requestedCity = String(city || '').trim();
        let resolvedAdcode = String(adcode || '').trim();

        // 1) adcode 缺失时由城市名反解
        if (!/^\d{6}$/.test(resolvedAdcode)) {
            if (!requestedCity) {
                return {
                    success: false,
                    code: 'INVALID_ARGUMENT',
                    message: 'Missing both city and adcode: at least one is required to query weather',
                };
            }

            try {
                const geocodeResponse = await apiAddressGeocode(requestedCity, requestedCity, {
                    silent: true,
                });
                const geocode = geocodeResponse?.data || null;
                resolvedAdcode = String(geocode?.adcode || '').trim();

                // 正地理编码偶尔只回坐标不回 adcode，此时用逆地理编码补齐
                if (
                    !/^\d{6}$/.test(resolvedAdcode) &&
                    Number.isFinite(geocode?.lng) &&
                    Number.isFinite(geocode?.lat)
                ) {
                    const reverseResponse = await apiReverseGeocodeWithFallback(
                        geocode.lng,
                        geocode.lat,
                        { silent: true },
                    );
                    resolvedAdcode = String(reverseResponse?.data?.adcode || '').trim();
                }
            } catch (error: unknown) {
                return {
                    success: false,
                    code: 'GEOCODE_FAILED',
                    message: `Failed to resolve "${requestedCity}" to an adcode: ${getErrorMessage(error, 'geocoding service error')}`,
                };
            }
        }

        if (!/^\d{6}$/.test(resolvedAdcode)) {
            return {
                success: false,
                code: 'ADCODE_NOT_FOUND',
                message: `Could not resolve "${requestedCity}" to a 6-digit adcode; ask the user for a more specific Chinese city/district name or a 6-digit adcode`,
            };
        }

        // 2) 查询天气。getWeather 内部已做 infocode 归类与归一化，失败会 throw
        try {
            const response = await apiWeather(resolvedAdcode, normalizedType);
            const payload = response?.data || null;
            const live = payload?.live || null;
            const forecastCasts = Array.isArray(payload?.forecast?.casts)
                ? payload.forecast.casts
                : [];

            const displayCity =
                String(payload?.city || '').trim() || requestedCity || resolvedAdcode;

            // 只回传 LLM 可读所需字段，raw 不上行（体积大且含 infocode 噪音）
            const weather = {
                city: displayCity,
                province: String(payload?.province || '').trim(),
                adcode: String(payload?.adcode || resolvedAdcode),
                type: normalizedType,
                live: live
                    ? {
                          weather: live.weather,
                          temperature: live.temperature,
                          humidity: live.humidity,
                          windDirection: live.windDirection,
                          windPower: live.windPowerText,
                          reportTime: live.reportTime,
                      }
                    : null,
                forecast: forecastCasts.slice(0, 4).map((cast) => ({
                    date: cast.date,
                    week: cast.week,
                    dayWeather: cast.dayWeather,
                    nightWeather: cast.nightWeather,
                    dayTemp: cast.dayTemp,
                    nightTemp: cast.nightTemp,
                    dayWind: cast.dayWind,
                    dayPower: cast.dayPowerText,
                })),
            };

            let message;
            if (normalizedType === 'all') {
                const brief = weather.forecast
                    .map((cast) => `${cast.date} ${cast.dayWeather} ${cast.dayTemp}~${cast.nightTemp}℃`)
                    .join('；');
                message = brief
                    ? `${displayCity} 未来 ${weather.forecast.length} 天预报：${brief}`
                    : `${displayCity} 未返回预报数据`;
            } else {
                message = live
                    ? `${displayCity} 实况：${live.weather} ${live.temperature}℃，湿度 ${live.humidity}%，${live.windDirection}风 ${live.windPowerText}（${live.reportTime}）`
                    : `${displayCity} 未返回实况数据`;
            }

            return {
                success: Boolean(live || weather.forecast.length > 0),
                code: 'WEATHER_OK',
                message,
                weather,
            };
        } catch (error: unknown) {
            return {
                success: false,
                code: 'WEATHER_QUERY_FAILED',
                message: `Weather query failed for adcode ${resolvedAdcode}: ${getErrorMessage(error, 'upstream service error')}`,
            };
        }
    }

    /**
     * 经纬度 → 具体地名（V3.7.10，只读）。
     * 实现独立封装在 chat/agent/agentGeocodingTools.ts，门面只做转发，
     * 与 getWeather 同属「读外部数据」类，不进 MapCommandBus。
     */
    function reverseGeocode(params: any = {}) {
        return reverseGeocodeTool(params);
    }

    /** 地名/地址/POI → WGS-84 坐标（V3.7.10，只读，不定位） */
    function geocode(params: any = {}) {
        return geocodeTool(params);
    }

    /**
     * 在当前地图中心启用罗盘（V3.7.10）。
     * 实现由宿主注入，避免 command-bus 反向依赖 compass store。
     */
    function enableCompass(params: any = {}) {
        if (typeof compassEnable !== 'function') {
            return Promise.resolve({
                success: false,
                code: 'COMPASS_CONTROL_UNAVAILABLE',
                message: '当前会话尚未挂载罗盘控制器，无法启用罗盘',
            });
        }
        return compassEnable(params);
    }

    function dispose() {}

    return {
        setMapView,
        setViewCenter,
        setCameraOrientation,
        zoomToExtent,
        searchAndZoom,
        switchBasemap,
        addSearchResultLayer,
        getWeather,
        // 双向地理编码（V3.7.10）：只读，不改画布
        reverseGeocode,
        geocode,
        // 罗盘控制（V3.7.10）
        enableCompass,
        // 只读图层与测量（V3.7.9）
        getMapState,
        listLayers,
        getLayerInfo,
        readMeasureResult,
        // 图层变更（V3.7.9，经 commandBus）
        setLayerVisibility,
        setLayerOpacity,
        setLayerStyle,
        setLayerLabel,
        zoomToLayer,
        soloLayer,
        exportLayerGeoJson,
        exportLayerTif,
        inspectGeorefPipeline,
        runGeorefPipeline,
        resumeGeorefPipeline,
        removeLayer,
        dispose,
    };
}

/**
 * @typedef {Object} GISCommanderAPI
 * @property {Function} setMapView
 * @property {Function} setViewCenter
 * @property {Function} setCameraOrientation
 * @property {Function} zoomToExtent
 * @property {Function} searchAndZoom
 * @property {Function} switchBasemap
 * @property {Function} addSearchResultLayer
 * @property {Function} getWeather
 * @property {Function} reverseGeocode
 * @property {Function} geocode
 * @property {Function} enableCompass
 * @property {Function} dispose
 */

