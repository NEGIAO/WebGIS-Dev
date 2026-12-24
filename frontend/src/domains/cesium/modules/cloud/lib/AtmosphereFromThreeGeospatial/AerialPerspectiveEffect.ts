/**
 * AerialPerspectiveEffect - 空中透视后处理（复刻 three-geospatial AerialPerspectiveEffect，但基于 Cesium.PostProcessStage）。
 *
 * 作用：
 * - 读取场景 color + depth，再结合 Bruneton LUT，对命中几何的像素应用大气透视：
 *   final = sceneColor * transmittance * sunTransmittance + inscatter
 * - 天空（depth=1）部分仍由 AtmospherePostProcess/sky 负责，这里只处理有几何的像素。
 *
 * 依赖：
 * - 预先通过 PrecomputedTexturesLoader.js 加载好的 LUT（transmittance / scattering / irradiance / singleMie / higherOrder）
 * - AtmosphereParameters 实例（与 AtmospherePostProcess 一致）
 * - GLSL 源：bruneton/definitions.glsl + bruneton/common.glsl + bruneton/runtime.glsl +
 *   Shaders/aerialPerspectiveEffect.frag（已根据 Cesium 环境适配）
 */

import {
  AtmosphereParameters,
  PRECOMPUTE_CONSTANTS,
  flattenAtmosphereUniform,
} from "./AtmosphereParameters";
import { loadPrecomputedTextures } from "./PrecomputedTexturesLoader";
import { loadShaderSource } from "../shaderLoader";
import { getCloudGroundShadowFragmentShader } from "../cloudGroundShadowShader";
/* eslint-disable @typescript-eslint/no-this-alias */

const LOCAL_ASSETS_BASE = "./src/AtmosphereFromThreeGeospatial/assets/";

export class AerialPerspectiveEffect {
  // ==================== 状态字段（原 JS 动态字段收拢声明，一律 any 保持行为） ====================
  _aerialPerspectiveScale: any;
  _shadowOnly: boolean;
  _shadowDummyTexture: any;
  _autoAddStage: any;
  _bsmGroundOpticalDepthScale: any;
  _bsmTyndallOpticalDepthScale: any;
  _cameraAltitudeLogStateInitialized: any;
  _cameraAltitudePostRenderHandler: any;
  _cloudShadowAltitudeFadeEnd: any;
  _cloudShadowAltitudeFadeStart: any;
  _cloudShadowBottomRadius: any;
  _cloudShadowBuffer: any;
  _cloudShadowCesiumTexture: any;
  _cloudShadowDecode: any;
  _cloudShadowDummyArray: any;
  _cloudShadowEnabled: any;
  _cloudShadowFar: any;
  _cloudShadowIntervals: any;
  _cloudShadowLengthEnabled: any;
  _cloudShadowLengthScale: any;
  _cloudShadowFloor: any;
  _cloudShadowLengthTexture: any;
  _cloudShadowMatrices: any;
  _cloudShadowNear: any;
  _cloudShadowPcfTaps: any;
  _cloudShadowTexClamp01: any;
  _cloudShadowTexScale: any;
  _cloudShadowTexelSize: any;
  _cloudShadowTopHeight: any;
  _debugTyndallMode: any;
  _geometricErrorCorrectionAmount: any;
  _lastCameraDirForAltitudeLog: any;
  _lastCameraPosForAltitudeLog: any;
  _logCameraAltitude: any;
  _logCameraDirectionEpsilon: any;
  _logCameraPositionEpsilonMeters: any;
  _ready: any;
  _scratchCartographic: any;
  _scratchCamKm: any;
  _scratchSunFallback: any;
  _scratchDecodeFallback: any;
  _scratchIntervalsFallback: any;
  _scratchMatricesFallback: any;
  _scratchTexelFallback: any;
  _tyndallScale: any;
  assetsBaseUrl: any;
  atmosphereParams: any;
  shaderBaseUrl: any;
  stage: any;
  textures: any;
  viewer: any;

