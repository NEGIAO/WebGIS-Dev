/**
 * 功能名称：用户定位 composable（GPS + IP 双通道，含竞态取消与错误分类）
 * 日    期：2026/11/13
 *
 * 纯几何估算 / URL 标记 / 开发者开关见 ./userLocationMath；
 * 本文件负责地图实例交互、定位请求编排与消息提示。
 */
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import CircleGeom from 'ol/geom/Circle';
import type Map from 'ol/Map';
import type VectorSource from 'ol/source/Vector';
import { fromLonLat } from 'ol/proj';
import { onBeforeUnmount, type Ref } from 'vue';
import { apiAddressGeocode, apiIpCountry, apiLocationReverse } from '@/api';
import { notifyQuotaExhausted } from '@/api/quotaNotice';
import { useMessage } from '@common/shell/useMessage';
import { saveUserPositionToCache } from '@common/map-view/services/userPositionCache';
import { setGlobalUserLocationContext } from '@common/map-view/services/userLocationContext';
import { fetchIpLocationCandidate, normalizeIpExtentToWgs84 } from '@common/map-view/services/autoLocationMark';
import {
    estimateExtentAccuracyMeters,
    getExtentCenter,
    isCoordinateInChina,
    markLocationSuccessFlagInUrl,
    resolveDeveloperModeSwitches,
    toDisplayAccuracyMeters,
} from './userLocationMath';

export { normalizeIpExtentToWgs84 };

/** GPS 定位结果 */
export interface GpsPosition {
    lon: number;
    lat: number;
    accuracy: number;
}

/** 参与优选的定位候选（GPS / IP 统一形状） */
export interface LocationCandidate {
    source: 'gps' | 'ip';
    lon: number;
    lat: number;
    accuracyMeters: number;
    raw?: GpsPosition;
    ipResult?: any;
}

/** 用户位置图层同步载荷（供宿主登记/更新 TOC 托管图层） */
export interface UserLocationSyncPayload {
    source: 'gps' | 'ip' | 'unknown';
    lon: number;
    lat: number;
    accuracyMeters: number;
    address?: string;
    features: Feature[];
    ipResult?: any;
    /** 仅元数据更新（如逆地理地址补齐），无需重设要素与样式 */
    metadataOnly?: boolean;
}

/** useUserLocation 宿主依赖 */
export interface UseUserLocationOptions {
    /** OL 地图实例（响应式） */
    mapInstance: Ref<Map | null>;
    /** 用户位置图层 VectorSource（写入精度圈 + 点位要素） */
    userLocationSource: VectorSource;
    /** 是否国内（响应式） */
    isDomestic: Ref<boolean>;
    /** 视口适配回调（由宿主提供），缺省视为适配失败 */
    fitToLonLatExtent?: ((extent: number[], options?: Record<string, unknown>) => any) | null;
    /** 位置要素写入后同步到 TOC 的回调（由宿主提供） */
    onLocationSynced?: ((payload: UserLocationSyncPayload) => void) | null;
}

/** 自动定位询问用户是否移动视图的倒计时时长（ms） */
export const LOCATION_MOVE_CONFIRM_TIMEOUT_MS = 3000;

/** 定位视图移动参数 */
const GPS_LOCATE_ZOOM = 18;
const IP_LOCATE_ZOOM = 11;
const LOCATE_ANIMATE_DURATION_MS = 1000;

