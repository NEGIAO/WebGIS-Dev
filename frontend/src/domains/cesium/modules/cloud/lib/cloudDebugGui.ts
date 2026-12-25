export function setupCloudDebugGui(pipeline: any): any {
  const dat = typeof window !== "undefined" && (window as any).dat ? (window as any).dat : null;
  if (!dat?.GUI) {
    console.warn("[Pipeline] enableGui=true 但未找到 dat.GUI，跳过调试面板");
    return null;
  }
  const gui = new dat.GUI({ name: "体积云管线" });
  const p = pipeline.params, ls = p.layers;
  const f = gui.addFolder("云层");
  f.add(ls[0], "altitude", 0, 20000, 50).name("层0底高(m)");
  f.add(ls[0], "height", 0, 10000, 50).name("层0厚度(m)");
  f.add(ls[0], "coverage", 0, 1, 0.01).name("层0覆盖度");
  f.add(ls[1], "altitude", 0, 20000, 50).name("层1底高(m)");
  f.add(ls[1], "height", 0, 10000, 50).name("层1厚度(m)");
  f.add(ls[1], "coverage", 0, 1, 0.01).name("层1覆盖度");
  f.add(ls[2], "altitude", 0, 20000, 50).name("层2底高(m)");
  f.add(ls[2], "height", 0, 10000, 50).name("层2厚度(m)");
  f.add(ls[2], "coverage", 0, 1, 0.01).name("层2覆盖度");
  f.add(p, "shapeRepeat", 1.0, 8.0, 0.1).name("主体噪声频率");
  f.add(p, "shapeDetailRepeat", 0.0005, 0.02, 0.0001).name("细节噪声频率");
  f.add(ls[0], "shapeDetailAmount", 0.0, 1.5, 0.01).name("层0细节权重");
  f.add(ls[1], "shapeDetailAmount", 0.0, 1.5, 0.01).name("层1细节权重");
  f.add(ls[2], "shapeDetailAmount", 0.0, 1.5, 0.01).name("层2细节权重");
  f.add(ls[0], "weatherExponent", 0.2, 2.0, 0.01).name("层0天气指数");
  f.add(ls[1], "weatherExponent", 0.2, 2.0, 0.01).name("层1天气指数");
  f.add(ls[2], "weatherExponent", 0.2, 2.0, 0.01).name("层2天气指数");
  f.add(ls[0], "coverageFilterWidth", 0.1, 1.0, 0.01).name("层0覆盖过滤宽度");
  f.add(ls[1], "coverageFilterWidth", 0.1, 1.0, 0.01).name("层1覆盖过滤宽度");
  f.add(ls[2], "coverageFilterWidth", 0.1, 1.0, 0.01).name("层2覆盖过滤宽度");
  f.open();

  const l = gui.addFolder("光照");
  l.add(p, "sunIntensity", 0, 150, 5).name("太阳强度");
  l.add(p, "skyToSunRatio", 0.05, 0.6, 0.01).name("天空/太阳比");
  l.add(p, "cloudExposure", 0.1, 5.0, 0.1).name("云曝光");
  l.add(p, "magentaFixStrength", 0.0, 2.0, 0.05).name("落日去品红强度");
  l.add(p, "edgeAlphaCutoff", 0.0, 0.2, 0.005).name("边缘Alpha裁剪");
  l.add(p, "aerialPerspectiveScale", 0, 3, 0.1).name("大气透视");

  const s = gui.addFolder("散射");
  s.add(p, "scatterG1", 0, 0.99, 0.01).name("前向散射G");
  s.add(p, "scatterG2", -0.99, 0, 0.01).name("后向散射G");
  s.add(p, "multiScatteringOctaves", 1, 12, 1).name("多散射阶数");

  const a = gui.addFolder("动画");
  a.add(p, "windSpeed", 0, 1, 0.0001).name("风速");
  a.add(p, "evolutionSpeed", 0, 0.0001, 0.000001).name("演化速度");
  a.add(p, "distFadeStart", 5000, 100000, 1000).name("远处衰减起点(m)");
  a.add(p, "distFadeEnd", 20000, 200000, 1000).name("远处衰减终点(m)");

  const o = gui.addFolder("开关");
  o.add(p, "cloudsVisible").name("显示云").onChange((v: any) => {
    if (pipeline.cloudStage) pipeline.cloudStage.enabled = v;
  });
  o.add(p, "useShadowBuffer").name("BSM(云阴影)");
  o.add(p, "shadowLengthEnabled").name("阴影长度(丁达尔)");
  o.add(p, "hazeEnabled").name("雾效(HAZE)");
  o.add(p, "temporalEnabled").name("TAA");
  o.add(p, "maxSteps", 64, 1200, 1).name("主采样步数");
  o.add(p, "minStepSize", 5.0, 200.0, 1.0).name("最小步长");
  o.add(p, "blueNoiseScale", 0.25, 4.0, 0.05).name("噪声采样缩放");
  o.add(p, "jitterStrength", 0.0, 1.0, 0.01).name("抖动强度");

  const bsm = gui.addFolder("BSM 缩放");
  const syncBsmScale = (key: string, val: any) => {
    if (pipeline.atmosphere) pipeline.atmosphere[`_${key}`] = val;
    if (pipeline.aerial) pipeline.aerial[`_${key}`] = val;
  };
  p._bsmGroundScale = 0.3; p._bsmTyndallScale = 1.0;
  bsm.add(p, "_bsmGroundScale", 0.1, 20.0, 0.1).name("OD缩放(地面)").onChange((v: any) => syncBsmScale("bsmGroundOpticalDepthScale", v));
  bsm.add(p, "_bsmTyndallScale", 0.1, 20.0, 0.1).name("OD缩放(光柱)").onChange((v: any) => syncBsmScale("bsmTyndallOpticalDepthScale", v));
  bsm.add(p, "shadowFar", 20000, 500000, 5000).name("阴影覆盖距离");
  bsm.add(p, "shadowSplitLambda", 0.0, 1.0, 0.05).name("近处分配");
  bsm.add(p, "shadowFadeScale", 0.0, 5.0, 0.1).name("边缘扩展");
  syncBsmScale("bsmGroundOpticalDepthScale", p._bsmGroundScale);
  syncBsmScale("bsmTyndallOpticalDepthScale", p._bsmTyndallScale);

  return gui;
}
