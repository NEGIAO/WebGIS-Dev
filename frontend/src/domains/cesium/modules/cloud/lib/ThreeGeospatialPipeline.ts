/**
 * ThreeGeospatialPipeline - 精炼版体积云 + Bruneton 大气 + 空中透视一体化管线。
 *
 * 渲染顺序（WebGIS 后处理链）：
 *  1. PostProcessStage: AerialPerspectiveEffect（仅地面云影 BSM）
 *  2. PostProcessStage: 体积云 raymarch（含 BSM 采样、shadowLength、haze）
 *
 * 各子职责已拆分至 pipelineParams / cloudTextureLoader / cloudPipelineUniforms /
 * cloudBsmBlit / cloudTaaHistory / cloudDebugGui。
 */

/* eslint-disable no-constant-binary-expression */
import { AtmosphereParameters } from "./AtmosphereFromThreeGeospatial/AtmosphereParameters";
import { AtmospherePostProcess } from "./AtmosphereFromThreeGeospatial/AtmospherePostProcess";
import { AerialPerspectiveEffect } from "./AtmosphereFromThreeGeospatial/AerialPerspectiveEffect";
import { createAssetProgressTracker, throwIfAborted } from "./assetFetch";
import { loadShaderSource } from "./shaderLoader";
import { CloudShadowPass } from "./CloudShadowPass";
import { ShadowResolvePass } from "./ShadowResolvePass";
import {
  DEFAULT_CLOUDS_ASSETS_BASE,
  DEFAULT_BRUNETON_SHADER_BASE,
  DEFAULT_BLUE_NOISE_URL,
  DEFAULT_ATMOSPHERE_ASSETS_BASE,
  DEFAULT_ATMOSPHERE_SHADER_BASE,
} from "./assetPaths";
import { getCesium } from "./getCesium";
import { getCloudReconstructionShader } from "./cloudReconstructionShader";
import {
  applyInitialCloudParams,
  buildShadowPassParams,
  createDefaultCloudParams,
} from "./pipelineParams";
import {
  assembleCloudFragmentShader,
  loadCloudTextures,
} from "./cloudTextureLoader";
import {
  buildCloudUniforms,
  createPipelineScratch,
} from "./cloudPipelineUniforms";
import {
  blitBsmTexture,
  getBsmResourceSignature,
  sameBsmResourceSignature,
} from "./cloudBsmBlit";
import {
  captureTaaHistory,
  getTaaHistoryTexture,
  updateTaaViewProjection,
} from "./cloudTaaHistory";
import { setupCloudDebugGui } from "./cloudDebugGui";

const Cesium = getCesium();

const SHADOW_MAP_SIZE = 1024;
const BSM_BLIT_SIZE = 1024;

export class ThreeGeospatialPipeline {
  viewer: any;
  atmosphereParams: any;
  params: any;
  assetsBase: any;
  brunetonShaderBase: any;
  blueNoiseUrl: any;
  atmosphereAssetsBase: any;
  atmosphereShaderBase: any;
  enableGui: any;
  aerial: any;
  atmosphere: any;
  cloudStage: any;
  textures: any;
  _listeners: any;
  _ready: any;
  _gui: any;
  _frameCount: any;
  _cloudUniforms: any;
  _cloudStageRebuiltFlag: any;
  _cloudResolutionScale: any;
  _cloudSplitMode: any;
  _cloudShaderLegacy: any;
  _cloudShaderSplit: any;
  _clockStartTime: any;
  _clockElapsedSeconds: any;
  _lastClockElapsedSeconds: any;
  _lastFrameTime: any;
  _lastOffsetFrame: any;
  _shapeOffsetX: any;
  _shapeOffsetY: any;
  _shapeOffsetZ: any;
  _shapeDetailOffsetX: any;
  _shapeDetailOffsetY: any;
  _shapeDetailOffsetZ: any;
  _weatherOffsetX: any;
  _weatherOffsetY: any;
  _terrainOffsetFrame: any;
  _terrainOffsetSampled: any;
  _terrainOffsetSmoothed: any;
  _scratch: any;
  _bsm: any;
  _bsmBlitDone: any;
  _bsmBlitSize: any;
  _bsmResourceSignature: any;
  _bsmShadowDisabled: any;
  _bsmShadowScale: any;
  _bsmSharedTexture: any;
  _taa: any;