  /**
   * @param {Cesium.Viewer} viewer
   * @param {{
   *   assetsBaseUrl?: string,
   *   shaderBaseUrl?: string,
   *   atmosphereParams?: AtmosphereParameters,
   *   logCameraAltitude?: boolean,
   *   logCameraPositionEpsilonMeters?: number,
   *   logCameraDirectionEpsilon?: number,
   *   shadowOnly?: boolean,
   * }} options
   * logCameraPositionEpsilonMeters：位置变化小于该值（米）视为未动。
   * logCameraDirectionEpsilon：1-dot(direction) 小于该值视为视线未变。
   */
  constructor(viewer: any, options: any = {}) {
    this.viewer = viewer;
    this.assetsBaseUrl = options.assetsBaseUrl ?? LOCAL_ASSETS_BASE;
    this.shaderBaseUrl =
      options.shaderBaseUrl ??
      "./src/AtmosphereFromThreeGeospatial/Shaders/";
    this.atmosphereParams =
      options.atmosphereParams ?? new AtmosphereParameters();

    /** @type {Cesium.PostProcessStage | null} */
    this.stage = null;
    this.textures = null;
    this._ready = null;
    /** true 时仅做地面云影（BSM）乘法，不加载 LUT、不做空中透视与 tonemap */
    this._shadowOnly = options.shadowOnly === true;
    this._shadowDummyTexture = null;

    // 这些字段用于和 AtmospherePostProcess 共用的 BSM / shadowLength 配置；
    // 实际数值由外部 VolumetricCloudsProcess / BSM 管线通过 setCloudShadow / setCloudShadowLength 注入。
    this._cloudShadowEnabled = false;
    this._cloudShadowBuffer = null;
    this._cloudShadowDecode = null;
    this._cloudShadowNear = 0.1;
    this._cloudShadowFar = 200000.0;
    this._cloudShadowTopHeight = 5000.0;
    this._cloudShadowAltitudeFadeStart = 5000.0;
    this._cloudShadowAltitudeFadeEnd = 13000.0;
    this._cloudShadowBottomRadius = this.atmosphereParams.bottomRadius;
    this._cloudShadowIntervals = null;
    this._cloudShadowMatrices = null;
    this._cloudShadowTexScale = 1.0;
    this._cloudShadowTexClamp01 = true;
    this._cloudShadowCesiumTexture = null;
    this._cloudShadowDummyArray = null;
    this._cloudShadowTexelSize = null;
    this._geometricErrorCorrectionAmount = 0.0;
    /** 地面云影 PCF tap 数（1~16），由管线按质量预设注入；性能与柔和度折中 */
    this._cloudShadowPcfTaps = 16;
    /** 云下地面直射光地板（0~1）：厚云正下方仍保留的天空漫射光比例，避免地面近乎全黑 */
    this._cloudShadowFloor = 0.3;

    this._cloudShadowLengthEnabled = false;
    this._cloudShadowLengthTexture = null;
    this._cloudShadowLengthScale = 1.0;

    this._debugTyndallMode = 0;
    this._tyndallScale = 2.5;
    this._bsmTyndallOpticalDepthScale = 1.0;
    this._bsmGroundOpticalDepthScale = 1.0;

    /** 空中透视强度 [0,1]，由云面板 aerialPerspectiveScale 滑杆控制 */
    this._aerialPerspectiveScale = 0.0;

    /** 是否在控制台打印相机椭球高（WGS84，米）；仅在相机相对上一帧有变动时打印 */
    this._logCameraAltitude = options.logCameraAltitude ?? false;
    this._logCameraPositionEpsilonMeters =
      options.logCameraPositionEpsilonMeters ?? 0.05;
    this._logCameraDirectionEpsilon =
      options.logCameraDirectionEpsilon ?? 1e-5;
    /** @type {((scene: unknown, time: number) => void) | null} */
    this._cameraAltitudePostRenderHandler = null;
    /** @type {boolean} */
    this._cameraAltitudeLogStateInitialized = false;
    /** @type {object | null} */
    this._lastCameraPosForAltitudeLog = null;
    /** @type {object | null} */
    this._lastCameraDirForAltitudeLog = null;
    /** @type {object | null} */
    this._scratchCartographic = null;
    this._autoAddStage = options.autoAddStage ?? true;
  }

