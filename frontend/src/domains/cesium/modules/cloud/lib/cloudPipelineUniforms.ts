/* eslint-disable no-constant-binary-expression */
const SHADOW_MAP_SIZE = 1024;

export function createPipelineScratch(Cesium: any) {
  return {
    altCorrCarto: new Cesium.Cartographic(),
    altCorrSurface: new Cesium.Cartesian3(),
    altCorrNormal: new Cesium.Cartesian3(),
    altCorrCenter: new Cesium.Cartesian3(),
    intervalEntries: Array.from({ length: 8 }, () => ({ v: 0, flag: 0 })),
    intervalRanges: Array.from({ length: 3 }, () => ({ min: 0, max: 0 })),
    intervalResult: { min: new Cesium.Cartesian3(), max: new Cesium.Cartesian3() },
    altitudeCorrection: new Cesium.Cartesian3(),
    cameraHeightCorr: new Cesium.Cartesian3(),
    cameraHeightPos: new Cesium.Cartesian3(),
    terrainCarto: new Cesium.Cartographic(),
    minLayerHeights: new Cesium.Cartesian4(),
    maxLayerHeights: new Cesium.Cartesian4(),
    densityScales: new Cesium.Cartesian4(),
    shapeAmounts: new Cesium.Cartesian4(),
    shapeDetailAmounts: new Cesium.Cartesian4(),
    weatherExponents: new Cesium.Cartesian4(),
    shapeAlteringBiases: new Cesium.Cartesian4(),
    coverageFilterWidths: new Cesium.Cartesian4(),
    coverages: new Cesium.Cartesian4(),
    densityProfileExpTerms: new Cesium.Cartesian4(),
    densityProfileExponents: new Cesium.Cartesian4(),
    densityProfileLinearTerms: new Cesium.Cartesian4(),
    densityProfileConstantTerms: new Cesium.Cartesian4(),
    shadowTexelSize: new Cesium.Cartesian2(),
    shadowDecode: new Cesium.Cartesian4(1.0, 1.0, 1.0, 1.0),
    shadowIntervals: Array.from({ length: 4 }, () => new Cesium.Cartesian2()),
    shadowMatrices: Array.from({ length: 4 }, () => new Cesium.Matrix4()),
    localWeatherOffset: new Cesium.Cartesian2(),
    shapeOffset: new Cesium.Cartesian3(),
    shapeDetailOffset: new Cesium.Cartesian3(),
    resolution: new Cesium.Cartesian2(),
    bsmDynamicParams: {
      coverages: [0, 0, 0, 0], densityScales: [0, 0, 0, 0], shapeAmounts: [0, 0, 0, 0],
      shapeDetailAmounts: [0, 0, 0, 0], weatherExponents: [0, 0, 0, 0],
      shapeAlteringBiases: [0, 0, 0, 0], coverageFilterWidths: [0, 0, 0, 0],
      localWeatherOffset: [0, 0], shapeOffset: [0, 0, 0], shapeDetailOffset: [0, 0, 0],
      windSpeed: 0, evolutionSpeed: 0, clockElapsedSeconds: 0,
      minLayerHeights: [0, 0, 0, 0], maxLayerHeights: [0, 0, 0, 0],
      minIntervalHeights: [0, 0, 0], maxIntervalHeights: [0, 0, 0],
      densityProfileLinear: [0.75, 0.75, 0.75, 0.75],
      densityProfileConstant: [0.25, 0.25, 0.25, 0.25],
      densityProfileExpTerms: [0, 0, 0, 0], densityProfileExponents: [0, 0, 0, 0],
    },
    bsmShadowOpts: null as any,
    bsmShadowIntervals: Array.from({ length: 4 }, () => new Cesium.Cartesian2()),
    bsmShadowMatrices: Array.from({ length: 4 }, () => new Cesium.Matrix4()),
  };
}