export function useUserLocation({
    mapInstance,
    userLocationSource,
    isDomestic,
    fitToLonLatExtent = null,
    onLocationSynced = null,
}: UseUserLocationOptions) {
    const message = useMessage();
    // [Fix] 实例级 AbortController，避免多个 composable 实例互相取消
    let activeLocateController: AbortController | null = null;

    onBeforeUnmount(() => {
        if (activeLocateController) {
            activeLocateController.abort();
            activeLocateController = null;
        }
    });

    async function detectIPLocale(options: { silent?: boolean } = {}): Promise<{ isDomestic: boolean }> {
        const { silent = false } = options || {};

        try {
            // V3.7.6：不再前端预取公网 IP——生产环境后端经 XFF 反代头取真实公网 IP，
            // 本地直连开发时 IP 国别判定退化为 unknown 属预期。

            const response = await apiIpCountry('');
            const data: any = response?.data || {};
            const cc = data.country || data.country_code || data.country_name;
            const isDom =
                typeof cc === 'string' &&
                (cc.toString().toUpperCase().includes('CN') ||
                    cc.toString().toLowerCase().includes('china'));
            isDomestic.value = isDom;
            return { isDomestic: isDom };
        } catch (e: any) {
            // 国内外判定是辅助逻辑，失败时静默处理（不弹 toast），避免首屏加载时干扰用户
            if (!silent) {
                console.warn('[detectIPLocale] 国内外判定失败:', e instanceof Error ? e.message : 'unknown');
            }
            isDomestic.value = false;
            return { isDomestic: false };
        }
    }

    async function zoomToUserCityByIp(ip = '', options: { silent?: boolean } = {}) {
        const { silent = false } = options || {};
        const { disableAmapIpLocation, devModeEnabled } = resolveDeveloperModeSwitches();
        const preferFreeService = disableAmapIpLocation || devModeEnabled;

        try {
            // V3.7.13：复用共享 IP 候选构造（与入口自动定位、buildIpCandidate 同源）
            const candidate = await fetchIpLocationCandidate(ip, preferFreeService);
            const location: any = candidate?.ipResult || null;
            if (!location?.ok) {
                if (!silent) {
                    message.warning(location?.errorMessage || 'IP 定位失败');
                }
                return { ...location, didFit: false, geocode: null, reverseGeocode: null };
            }

            if (location.adcode) {
                isDomestic.value = true;
            }

            const canFitExtent = Array.isArray(location.extent) && location.extent.length >= 4;
            if (!canFitExtent) {
                if (!silent) {
                    message.warning('IP 定位未返回可用的城市范围。');
                }
                return {
                    ...location,
                    didFit: false,
                    geocode: null,
                    reverseGeocode: null,
                };
            }

            const extentCoordSystem =
                location.coordSystem ?? (location.source === 'amap' ? 'gcj02' : null);
            const targetExtent = normalizeIpExtentToWgs84(location.extent, extentCoordSystem);
            const didFit =
                typeof fitToLonLatExtent === 'function'
                    ? fitToLonLatExtent(targetExtent, {
                          duration: 900,
                          padding: [90, 90, 90, 90],
                          maxZoom: 11,
                      })
                    : false;

            const cityText = String(location.city || '').trim();
            const provinceText = String(location.province || '').trim();
            const roughAddress = `${provinceText}${cityText}`.trim();
            let geocode: any = null;
            let reverseGeocode: any = null;

            if (roughAddress) {
                try {
                    const geocodeResponse: any = await apiAddressGeocode(roughAddress, cityText, {
                        silent: true,
                    });
                    geocode = geocodeResponse?.data || null;
                    if (geocode) {
                        // apiLocationReverse 统一接受 WGS-84 坐标（后端内部转换为 GCJ-02）
                        const reverseResponse: any = await apiLocationReverse(geocode.lng, geocode.lat, {
                            preferService: 'auto',
                            silent: true,
                        });
                        reverseGeocode = reverseResponse?.data || null;
                    }
                } catch {
                    // API 内部已通过消息系统提示，这里保持主流程可继续。
                }
            }

            if (didFit) {
                const estimatedAccuracy = toDisplayAccuracyMeters(
                    estimateExtentAccuracyMeters(targetExtent),
                );
                // [Fix] 当 geocode 失败时，使用已归一化到 WGS-84 的 IP extent 中心作为坐标回退
                const center = getExtentCenter(targetExtent);
                const encodedLocation = reverseGeocode
                    ? {
                          ...reverseGeocode,
                          adcode: String(location.adcode || ''),
                      }
                    : {
                          formattedAddress: roughAddress || `${location.city || ''}`,
                          province: provinceText,
                          city: cityText,
                          district: '',
                          township: '',
                          adcode: String(location.adcode || ''),
                          businessAreas: [],
                      };

                const globalLocationContext = setGlobalUserLocationContext({
                    lon: Number(geocode?.lng ?? center?.lon ?? 0),
                    lat: Number(geocode?.lat ?? center?.lat ?? 0),
                    accuracy: estimatedAccuracy,
                    accuracyMeters: estimatedAccuracy,
                    source: location.source || 'ip',
                    timestamp: Date.now(),
                    encodedLocation,
                });

                if (
                    globalLocationContext &&
                    (globalLocationContext.source === 'gps' || globalLocationContext.source === 'ip')
                ) {
                    markLocationSuccessFlagInUrl(globalLocationContext.source);
                }

                const cityLabel =
                    reverseGeocode?.city || location.city || location.province || '当前城市';
                const districtLabel = reverseGeocode?.district ? ` ${reverseGeocode.district}` : '';
                const formattedAddress = reverseGeocode?.formattedAddress
                    ? `（${reverseGeocode.formattedAddress}）`
                    : '';
                const serviceLabel = location.source === 'amap' ? '高德' : '免费定位';
                if (!silent) {
                    message.info(
                        `已使用 IP 定位（${serviceLabel}）：${cityLabel}${districtLabel}${formattedAddress}`,
                    );
                }
            } else {
                if (!silent) {
                    message.warning('IP 城市范围获取成功，但地图缩放失败。');
                }
            }

            return {
                ...location,
                didFit,
                geocode,
                reverseGeocode,
            };
        } catch (error: any) {
            if (!silent) {
                const errorMsg = error?.message || 'IP 定位请求失败';
                message.warning(errorMsg);
            }
            // 上方 message.warning 已提示用户,此处不再重复 console.error
            // console.error('[zoomToUserCityByIp] 错误:', error);
            return {
                ok: false,
                status: '0',
                city: '',
                province: '',
                adcode: '',
                extent: null,
                didFit: false,
                geocode: null,
                reverseGeocode: null,
                errorMessage: error?.message || '定位失败',
            };
        }
    }

    async function buildIpCandidate(ip = '', options: { disableAmapIpLocation?: boolean } = {}): Promise<LocationCandidate | null> {
        const { disableAmapIpLocation = false } = options || {};

        try {
            // V3.7.13：复用 services/autoLocationMark 的共享 IP 候选构造，
            // 该函数同时兼容后端旧 extent 返回与新 latitude/longitude 返回。
            // disableAmapIpLocation 语义是「跳过高德、改用免费 IP 服务」，不是禁用 IP 定位。
            const candidate = await fetchIpLocationCandidate(ip, disableAmapIpLocation);
            if (!candidate) return null;
            return {
                source: 'ip',
                lon: candidate.lon,
                lat: candidate.lat,
                accuracyMeters: candidate.accuracyMeters,
                ipResult: candidate.ipResult,
            };
        } catch (error: any) {
            if (error?.isQuotaExceeded) {
                throw error;
            }
            return null;
        }
    }

    /**
     * [Fix] GPS 定位，带错误分类和有意义的提示
     */
    function getCurrentLocation(enableHighAccuracy = true): Promise<GpsPosition> {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                const err: any = new Error('浏览器不支持定位功能');
                err.code = 'UNSUPPORTED';
                return reject(err);
            }

            navigator.geolocation.getCurrentPosition(
                (pos) =>
                    resolve({
                        lon: pos.coords.longitude,
                        lat: pos.coords.latitude,
                        accuracy: pos.coords.accuracy,
                    }),
                (err) => {
                    // [Fix] 分类 GPS 错误，给用户有意义的提示
                    const error: any = new Error(err.message);
                    switch (err.code) {
                        case 1: // PERMISSION_DENIED
                            error.code = 'PERMISSION_DENIED';
                            error.userMessage = '定位权限被拒绝，请在浏览器设置中允许定位';
                            break;
                        case 2: // POSITION_UNAVAILABLE
                            error.code = 'POSITION_UNAVAILABLE';
                            error.userMessage = '无法获取位置信息，可能处于室内或信号弱的环境';
                            break;
                        case 3: // TIMEOUT
                            error.code = 'TIMEOUT';
                            error.userMessage = 'GPS 定位超时，将使用 IP 定位';
                            break;
                        default:
                            error.code = 'UNKNOWN';
                            error.userMessage = 'GPS 定位失败';
                    }
                    reject(error);
                },
                { enableHighAccuracy, timeout: 5000, maximumAge: 60000 },
            );
        });
    }

    function moveViewToCandidate(selected: Pick<LocationCandidate, 'source' | 'lon' | 'lat' | 'ipResult'>): void {
        if (!mapInstance.value) return;

        // IP 定位优先按城市范围（GCJ-02 → WGS-84）适配视野；无范围时回退城市级 zoom 11
        if (
            selected.source === 'ip' &&
            Array.isArray(selected.ipResult?.extent) &&
            selected.ipResult.extent.length >= 4 &&
            typeof fitToLonLatExtent === 'function'
        ) {
            const rawExtent = selected.ipResult.extent.slice(0, 4).map((v: any) => Number(v));
            if (rawExtent.every((v: number) => Number.isFinite(v))) {
                const coordSystem =
                    selected.ipResult?.coordSystem ??
                    (selected.ipResult?.source === 'amap' ? 'gcj02' : null);
                const fitted = fitToLonLatExtent(
                    normalizeIpExtentToWgs84(rawExtent, coordSystem),
                    {
                        duration: LOCATE_ANIMATE_DURATION_MS,
                        padding: [90, 90, 90, 90],
                        maxZoom: IP_LOCATE_ZOOM,
                    },
                );
                if (fitted) return;
            }
        }

        const coord = fromLonLat([selected.lon, selected.lat]);
        const targetZoom = selected.source === 'ip' ? IP_LOCATE_ZOOM : GPS_LOCATE_ZOOM;
        mapInstance.value.getView()?.animate?.({
            center: coord,
            zoom: targetZoom,
            duration: LOCATE_ANIMATE_DURATION_MS,
        });
    }

    function requestMoveViewPermission(
        selected: LocationCandidate,
        detailText: string,
        signal: AbortSignal,
    ): Promise<boolean> {
        if (signal.aborted) return Promise.resolve(false);

        const sourceLabel = selected.source === 'gps' ? '系统定位' : 'IP定位';
        const promptText = `已获取${sourceLabel}（${detailText}）并加入图层列表，是否将视图移动到此处？`;

        return new Promise<boolean>((resolve) => {
            let settled = false;
            let promptId: any = null;

            const onAbort = () => {
                if (promptId != null) {
                    message.remove?.(promptId);
                }
                settle(false);
            };

            const settle = (allowed: boolean) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(allowed);
            };

            signal.addEventListener('abort', onAbort, { once: true });

            promptId = message.info(promptText, {
                duration: LOCATION_MOVE_CONFIRM_TIMEOUT_MS,
                strictDuration: true,
                closable: true,
                actions: [
                    {
                        label: '允许移动',
                        primary: true,
                        showCountdown: true,
                        onClick: () => settle(true),
                    },
                    {
                        label: '暂不',
                        onClick: () => settle(false),
                    },
                ],
                onClose: () => settle(false),
            });
        });
    }

    function updateUserPosition(
        pos: { lon: number; lat: number; accuracy?: number },
        animate = true,
        meta: {
            source?: 'gps' | 'ip' | 'unknown';
            accuracyMeters?: number;
            address?: string;
            ipResult?: any;
        } = {},
    ): { accuracyFeature: Feature; positionFeature: Feature } | null {
        if (!pos || !mapInstance.value) return null;
        const coord = fromLonLat([pos.lon, pos.lat]);
        const source = meta.source || 'unknown';
        const accuracyMeters = Number.isFinite(Number(meta.accuracyMeters))
            ? Number(meta.accuracyMeters)
            : Number(pos.accuracy || 30);
        const sourceLabel =
            source === 'gps' ? '系统定位' : source === 'ip' ? 'IP定位' : '用户定位';
        const layerTitle =
            source === 'gps'
                ? '我的位置（系统定位）'
                : source === 'ip'
                  ? '我的位置（IP定位）'
                  : '我的位置';

        saveUserPositionToCache(pos);

        const accuracyFeature = new Feature({
            geometry: new CircleGeom(coord, pos.accuracy || 30),
            type: 'accuracy',
            source: sourceLabel,
            accuracy_m: Math.round(accuracyMeters),
        });
        accuracyFeature.setId('user_location_accuracy');

        const positionFeature = new Feature({
            geometry: new Point(coord),
            type: 'position',
            name: layerTitle,
            source: sourceLabel,
            lon: Number(pos.lon.toFixed(6)),
            lat: Number(pos.lat.toFixed(6)),
            accuracy_m: Math.round(accuracyMeters),
            address: String(meta.address || '').trim(),
        });
        positionFeature.setId('user_location_point');

        userLocationSource.clear();
        userLocationSource.addFeature(accuracyFeature);
        userLocationSource.addFeature(positionFeature);

        onLocationSynced?.({
            source,
            lon: pos.lon,
            lat: pos.lat,
            accuracyMeters,
            address: String(meta.address || '').trim(),
            features: [accuracyFeature, positionFeature],
            ipResult: meta.ipResult,
        });

        if (animate && mapInstance.value) {
            if (source === 'ip') {
                moveViewToCandidate({
                    source: 'ip',
                    lon: pos.lon,
                    lat: pos.lat,
                    ipResult: meta.ipResult,
                });
            } else {
                mapInstance.value.getView().animate({
                    center: coord,
                    zoom: GPS_LOCATE_ZOOM,
                    duration: LOCATE_ANIMATE_DURATION_MS,
                });
            }
        }

        return { accuracyFeature, positionFeature };
    }

    async function zoomToUser(
        options: { animate?: boolean; silent?: boolean; confirmBeforeMove?: boolean } = {},
    ) {
        const { animate = true, silent = false, confirmBeforeMove = false } = options || {};
        const { disableAmapIpLocation } = resolveDeveloperModeSwitches();

        // [Fix] 取消上一次进行中的定位请求，防止竞态
        if (activeLocateController) {
            activeLocateController.abort();
        }
        const controller = new AbortController();
        activeLocateController = controller;
        const { signal } = controller;

        try {
            // V3.7.6：不再前端预取公网 IP，高德 IP 定位由后端经 XFF 取真实公网 IP

            // [Fix] GPS 定位：带超时和错误分类
            const gpsTask = getCurrentLocation(true)
                .then((pos): LocationCandidate => ({
                    source: 'gps',
                    lon: Number(pos.lon),
                    lat: Number(pos.lat),
                    accuracyMeters: Number.isFinite(Number(pos.accuracy))
                        ? Math.max(1, Number(pos.accuracy))
                        : 25,
                    raw: pos,
                }))
                .catch((err: any) : any => {
                    // [Fix] GPS 错误分类提示（非静默）
                    if (!silent && err?.userMessage && err.code !== 'TIMEOUT') {
                        message.warning(err.userMessage);
                    }
                    return null;
                });

            const ipTask = buildIpCandidate('', { disableAmapIpLocation }).catch((error: any) : any => {
                if (error?.isQuotaExceeded) throw error;
                return null;
            });

            // [Fix] Promise.allSettled：GPS 和 IP 互不阻塞，任一失败不影响另一个
            const [gpsResult, ipResult] = await Promise.allSettled([gpsTask, ipTask]);

            if (signal.aborted) return null;

            const gpsCandidate: LocationCandidate | null =
                gpsResult.status === 'fulfilled' ? gpsResult.value : null;
            const ipCandidate: LocationCandidate | null =
                ipResult.status === 'fulfilled' ? ipResult.value : null;

            // 如果 IP 抛出了配额用完的错误，向上层传递
            if (ipResult.status === 'rejected' && ipResult.reason?.isQuotaExceeded) {
                throw ipResult.reason;
            }

            const candidates = [gpsCandidate, ipCandidate].filter(
                (item): item is LocationCandidate =>
                    !!item &&
                    Number.isFinite(item.lon) &&
                    Number.isFinite(item.lat) &&
                    Number.isFinite(item.accuracyMeters),
            );

            if (!candidates.length) {
                if (!silent) {
                    message.error('定位失败：系统定位与 IP 定位均不可用。', {
                        closable: true,
                        duration: 6000,
                    });
                }
                return null;
            }

            const selected = candidates.reduce<LocationCandidate | null>((best, current) => {
                if (!best) return current;
                return current.accuracyMeters < best.accuracyMeters ? current : best;
            }, null);

            if (!selected) {
                if (!silent) {
                    message.error('定位失败：未能选择有效定位结果。', {
                        closable: true,
                        duration: 6000,
                    });
                }
                return null;
            }

            if (signal.aborted) return null;

            const fallbackAddress =
                selected.source === 'ip'
                    ? `${selected.ipResult?.province || ''}${selected.ipResult?.city || ''}`.trim()
                    : '';
            const initialDetailText =
                fallbackAddress || `${selected.lon.toFixed(6)}, ${selected.lat.toFixed(6)}`;

            // 无论是否允许移动视图，均先写入地图源并同步到 TOC 显示
            const rendered = updateUserPosition(
                {
                    lon: selected.lon,
                    lat: selected.lat,
                    accuracy: toDisplayAccuracyMeters(selected.accuracyMeters),
                },
                false,
                {
                    source: selected.source,
                    accuracyMeters: selected.accuracyMeters,
                    address: fallbackAddress,
                    ipResult: selected.ipResult,
                },
            );

            if (selected.source === 'gps') {
                isDomestic.value = isCoordinateInChina(selected.lon, selected.lat);
            } else if (selected.ipResult?.adcode) {
                isDomestic.value = true;
            }

            // [Fix] 逆地理编码：带独立超时（8s），与用户询问并行执行，不拖慢 3s 提示出现
            const reverseTask = (async () => {
                try {
                    const reverseController = new AbortController();
                    const reverseTimeout = setTimeout(() => reverseController.abort(), 8000);
                    const onLocateAbort = () => reverseController.abort();
                    signal.addEventListener('abort', onLocateAbort, { once: true });

                    try {
                        // apiLocationReverse 统一接受 WGS-84 坐标（后端内部转换为 GCJ-02）
                        const reverseResponse: any = await apiLocationReverse(
                            selected.lon,
                            selected.lat,
                            {
                                preferService: 'auto',
                                silent: true,
                                signal: reverseController.signal,
                            },
                        );
                        return reverseResponse?.data || null;
                    } finally {
                        clearTimeout(reverseTimeout);
                        signal.removeEventListener('abort', onLocateAbort);
                    }
                } catch {
                    // 逆地理编码失败时保留坐标提示，不中断定位成功主流程。
                    return null;
                }
            })();

            // 询问模式：3s 内未同意则不移动视图；允许则立即移动，无需等待逆地理编码
            if (confirmBeforeMove && !silent) {
                const allowed = await requestMoveViewPermission(selected, initialDetailText, signal);
                if (signal.aborted) return null;
                if (allowed) {
                    moveViewToCandidate(selected);
                }
            } else if (animate) {
                moveViewToCandidate(selected);
            }

            const reverseAddress: any = await reverseTask;

            if (signal.aborted) return null;

            const sourceLabel = selected.source === 'gps' ? '系统定位' : 'IP定位';
            const accuracyLabel = `精度约 ${Math.round(selected.accuracyMeters)}m`;
            const resolvedAddress = String(
                reverseAddress?.formattedAddress || fallbackAddress,
            ).trim();
            const detailText =
                resolvedAddress || `${selected.lon.toFixed(6)}, ${selected.lat.toFixed(6)}`;

            if (rendered?.positionFeature && resolvedAddress && resolvedAddress !== fallbackAddress) {
                rendered.positionFeature.set('address', resolvedAddress);
                onLocationSynced?.({
                    source: selected.source,
                    lon: selected.lon,
                    lat: selected.lat,
                    accuracyMeters: selected.accuracyMeters,
                    address: resolvedAddress,
                    features: [rendered.accuracyFeature, rendered.positionFeature],
                    ipResult: selected.ipResult,
                    metadataOnly: true,
                });
            }

            const encodedLocation = reverseAddress
                ? {
                      ...reverseAddress,
                      adcode: String(selected.ipResult?.adcode || ''),
                  }
                : {
                      formattedAddress: fallbackAddress,
                      province: String(selected.ipResult?.province || ''),
                      city: String(selected.ipResult?.city || ''),
                      district: '',
                      township: '',
                      adcode: String(selected.ipResult?.adcode || ''),
                      businessAreas: [],
                  };

            const globalLocationContext = setGlobalUserLocationContext({
                lon: selected.lon,
                lat: selected.lat,
                accuracy: toDisplayAccuracyMeters(selected.accuracyMeters),
                accuracyMeters: selected.accuracyMeters,
                source: selected.source,
                timestamp: Date.now(),
                encodedLocation,
            });

            if (globalLocationContext && (selected.source === 'gps' || selected.source === 'ip')) {
                markLocationSuccessFlagInUrl(selected.source);
            }

            if (!silent && !confirmBeforeMove) {
                message.success(`定位成功（${sourceLabel}，${accuracyLabel}）：${detailText}`, {
                    closable: true,
                    duration: 5000,
                });
            }

            return {
                ...selected,
                reverseAddress,
                globalLocationContext,
            };
        } catch (error: any) {
            if (signal.aborted) return null;

            if (error?.isQuotaExceeded) {
                // V3.7.27：额度耗尽统一由 quotaNotice 提示（内部按 limit/used 节流 +
                // 按角色给「登录提额 / 明日再试」出路）。此处不再自弹一条文案不同的
                // warning，避免同一次失败出现两条互相矛盾的提示。
                notifyQuotaExhausted(error?.quota || {});
            } else if (!silent) {
                // console.error('[useUserLocation] 定位异常:', error);
                message.error(`定位失败: ${error?.message || '未知错误'}`);
            }
            return null;
        } finally {
            if (activeLocateController === controller) {
                activeLocateController = null;
            }
        }
    }

    return {
        isCoordinateInChina,
        detectIPLocale,
        zoomToUserCityByIp,
        getCurrentLocation,
        zoomToUser,
        updateUserPosition,
    };
}