  _getAltitudeCorrectionOffsetKm(bottomRadiusMeters: any) {
    const Cesium = window.Cesium;
    if (!Cesium) return { x: 0, y: 0, z: 0 };
    const ellipsoid = this.viewer?.scene?.globe?.ellipsoid;
    const cameraPos = this.viewer?.camera?.positionWC;
    if (!ellipsoid || !cameraPos) return new Cesium.Cartesian3(0, 0, 0);
    const carto = Cesium.Cartographic.fromCartesian(cameraPos, ellipsoid);
    if (!carto) return new Cesium.Cartesian3(0, 0, 0);
    const surface = Cesium.Cartesian3.fromRadians(
      carto.longitude,
      carto.latitude,
      0.0,
      ellipsoid
    );
    const normal = ellipsoid.geodeticSurfaceNormal(surface, new Cesium.Cartesian3());
    const center = Cesium.Cartesian3.subtract(
      surface,
      Cesium.Cartesian3.multiplyByScalar(
        normal,
        Number(bottomRadiusMeters) || 0,
        new Cesium.Cartesian3()
      ),
      new Cesium.Cartesian3()
    );
    const offsetMeters = Cesium.Cartesian3.negate(center, new Cesium.Cartesian3());
    return new Cesium.Cartesian3(
      offsetMeters.x * 0.001,
      offsetMeters.y * 0.001,
      offsetMeters.z * 0.001
    );
  }

  /**
   * 仅地面云影模式：不加载 LUT、不叠加空中透视，只把 BSM 阴影乘到 Cesium 原生场景颜色上。
   * 供体积云与原生 skyAtmosphere/skyBox/光照共存时使用。
   */
  _initShadowOnly(Cesium: any, scene: any, context: any) {
    this._shadowDummyTexture = new Cesium.Texture({
      context,
      width: 1,
      height: 1,
      pixelFormat: Cesium.PixelFormat.RGBA,
      pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
      source: { arrayBufferView: new Uint8Array([0, 0, 0, 0]), width: 1, height: 1 },
    });
    const self = this;
    const uniforms: Record<string, any> = {
      u_cameraPosition: () => {
        const wc = self.viewer.camera.positionWC;
        const out = self._scratchCamKm || (self._scratchCamKm = new Cesium.Cartesian3());
        out.x = wc.x * 0.001;
        out.y = wc.y * 0.001;
        out.z = wc.z * 0.001;
        return out;
      },
      u_altitudeCorrection: () =>
        self._getAltitudeCorrectionOffsetKm(self.atmosphereParams.bottomRadius),
      u_sunDirection: () =>
        self.viewer.scene.context?.uniformState?.sunDirectionWC ??
        (self._scratchSunFallback || (self._scratchSunFallback = new Cesium.Cartesian3(1, 0, 0))),
      u_cloudShadowEnabled: () => (self._cloudShadowEnabled ? 1 : 0),
      u_cloudShadowScale: () => self._cloudShadowTexScale ?? 1.0,
      u_cloudShadowDecode: () =>
        self._cloudShadowDecode ??
        (self._scratchDecodeFallback || (self._scratchDecodeFallback = new Cesium.Cartesian4(1.0, 1.0, 1.0, 1.0))),
      u_cloudShadowBuffer: () =>
        self._cloudShadowBuffer ?? self._shadowDummyTexture,
      u_cloudShadowNear: () => self._cloudShadowNear ?? 0.1,
      u_cloudShadowFar: () => self._cloudShadowFar ?? 200000.0,
      u_cloudShadowTopHeight: () => self._cloudShadowTopHeight ?? 5000.0,
      u_cloudShadowAltitudeFadeStart: () =>
        self._cloudShadowAltitudeFadeStart ?? self._cloudShadowTopHeight ?? 5000.0,
      u_cloudShadowAltitudeFadeEnd: () =>
        self._cloudShadowAltitudeFadeEnd ?? ((self._cloudShadowTopHeight ?? 5000.0) + 8000.0),
      u_cloudShadowBottomRadius: () =>
        self._cloudShadowBottomRadius ?? self.atmosphereParams.bottomRadius,
      u_cloudShadowIntervals: () =>
        self._cloudShadowIntervals ??
        (self._scratchIntervalsFallback || (self._scratchIntervalsFallback = [
          new Cesium.Cartesian2(0, 0), new Cesium.Cartesian2(0, 0),
          new Cesium.Cartesian2(0, 0), new Cesium.Cartesian2(0, 0),
        ])),
      u_cloudShadowMatrices: () =>
        self._cloudShadowMatrices ??
        (self._scratchMatricesFallback || (self._scratchMatricesFallback = [
          Cesium.Matrix4.IDENTITY.clone(), Cesium.Matrix4.IDENTITY.clone(),
          Cesium.Matrix4.IDENTITY.clone(), Cesium.Matrix4.IDENTITY.clone(),
        ])),
      u_cloudShadowTexelSize: () =>
        self._cloudShadowTexelSize ??
        (self._scratchTexelFallback || (self._scratchTexelFallback = new Cesium.Cartesian2(1 / 512, 1 / 512))),
      u_cloudShadowPcfTaps: () =>
        Math.max(1, Math.min(16, Math.round(self._cloudShadowPcfTaps ?? 16))),
      u_geometricErrorCorrectionAmount: () =>
        self._geometricErrorCorrectionAmount ?? 0.0,
      u_bsmGroundOpticalDepthScale: () =>
        self._bsmGroundOpticalDepthScale ?? 1.0,
      u_cloudShadowFloor: () => self._cloudShadowFloor ?? 0.3,
    };
    this.stage = new Cesium.PostProcessStage({
      name: "AerialPerspectiveEffect",
      fragmentShader: getCloudGroundShadowFragmentShader(),
      uniforms,
    });
    if (self._autoAddStage !== false) {
      scene.postProcessStages.add(this.stage);
    }
  }

