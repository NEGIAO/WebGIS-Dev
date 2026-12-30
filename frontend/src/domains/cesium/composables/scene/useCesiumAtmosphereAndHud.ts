/**
 * 功能名称：Cesium 大气光照参数控制、相机高度渐隐与右下角坐标 HUD Composable
 * 说    明：封装基础大气 / Tellux 月光参数同步、地面大气高度平滑渐隐（fadeActive）、
 *           相机姿态追踪、瓦片缩放级别反算及桌面/触屏坐标 HUD 格式化与剪贴板复制。
 */
import { computed, getCurrentScope, onScopeDispose, ref, watch, type Ref } from 'vue';
import { translate as t } from '@common/app/useLocale';
import { cesiumHeightToOlZoom } from '@common/utils/viewScale';
import { copyTextToClipboard } from '../../utils/browserIo';
import type { CesiumCoordinateParts } from '../interaction/useCesiumInteractions';

export interface CameraAttitudeState {
    heading: number;
    pitch: number;
    roll: number;
    height: number;
}

export interface UseCesiumAtmosphereAndHudDeps {
    getCesium: () => any;
    getViewer: () => any;
    message: any;
    cesiumReady: Ref<boolean>;
    coordinateParts?: Ref<CesiumCoordinateParts | null>;
    coordinateDisplay: Ref<string>;
    playerController: any;
    flyToHome: (duration?: number) => any;
    baseAtmosphereParams: Ref<Record<string, any>>;
    atmosphereParams: Ref<Record<string, any>>;
    cloudParams: Ref<Record<string, any>>;
}