  constructor(viewer: any, options: any = {}) {
    this.viewer = viewer;
    this.atmosphereParams = options.atmosphereParams ?? new AtmosphereParameters();
    this._frameCount = 0;
    this._gui = null;
    this.enableGui = options.enableGui === true;

    this.assetsBase = options.cloudsAssetsBase ?? DEFAULT_CLOUDS_ASSETS_BASE;
    this.brunetonShaderBase = options.brunetonShaderBase ?? DEFAULT_BRUNETON_SHADER_BASE;
    this.blueNoiseUrl = options.blueNoiseUrl ?? DEFAULT_BLUE_NOISE_URL;
    this.atmosphereAssetsBase = options.atmosphereAssetsBase ?? DEFAULT_ATMOSPHERE_ASSETS_BASE;
    this.atmosphereShaderBase = options.atmosphereShaderBase ?? DEFAULT_ATMOSPHERE_SHADER_BASE;

    const bottomRadiusMeters = Number(this.atmosphereParams?.bottomRadius) || 6371030;
    this.params = createDefaultCloudParams(bottomRadiusMeters);

    if (options.initialCloudParams) {
      this._applyInitialCloudParams(options.initialCloudParams);
    }

    this.atmosphere = null;
    this.aerial = null;
    this.cloudStage = null;
    this.textures = null;
    this._ready = null;

    this._bsm = { pass: null, resolve: null, blitFbo: null, blitProg: null, blitVbo: null, blitLoc: null };
    this._bsmBlitSize = Number(this.params.shadowMapSize) || BSM_BLIT_SIZE;
    this._bsmResourceSignature = null;
    this._bsmShadowDisabled = false;
    this._bsmSharedTexture = null;
    this._bsmShadowScale = 1.0;
    this._bsmBlitDone = false;
    this._taa = { texA: null, texB: null, current: 0, pbo: null, pboReady: false, w: 0, h: 0, frameCount: 0, prevVP: null, curVP: null };
    this._weatherOffsetX = 0; this._weatherOffsetY = 0;
    this._shapeOffsetX = 0; this._shapeOffsetY = 0; this._shapeOffsetZ = 0;
    this._shapeDetailOffsetX = 0; this._shapeDetailOffsetY = 0; this._shapeDetailOffsetZ = 0;
    this._lastFrameTime = undefined;
    this._lastOffsetFrame = -1;
    this._clockStartTime = undefined;
    this._clockElapsedSeconds = 0;
    this._lastClockElapsedSeconds = undefined;
    this._listeners = [];
    this._terrainOffsetFrame = -1;
    this._terrainOffsetSampled = false;
    this._terrainOffsetSmoothed = 0;

    this._scratch = createPipelineScratch(Cesium);
  }

  _applyInitialCloudParams(params: any) {
    applyInitialCloudParams(this.params, params);
  }

  async _loadTextures(options: any = {}) {
    await loadCloudTextures({
      viewer: this.viewer,
      Cesium,
      assetsBase: this.assetsBase,
      blueNoiseUrl: this.blueNoiseUrl,
      options,
      onLoaded: (textures) => {
        this.textures = textures;
      },
    });
  }

  async _loadShader(name: string) {
    return loadShaderSource(name, { shaderBaseUrl: this.brunetonShaderBase });
  }

  async _buildCloudFragmentShader(splitMode: boolean = false) {
    return assembleCloudFragmentShader({
      provider: this.atmosphere.getAtmosphereForClouds(),
      loadShader: (name) => this._loadShader(name),
      splitMode,
    });
  }

  _getClockElapsedSeconds() {
    const clock = this.viewer?.clock;
    const currentTime = clock?.currentTime;
    if (!currentTime || typeof Cesium.JulianDate?.secondsDifference !== "function") {
      return performance.now() / 1000;
    }
    if (!this._clockStartTime) {
      this._clockStartTime = Cesium.JulianDate.clone(currentTime);
    }
    return Cesium.JulianDate.secondsDifference(currentTime, this._clockStartTime);
  }

  _advanceOffsets() {
    const frame = this._frameCount || 0;
    const elapsed = this._getClockElapsedSeconds();
    if (this._lastOffsetFrame === frame) return elapsed;
    this._lastOffsetFrame = frame;

    this._weatherOffsetX = (this.params.windSpeed || 0) * elapsed;
    this._shapeOffsetX = (this.params.evolutionSpeed || 0) * elapsed;
    this._shapeDetailOffsetX = (this.params.evolutionSpeed || 0) * 2 * elapsed;
    this._clockElapsedSeconds = elapsed;
    this._lastClockElapsedSeconds = elapsed;
    return elapsed;
  }

