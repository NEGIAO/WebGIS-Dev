/**
 * 体积云性能预设：流畅 / 均衡 / 极致。
 *
 * 观感参数以 V3.7.35 为基线（用户确认该版本云体亮度、层次与远景最自然），同时保留本批新增的：
 * - 渲染预算：像素预算 pixelBudget / 自适应分辨率 / 深度感知重建；
 * - 云影修复：BSM 随相机与云场漂移同步、地面阴影漫射地板 groundShadowFloor；
 * - 太阳方向积分改为固定长度 secondaryRayDistance：三档分别取 200/340/440 m，
 *   与 V3.7.35 旧公式（stepSize = minSecondaryStepSize / iterCount）的实际积分总长度等价，
 *   避免 360 m 统一值让流畅/均衡档阴影比 V3.7.35 更厚更暗；
 * - 均衡档修正：旧值 sunIntensity=18 / cloudExposure=2.8 / multiScatteringOctaves=2
 *   在固定太阳积分长度（340 m）下厚云自阴影几乎全黑，改为与极致一致的 20 / 3.0 / 6，
 *   仅保留更低采样、85% 分辨率与 340 m 积分长度作为性能档位差异。
 *
 * @module Cloud/cloudQualityPresets
 */

/** @typedef {'smooth' | 'balanced' | 'ultra'} CloudQualityId */
export type CloudQualityId = 'smooth' | 'balanced' | 'ultra';

const SHARED_LOOK = {
  // 云下地面直射光地板（天空漫射光占比）：阴影只压暗直射分量，避免云下地面近乎全黑
  groundShadowFloor: 0.3,
  // 天空半球补光：V3.7.35 管线默认 1.0（云体自阴影面由多次散射与天空辐照自然提亮）
  skyLightScale: 1.0,
  // 完整 STBN 抖动（当前 shader 在无 TAA 时固定空间切片，不会逐帧闪烁）
  jitterStrength: 1.0,
  adaptiveQuality: true,
  targetFps: 60,
  useShadowBuffer: true,
  shadowResolveEnabled: true,
  // 丁达尔（shadowLength）只影响自定义天空/空中透视 pass；原生天空下无视觉收益，三档关闭以省 GPU
  shadowLengthEnabled: false,
  hazeEnabled: false,
  temporalEnabled: false,
  // 大气曝光/自定义大气 stage 开关随自定义天空移除，不再写入预设
};

/**
 * @type {Record<CloudQualityId, { label: string, description: string, params: Record<string, unknown> }>}
 */