export function useCesiumAtmosphereAndHud(deps: UseCesiumAtmosphereAndHudDeps) {
    const {
        getCesium,
        getViewer,
        message,
        cesiumReady,
        coordinateParts,
        coordinateDisplay,
        playerController,
        flyToHome,
        baseAtmosphereParams,
        atmosphereParams,
    } = deps;

    /** 相机姿态（方位角/俯仰角/翻滚角/海拔），由 scene.postRender 每帧更新 */
    const cameraAttitude = ref<CameraAttitudeState>({
        heading: 0,
        pitch: 0,
        roll: 0,
        height: 0,
    });

    /** 触屏能力判定（pointer: coarse）：仅用于 HUD 的图标尺寸与布局，不参与默认显隐 */
    const isTouch = ref(
        typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(pointer: coarse)').matches,
    );

    /**
     * 坐标显示：漫游模式下显示人物三维坐标+实时速度，否则显示鼠标位置。
     * 结构化为「位置 / 姿态 / 相机海拔」三组（标签与值分离，便于样式分层）。
     */
    const coordinateGroups = computed(() => {
        const att = cameraAttitude.value;
        const pos = playerController.playerPosition.value;

        let positionValue: string;
        if (pos) {
            const speed = playerController.playerSpeed.value;
            const speedText =
                speed > 0.1 ? t('cesium.coordHud.speedSuffix', { speed: speed.toFixed(1) }) : '';
            positionValue = `${t('cesium.coordHud.positionValue', {
                lng: pos.lng.toFixed(6),
                lat: pos.lat.toFixed(6),
                height: pos.height.toFixed(2),
                unit: t('cesium.coordHud.meterUnit'),
            })}${speedText}`;
        } else if (coordinateParts) {
            const parts = coordinateParts.value;
            positionValue = parts
                ? t('cesium.coordHud.positionValue', {
                      lng: parts.lng,
                      lat: parts.lat,
                      height: parts.height,
                      unit: t('cesium.coordHud.meterUnit'),
                  })
                : t('cesium.coordHud.pickPrompt');
        } else {
            const coord = coordinateDisplay.value;
            positionValue = coord.includes('--')
                ? t('cesium.coordHud.pickPrompt')
                : coord.replace(/:\s*/g, ' ');
        }

        return {
            roaming: !!pos,
            groups: [
                { key: 'position', label: t('cesium.coordHud.positionLabel'), value: positionValue },
                {
                    key: 'attitude',
                    label: t('cesium.coordHud.attitudeLabel'),
                    value: t('cesium.coordHud.attitudeValue', {
                        heading: att.heading.toFixed(1),
                        pitch: att.pitch.toFixed(1),
                        roll: att.roll.toFixed(1),
                    }),
                },
                {
                    key: 'camera',
                    label: t('cesium.coordHud.cameraLabel'),
                    value: `${att.height.toFixed(1)}${t('cesium.coordHud.meterUnitSpaced')}`,
                },
            ],
        };
    });

    /** 触屏紧凑坐标：只保留经纬度 + 海拔，单行展示 */
    const mobileCoordinateText = computed(() => {
        const pos = playerController.playerPosition.value;
        if (pos) {
            return `${pos.lng.toFixed(4)}, ${pos.lat.toFixed(4)}, ${pos.height.toFixed(0)}m`;
        }

        if (coordinateParts) {
            const parts = coordinateParts.value;
            if (!parts) return t('cesium.coordHud.pickPrompt');
            return `${Number(parts.lng).toFixed(4)}, ${Number(parts.lat).toFixed(4)}, ${Number(parts.height).toFixed(0)}m`;
        }

        const coord = coordinateDisplay.value;
        if (coord.includes('--')) return t('cesium.coordHud.pickPrompt');

        const nums = coord.match(/-?\d+(?:\.\d+)?/g) || [];
        if (nums.length >= 3) {
            return `${Number(nums[0]).toFixed(4)}, ${Number(nums[1]).toFixed(4)}, ${Number(nums[2]).toFixed(0)}m`;
        }
        return coord.replace(/:\s*/g, ' ');
    });

    /** 复制到剪贴板的纯文本：桌面逐行「标签: 值」，触屏用紧凑单行 */
    const coordinateCopyText = computed(() => {
        if (isTouch.value) return mobileCoordinateText.value;
        return coordinateGroups.value.groups
            .map((group) => `${group.label}: ${group.value}`)
            .join('\n');
    });

    async function copyActiveCoordinateDisplay(): Promise<void> {
        const ok = await copyTextToClipboard(coordinateCopyText.value);
        if (ok) {
            message.success(t('cesium.copyCoordinateSuccess'));
        } else {
            message.warning(t('cesium.copyCoordinateFailed'));
        }
    }

    /** 坐标 HUD 显示开关：默认关闭，用户点击显隐开关后才展开（桌面 / 触屏一致） */
    const hudVisible = ref(false);

    const hudToggleTitle = computed(() =>
        hudVisible.value ? t('cesium.collapseCoordHud') : t('cesium.expandCoordHud'),
    );

    // ────────────────────────── 瓦片请求级别（与 OL zoom 同义） ──────────────────────────
    const tileZoomLevel = ref<number | null>(null);

    /**
     * 展示用瓦片请求级别，取整规则与 OL MapControlsBar.displayZoom 对齐：
     * z < 4 取 round，z >= 4 取 ceil。
     */
    const displayTileZoom = computed(() => {
        const z = Number(tileZoomLevel.value);
        if (!Number.isFinite(z)) return '--';
        if (z < 4) return String(Math.round(z));
        return String(Math.ceil(z));
    });

    function syncTileZoomLevel(cam: any, viewer: any): void {
        const height = cam?.positionCartographic?.height;
        if (!Number.isFinite(height) || height <= 0) {
            if (tileZoomLevel.value !== null) tileZoomLevel.value = null;
            return;
        }
        const next = cesiumHeightToOlZoom({
            height,
            viewportHeight: viewer?.canvas?.clientHeight || undefined,
            fovY: Number(cam?.frustum?.fovy ?? cam?.frustum?.fov) || undefined,
        });
        if (next == null || !Number.isFinite(next)) return;
        const quantized = Math.round(next * 10) / 10;
        if (tileZoomLevel.value !== quantized) tileZoomLevel.value = quantized;
    }

    function handleHomeClick(): void {
        flyToHome(1.2);
    }

    // ────────────────────────── 大气参数与地面大气高度渐隐 ──────────────────────────
    function computeGroundAtmosphereBaseIntensity(): number {
        const p = baseAtmosphereParams.value;
        const tp = atmosphereParams.value;
        const base = p.atmosphereLightIntensity ?? 5.5;
        const MOON_BOOST_MAX = 4.0;
        const moonBoost =
            tp.moonLightEnabled !== false ? (tp.moonLightIntensity ?? 0.18) * MOON_BOOST_MAX : 0;
        return Math.min(base + moonBoost, Math.max(base, 12.0));
    }

    let lastGroundAtmosphereFadeFactor = -1;

    function updateGroundAtmosphereFade(): void {
        const viewer = getViewer();
        const Cesium = getCesium();
        const globe = viewer?.scene?.globe;
        if (!globe || !Cesium) return;

        const p = baseAtmosphereParams.value;

        const fadeActive = p.groundAtmosphereAutoFade === true && p.showGroundAtmosphere === true;
        if (!fadeActive) {
            if (lastGroundAtmosphereFadeFactor >= 0) {
                lastGroundAtmosphereFadeFactor = -1;
                if ('atmosphereLightIntensity' in globe) {
                    globe.atmosphereLightIntensity = computeGroundAtmosphereBaseIntensity();
                }
                globe.showGroundAtmosphere = p.showGroundAtmosphere === true;
                viewer.scene.requestRender?.();
            }
            return;
        }

        const low = p.groundAtmosphereFadeLowHeight ?? 100000;
        const high = p.groundAtmosphereFadeHighHeight ?? 500000;
        const posCarto = viewer.camera?.positionCartographic;
        if (!posCarto) return;
        const height = posCarto.height;
        const normalized = Cesium.Math.clamp((height - low) / Math.max(high - low, 1), 0, 1);
        const factor = normalized * normalized * (3 - 2 * normalized);
        const fadeStep = Math.abs(factor - lastGroundAtmosphereFadeFactor);

        if (fadeStep < 0.002 && !(factor === 0 && lastGroundAtmosphereFadeFactor > 0)) return;
        if (import.meta.env.DEV && fadeStep >= 0.1) {
            console.warn(
                `[大气渐隐] 高度=${(height / 1000).toFixed(0)}km 系数=${factor.toFixed(2)} 地面大气=${factor > 0 ? '开' : '关'}`,
            );
        }

        lastGroundAtmosphereFadeFactor = factor;
        if ('atmosphereLightIntensity' in globe) {
            globe.atmosphereLightIntensity = computeGroundAtmosphereBaseIntensity() * factor;
        }
        globe.showGroundAtmosphere = factor > 0;
        viewer.scene.requestRender?.();
    }

    let lastAppliedBase: Record<string, any> | null = null;
    let lastAppliedViewer: any = null;
    let pendingBaseRafId: number | null = null;
    let pendingAtmosRafId: number | null = null;

    function writeIfChanged(target: any, key: string, value: any, cacheKey: string, force: boolean): boolean {
        if (!target || !(key in target)) return false;
        if (!force && lastAppliedBase && Object.is(lastAppliedBase[cacheKey], value)) return false;
        target[key] = value;
        if (lastAppliedBase) lastAppliedBase[cacheKey] = value;
        return true;
    }

    function applyBaseAtmosphereParams(params: Record<string, any>, force = false): void {
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium || !params) return;
        const viewerChanged = lastAppliedViewer !== viewer;
        const shouldForce = force || viewerChanged || !lastAppliedBase;
        if (shouldForce) {
            lastAppliedViewer = viewer;
            lastAppliedBase = {};
        }

        const scene = viewer.scene;
        const globe = scene.globe;
        let dirty = false;

        if (globe) {
            if (shouldForce || !Object.is(lastAppliedBase!.globeEnableLighting, params.enableLighting)) {
                globe.enableLighting = params.enableLighting;
                lastAppliedBase!.globeEnableLighting = params.enableLighting;
                dirty = true;
            }
            if (shouldForce || !Object.is(lastAppliedBase!.globeShowGroundAtmosphere, params.showGroundAtmosphere)) {
                globe.showGroundAtmosphere = params.showGroundAtmosphere;
                lastAppliedBase!.globeShowGroundAtmosphere = params.showGroundAtmosphere;
                dirty = true;
            }
            dirty = writeIfChanged(globe, 'dynamicAtmosphereLighting', params.dynamicAtmosphereLighting, 'dynamicAtmosphereLighting', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'dynamicAtmosphereLightingFromSun', params.dynamicAtmosphereLightingFromSun, 'dynamicAtmosphereLightingFromSun', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'atmosphereLightIntensity', params.atmosphereLightIntensity, 'globeAtmosphereLightIntensity', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'atmosphereHueShift', params.atmosphereHueShift, 'atmosphereHueShift', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'atmosphereSaturationShift', params.atmosphereSaturationShift, 'atmosphereSaturationShift', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'atmosphereBrightnessShift', params.atmosphereBrightnessShift, 'atmosphereBrightnessShift', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'lightingFadeInDistance', params.lightingFadeInDistance, 'lightingFadeInDistance', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'lightingFadeOutDistance', params.lightingFadeOutDistance, 'lightingFadeOutDistance', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'nightFadeInDistance', params.nightFadeInDistance, 'nightFadeInDistance', shouldForce) || dirty;
            dirty = writeIfChanged(globe, 'nightFadeOutDistance', params.nightFadeOutDistance, 'nightFadeOutDistance', shouldForce) || dirty;
        }

        if (scene.fog) {
            if (shouldForce || !Object.is(lastAppliedBase!.fogEnabled, params.fogEnabled)) {
                scene.fog.enabled = params.fogEnabled;
                lastAppliedBase!.fogEnabled = params.fogEnabled;
                dirty = true;
            }
            dirty = writeIfChanged(scene.fog, 'density', params.fogDensity, 'fogDensity', shouldForce) || dirty;
            dirty = writeIfChanged(scene.fog, 'minimumBrightness', params.fogMinimumBrightness, 'fogMinimumBrightness', shouldForce) || dirty;
        }

        const sky = scene.skyAtmosphere;
        if (sky) {
            const skyLightKey = 'atmosphereLightIntensity' in sky ? 'atmosphereLightIntensity' : ('lightIntensity' in sky ? 'lightIntensity' : '');
            if (skyLightKey) {
                dirty = writeIfChanged(sky, skyLightKey, params.skyAtmosphereLightIntensity, 'skyAtmosphereLightIntensity', shouldForce) || dirty;
            }
            dirty = writeIfChanged(sky, 'brightnessShift', params.skyAtmosphereBrightnessShift, 'skyAtmosphereBrightnessShift', shouldForce) || dirty;
            dirty = writeIfChanged(sky, 'saturationShift', params.skyAtmosphereSaturationShift, 'skyAtmosphereSaturationShift', shouldForce) || dirty;
            dirty = writeIfChanged(sky, 'atmosphereRayleighScaleHeight', params.skyAtmosphereRayleighScaleHeight, 'skyAtmosphereRayleighScaleHeight', shouldForce) || dirty;
        }

        if (scene.sun && (shouldForce || !Object.is(lastAppliedBase!.sunShow, params.sunShow))) {
            scene.sun.show = params.sunShow;
            lastAppliedBase!.sunShow = params.sunShow;
            dirty = true;
        }
        const nextSunIntensity = Number(params.sunLightIntensity);
        if (Number.isFinite(nextSunIntensity) && (shouldForce || !Object.is(lastAppliedBase!.sunLightIntensity, nextSunIntensity))) {
            const safeIntensity = Math.max(0.2, Math.min(6, nextSunIntensity));
            if (scene.light && 'intensity' in scene.light) {
                scene.light.intensity = safeIntensity;
            } else if (Cesium?.SunLight) {
                try {
                    scene.light = new Cesium.SunLight({
                        color: Cesium.Color?.WHITE,
                        intensity: safeIntensity,
                    });
                } catch {
                    scene.light = new Cesium.SunLight();
                }
            }
            lastAppliedBase!.sunLightIntensity = nextSunIntensity;
            dirty = true;
        }
        if (scene.moon && (shouldForce || !Object.is(lastAppliedBase!.moonShow, params.moonShow))) {
            scene.moon.show = params.moonShow;
            lastAppliedBase!.moonShow = params.moonShow;
            dirty = true;
        }
        if (scene.skyBox && (shouldForce || !Object.is(lastAppliedBase!.skyBoxShow, params.skyBoxShow))) {
            scene.skyBox.show = params.skyBoxShow;
            lastAppliedBase!.skyBoxShow = params.skyBoxShow;
            dirty = true;
        }

        if (dirty) {
            lastGroundAtmosphereFadeFactor = -1;
            scene.requestRender?.();
        }
    }

    function applyAtmosphereParams(_params?: Record<string, any>): void {
        const viewer = getViewer();
        const Cesium = getCesium();
        if (!viewer || !Cesium) return;

        const scene = viewer.scene;
        const globe = scene.globe;

        if (globe && 'atmosphereLightIntensity' in globe) {
            globe.atmosphereLightIntensity = computeGroundAtmosphereBaseIntensity();
        }
        scene.requestRender?.();
    }

    const scheduleBaseApply = () => {
        if (pendingBaseRafId !== null) return;
        if (typeof requestAnimationFrame === 'function') {
            pendingBaseRafId = requestAnimationFrame(() => {
                pendingBaseRafId = null;
                applyBaseAtmosphereParams(baseAtmosphereParams.value);
                updateGroundAtmosphereFade();
            });
        } else {
            applyBaseAtmosphereParams(baseAtmosphereParams.value);
            updateGroundAtmosphereFade();
        }
    };
    const scheduleAtmosApply = () => {
        if (pendingAtmosRafId !== null) return;
        if (typeof requestAnimationFrame === 'function') {
            pendingAtmosRafId = requestAnimationFrame(() => {
                pendingAtmosRafId = null;
                applyAtmosphereParams(atmosphereParams.value);
                lastGroundAtmosphereFadeFactor = -1;
                updateGroundAtmosphereFade();
            });
        } else {
            applyAtmosphereParams(atmosphereParams.value);
            lastGroundAtmosphereFadeFactor = -1;
            updateGroundAtmosphereFade();
        }
    };
    if (getCurrentScope()) {
        onScopeDispose(() => {
            if (pendingBaseRafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(pendingBaseRafId);
            }
            if (pendingAtmosRafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(pendingAtmosRafId);
            }
            pendingBaseRafId = null;
            pendingAtmosRafId = null;
        });
    }

    watch(cesiumReady, (ready) => {
        if (ready) {
            lastAppliedBase = null;
            applyBaseAtmosphereParams(baseAtmosphereParams.value, true);
            applyAtmosphereParams(atmosphereParams.value);
            updateGroundAtmosphereFade();
        }
    });

    // 浅元组监听：移除 { deep: true }，仅写入实际变更字段并 rAF 合并高频滑块更新
    watch(
        () => {
            const p = baseAtmosphereParams.value || {};
            return [
                p.enableLighting, p.sunLightIntensity, p.showGroundAtmosphere, p.dynamicAtmosphereLighting,
                p.dynamicAtmosphereLightingFromSun, p.atmosphereLightIntensity, p.atmosphereHueShift,
                p.atmosphereSaturationShift, p.atmosphereBrightnessShift, p.lightingFadeInDistance,
                p.lightingFadeOutDistance, p.nightFadeInDistance, p.nightFadeOutDistance,
                p.fogEnabled, p.fogDensity, p.fogMinimumBrightness,
                p.skyAtmosphereLightIntensity, p.skyAtmosphereBrightnessShift,
                p.skyAtmosphereSaturationShift, p.skyAtmosphereRayleighScaleHeight,
                p.sunShow, p.moonShow, p.skyBoxShow,
                p.groundAtmosphereAutoFade, p.groundAtmosphereFadeLowHeight, p.groundAtmosphereFadeHighHeight,
            ];
        },
        () => scheduleBaseApply(),
    );

    watch(
        () => Object.values(atmosphereParams.value || {}),
        () => scheduleAtmosApply(),
    );

    return {
        cameraAttitude,
        isTouch,
        coordinateGroups,
        mobileCoordinateText,
        copyActiveCoordinateDisplay,
        hudVisible,
        hudToggleTitle,
        displayTileZoom,
        syncTileZoomLevel,
        handleHomeClick,
        updateGroundAtmosphereFade,
    };
}