  /**
   * 异步初始化：加载 LUT（.bin）+ 加载 aerial fragment，创建 PostProcessStage。
   * 注意：这里只负责空中透视（几何像素），天空仍由 AtmospherePostProcess 或其他 sky stage 负责。
   * @returns {Promise<void>}
   */
  async init() {
    if (this._ready) return this._ready;
    const scene = this.viewer.scene;
    const context = scene.context;
    const gl = context._gl;
    if (!(gl instanceof WebGL2RenderingContext)) {
      throw new Error(
        "AerialPerspectiveEffect 需要 WebGL2（用于 3D 散射纹理）。",
      );
    }

    const Cesium = window.Cesium;
    if (!Cesium) throw new Error("需要全局 Cesium。");

    this._ready = (async () => {
      if (this._shadowOnly) {
        this._initShadowOnly(Cesium, scene, context);
        return;
      }
      // 1. 预计算 LUT（与 AtmospherePostProcess 一致）
      this.textures = await loadPrecomputedTextures(
        this.assetsBaseUrl,
        context,
        Cesium,
      );

      // 2. 预先为 BSM blit 分配 Cesium.Texture（与 AtmospherePostProcess 一致）
      const BSM_SIZE = 1024;
      const canHalfFloat =
        !!context.halfFloatingPointTexture && !!context.colorBufferHalfFloat;
      const bsmPixelDatatype = canHalfFloat
        ? Cesium.PixelDatatype.HALF_FLOAT
        : Cesium.PixelDatatype.UNSIGNED_BYTE;
      console.warn(
        `[AerialPerspective] cloudShadow texture datatype=${
          canHalfFloat ? "HALF_FLOAT" : "UNSIGNED_BYTE"
        }`,
      );
      this._cloudShadowCesiumTexture = new Cesium.Texture({
        context,
        width: BSM_SIZE,
        height: BSM_SIZE,
        pixelFormat: Cesium.PixelFormat.RGBA,
        pixelDatatype: bsmPixelDatatype,
        sampler: new Cesium.Sampler({
          minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
          magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
          wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
          wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
        }),
      });
      this._cloudShadowTexScale = canHalfFloat ? 1.0 : 0.02;
      this._cloudShadowTexClamp01 = !canHalfFloat;
      this._cloudShadowDummyArray = null;

      // 3. 加载 Bruneton runtime + Cesium 版 aerialPerspectiveEffect.frag（无 #include）
      const shaderOpts = { shaderBaseUrl: this.shaderBaseUrl };
      const [definitions, common, runtime, aerialFrag] = await Promise.all([
        loadShaderSource("bruneton/definitions.glsl", shaderOpts),
        loadShaderSource("bruneton/common.glsl", shaderOpts),
        loadShaderSource("bruneton/runtime.glsl", shaderOpts),
        loadShaderSource("aerialPerspectiveEffect.frag", shaderOpts),
      ]);

      const c = PRECOMPUTE_CONSTANTS;
      const precisionHeader = `
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
`;
      const defines = [
        "#define COMBINED_SCATTERING_TEXTURES",
        `#define SCATTERING_TEXTURE_R_SIZE ${c.SCATTERING_TEXTURE_R_SIZE}`,
        `#define SCATTERING_TEXTURE_MU_SIZE ${c.SCATTERING_TEXTURE_MU_SIZE}`,
        `#define SCATTERING_TEXTURE_MU_S_SIZE ${c.SCATTERING_TEXTURE_MU_S_SIZE}`,
        `#define SCATTERING_TEXTURE_NU_SIZE ${c.SCATTERING_TEXTURE_NU_SIZE}`,
        `#define TRANSMITTANCE_TEXTURE_WIDTH ${c.TRANSMITTANCE_TEXTURE_WIDTH}`,
        `#define TRANSMITTANCE_TEXTURE_HEIGHT ${c.TRANSMITTANCE_TEXTURE_HEIGHT}`,
        `#define IRRADIANCE_TEXTURE_WIDTH ${c.IRRADIANCE_TEXTURE_WIDTH}`,
        `#define IRRADIANCE_TEXTURE_HEIGHT ${c.IRRADIANCE_TEXTURE_HEIGHT}`,
      ].join("\n");

      // runtime.glsl 需要这些全局 uniforms（必须在 runtime 之前声明）
      const globalUniformsForRuntime = `
uniform AtmosphereParameters ATMOSPHERE;
uniform vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform sampler2D transmittance_texture;
uniform sampler3D scattering_texture;
uniform sampler3D single_mie_scattering_texture;
uniform sampler3D higher_order_scattering_texture;
uniform sampler2D irradiance_texture;
`;

      const fragmentSource =
        precisionHeader +
        defines +
        "\n" +
        definitions +
        "\n" +
        common +
        "\n" +
        globalUniformsForRuntime +
        runtime +
        "\n" +
        aerialFrag;

      // 4. 构建 uniforms（参考 AtmospherePostProcess.init 中的同名部分）
      const flatAtmosphere = flattenAtmosphereUniform(
        this.atmosphereParams.toUniform(),
      );

      const self = this;
      const uniforms: Record<string, any> = {
        u_cameraPosition: () => {
          const wc = self.viewer.camera.positionWC;
          // runtime.glsl 里用 km 单位
          return new Cesium.Cartesian3(wc.x * 0.001, wc.y * 0.001, wc.z * 0.001);
        },
        u_altitudeCorrection: () =>
          self._getAltitudeCorrectionOffsetKm(self.atmosphereParams.bottomRadius),
        u_sunDirection: () =>
          self.viewer.scene.context?.uniformState?.sunDirectionWC ??
          new Cesium.Cartesian3(1, 0, 0),
        u_sunPixelAngle: () => {
          const cam = self.viewer.camera;
          const h =
            (self.viewer.scene.canvas &&
              self.viewer.scene.canvas.clientHeight) ||
            1080;
          const fov =
            cam.frustum && cam.frustum.fov != null
              ? cam.frustum.fov
              : Math.PI / 3;
          return Math.max(fov / h, 1e-6);
        },
        transmittance_texture: () => self.textures.transmittanceTexture,
        scattering_texture: () => self.textures.scatteringTexture,
        single_mie_scattering_texture: () =>
          self.textures.singleMieScatteringTexture,
        higher_order_scattering_texture: () =>
          self.textures.higherOrderScatteringTexture,
        SUN_SPECTRAL_RADIANCE_TO_LUMINANCE: () => {
          const v = self.atmosphereParams.sunRadianceToRelativeLuminance;
          return new Cesium.Cartesian3(v[0], v[1], v[2]);
        },
        SKY_SPECTRAL_RADIANCE_TO_LUMINANCE: () => {
          const v = self.atmosphereParams.skyRadianceToRelativeLuminance;
          return new Cesium.Cartesian3(v[0], v[1], v[2]);
        },
      };

      for (const [key, value] of Object.entries(flatAtmosphere)) {
        if (
          Array.isArray(value) &&
          value.length === 3 &&
          value.every(Number.isFinite)
        ) {
          uniforms[key] = new Cesium.Cartesian3(value[0], value[1], value[2]);
        } else {
          uniforms[key] = value;
        }
      }

      const METER_TO_KM = 0.001;
      uniforms["ATMOSPHERE.bottom_radius"] = () =>
        self.atmosphereParams.bottomRadius * METER_TO_KM;
      uniforms["ATMOSPHERE.top_radius"] = () =>
        self.atmosphereParams.topRadius * METER_TO_KM;
      // 曝光只在 AtmospherePostProcess 线性段乘入；此处不再绑定 u_atmosphereExposure
      uniforms.u_atmosphereExposure = () => self.viewer.scene.postProcessStages.getStageByName("AtmosphereFromThreeGeospatial")?._atmosphereExposure ?? 1.5;
      // Cloud shadow BSM uniforms（由外部 setCloudShadow 提供）
      uniforms.u_cloudShadowEnabled = () => (self._cloudShadowEnabled ? 1 : 0);
      uniforms.u_cloudShadowScale = () => self._cloudShadowTexScale ?? 1.0;
      uniforms.u_cloudShadowDecode = () =>
        self._cloudShadowDecode ??
        new Cesium.Cartesian4(1.0, 1.0, 1.0, 1.0);
      uniforms.u_cloudShadowBuffer = () =>
        self._cloudShadowBuffer ?? self.textures.transmittanceTexture;
      uniforms.u_cloudShadowNear = () => self._cloudShadowNear ?? 0.1;
      uniforms.u_cloudShadowFar = () => self._cloudShadowFar ?? 200000.0;
      uniforms.u_cloudShadowTopHeight = () =>
        self._cloudShadowTopHeight ?? 5000.0;
      uniforms.u_cloudShadowAltitudeFadeStart = () =>
        self._cloudShadowAltitudeFadeStart ?? self._cloudShadowTopHeight ?? 5000.0;
      uniforms.u_cloudShadowAltitudeFadeEnd = () =>
        self._cloudShadowAltitudeFadeEnd ?? ((self._cloudShadowTopHeight ?? 5000.0) + 8000.0);
      uniforms.u_cloudShadowBottomRadius = () =>
        self._cloudShadowBottomRadius ?? self.atmosphereParams.bottomRadius;
      uniforms.u_cloudShadowIntervals = () =>
        self._cloudShadowIntervals ??
        [
          new Cesium.Cartesian2(0, 0),
          new Cesium.Cartesian2(0, 0),
          new Cesium.Cartesian2(0, 0),
          new Cesium.Cartesian2(0, 0),
        ];
      uniforms.u_cloudShadowMatrices = () =>
        self._cloudShadowMatrices ??
        [
          Cesium.Matrix4.IDENTITY.clone(),
          Cesium.Matrix4.IDENTITY.clone(),
          Cesium.Matrix4.IDENTITY.clone(),
          Cesium.Matrix4.IDENTITY.clone(),
        ];
      uniforms.u_cloudShadowTexelSize = () =>
        self._cloudShadowTexelSize ?? new Cesium.Cartesian2(1 / 512, 1 / 512);
      uniforms.u_geometricErrorCorrectionAmount = () =>
        self._geometricErrorCorrectionAmount ?? 0.0;
      uniforms.u_cloudShadowPcfTaps = () =>
        Math.max(1, Math.min(16, Math.round(self._cloudShadowPcfTaps ?? 16)));

      // shadowLength MRT 纹理（可选）
      uniforms.u_cloudShadowLengthEnabled = () =>
        self._cloudShadowLengthEnabled ? 1 : 0;
      uniforms.u_cloudShadowLengthScale = () =>
        self._cloudShadowLengthScale ?? 1.0;
      uniforms.u_cloudShadowLengthTexture = () =>
        self._cloudShadowLengthTexture ??
        self.textures.transmittanceTexture;

      // 丁达尔调试与强度
      uniforms.u_debugTyndall = () => self._debugTyndallMode ?? 0;
      uniforms.u_tyndallScale = () => self._tyndallScale ?? 1.0;
      uniforms.u_bsmTyndallOpticalDepthScale = () =>
        self._bsmTyndallOpticalDepthScale ?? 1.0;
      uniforms.u_bsmGroundOpticalDepthScale = () =>
        self._bsmGroundOpticalDepthScale ?? 1.0;

      // 空中透视强度：由云面板 aerialPerspectiveScale 滑杆通过 cloudParamsApply 注入
      uniforms.u_aerialPerspectiveScale = () =>
        self._aerialPerspectiveScale ?? 0.0;
      // 云下地面直射光地板（天空漫射光占比）：默认 0.3，厚云下地面不再近乎全黑
      uniforms.u_cloudShadowFloor = () => self._cloudShadowFloor ?? 0.3;

      this.stage = new Cesium.PostProcessStage({
        name: "AerialPerspectiveEffect",
        fragmentShader: fragmentSource,
        uniforms,
      });

      if (self._autoAddStage !== false) {
        scene.postProcessStages.add(this.stage);
      }

      if (self._logCameraAltitude) {
        const ellipsoid =
          self.viewer.scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
        self._scratchCartographic = new Cesium.Cartographic();
        self._lastCameraPosForAltitudeLog = new Cesium.Cartesian3();
        self._lastCameraDirForAltitudeLog = new Cesium.Cartesian3();
        self._cameraAltitudePostRenderHandler = function () {
          const cam = self.viewer.camera;
          const pos = cam.positionWC;
          const dir = cam.directionWC;

          const epsPos = self._logCameraPositionEpsilonMeters;
          const epsDir = self._logCameraDirectionEpsilon;
          if (self._cameraAltitudeLogStateInitialized) {
            const dist = Cesium.Cartesian3.distance(
              pos,
              self._lastCameraPosForAltitudeLog,
            );
            const dotDir = Cesium.Cartesian3.dot(dir, self._lastCameraDirForAltitudeLog);
            if (dist < epsPos && 1.0 - dotDir < epsDir) {
              return;
            }
          }
          self._cameraAltitudeLogStateInitialized = true;
          Cesium.Cartesian3.clone(pos, self._lastCameraPosForAltitudeLog);
          Cesium.Cartesian3.clone(dir, self._lastCameraDirForAltitudeLog);

          Cesium.Cartographic.fromCartesian(
            pos,
            ellipsoid,
            self._scratchCartographic,
          );
          const c = self._scratchCartographic;
          const hMeters = c.height;
          const lonDeg = Cesium.Math.toDegrees(c.longitude);
          const latDeg = Cesium.Math.toDegrees(c.latitude);
          const rKm = Cesium.Cartesian3.magnitude(pos) * 0.001;
          console.warn(
            `[AerialPerspective] 相机高度(WGS84): ${hMeters.toFixed(1)} m | ${(hMeters * 0.001).toFixed(3)} km | 地心距 ${rKm.toFixed(3)} km | lon ${lonDeg.toFixed(4)}° lat ${latDeg.toFixed(4)}°`,
          );
        };
        self.viewer.scene.postRender.addEventListener(
          self._cameraAltitudePostRenderHandler,
        );
      }
    })();

    return this._ready;
  }