  _getDensityProfileVec4(key: string, result?: any) {
    const ls = this.params.layers;
    const def = (k: any) => (k === "linearTerm" ? 0.75 : k === "constantTerm" ? 0.25 : 0);
    const out = result || new Cesium.Cartesian4();
    const val = (i: any) => { const v = ls[i]?.densityProfile?.[key]; return v !== undefined ? Number(v) : def(key); };
    out.x = val(0); out.y = val(1); out.z = val(2); out.w = val(3);
    return out;
  }

  _getIntervalHeights() {
    const ls = this.params.layers;
    const entries = this._scratch.intervalEntries;
    for (let i = 0; i < 4; i++) {
      const a = Number(ls[i]?.altitude) || 0, h = Number(ls[i]?.height) || 0;
      const e0 = entries[i * 2], e1 = entries[i * 2 + 1];
      e0.v = a; e0.flag = 0;
      e1.v = a + h; e1.flag = 1;
    }
    entries.sort((a: any, b: any) => (a.v !== b.v ? a.v - b.v : a.flag - b.flag));
    const iv = this._scratch.intervalRanges;
    for (let i = 0; i < 3; i++) { iv[i].min = 0; iv[i].max = 0; }
    let idx = 0, balance = 0;
    for (let i = 0; i < entries.length; i++) {
      if (balance === 0 && i > 0 && idx < 3) {
        iv[idx].min = entries[i - 1].v;
        iv[idx].max = entries[i].v;
        idx++;
      }
      balance += entries[i].flag === 0 ? 1 : -1;
    }
    const out = this._scratch.intervalResult;
    out.min.x = iv[0].min; out.min.y = iv[1].min; out.min.z = iv[2].min;
    out.max.x = iv[0].max; out.max.y = iv[1].max; out.max.z = iv[2].max;
    return out;
  }

  _getLayerVec4(key: string, fallback: any = 0, result?: any) {
    const ls = this.params.layers;
    const out = result || new Cesium.Cartesian4();
    const val = (i: any) => { const v = ls[i]?.[key]; return v !== undefined ? Number(v) : fallback; };
    out.x = val(0); out.y = val(1); out.z = val(2); out.w = val(3);
    return out;
  }