export const CLOUD_QUALITY_PRESETS = {
  /**
   * 流畅：V3.7.35 流畅档观感——低云覆盖更饱满、太阳直射主导的亮白云体，
   * 多散射 1 阶、太阳方向积分 200 m、2/3 分辨率 raymarch，优先帧率。
   */
  smooth: {
    label: '流畅',
    description: '仅体积云，关光晕，低采样，优先帧率（V3.7.35 亮白云观感）',
    params: {
      ...SHARED_LOOK,
      quality: 'smooth',
      layer0Altitude: 1800,
      layer0Height: 600,
      layer0Coverage: 0.20,
      layer1Altitude: 3200,
      layer1Height: 900,
      layer1Coverage: 0.18,
      layer2Altitude: 7500,
      layer2Height: 1000,
      layer2Coverage: 0.2,
      sunIntensity: 40.0,
      cloudExposure: 2.2,
      skyToSunRatio: 0.2,
      aerialPerspectiveScale: 0.35,
      magentaFixStrength: 1.4,
      scatterG1: 0.62,
      scatterG2: -0.12,
      multiScatteringOctaves: 1,
      secondaryRayDistance: 200,
      windSpeed: 0.001,
      evolutionSpeed: 0.008,
      distFadeStart: 48000,
      distFadeEnd: 52000,
      maxRayDistance: 52000,
      altitudeFadeRange: 52000,
      maxSteps: 144,
      maxStepsToSun: 3,
      minStepSize: 85,
      maxStepSize: 1200,
      perspectiveStepScale: 1.018,
      cloudResolutionScale: 0.67,
      pixelBudget: 1100000,
      shadowMapSize: 512,
      bsmUpdateInterval: 4,
      shadowPcfTaps: 4,
      bsmGroundScale: 0.12,
      bsmTyndallScale: 1.0,
      shadowFar: 25000,
      shadowSplitLambda: 0.8,
      shadowFadeScale: 3.0,
      lensFlareEnabled: false,
      bloomIntensity: 0.0,
      ghostIntensity: 0.0,
      haloIntensity: 0.0,
    },
  },

  /**
   * 均衡：多散射 6 阶、太阳方向积分 340 m、85% 分辨率；光照/曝光/散射阶数与极致一致，
   * 仅保留更低采样、分辨率与更短太阳积分长度以兼顾性能（修复厚云自阴影过黑）。
   */
  balanced: {
    label: '均衡',
    description: '云 + 中等采样与柔和云影，表现与性能折中（均衡观感）',
    params: {
      ...SHARED_LOOK,
      quality: 'balanced',
      layer0Altitude: 1800,
      layer0Height: 650,
      layer0Coverage: 0.2,
      layer1Altitude: 2400,
      layer1Height: 1100,
      layer1Coverage: 0.20,
      layer2Altitude: 7500,
      layer2Height: 1000,
      layer2Coverage: 0.25,
      sunIntensity: 20.0,
      cloudExposure: 3.0,
      skyToSunRatio: 0.28,
      aerialPerspectiveScale: 0.55,
      magentaFixStrength: 1.8,
      scatterG1: 0.7,
      scatterG2: -0.2,
      multiScatteringOctaves: 6,
      secondaryRayDistance: 340,
      windSpeed: 0.001,
      evolutionSpeed: 0.008,
      distFadeStart: 58000,
      distFadeEnd: 62000,
      maxRayDistance: 62000,
      altitudeFadeRange: 60000,
      maxSteps: 220,
      maxStepsToSun: 5,
      minStepSize: 60,
      maxStepSize: 1100,
      perspectiveStepScale: 1.01,
      cloudResolutionScale: 0.85,
      pixelBudget: 2000000,
      shadowMapSize: 512,
      bsmUpdateInterval: 3,
      shadowPcfTaps: 4,
      bsmGroundScale: 0.12,
      bsmTyndallScale: 0.6,
      shadowFar: 30000,
      shadowSplitLambda: 0.9,
      shadowFadeScale: 3.5,
      lensFlareEnabled: false,
      bloomIntensity: 0.0,
      ghostIntensity: 0.0,
      haloIntensity: 0.0,
    },
  },

  /**
   * 极致：V3.7.35 极致档观感——三层厚云、多散射 6 阶、太阳方向积分 440 m、
   * 全分辨率单 stage raymarch、强光晕。
   */
  ultra: {
    label: '极致',
    description: '全效果：高采样 + 柔和云影 + 强光晕，偏重画质（V3.7.35 极致观感）',
    params: {
      ...SHARED_LOOK,
      quality: 'ultra',
      layer0Altitude: 1800,
      layer0Height: 650,
      layer0Coverage: 0.2,
      layer1Altitude: 2400,
      layer1Height: 1200,
      layer1Coverage: 0.3,
      layer2Altitude: 7500,
      layer2Height: 1200,
      layer2Coverage: 0.3,
      sunIntensity: 20.0,
      cloudExposure: 3.0,
      skyToSunRatio: 0.28,
      aerialPerspectiveScale: 0.75,
      magentaFixStrength: 2.0,
      scatterG1: 0.7,
      scatterG2: -0.2,
      multiScatteringOctaves: 6,
      secondaryRayDistance: 440,
      windSpeed: 0.001,
      evolutionSpeed: 0.01,
      distFadeStart: 76000,
      distFadeEnd: 82000,
      maxRayDistance: 82000,
      altitudeFadeRange: 76000,
      maxSteps: 340,
      maxStepsToSun: 6,
      minStepSize: 45,
      maxStepSize: 1100,
      perspectiveStepScale: 1.008,
      cloudResolutionScale: 1.0,
      pixelBudget: 3600000,
      shadowMapSize: 1024,
      bsmUpdateInterval: 1,
      shadowPcfTaps: 8,
      bsmGroundScale: 0.1,
      bsmTyndallScale: 1.0,
      shadowFar: 45000,
      shadowSplitLambda: 1.0,
      shadowFadeScale: 5.0,
      lensFlareEnabled: true,
      bloomIntensity: 0.6,
      ghostIntensity: 1.1,
      haloIntensity: 0.2,
    },
  },
};

/** 开启体积云时的默认性能档：默认走流畅档，确保开启即优先稳定帧率。 */
export const DEFAULT_CLOUD_QUALITY: CloudQualityId = 'smooth';

/**
 * 应用预设参数（不改写 cloudsEnabled 与用户选择的帧率目标/自适应开关）。
 * @param {Record<string, unknown>} current
 * @param {CloudQualityId | string} qualityId
 * @returns {Record<string, unknown>}
 */
export function applyCloudQualityPreset(current: Record<string, unknown>, qualityId: CloudQualityId | string) {
  const id: CloudQualityId = Object.hasOwn(CLOUD_QUALITY_PRESETS, qualityId)
    ? (qualityId as CloudQualityId)
    : DEFAULT_CLOUD_QUALITY;
  const preset = CLOUD_QUALITY_PRESETS[id];
  const preserved: Record<string, unknown> = {};
  for (const key of ['adaptiveQuality', 'targetFps']) {
    if (current?.[key] !== undefined) preserved[key] = current[key];
  }
  return {
    ...current,
    ...preset.params,
    ...preserved,
    quality: id,
    // 总开关由调用方控制
    cloudsEnabled: current?.cloudsEnabled === true,
  };
}

/**
 * 获取预设选项列表（供 select 控件）。
 * @returns {{ value: string, label: string }[]}
 */
export function getCloudQualityOptions() {
  return Object.entries(CLOUD_QUALITY_PRESETS).map(([value, meta]) => ({
    value,
    label: meta.label,
  }));
}
