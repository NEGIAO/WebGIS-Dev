import { describe, expect, it, vi } from 'vitest';
import { CloudRenderBudget } from '../../src/domains/cesium/modules/cloud/cloudRenderBudget';
import { applyCloudQualityPreset } from '../../src/domains/cesium/modules/cloud/cloudQualityPresets';
import { applyCloudPanelParams } from '../../src/domains/cesium/modules/cloud/cloudParamsApply';

function frames(budget: CloudRenderBudget, frameMs: number, duration: number) {
  const changes: number[] = [];
  for (let time = 0; time < duration; time += frameMs) {
    const scale = budget.sample(frameMs);
    if (scale != null) changes.push(scale);
  }
  return changes;
}

describe('adaptive cloud rendering budget', () => {
  it('ignores transient load spikes, warms up, and lowers resolution only under sustained load', () => {
    const budget = new CloudRenderBudget();
    budget.configure({ cloudResolutionScale: 0.7 });
    frames(budget, 16.67, 2500);
    budget.sample(200);
    frames(budget, 16.67, 2500);
    expect(budget.resolutionScale).toBe(0.7);
    expect(frames(budget, 40, 6000)).toContain(0.62);
    expect(budget.resolutionScale).toBeGreaterThanOrEqual(0.4);
  });

  it('restores detail slowly, respects the ceiling, and does not rebuild on unrelated controls', () => {
    const budget = new CloudRenderBudget();
    const params = { cloudResolutionScale: 0.55, adaptiveQuality: true, targetFps: 60 };
    budget.configure(params);
    frames(budget, 50, 9000);
    const lower = budget.resolutionScale;
    budget.configure({ ...params, cloudExposure: 1.5 });
    expect(budget.resolutionScale).toBe(lower);
    frames(budget, 16.67, 28000);
    expect(budget.resolutionScale).toBe(0.55);
    budget.configure({ ...params, adaptiveQuality: false });
    expect(frames(budget, 50, 30000)).toEqual([]);
    expect(budget.resolutionScale).toBe(0.55);
  });

  it('ignores background pauses and never raises a manual limit below the automatic floor', () => {
    const budget = new CloudRenderBudget();
    budget.configure({ cloudResolutionScale: 0.3 });
    frames(budget, 45, 15000);
    expect(budget.resolutionScale).toBe(0.3);
    expect(budget.sample(5000)).toBeNull();
    expect(budget.sample(NaN)).toBeNull();
  });

  it('still reduces cloud cost on devices rendering below four frames per second', () => {
    const budget = new CloudRenderBudget();
    budget.configure({ cloudResolutionScale: 0.85 });
    expect(frames(budget, 400, 9000).length).toBeGreaterThan(0);
    expect(budget.resolutionScale).toBeLessThan(0.85);
  });

  it('restores the V3.7.35 look parameters for each quality tier', () => {
    // 用户反馈：当前三档参数（统一 sunIntensity=8 / cloudExposure=1.2 / octaves=6 / 360m）
    // 云体偏灰、层次弱；三档观感对齐 V3.7.35，同时保留像素预算与云影同步修复。
    // 均衡档修正：原 18/2.8/2/340 在固定太阳积分长度下厚云自阴影几乎全黑，
    // 改为与极致一致的 20/3.0/6，仅保留更低采样、分辨率与 340m 积分长度。
    // 覆盖率 0.2（smooth.layer0Coverage / balanced.layer1Coverage）是用户主动优化的观感参数，
    // 有意区别于 V3.7.35 的 0.28，勿改回。
    const [smooth, balanced, ultra] = ['smooth', 'balanced', 'ultra']
      .map((id) => applyCloudQualityPreset({ cloudsEnabled: true }, id));
    expect(smooth).toMatchObject({
      sunIntensity: 40, cloudExposure: 2.2, skyToSunRatio: 0.2, multiScatteringOctaves: 1,
      secondaryRayDistance: 200, maxSteps: 144, maxStepsToSun: 3, cloudResolutionScale: 0.67,
      layer0Coverage: 0.2, layer1Coverage: 0.18, layer2Coverage: 0.2,
      distFadeStart: 48000, distFadeEnd: 52000, maxRayDistance: 52000,
      skyLightScale: 1, jitterStrength: 1, groundShadowFloor: 0.3, shadowLengthEnabled: false,
    });
    expect(balanced).toMatchObject({
      sunIntensity: 20, cloudExposure: 3, skyToSunRatio: 0.28, multiScatteringOctaves: 6,
      secondaryRayDistance: 340, maxSteps: 220, maxStepsToSun: 5, cloudResolutionScale: 0.85,
      layer0Coverage: 0.2, layer1Coverage: 0.2, layer2Coverage: 0.25,
      distFadeStart: 58000, distFadeEnd: 62000, maxRayDistance: 62000,
    });
    expect(ultra).toMatchObject({
      sunIntensity: 20, cloudExposure: 3, skyToSunRatio: 0.28, multiScatteringOctaves: 6,
      secondaryRayDistance: 440, maxSteps: 340, maxStepsToSun: 6, cloudResolutionScale: 1,
      layer0Coverage: 0.2, layer1Coverage: 0.3, layer2Coverage: 0.3,
      distFadeStart: 76000, distFadeEnd: 82000, maxRayDistance: 82000,
      lensFlareEnabled: true,
    });
    // 像素预算随档位递增；不再存在会覆盖观感的自定义天空/曝光参数
    expect(ultra.pixelBudget).toBeGreaterThan(balanced.pixelBudget);
    expect(balanced.pixelBudget).toBeGreaterThan(smooth.pixelBudget);
    for (const tier of [smooth, balanced, ultra]) {
      expect(tier.atmosphereStageEnabled).toBeUndefined();
      expect(tier.aerialStageEnabled).toBeUndefined();
      expect(tier.atmosphereExposureDay).toBeUndefined();
    }
  });

  it('applies tier look while preserving enable state, frame target and adaptive toggle', () => {
    const current = applyCloudQualityPreset({ cloudsEnabled: true }, 'smooth');
    Object.assign(current, { layer0Altitude: 2200, targetFps: 30, adaptiveQuality: false });
    const ultra = applyCloudQualityPreset(current, 'ultra');
    expect(ultra).toMatchObject({
      cloudsEnabled: true, targetFps: 30, adaptiveQuality: false,
      layer0Altitude: 1800, sunIntensity: 20, maxSteps: 340, cloudResolutionScale: 1,
    });
    expect(applyCloudQualityPreset({}, 'toString').quality).toBe('smooth');
  });

  it('caps cloud pixels by budget so high-DPR viewports stop paying 4x per frame', () => {
    const budget = new CloudRenderBudget();
    budget.configure({ quality: 'smooth', cloudResolutionScale: 0.67, pixelBudget: 1100000 });
    // 1080p @1x：预算充足，质量档上限生效
    budget.setViewport(1920, 1080);
    expect(budget.resolutionScale).toBeCloseTo(0.67, 5);
    expect(budget.pixelLimited).toBe(false);
    // 1080p @2x：830 万像素，预算把缩放压到 sqrt(1.1M / 8.3M) ≈ 0.364
    budget.setViewport(3840, 2160);
    expect(budget.resolutionScale).toBeCloseTo(Math.sqrt(1100000 / (3840 * 2160)), 5);
    expect(budget.pixelLimited).toBe(true);
    // 像素预算触顶时自适应不再叠加降采样（否则窗口放大后会突然变糊）
    expect(frames(budget, 40, 20000)).toEqual([]);
    expect(budget.resolutionScale).toBeCloseTo(Math.sqrt(1100000 / (3840 * 2160)), 5);
    // 缩回 1x 后恢复质量档上限
    budget.setViewport(1920, 1080);
    expect(budget.resolutionScale).toBeCloseTo(0.67, 5);
  });

  it('restores cloud erosion when switching out of smooth mode without recreating the pipeline', () => {
    const pipeline = { params: { layers: [{}, {}, {}] }, setCloudResolutionScale: vi.fn() };
    applyCloudPanelParams(pipeline, { quality: 'smooth', jitterStrength: 1.0 });
    expect(pipeline.params.layers).toEqual([{ shapeDetailAmount: 0 }, { shapeDetailAmount: 0 }, { shapeDetailAmount: 0 }]);
    applyCloudPanelParams(pipeline, { quality: 'balanced' });
    expect(pipeline.params.layers).toEqual([{ shapeDetailAmount: 1 }, { shapeDetailAmount: 1 }, { shapeDetailAmount: 0 }]);
    applyCloudPanelParams(pipeline, { quality: 'ultra' });
    expect(pipeline.params.layers).toEqual([{ shapeDetailAmount: 1 }, { shapeDetailAmount: 1 }, { shapeDetailAmount: 0 }]);
  });
});