  /**
   * 供体积云 / BSM 管线在每帧更新 cloud shadow atlas 时调用。
   * 与 AtmospherePostProcess.setCloudShadow 完全一致，目的是保持两条链路对 BSM 的理解统一。
   */
  setCloudShadow(options: any) {
    const Cesium = window.Cesium;
    this._cloudShadowEnabled = options.enabled ?? false;
    this._cloudShadowBuffer = options.texture ?? null;
    if (options.scale !== undefined) this._cloudShadowTexScale = options.scale;
    if (options.decode) {
      const d = options.decode;
      if (!this._cloudShadowDecode) {
        this._cloudShadowDecode = new Cesium.Cartesian4(
          d.x ?? 1.0,
          d.y ?? 1.0,
          d.z ?? 1.0,
          d.w ?? 1.0,
        );
      } else {
        this._cloudShadowDecode.x = d.x ?? 1.0;
        this._cloudShadowDecode.y = d.y ?? 1.0;
        this._cloudShadowDecode.z = d.z ?? 1.0;
        this._cloudShadowDecode.w = d.w ?? 1.0;
      }
    }
    this._cloudShadowNear = options.near ?? this._cloudShadowNear ?? 0.1;
    this._cloudShadowFar = options.far ?? 200000.0;
    this._cloudShadowTopHeight = options.topHeight ?? 5000.0;
    this._cloudShadowAltitudeFadeStart = options.altitudeFadeStart ?? this._cloudShadowTopHeight;
    this._cloudShadowAltitudeFadeEnd = options.altitudeFadeEnd ?? (this._cloudShadowTopHeight + 8000.0);
    this._cloudShadowBottomRadius = options.bottomRadius ?? this.atmosphereParams.bottomRadius;
    this._cloudShadowIntervals = options.intervals ?? null;
    this._cloudShadowMatrices = options.matrices ?? null;
    if (options.texelSize) {
      const sx = options.texelSize.x ?? options.texelSize[0] ?? 1 / 512;
      const sy = options.texelSize.y ?? options.texelSize[1] ?? 1 / 512;
      if (!this._cloudShadowTexelSize) {
        this._cloudShadowTexelSize = new Cesium.Cartesian2(sx, sy);
      } else {
        this._cloudShadowTexelSize.x = sx;
        this._cloudShadowTexelSize.y = sy;
      }
    }
    if (options.geometricErrorCorrectionAmount !== undefined) {
      this._geometricErrorCorrectionAmount = options.geometricErrorCorrectionAmount;
    }
    if (options.pcfTaps !== undefined) {
      this._cloudShadowPcfTaps = options.pcfTaps;
    }
    if (options.groundAmbientFloor !== undefined) {
      this._cloudShadowFloor = options.groundAmbientFloor;
    }
  }