export function buildCloudUniforms(self: any, Cesium: any) {
  const p = () => self.params;
  const tex = () => self.textures;
  const provider = self.atmosphere.getAtmosphereForClouds();
  const atm = provider.getUniforms();
  const u: Record<string, any> = {
    u_shapeTexture: () => tex()?.shape,
    u_shapeDetailTexture: () => tex()?.shapeDetail,
    u_stbnTexture: () => tex()?.stbn || tex()?.shape,
    u_weatherTexture: () => tex()?.weather,
    u_turbulenceTexture: () => tex()?.turbulence,
    u_blueNoise: () => tex()?.blueNoise,
    u_blueNoiseScale: () => p().blueNoiseScale ?? 1.0,
    u_jitterStrength: () => p().jitterStrength ?? 1.0,
    u_cameraPosition: () => self.viewer.camera.positionWC,
    u_altitudeCorrection: () => {
      const br = Number(atm.bottomRadius()) || Number(p().bottomRadius) || 0;
      return self._getAltitudeCorrectionOffset(br, self._scratch.altitudeCorrection);
    },
    u_cameraHeight: () => {
      const s = self._scratch;
      const br = Number(atm.bottomRadius()) || Number(p().bottomRadius) || 0;
      const corr = self._getAltitudeCorrectionOffset(br, s.cameraHeightCorr);
      const pos = Cesium.Cartesian3.add(self.viewer.camera.positionWC, corr, s.cameraHeightPos);
      return Math.max(0, Cesium.Cartesian3.magnitude(pos) - br);
    },
    u_bottomRadius: () => Number(p().bottomRadius),
    u_minHeight: () => self._getMinHeight(),
    u_maxHeight: () => self._getMaxHeight(),
    u_minLayerHeights: () => {
      const off = self._getTerrainOffset();
      const out = self._getLayerVec4("altitude", 0, self._scratch.minLayerHeights);
      out.x += off; out.y += off; out.z += off; out.w += off;
      return out;
    },
    u_maxLayerHeights: () => {
      const ls = p().layers, out = self._scratch.maxLayerHeights, off = self._getTerrainOffset();
      out.x = (Number(ls[0]?.altitude) || 0) + (Number(ls[0]?.height) || 0) + off;
      out.y = (Number(ls[1]?.altitude) || 0) + (Number(ls[1]?.height) || 0) + off;
      out.z = (Number(ls[2]?.altitude) || 0) + (Number(ls[2]?.height) || 0) + off;
      out.w = (Number(ls[3]?.altitude) || 0) + (Number(ls[3]?.height) || 0) + off;
      return out;
    },
    u_densityScales: () => self._getLayerVec4("densityScale", 0, self._scratch.densityScales),
    u_shapeAmounts: () => self._getLayerVec4("shapeAmount", 0, self._scratch.shapeAmounts),
    u_shapeDetailAmounts: () => self._getLayerVec4("shapeDetailAmount", 0, self._scratch.shapeDetailAmounts),
    u_weatherExponents: () => self._getLayerVec4("weatherExponent", 1, self._scratch.weatherExponents),
    u_shapeAlteringBiases: () => self._getLayerVec4("shapeAlteringBias", 0.35, self._scratch.shapeAlteringBiases),
    u_coverageFilterWidths: () => self._getLayerVec4("coverageFilterWidth", 0.6, self._scratch.coverageFilterWidths),
    u_maxSteps: () => Math.min(512, Math.max(1, Number(p().maxSteps) || 500)),
    u_maxStepsToSun: () => Math.min(11, Math.max(1, Number(p().maxStepsToSun) || 4)),
    u_minStepSize: () => p().minStepSize, u_maxStepSize: () => p().maxStepSize,
    u_maxRayDistance: () => p().maxRayDistance,
    u_distFadeStart: () => Number(p().distFadeStart) || 30000.0,
    u_distFadeEnd: () => Number(p().distFadeEnd) || 150000.0,
    u_altitudeFadeStart: () => self._getMaxHeight(),
    u_altitudeFadeEnd: () => self._getMaxHeight() + (Number(p().altitudeFadeRange) || 8000.0),
    u_cameraNear: () => Number(self.viewer.camera.frustum?.near) || 0,
    u_shadowTopHeight: () => self._getMaxHeight(),
    u_shadowLengthEnabled: () => p().shadowLengthEnabled ? 1 : 0,
    u_hazeEnabled: () => p().hazeEnabled ? 1 : 0,
    u_maxShadowLengthIterationCount: () => p().maxShadowLengthIterationCount,
    u_minShadowLengthStepSize: () => p().minShadowLengthStepSize,
    u_maxShadowLengthRayDistance: () => p().maxShadowLengthRayDistance,
    u_hazeDensityScale: () => p().hazeDensityScale, u_hazeExponent: () => p().hazeExponent,
    u_hazeScatteringCoefficient: () => p().hazeScatteringCoefficient,
    u_hazeAbsorptionCoefficient: () => p().hazeAbsorptionCoefficient,
    u_shadowBuffer: () => {
      if (p().useShadowBuffer && self._bsm.pass) {
        const shared = self._bsmSharedTexture;
        if (shared) return shared;
        const passTex = self._bsm.pass.getTexture?.();
        if (passTex) return passTex;
      }
      return tex()?.weather;
    },
    u_shadowScale: () => self._bsmShadowScale ?? 1.0,
    u_shadowDecode: () => self._scratch.shadowDecode,
    u_shadowTexelSize: () => {
      if (self._bsmSharedTexture && self._scratch.bsmShadowOpts) return self._scratch.bsmShadowOpts.texelSize;
      const tile = self._bsm.pass ? self._bsm.pass.getTileSize?.() || Math.floor((Number(p().shadowMapSize) || SHADOW_MAP_SIZE) / 2) : 512;
      const out = self._scratch.shadowTexelSize; out.x = 1 / tile; out.y = 1 / tile; return out;
    },
    u_shadowIntervals: () => {
      if (self._bsmSharedTexture && self._scratch.bsmShadowOpts) return self._scratch.bsmShadowOpts.intervals;
      const out = self._scratch.shadowIntervals;
      if (p().useShadowBuffer && self._bsm.pass) {
        const iv = self._bsm.pass.getShadowIntervals();
        for (let i = 0; i < 4; i++) { out[i].x = iv[i][0]; out[i].y = iv[i][1]; }
      } else {
        for (let i = 0; i < 4; i++) { out[i].x = 0; out[i].y = 0; }
      }
      return out;
    },
    u_shadowMatrices: () => {
      if (self._bsmSharedTexture && self._scratch.bsmShadowOpts) return self._scratch.bsmShadowOpts.matrices;
      const out = self._scratch.shadowMatrices;
      if (p().useShadowBuffer && self._bsm.pass) {
        const mats = self._bsm.pass.getShadowMatrices();
        for (let i = 0; i < 4; i++) Cesium.Matrix4.fromArray(mats[i], 0, out[i]);
      } else {
        for (let i = 0; i < 4; i++) Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY, out[i]);
      }
      return out;
    },
    u_shadowFar: () => self._bsmSharedTexture && self._scratch.bsmShadowOpts
      ? self._scratch.bsmShadowOpts.far : self._bsm.pass ? self._bsm.pass.getShadowFar() : p().maxShadowLengthRayDistance,
    u_shadowNear: () => self._bsmSharedTexture && self._scratch.bsmShadowOpts
      ? self._scratch.bsmShadowOpts.near : self._bsm.pass ? self._bsm.pass.getShadowNear() : (Number(self.viewer.camera.frustum?.near) || 0.1),
    u_maxShadowFilterRadius: () => 2.0,
    u_shadowPcfTaps: () => Math.min(16, Math.max(1, Number(p().shadowPcfTaps) || 16)),
    u_useShadowBuffer: () => p().useShadowBuffer ? 1 : 0,
    u_skyLightScale: () => p().skyLightScale,
    u_weatherRepeat: () => p().weatherRepeat,
    u_localWeatherOffset: () => { self._advanceOffsets(); const out = self._scratch.localWeatherOffset; out.x = self._weatherOffsetX; out.y = self._weatherOffsetY; return out; },
    u_shapeRepeat: () => (Number(p().shapeRepeat) || 3) / 1e4,
    u_shapeOffset: () => { self._advanceOffsets(); const out = self._scratch.shapeOffset; out.x = self._shapeOffsetX; out.y = self._shapeOffsetY; out.z = self._shapeOffsetZ; return out; },
    u_shapeDetailRepeat: () => p().shapeDetailRepeat,
    u_shapeDetailOffset: () => { self._advanceOffsets(); const out = self._scratch.shapeDetailOffset; out.x = self._shapeDetailOffsetX; out.y = self._shapeDetailOffsetY; out.z = self._shapeDetailOffsetZ; return out; },
    u_turbulenceRepeat: () => p().turbulenceRepeat, u_turbulenceDisplacement: () => p().turbulenceDisplacement,
    u_coverages: () => self._getLayerVec4("coverage", 0.3, self._scratch.coverages),
    u_coverageHaze: () => { const ls = p().layers; return Math.max(Number(ls[0]?.coverage) ?? 0.3, Number(ls[1]?.coverage) ?? 0.3, Number(ls[2]?.coverage) ?? 0.3); },
    u_scatteringCoefficient: () => p().scatteringCoefficient, u_absorptionCoefficient: () => p().absorptionCoefficient,
    u_scatterG1: () => p().scatterG1, u_scatterG2: () => p().scatterG2, u_scatterMix: () => p().scatterMix,
    u_sunIntensity: () => p().sunIntensity, u_skyToSunRatio: () => p().skyToSunRatio,
    u_powderScale: () => p().powderScale, u_powderExponent: () => p().powderExponent,
    u_aerialPerspectiveScale: () => p().aerialPerspectiveScale, u_cloudExposure: () => p().cloudExposure,
    u_magentaFixStrength: () => p().magentaFixStrength ?? 0.8,
    u_edgeAlphaCutoff: () => p().edgeAlphaCutoff ?? 0.03,
    u_resolution: () => {
      const ctx = self.viewer.scene.context;
      const out = self._scratch.resolution;
      const scale = self._cloudResolutionScale || 1;
      out.x = Math.max(1, Math.ceil((ctx.drawingBufferWidth || 1) * scale));
      out.y = Math.max(1, Math.ceil((ctx.drawingBufferHeight || 1) * scale));
      return out;
    },
    u_mipLevelScale: () => Number(p().mipLevelScale) || 1.0,
    u_perspectiveStepScale: () => p().perspectiveStepScale ?? 1.01,
    u_minDensity: () => p().minDensity ?? 1e-5, u_minExtinction: () => p().minExtinction ?? 1e-5,
    u_minTransmittance: () => p().minTransmittance ?? 0.01,
    u_minSecondaryStepSize: () => p().minSecondaryStepSize ?? 100, u_secondaryStepScale: () => p().secondaryStepScale ?? 2,
    u_secondaryRayDistance: () => p().secondaryRayDistance ?? 200,
    u_multiScatteringOctaves: () => Math.min(12, Math.max(1, p().multiScatteringOctaves ?? 8)),
    u_lowLayerDensityBoost: () => p().lowLayerDensityBoost ?? 1.0,
    u_densityProfileExpTerms: () => self._getDensityProfileVec4("expTerm", self._scratch.densityProfileExpTerms),
    u_densityProfileExponents: () => self._getDensityProfileVec4("exponent", self._scratch.densityProfileExponents),
    u_densityProfileLinearTerms: () => self._getDensityProfileVec4("linearTerm", self._scratch.densityProfileLinearTerms),
    u_densityProfileConstantTerms: () => self._getDensityProfileVec4("constantTerm", self._scratch.densityProfileConstantTerms),
    u_minIntervalHeights: () => {
      const min = self._getIntervalHeights().min;
      const off = self._getTerrainOffset();
      min.x += off; min.y += off; min.z += off;
      return min;
    },
    u_maxIntervalHeights: () => {
      const max = self._getIntervalHeights().max;
      const off = self._getTerrainOffset();
      max.x += off; max.y += off; max.z += off;
      return max;
    },
    u_historyTexture: () => { const t = self._taaGetHistoryTexture(); return t || tex()?.blueNoise; },
    u_prevViewProjection: () => self._taa.prevVP || Cesium.Matrix4.IDENTITY,
    u_temporalAlpha: () => p().temporalAlpha ?? 0.1,
    u_temporalEnabled: () => (p().temporalEnabled && !self._cloudSplitMode && self._taa.frameCount > 2 && self._taa.prevVP) ? 1 : 0,
    u_frame: () => self._frameCount || 0,
  };

  Object.assign(u, atm);
  u.u_cameraPosition = atm.cameraPosition;
  u.u_bottomRadius = atm.bottomRadius;
  return u;
}
