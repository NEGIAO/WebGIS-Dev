/* eslint-disable no-constant-binary-expression */
export function createDefaultCloudParams(bottomRadiusMeters: number): Record<string, any> {
  return {
    cloudsVisible: true,
    bottomRadius: bottomRadiusMeters,
    layers: [
      { channel: 'r', altitude: 1800, height: 650, densityScale: 0.2, shapeAmount: 1.0, shapeDetailAmount: 1.0, weatherExponent: 1.0, shapeAlteringBias: 0.35, coverageFilterWidth: 0.6, coverage: 0.3, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
      { channel: 'g', altitude: 2400, height: 1200, densityScale: 0.2, shapeAmount: 1.0, shapeDetailAmount: 1.0, weatherExponent: 1.0, shapeAlteringBias: 0.35, coverageFilterWidth: 0.6, coverage: 0.3, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
      { channel: 'b', altitude: 7500, height: 500, densityScale: 0.003, shapeAmount: 0.4, shapeDetailAmount: 0.0, weatherExponent: 1.0, shapeAlteringBias: 0.35, coverageFilterWidth: 0.5, coverage: 0.3, densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0.75, constantTerm: 0.25 } },
      { channel: 'a' }
    ],
    maxSteps: 500, maxStepsToSun: 8, minStepSize: 20.0, maxStepSize: 1000.0, maxRayDistance: 200000.0,
    perspectiveStepScale: 1.005, minDensity: 1e-5, minExtinction: 1e-5, minTransmittance: 0.01,
    distFadeStart: 42000.0, distFadeEnd: 64000.0,
    altitudeFadeRange: 8000.0,
    altitudeMode: "absolute",
    minSecondaryStepSize: 100.0, secondaryStepScale: 2.0, secondaryRayDistance: 200.0,
    multiScatteringOctaves: 8, lowLayerDensityBoost: 1.0,
    shadowLengthEnabled: true, useShadowBuffer: true, hazeEnabled: false,
    maxShadowLengthIterationCount: 500, minShadowLengthStepSize: 50.0, maxShadowLengthRayDistance: 200000.0,
    hazeDensityScale: 3e-5, hazeExponent: 1e-3, hazeScatteringCoefficient: 0.9, hazeAbsorptionCoefficient: 0.5,
    weatherRepeat: 100.0, shapeRepeat: 4.1, shapeDetailRepeat: 0.0005,
    turbulenceRepeat: 2.0, turbulenceDisplacement: 400.0,
    scatteringCoefficient: 1.0, absorptionCoefficient: 0.0,
    scatterG1: 0.7, scatterG2: -0.2, scatterMix: 0.5,
    sunIntensity: 20.0, skyLightScale: 1.0, skyToSunRatio: 0.28,
    powderScale: 0.8, powderExponent: 150.0,
    aerialPerspectiveScale: 0.0, cloudExposure: 3.0, magentaFixStrength: 2.0, edgeAlphaCutoff: 0.0, mipLevelScale: 0.35,
    windSpeed: 0.0, evolutionSpeed: 0.005,
    temporalEnabled: false, temporalAlpha: 0.1,
    blueNoiseScale: 1.0, jitterStrength: 1.0,
    shadowFar: 120000, shadowSplitLambda: 1.0, shadowFadeScale: 5.0,
    shadowMapSize: 1024, bsmUpdateInterval: 1, shadowResolveEnabled: true, shadowPcfTaps: 16,
    groundShadowFloor: 0.3,
    cloudResolutionScale: 1.0,
  };
}

export function applyInitialCloudParams(p: any, params: any): void {
  if (!params || typeof params !== "object") return;
  if (typeof params.cloudsEnabled === "boolean") p.cloudsVisible = params.cloudsEnabled;
  const scalarKeys = [
    "sunIntensity", "cloudExposure", "skyToSunRatio", "skyLightScale", "aerialPerspectiveScale", "magentaFixStrength",
    "scatterG1", "scatterG2", "multiScatteringOctaves", "windSpeed", "evolutionSpeed",
    "distFadeStart", "distFadeEnd", "maxSteps", "maxStepsToSun", "minStepSize", "maxStepSize",
    "perspectiveStepScale", "maxRayDistance", "shadowFar", "shadowSplitLambda", "shadowFadeScale",
    "altitudeFadeRange", "maxShadowLengthIterationCount", "shadowMapSize", "bsmUpdateInterval", "shadowPcfTaps",
    "cloudResolutionScale", "jitterStrength", "temporalAlpha", "secondaryRayDistance", "groundShadowFloor"
  ];
  for (const key of scalarKeys) {
    const v = Number(params[key]);
    if (Number.isFinite(v)) p[key] = v;
  }
  const detailAmount = params.quality === "smooth" ? 0.0 : 1.0;
  if (params.altitudeMode === "absolute" || params.altitudeMode === "terrain") p.altitudeMode = params.altitudeMode;
  for (let i = 0; i < 3; i++) {
    const layer = p.layers[i];
    if (!layer) continue;
    const altitude = Number(params[`layer${i}Altitude`]);
    const height = Number(params[`layer${i}Height`]);
    const coverage = Number(params[`layer${i}Coverage`]);
    if (Number.isFinite(altitude)) layer.altitude = altitude;
    if (Number.isFinite(height)) layer.height = height;
    if (Number.isFinite(coverage)) layer.coverage = coverage;
    layer.shapeDetailAmount = i < 2 ? detailAmount : 0.0;
  }
  if (typeof params.useShadowBuffer === "boolean") p.useShadowBuffer = params.useShadowBuffer;
  if (typeof params.shadowLengthEnabled === "boolean") p.shadowLengthEnabled = params.shadowLengthEnabled;
  if (typeof params.hazeEnabled === "boolean") p.hazeEnabled = params.hazeEnabled;
  if (typeof params.temporalEnabled === "boolean") p.temporalEnabled = params.temporalEnabled;
  if (typeof params.shadowResolveEnabled === "boolean") p.shadowResolveEnabled = params.shadowResolveEnabled;
}

export function buildShadowPassParams(params: any, off: number, iv: { min: any; max: any }): Record<string, any> {
  const ls = params.layers;
  const minLayerHeights = [], maxLayerHeights = [], densityProfileLinear = [], densityProfileConstant = [];
  const densityScales = [], shapeAmounts = [], shapeDetailAmounts = [], weatherExponents = [];
  const shapeAlteringBiases = [], coverageFilterWidths = [], coverages = [];
  let minAlt = 1e9, maxAltH = 0;
  for (let i = 0; i < 4; i++) {
    const a = (Number(ls[i]?.altitude) || 0) + off, h = Number(ls[i]?.height) || 0;
    if (a + h > 0) { minAlt = Math.min(minAlt, a); maxAltH = Math.max(maxAltH, a + h); }
    minLayerHeights[i] = a; maxLayerHeights[i] = a + h;
    densityProfileLinear[i] = Number(ls[i]?.densityProfile?.linearTerm) ?? 0.75;
    densityProfileConstant[i] = Number(ls[i]?.densityProfile?.constantTerm) ?? 0.25;
    densityScales[i] = Number(ls[i]?.densityScale) || 0;
    shapeAmounts[i] = Number(ls[i]?.shapeAmount) ?? 1;
    shapeDetailAmounts[i] = Number(ls[i]?.shapeDetailAmount) ?? 1;
    weatherExponents[i] = Number(ls[i]?.weatherExponent) ?? 1;
    shapeAlteringBiases[i] = Number(ls[i]?.shapeAlteringBias) ?? 0.35;
    coverageFilterWidths[i] = Number(ls[i]?.coverageFilterWidth) ?? 0.6;
    coverages[i] = Number(ls[i]?.coverage) ?? 0.3;
  }
  const cBottom = Number.isFinite(minAlt) ? minAlt : 750;
  return {
    bottomRadius: Number(params.bottomRadius) || 6378137,
    cloudBottomHeight: cBottom, cloudTopHeight: Math.max(0, maxAltH - cBottom) || 1500,
    shadowBottomHeight: cBottom, shadowTopHeight: maxAltH || (cBottom + 1500),
    shadowFar: Number(params.shadowFar) || Number(params.maxShadowLengthRayDistance) || 200000.0,
    maxShadowLengthRayDistance: Number(params.maxShadowLengthRayDistance) || 200000.0,
    shadowSplitLambda: Number(params.shadowSplitLambda) || 0.5,
    shadowFadeScale: Number(params.shadowFadeScale) || 1.0,
    weatherRepeat: Number(params.weatherRepeat) || 100, windSpeed: Number(params.windSpeed) || 0,
    shapeRepeat: (Number(params.shapeRepeat) || 3) / 1e4,
    shapeDetailRepeat: Number(params.shapeDetailRepeat) || 0.006,
    turbulenceRepeat: Number(params.turbulenceRepeat) || 2,
    turbulenceDisplacement: Number(params.turbulenceDisplacement) || 400,
    coverage: Math.max(...coverages), densityScale: Math.max(...densityScales),
    scatteringCoefficient: Number(params.scatteringCoefficient) ?? 0.9,
    absorptionCoefficient: Number(params.absorptionCoefficient) ?? 1.0,
    startTime: 0, evolutionSpeed: Number(params.evolutionSpeed) || 0.005,
    maxSteps: params.maxSteps, minStepSize: params.minStepSize,
    minDensity: params.minDensity ?? 1e-5, minExtinction: params.minExtinction ?? 1e-5,
    minTransmittance: params.minTransmittance ?? 0.01, opticalDepthTailScale: 1.0,
    minLayerHeights, maxLayerHeights, densityProfileLinear, densityProfileConstant,
    densityProfileExpTerms: [0, 0, 0, 0], densityProfileExponents: [0, 0, 0, 0],
    densityScales, shapeAmounts, shapeDetailAmounts, weatherExponents,
    shapeAlteringBiases, coverageFilterWidths, coverages,
    minIntervalHeights: [iv.min.x + off, iv.min.y + off, iv.min.z + off],
    maxIntervalHeights: [iv.max.x + off, iv.max.y + off, iv.max.z + off],
    localWeatherOffset: [0, 0], shapeOffset: [0, 0, 0], shapeDetailOffset: [0, 0, 0],
  };
}