  /**
   * 设置云 shadowLength 纹理（由云 MRT 渲染管线提供）。
   */
  setCloudShadowLength(options: any) {
    this._cloudShadowLengthEnabled = options.enabled ?? false;
    this._cloudShadowLengthTexture = options.texture ?? null;
    if (options.scale !== undefined) this._cloudShadowLengthScale = options.scale;
  }

  /**
   * 当前相机相对椭球的的海拔高（米，WGS84）。需在 viewer 已创建后调用。
   * @returns {number}
   */
  getCameraAltitudeMeters() {
    const Cesium = window.Cesium;
    if (!Cesium || !this.viewer?.camera?.positionWC) {
      return NaN;
    }
    const ellipsoid =
      this.viewer.scene.globe?.ellipsoid ?? Cesium.Ellipsoid.WGS84;
    const c = new Cesium.Cartographic();
    Cesium.Cartographic.fromCartesian(
      this.viewer.camera.positionWC,
      ellipsoid,
      c,
    );
    return c.height;
  }

  destroy() {
    const alive = Boolean(this.viewer && !this.viewer.isDestroyed?.());
    try {
      const scene = alive ? this.viewer?.scene : null;
      if (this._cameraAltitudePostRenderHandler && scene) {
        try { scene.postRender.removeEventListener(this._cameraAltitudePostRenderHandler); } catch { /* ignore */ }
      }
      this._cameraAltitudePostRenderHandler = null;
      this._cameraAltitudeLogStateInitialized = false;
      this._lastCameraPosForAltitudeLog = null;
      this._lastCameraDirForAltitudeLog = null;
      this._scratchCartographic = null;
      if (this.stage && scene && scene.postProcessStages) {
        try { scene.postProcessStages.remove(this.stage); } catch { /* ignore */ }
      }
      this.stage = null;
    } finally {
      if (this.textures) {
        for (const texture of Object.values(this.textures)) {
          try { (texture as any)?.destroy?.(); } catch { /* ignore */ }
        }
        this.textures = null;
      }
      this._ready = null;
      if (this._cloudShadowCesiumTexture) {
        try { this._cloudShadowCesiumTexture.destroy(); } catch { /* ignore */ }
        this._cloudShadowCesiumTexture = null;
      }
      if (this._shadowDummyTexture) {
        try { this._shadowDummyTexture.destroy(); } catch { /* ignore */ }
        this._shadowDummyTexture = null;
      }
    }
  }
}