  _getAltitudeCorrectionOffset(bottomRadius: number, result?: any) {
    const out = result || new Cesium.Cartesian3();
    const ellipsoid = this.viewer?.scene?.globe?.ellipsoid;
    const cameraPos = this.viewer?.camera?.positionWC;
    if (!ellipsoid || !cameraPos) return Cesium.Cartesian3.clone(Cesium.Cartesian3.ZERO, out);
    const s = this._scratch;
    const carto = Cesium.Cartographic.fromCartesian(cameraPos, ellipsoid, s.altCorrCarto);
    if (!carto) return Cesium.Cartesian3.clone(Cesium.Cartesian3.ZERO, out);
    const surface = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, 0.0, ellipsoid, s.altCorrSurface);
    const normal = ellipsoid.geodeticSurfaceNormal(surface, s.altCorrNormal);
    const center = Cesium.Cartesian3.subtract(
      surface,
      Cesium.Cartesian3.multiplyByScalar(normal, Number(bottomRadius) || 0, s.altCorrNormal),
      s.altCorrCenter,
    );
    return Cesium.Cartesian3.negate(center, out);
  }

  _getMinHeight() {
    const ls = this.params.layers;
    const off = this._getTerrainOffset();
    let m = Infinity;
    for (let i = 0; i < 4; i++) {
      if ((Number(ls[i]?.height) || 0) > 0) m = Math.min(m, Number(ls[i]?.altitude) || 0);
    }
    return (Number.isFinite(m) ? m : 0) + off;
  }

  _getMaxHeight() {
    const ls = this.params.layers;
    const off = this._getTerrainOffset();
    let m = 0;
    for (let i = 0; i < 4; i++) {
      const h = Number(ls[i]?.height) || 0;
      if (h > 0) m = Math.max(m, (Number(ls[i]?.altitude) || 0) + h);
    }
    return m + off;
  }

  _getTerrainOffset() {
    if (this.params.altitudeMode !== "terrain") {
      this._terrainOffsetSmoothed = 0;
      return 0;
    }
    const frame = this._frameCount || 0;
    if (this._terrainOffsetFrame === frame && this._terrainOffsetSampled) {
      return this._terrainOffsetSmoothed;
    }
    this._terrainOffsetFrame = frame;
    this._terrainOffsetSampled = true;

    const globe = this.viewer?.scene?.globe;
    const cameraPos = this.viewer?.camera?.positionWC;
    if (!globe || !cameraPos) return this._terrainOffsetSmoothed || 0;
    const carto = Cesium.Cartographic.fromCartesian(cameraPos, globe.ellipsoid, this._scratch.terrainCarto);
    if (!carto) return this._terrainOffsetSmoothed || 0;

    const terrainHeight = globe.getHeight?.(carto);
    if (!Number.isFinite(terrainHeight)) return this._terrainOffsetSmoothed || 0;
    const prev = Number.isFinite(this._terrainOffsetSmoothed) ? this._terrainOffsetSmoothed : terrainHeight;
    this._terrainOffsetSmoothed = prev + (terrainHeight - prev) * 0.08;
    return this._terrainOffsetSmoothed;
  }

  _buildCloudUniforms() {
    return buildCloudUniforms(this, Cesium);
  }

  _getBSMResourceSignature() {
    return getBsmResourceSignature(this.params, SHADOW_MAP_SIZE);
  }

  _sameBSMResourceSignature(a: any, b: any) {
    return sameBsmResourceSignature(a, b);
  }

  _ensureBSMPasses() {
    if (!this.params.useShadowBuffer || !this.textures) return;
    const signature = this._getBSMResourceSignature();
    if (this._bsm.pass && this._sameBSMResourceSignature(this._bsmResourceSignature, signature)) {
      this._bsm.pass.updateInterval = signature.updateInterval;
      if (this._bsm.resolve) {
        this._bsm.resolve.updateInterval = signature.resolveEnabled ? signature.updateInterval : Number.MAX_SAFE_INTEGER;
        this._bsm.resolve.enabled = signature.resolveEnabled;
      }
      return;
    }

    this._destroyBSMPasses({ disableShadow: false });
    this._bsmBlitSize = signature.size;
    this._bsm.pass = new CloudShadowPass(this.viewer, {
      size: signature.size,
      updateInterval: signature.updateInterval,
      textures: this.textures,
      params: this._getShadowPassParams(),
      autoRender: false,
    });
    this._bsm.pass.init();
    if (signature.resolveEnabled) {
      this._bsm.resolve = new ShadowResolvePass(this.viewer, {
        size: signature.size,
        temporalAlpha: 0.01,
        updateInterval: signature.resolveEnabled ? signature.updateInterval : Number.MAX_SAFE_INTEGER,
        enabled: signature.resolveEnabled,
      });
    }
    this._bsm.resolve?.setInputTextures(this._bsm.pass.getTexture(), this._bsm.pass.getDepthVelocityTexture());
    this._bsm.resolve?.init();
    this._bsmResourceSignature = signature;
  }

  _destroyBSMPasses(options: any = {}) {
    const disableShadow = options.disableShadow !== false;
    try { this._bsm.pass?.destroy(); } catch { /* ignore */ }
    try { this._bsm.resolve?.destroy(); } catch { /* ignore */ }
    this._bsm.pass = null;
    this._bsm.resolve = null;
    this._bsmSharedTexture = null;
    this._bsmShadowScale = 1.0;
    this._bsmBlitDone = false;
    this._bsmResourceSignature = null;
    if (disableShadow) {
      this.atmosphere?.setCloudShadow?.({ enabled: false });
      this.aerial?.setCloudShadow?.({ enabled: false });
      this._bsmShadowDisabled = true;
    }
  }

  _bsmResolveGetTexture() {
    return this._bsm.resolve?.getTexture() ?? null;
  }

  _taaGetHistoryTexture() {
    return getTaaHistoryTexture(this.viewer.scene.context?._gl, this._taa);
  }

  _blitBSM(sourceTex: any, targetCesiumTex: any, scale: any) {
    return blitBsmTexture(
      this.viewer.scene.context?._gl,
      this._bsm,
      sourceTex,
      targetCesiumTex,
      scale,
      this._bsmBlitSize,
    );
  }

  _syncBSM() {
    if (!this.params.useShadowBuffer) {
      if (this._bsm.pass || this._bsm.resolve) {
        this._destroyBSMPasses({ disableShadow: true });
      } else if (!this._bsmShadowDisabled) {
        this.atmosphere?.setCloudShadow?.({ enabled: false });
        this.aerial?.setCloudShadow?.({ enabled: false });
        this._bsmShadowDisabled = true;
      }
      return;
    }
    this._ensureBSMPasses();
    const sp = this._bsm.pass;
    if (!sp) {
      if (!this._bsmShadowDisabled) {
        this.atmosphere?.setCloudShadow?.({ enabled: false });
        this.aerial?.setCloudShadow?.({ enabled: false });
        this._bsmShadowDisabled = true;
      }
      return;
    }
    const signature = this._getBSMResourceSignature();
    sp.updateInterval = signature.updateInterval;
    if (this._bsm.resolve) {
      this._bsm.resolve.updateInterval = signature.resolveEnabled ? signature.updateInterval : Number.MAX_SAFE_INTEGER;
      this._bsm.resolve.enabled = signature.resolveEnabled;
    }
    this._advanceOffsets();
    this._bsmShadowDisabled = false;

    const dyn = this._scratch.bsmDynamicParams;
    const layers = this.params.layers;
    const layerVal = (i: any, key: any, fallback: any) => { const v = layers[i]?.[key]; return v !== undefined ? Number(v) : fallback; };
    for (let i = 0; i < 4; i++) {
      dyn.coverages[i] = layerVal(i, "coverage", 0.3);
      dyn.densityScales[i] = layerVal(i, "densityScale", 0);
      dyn.shapeAmounts[i] = layerVal(i, "shapeAmount", 0);
      dyn.shapeDetailAmounts[i] = layerVal(i, "shapeDetailAmount", 0);
      dyn.weatherExponents[i] = layerVal(i, "weatherExponent", 1);
      dyn.shapeAlteringBiases[i] = layerVal(i, "shapeAlteringBias", 0.35);
      dyn.coverageFilterWidths[i] = layerVal(i, "coverageFilterWidth", 0.6);
    }
    const iv = this._getIntervalHeights();
    const terrainOff = this._getTerrainOffset();
    for (let i = 0; i < 4; i++) {
      const alt = layerVal(i, "altitude", 0) + terrainOff;
      const hgt = layerVal(i, "height", 0);
      dyn.minLayerHeights[i] = alt;
      dyn.maxLayerHeights[i] = alt + hgt;
      const profile = layers[i]?.densityProfile;
      dyn.densityProfileLinear[i] = Number(profile?.linearTerm ?? 0.75);
      dyn.densityProfileConstant[i] = Number(profile?.constantTerm ?? 0.25);
      dyn.densityProfileExpTerms[i] = Number(profile?.expTerm ?? 0);
      dyn.densityProfileExponents[i] = Number(profile?.exponent ?? 0);
    }
    dyn.minIntervalHeights[0] = iv.min.x + terrainOff; dyn.minIntervalHeights[1] = iv.min.y + terrainOff; dyn.minIntervalHeights[2] = iv.min.z + terrainOff;
    dyn.maxIntervalHeights[0] = iv.max.x + terrainOff; dyn.maxIntervalHeights[1] = iv.max.y + terrainOff; dyn.maxIntervalHeights[2] = iv.max.z + terrainOff;
    dyn.localWeatherOffset[0] = this._weatherOffsetX || 0; dyn.localWeatherOffset[1] = this._weatherOffsetY || 0;
    dyn.shapeOffset[0] = this._shapeOffsetX || 0; dyn.shapeOffset[1] = this._shapeOffsetY || 0; dyn.shapeOffset[2] = this._shapeOffsetZ || 0;
    dyn.shapeDetailOffset[0] = this._shapeDetailOffsetX || 0; dyn.shapeDetailOffset[1] = this._shapeDetailOffsetY || 0; dyn.shapeDetailOffset[2] = this._shapeDetailOffsetZ || 0;
    dyn.bottomRadius = this.params.bottomRadius;
    dyn.shadowBottomHeight = this._getMinHeight();
    dyn.shadowTopHeight = this._getMaxHeight();
    dyn.shadowFar = Number(this.params.shadowFar) || Number(this.params.maxShadowLengthRayDistance) || 200000.0;
    dyn.maxShadowLengthRayDistance = Number(this.params.maxShadowLengthRayDistance) || 200000.0;
    dyn.shadowSplitLambda = Number(this.params.shadowSplitLambda) || 0.5;
    dyn.shadowFadeScale = Number(this.params.shadowFadeScale) || 1.0;
    dyn.scatteringCoefficient = Number(this.params.scatteringCoefficient) ?? 0.9;
    dyn.absorptionCoefficient = Number(this.params.absorptionCoefficient) ?? 1.0;
    dyn.windSpeed = Number(this.params.windSpeed) || 0;
    dyn.evolutionSpeed = Number(this.params.evolutionSpeed) || 0;
    dyn.clockElapsedSeconds = this._clockElapsedSeconds || 0;
    sp.updateDynamicParams(dyn);
    sp.render();

    const passUpdated = sp.wasUpdatedThisFrame?.() === true;
    let resolveRan = false;
    if (this._bsm.resolve?.enabled) {
      const passMotion = sp.getLastMotion?.() || 0.0;
      this._bsm.resolve.setInputTextures(sp.getTexture(), sp.getDepthVelocityTexture());
      this._bsm.resolve.setFrameState?.({
        forceReset: passUpdated && passMotion > 1e-4,
        motion: passMotion,
      });
      if (passUpdated) {
        this._bsm.resolve.render(true);
        resolveRan = true;
      }
    }

    let tex = this._bsm.resolve ? this._bsmResolveGetTexture() : null;
    if (!tex) tex = sp.getTexture();
    if (!tex) {
      this.atmosphere?.setCloudShadow?.({ enabled: false });
      this.aerial?.setCloudShadow?.({ enabled: false });
      return;
    }

    const provider = this.atmosphere?.getAtmosphereForClouds?.();
    const targetTex = provider?.getCloudShadowTargetTexture?.();
    const clamp01 = provider?.getCloudShadowClamp01?.() ?? true;
    const scaleToPass = targetTex && clamp01 ? 0.02 : 1.0;
    let textureToPass = tex;

    if (targetTex && tex._texture) {
      if (passUpdated || resolveRan || !this._bsmBlitDone) {
        if (!this._blitBSM(tex, targetTex, scaleToPass)) {
          this._bsmBlitDone = false;
          return;
        }
        this._bsmBlitDone = true;
      }
      textureToPass = targetTex;
    }
    this._bsmSharedTexture = targetTex || null;
    this._bsmShadowScale = targetTex ? scaleToPass : 1.0;

    const intervals = sp.getShadowIntervals();
    const mats = sp.getShadowMatrices();
    const tile = sp.getTileSize?.() || Math.floor(SHADOW_MAP_SIZE / 2);
    const s = this._scratch;
    for (let i = 0; i < 4; i++) {
      s.bsmShadowIntervals[i].x = intervals[i][0]; s.bsmShadowIntervals[i].y = intervals[i][1];
      Cesium.Matrix4.fromArray(mats[i], 0, s.bsmShadowMatrices[i]);
    }
    if (!s.bsmShadowOpts) {
      s.bsmShadowOpts = {
        enabled: true, texture: null, scale: 1,
        decode: { x: 1, y: 1, z: 1, w: 1 },
        near: 0.1, far: 200000, topHeight: 5000, bottomRadius: 6371000,
        altitudeFadeStart: 5000, altitudeFadeEnd: 13000,
        intervals: s.bsmShadowIntervals, matrices: s.bsmShadowMatrices,
        texelSize: { x: 1 / 512, y: 1 / 512 },
        geometricErrorCorrectionAmount: 0,
        pcfTaps: 16,
      };
    }
    const opts = s.bsmShadowOpts;
    opts.enabled = true; opts.texture = textureToPass; opts.scale = scaleToPass;
    opts.pcfTaps = Math.min(16, Math.max(1, Number(this.params.shadowPcfTaps) || 16));
    opts.near = sp.getShadowNear?.() ?? (Number(this.viewer.camera.frustum?.near) || 0.1);
    opts.far = sp.getShadowFar();
    opts.topHeight = this._getMaxHeight();
    opts.altitudeFadeStart = this._getMaxHeight();
    opts.altitudeFadeEnd = this._getMaxHeight() + (Number(this.params.altitudeFadeRange) || 8000.0);
    opts.bottomRadius = Number(this.params.bottomRadius) || 6371000;
    opts.texelSize.x = 1 / tile; opts.texelSize.y = 1 / tile;
    opts.geometricErrorCorrectionAmount = 0.0;
    opts.groundAmbientFloor = Number.isFinite(Number(this.params.groundShadowFloor))
      ? Math.min(1, Math.max(0, Number(this.params.groundShadowFloor)))
      : 0.3;
    this.atmosphere?.setCloudShadow?.(opts);
    this.aerial?.setCloudShadow?.(opts);
  }

  _taaCapture() {
    captureTaaHistory(this.viewer.scene.context?._gl, this.viewer.scene.canvas, this._taa);
  }

  _taaUpdateVP() {
    updateTaaViewProjection(this.viewer, this._taa, this.params.temporalEnabled, this._cloudSplitMode, Cesium);
  }

  _setupGUI() {
    if (this._gui || !this.enableGui) return;
    this._gui = setupCloudDebugGui(this);
  }

  _getShadowPassParams(): Record<string, any> {
    return buildShadowPassParams(this.params, this._getTerrainOffset(), this._getIntervalHeights());
  }

  _createCloudStage(fragmentShader: string, uniforms: any) {
    if (!this._cloudSplitMode) {
      return new Cesium.PostProcessStage({
        name: "GeospatialVolumetricClouds", fragmentShader, uniforms,
      });
    }
    const rayStage = new Cesium.PostProcessStage({
      name: "GeospatialVolumetricCloudsRay",
      fragmentShader,
      uniforms,
      textureScale: this._cloudResolutionScale,
    });
    const composeStage = new Cesium.PostProcessStage({
      name: "GeospatialVolumetricCloudsCompose",
      fragmentShader: getCloudReconstructionShader(),
      uniforms: { u_cloudTexture: rayStage.name },
    });
    return new Cesium.PostProcessStageComposite({
      name: "GeospatialVolumetricClouds",
      stages: [rayStage, composeStage],
      inputPreviousStageTexture: false,
    });
  }

  setCloudResolutionScale(scale: number) {
    const next = Math.min(1, Math.max(0.25, Number(scale) || 1));
    this.params.cloudResolutionScale = next;
    if (!this._cloudShaderSplit || !this._cloudShaderLegacy || !this.cloudStage) return false;
    if (Math.abs(next - (this._cloudResolutionScale ?? 1)) < 1e-3) return false;

    const stages = this.viewer?.scene?.postProcessStages;
    if (!stages) return false;

    const wasEnabled = this.cloudStage.enabled;
    try { stages.remove(this.cloudStage); } catch { /* ignore */ }

    this._cloudResolutionScale = next;
    this._cloudSplitMode = next < 0.999;
    this.cloudStage = this._createCloudStage(
      this._cloudSplitMode ? this._cloudShaderSplit : this._cloudShaderLegacy,
      this._cloudUniforms,
    );
    this.cloudStage.enabled = wasEnabled;
    stages.add(this.cloudStage);
    this._cloudStageRebuiltFlag = true;
    this.viewer.scene.requestRender?.();
    return true;
  }

  consumeCloudStageRebuilt() {
    const flag = this._cloudStageRebuiltFlag === true;
    this._cloudStageRebuiltFlag = false;
    return flag;
  }

  async init(options: any = {}) {
    if (this._ready) return this._ready;
    const signal = options.signal;
    const tracker = createAssetProgressTracker(options.onProgress, 2 * 1024 * 1024);
    const assetOptions = { signal, onFileProgress: tracker.report };
    this._ready = (async () => {
      throwIfAborted(signal);
      const viewer = this.viewer;
      viewer.scene.globe.depthTestAgainstTerrain = true;

      this.atmosphere = new AtmospherePostProcess(viewer, {
        atmosphereParams: this.atmosphereParams, renderSky: false,
        applyGroundAtmosphere: false, autoAddStage: false, createStage: false,
        enableGui: false,
        assetsBaseUrl: this.atmosphereAssetsBase, shaderBaseUrl: this.atmosphereShaderBase,
      });
      await this.atmosphere.init(assetOptions);
      tracker.setStage(0.1);
      throwIfAborted(signal);

      this.aerial = new AerialPerspectiveEffect(viewer, {
        atmosphereParams: this.atmosphereParams, autoAddStage: false, shadowOnly: true,
        assetsBaseUrl: this.atmosphereAssetsBase, shaderBaseUrl: this.atmosphereShaderBase,
      });

      await this._loadTextures(assetOptions);
      tracker.setStage(0.45);
      throwIfAborted(signal);

      const resolutionScale = Math.min(1, Math.max(0.25, Number(this.params.cloudResolutionScale) || 1));
      this._cloudResolutionScale = resolutionScale;
      this._cloudSplitMode = resolutionScale < 0.999;
      const [shaderSplit, shaderLegacy] = await Promise.all([
        this._buildCloudFragmentShader(true),
        this._buildCloudFragmentShader(false),
      ]);
      this._cloudShaderSplit = shaderSplit;
      this._cloudShaderLegacy = shaderLegacy;
      tracker.setStage(0.8);
      throwIfAborted(signal);

      this._ensureBSMPasses();

      this._cloudUniforms = this._buildCloudUniforms();
      this.cloudStage = this._createCloudStage(
        this._cloudSplitMode ? this._cloudShaderSplit : this._cloudShaderLegacy,
        this._cloudUniforms,
      );
      this.cloudStage.enabled = this.params.cloudsVisible;

      await this.aerial.init();
      tracker.setStage(0.95);
      throwIfAborted(signal);

      const stages = viewer.scene.postProcessStages;
      if (this.aerial.stage) stages.add(this.aerial.stage);
      stages.add(this.cloudStage);

      this._listeners.push(viewer.scene.preRender.addEventListener(() => {
        const elapsed = this._getClockElapsedSeconds();
        if (this._lastClockElapsedSeconds !== undefined && Math.abs(elapsed - this._lastClockElapsedSeconds) > 1e-6) {
          viewer.scene.requestRender?.();
        }
        this._syncBSM();
      }));

      this._listeners.push(viewer.scene.postRender.addEventListener(() => {
        if (!this.viewer || this.viewer.isDestroyed?.()) return;
        this._taaUpdateVP();
        if (this.params.temporalEnabled && !this._cloudSplitMode) this._taaCapture();
        this._frameCount++;
      }));

      if (this.enableGui) this._setupGUI();
      tracker.setStage(1.0);
      console.warn("[Pipeline] ready: NativeSky -> CloudGroundShadow -> Cloud");
    })();
    return this._ready;
  }

  destroy() {
    const viewerAlive = Boolean(this.viewer && !this.viewer.isDestroyed?.());
    if (viewerAlive) {
      for (const remove of this._listeners) {
        if (typeof remove === "function") {
          try { remove(); } catch { /* ignore */ }
        }
      }
    }
    this._listeners = [];
    try {
      const stages = viewerAlive ? this.viewer?.scene?.postProcessStages : null;
      if (stages && this.cloudStage) {
        try { stages.remove(this.cloudStage); } catch { /* ignore */ }
      }
      this.cloudStage = null;
      try { this.aerial?.destroy(); } catch { /* ignore */ } this.aerial = null;
      try { this.atmosphere?.destroy(); } catch { /* ignore */ } this.atmosphere = null;
      try { this._destroyBSMPasses({ disableShadow: false }); } catch { /* ignore */ }
      const gl = viewerAlive ? this.viewer?.scene?.context?._gl : null;
      if (gl) {
        if (this._bsm.blitFbo) gl.deleteFramebuffer(this._bsm.blitFbo);
        if (this._bsm.blitProg) gl.deleteProgram(this._bsm.blitProg);
        if (this._bsm.blitVbo) gl.deleteBuffer(this._bsm.blitVbo);
        if (this._bsm.blitVao) gl.deleteVertexArray(this._bsm.blitVao);
        if (this._taa.texA) gl.deleteTexture(this._taa.texA);
        if (this._taa.texB) gl.deleteTexture(this._taa.texB);
        if (this._taa.pbo) gl.deleteBuffer(this._taa.pbo);
      }
    } finally {
      this._bsm = { pass: null, resolve: null, blitFbo: null, blitProg: null, blitVbo: null, blitLoc: null };
      this._bsmResourceSignature = null;
      this._bsmSharedTexture = null;
      this._taa = { texA: null, texB: null, current: 0, pbo: null, pboReady: false, w: 0, h: 0, frameCount: 0, prevVP: null, curVP: null };
      if (this.textures) {
        for (const k in this.textures) {
          try { this.textures[k]?.destroy?.(); } catch { /* ignore */ }
        }
        this.textures = null;
      }
      if (this._gui) {
        try { this._gui.destroy(); } catch { /* ignore */ }
        this._gui = null;
      }
      this._ready = null;
    }
  }
}
