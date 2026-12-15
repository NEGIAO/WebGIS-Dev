/**
 * 将 WebGIS 工具面板 cloudParams 同步到 ThreeGeospatialPipeline / LensFlare。
 * 单一职责：参数映射，不含生命周期。
 *
 * @module Cloud/cloudParamsApply
 */

/**
 * 把面板参数写入 pipeline.params（原地修改，下一帧 uniforms 生效）。
 * @param {import('./lib/ThreeGeospatialPipeline').ThreeGeospatialPipeline | null} pipeline
 * @param {Record<string, unknown>} panelParams
 */
export function applyCloudPanelParams(pipeline: any, panelParams: Record<string, unknown>) {
  if (!pipeline?.params || !panelParams) return;
  const p = pipeline.params;
  const layers = p.layers;

  // 显示
  if (typeof panelParams.cloudsEnabled === 'boolean') {
    p.cloudsVisible = panelParams.cloudsEnabled;
    if (pipeline.cloudStage) pipeline.cloudStage.enabled = panelParams.cloudsEnabled;
  }

  // 三层云
  if (layers?.[0]) {
    if (num(panelParams.layer0Altitude) != null) layers[0].altitude = num(panelParams.layer0Altitude);
    if (num(panelParams.layer0Height) != null) layers[0].height = num(panelParams.layer0Height);
    if (num(panelParams.layer0Coverage) != null) layers[0].coverage = num(panelParams.layer0Coverage);
  }
  if (layers?.[1]) {
    if (num(panelParams.layer1Altitude) != null) layers[1].altitude = num(panelParams.layer1Altitude);
    if (num(panelParams.layer1Height) != null) layers[1].height = num(panelParams.layer1Height);
    if (num(panelParams.layer1Coverage) != null) layers[1].coverage = num(panelParams.layer1Coverage);
  }
  if (layers?.[2]) {
    if (num(panelParams.layer2Altitude) != null) layers[2].altitude = num(panelParams.layer2Altitude);
    if (num(panelParams.layer2Height) != null) layers[2].height = num(panelParams.layer2Height);
    if (num(panelParams.layer2Coverage) != null) layers[2].coverage = num(panelParams.layer2Coverage);
  }
  // 与 V3.7.35 一致：流畅档关闭云体细节侵蚀，均衡/极致保留完整细节。
  if (layers && ['smooth', 'balanced', 'ultra'].includes(String(panelParams.quality))) {
    const detail = panelParams.quality === 'smooth' ? 0 : 1;
    for (let i = 0; i < 3; i++) if (layers[i]) layers[i].shapeDetailAmount = i < 2 ? detail : 0;
  }

  // 标量字段直接对齐 pipeline.params
  const scalarKeys = [
    'sunIntensity',
    'cloudExposure',
    'skyToSunRatio',
    // 天空补光强度：决定云体自阴影面的亮度（阴影区只靠它和多次散射）
    'skyLightScale',
    'aerialPerspectiveScale',
    'magentaFixStrength',
    'scatterG1',
    'scatterG2',
    'multiScatteringOctaves',
    'windSpeed',
    'evolutionSpeed',
    'distFadeStart',
    'distFadeEnd',
    'maxSteps',
    'maxRayDistance',
    'shadowFar',
    'shadowSplitLambda',
    'shadowFadeScale',
    'altitudeFadeRange',
    // 性能旋钮：直接决定主 raymarch 采样量、太阳方向采样、BSM 分辨率与低频更新节奏。
    'minStepSize',
    'maxStepSize',
    'perspectiveStepScale',
    'maxStepsToSun',
    // 太阳方向积分的固定长度：与采样数解耦，避免「档位越高云越黑」
    'secondaryRayDistance',
    'maxShadowLengthIterationCount',
    'shadowMapSize',
    'bsmUpdateInterval',
    'shadowPcfTaps',
    'jitterStrength',
    // 云下地面阴影地板（0~1）：阴影只压暗直射分量，避免地面近乎全黑
    'groundShadowFloor',
  ];
  for (const key of scalarKeys) {
    const v = num(panelParams[key]);
    if (v != null) p[key] = v;
  }

  // 云主 raymarch 分辨率缩放：V3.4.x 起走管线方法运行时重建 stage（切档免重开体积云）；
  // 方法内部同步 params，init 前调用则仅记录待 init 使用。
  const resolutionScale = num(panelParams.cloudResolutionScale);
  if (resolutionScale != null && typeof pipeline.setCloudResolutionScale === 'function') {
    pipeline.setCloudResolutionScale(resolutionScale);
  }

  // 云层高度基准：absolute=相对海平面 0m；terrain=相对相机下方地形表面
  if (panelParams.altitudeMode === 'absolute' || panelParams.altitudeMode === 'terrain') {
    p.altitudeMode = panelParams.altitudeMode;
  }

  // 布尔开关
  if (typeof panelParams.useShadowBuffer === 'boolean') p.useShadowBuffer = panelParams.useShadowBuffer;
  if (typeof panelParams.shadowLengthEnabled === 'boolean') p.shadowLengthEnabled = panelParams.shadowLengthEnabled;
  if (typeof panelParams.hazeEnabled === 'boolean') p.hazeEnabled = panelParams.hazeEnabled;
  if (typeof panelParams.temporalEnabled === 'boolean') p.temporalEnabled = panelParams.temporalEnabled;
  if (typeof panelParams.shadowResolveEnabled === 'boolean') p.shadowResolveEnabled = panelParams.shadowResolveEnabled;

  // BSM OD 缩放（同步大气 + Aerial 两侧）
  const groundScale = num(panelParams.bsmGroundScale);
  const tyndallScale = num(panelParams.bsmTyndallScale);
  if (groundScale != null) {
    p._bsmGroundScale = groundScale;
    if (pipeline.atmosphere) pipeline.atmosphere._bsmGroundOpticalDepthScale = groundScale;
    if (pipeline.aerial) pipeline.aerial._bsmGroundOpticalDepthScale = groundScale;
  }
  if (tyndallScale != null) {
    p._bsmTyndallScale = tyndallScale;
    if (pipeline.atmosphere) pipeline.atmosphere._bsmTyndallOpticalDepthScale = tyndallScale;
    if (pipeline.aerial) pipeline.aerial._bsmTyndallOpticalDepthScale = tyndallScale;
  }

  // 原生天空/大气/光照由 Cesium 接管，不再同步自定义大气曝光与 stage 开关。
}

/**
 * 同步镜头光晕强度。
 * @param {{ setBloomIntensity?: Function, setGhostIntensity?: Function, setHaloIntensity?: Function, stage?: { enabled?: boolean } } | null} lensFlare
 * @param {Record<string, unknown>} panelParams
 */
export function applyLensFlareParams(lensFlare: any, panelParams: Record<string, unknown>) {
  if (!lensFlare || !panelParams) return;
  if (typeof panelParams.lensFlareEnabled === 'boolean' && lensFlare.stage) {
    lensFlare.stage.enabled = panelParams.lensFlareEnabled;
  }
  const bloom = num(panelParams.bloomIntensity);
  const ghost = num(panelParams.ghostIntensity);
  const halo = num(panelParams.haloIntensity);
  if (bloom != null) lensFlare.setBloomIntensity?.(bloom);
  if (ghost != null) lensFlare.setGhostIntensity?.(ghost);
  if (halo != null) lensFlare.setHaloIntensity?.(halo);
}

/**
 * @param {unknown} v
 * @returns {number | null}
 */
function num(v: any) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
