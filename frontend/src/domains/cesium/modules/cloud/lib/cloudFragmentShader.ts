/**
 * 功能名称：体积云片元着色器源 + WebGL 程序编译工具
 * 日    期：2026/11/13
 *
 * 从 ThreeGeospatialPipeline 拆出：getCloudFragmentShader 为 Bruneton
 * 大气集成的纯 GLSL 模板（零 JS 插值，字节级原样搬迁）；createGLProgram
 * 负责 WebGL2 程序编译/链接与静默失败，供云渲染低频管线使用。
 */


// ─── Cloud fragment shader (Bruneton integrated, no debug branches) ────────

export function getCloudFragmentShader() {
  return /* glsl */ `
const float RECIPROCAL_PI4 = 0.07957747154594767;
const float EVOLUTION_SCALE = 2e4;

uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler3D u_shapeTexture;
uniform sampler3D u_shapeDetailTexture;
uniform sampler3D u_stbnTexture;
uniform sampler2D u_weatherTexture;
uniform sampler2D u_turbulenceTexture;
uniform sampler2D u_blueNoise;
uniform float u_blueNoiseScale;
uniform float u_jitterStrength;
#ifndef USE_ATMOSPHERE_IRRADIANCE
uniform vec3 sunDirection;
#endif

uniform vec3 u_cameraPosition;
uniform vec3 u_altitudeCorrection;
uniform float u_cameraHeight;
uniform float u_bottomRadius;
uniform float u_minHeight;
uniform float u_maxHeight;
uniform vec4 u_minLayerHeights;
uniform vec4 u_maxLayerHeights;
uniform vec4 u_densityScales;
uniform vec4 u_shapeAmounts;
uniform vec4 u_shapeDetailAmounts;
uniform vec4 u_weatherExponents;
uniform vec4 u_shapeAlteringBiases;
uniform vec4 u_coverageFilterWidths;
uniform float u_maxSteps;
uniform float u_maxStepsToSun;
uniform float u_minStepSize;
uniform float u_maxStepSize;
uniform float u_maxRayDistance;
uniform float u_cameraNear;
uniform float u_shadowTopHeight;
uniform int u_shadowLengthEnabled;
uniform int u_hazeEnabled;
uniform int u_maxShadowLengthIterationCount;
uniform float u_minShadowLengthStepSize;
uniform float u_maxShadowLengthRayDistance;
uniform float u_hazeDensityScale;
uniform float u_hazeExponent;
uniform float u_hazeScatteringCoefficient;
uniform float u_hazeAbsorptionCoefficient;
uniform sampler2D u_shadowBuffer;
uniform float u_shadowScale;
uniform vec4 u_shadowDecode;
uniform vec2 u_shadowTexelSize;
uniform vec2 u_shadowIntervals[4];
uniform mat4 u_shadowMatrices[4];
uniform float u_shadowFar;
// V3.4.7：cascade 选择用 BSM published near（与 intervals/matrices 同一快照），
// 不再用当前相机 near，避免跳帧期间选择域与矩阵域不一致。
uniform float u_shadowNear;
uniform float u_maxShadowFilterRadius;
uniform int u_shadowPcfTaps;
uniform int u_useShadowBuffer;
uniform float u_skyLightScale;
uniform float u_weatherRepeat;
uniform vec2 u_localWeatherOffset;
uniform float u_shapeRepeat;
uniform vec3 u_shapeOffset;
uniform float u_shapeDetailRepeat;
uniform vec3 u_shapeDetailOffset;
uniform float u_turbulenceRepeat;
uniform float u_turbulenceDisplacement;
uniform vec4 u_coverages;
uniform float u_coverageHaze;
uniform float u_scatteringCoefficient;
uniform float u_absorptionCoefficient;
uniform float u_scatterG1;
uniform float u_scatterG2;
uniform float u_scatterMix;
uniform float u_sunIntensity;
uniform float u_skyToSunRatio;
uniform float u_powderScale;
uniform float u_powderExponent;
uniform float u_aerialPerspectiveScale;
uniform float u_cloudExposure;
uniform float u_magentaFixStrength;
uniform float u_edgeAlphaCutoff;
uniform vec2 u_resolution;
uniform float u_mipLevelScale;
uniform float u_perspectiveStepScale;
uniform float u_minDensity;
uniform float u_minExtinction;
uniform float u_minTransmittance;
// 远处云密度距离衰减：从 u_distFadeStart（米）开始线性降到0，到 u_distFadeEnd 完全消失
// 消除天际线附近云"堆在一起"的视觉拥挤
uniform float u_distFadeStart;
uniform float u_distFadeEnd;
// 相机高度渐变淡出：从 u_altitudeFadeStart 开始线性衰减，到 u_altitudeFadeEnd 完全消失
// 避免相机升过云顶后云层突然消失
uniform float u_altitudeFadeStart;
uniform float u_altitudeFadeEnd;
uniform float u_minSecondaryStepSize;
uniform float u_secondaryStepScale;
// 太阳方向积分的固定物理长度（米）。与采样数解耦，保证亮度不随画质档变化。
uniform float u_secondaryRayDistance;
uniform int u_multiScatteringOctaves;
uniform float u_lowLayerDensityBoost;
uniform vec4 u_densityProfileExpTerms;
uniform vec4 u_densityProfileExponents;
uniform vec4 u_densityProfileLinearTerms;
uniform vec4 u_densityProfileConstantTerms;
uniform vec3 u_minIntervalHeights;
uniform vec3 u_maxIntervalHeights;

uniform sampler2D u_historyTexture;
uniform mat4 u_prevViewProjection;
uniform float u_temporalAlpha;
uniform int u_temporalEnabled;
uniform int u_frame;

in vec2 v_textureCoordinates;

vec3 ACESFilmic(vec3 x) {
  float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

float saturate(float x) { return clamp(x, 0.0, 1.0); }
vec4 saturate(vec4 x) { return clamp(x, 0.0, 1.0); }
float remap(float v, float a, float b, float c, float d) { return c + (v - a) * (d - c) / (b - a); }
float remapClamped(float v, float a, float b, float c, float d) { return clamp(remap(v, a, b, c, d), min(c, d), max(c, d)); }
float remapClamped(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
vec4 remap(vec4 v, vec4 a, vec4 b, vec4 c, vec4 d) { return c + (v - a) * (d - c) / (b - a); }
vec4 remapClamped(vec4 v, vec4 a, vec4 b, vec4 c, vec4 d) { return clamp(remap(v, a, b, c, d), min(c, d), max(c, d)); }
vec4 remapClamped(vec4 v, vec4 a, vec4 b) { return clamp((v - a) / (b - a), 0.0, 1.0); }

vec3 reduceMagenta(vec3 color, float strength) {
  float magenta = max(0.0, min(color.r, color.b) - color.g);
  float fix = clamp(magenta * 5.0 * max(strength, 0.0), 0.0, 1.0);
  float target = color.g;
  color.r = mix(color.r, target, fix);
  color.b = mix(color.b, target, fix);
  return color;
}

vec2 raySphereIntersect(vec3 ro, vec3 rd, float radius) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - radius * radius;
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

void reconstructRay(out vec3 ro, out vec3 rd) {
  ro = u_cameraPosition + u_altitudeCorrection;
  vec2 uv = v_textureCoordinates * 2.0 - 1.0;
  vec4 clipPos = vec4(uv, 1.0, 1.0);
  vec4 viewPos = czm_inverseProjection * clipPos;
  viewPos /= viewPos.w;
  vec4 worldPos4 = czm_inverseView * viewPos;
  vec3 worldPos = worldPos4.xyz + u_altitudeCorrection;
  rd = normalize(worldPos - ro);
}

float getSTBN() {
  // 只有有效历史累积时才轮换 STBN。无累积的随机逐帧序列会直接表现为闪动颗粒。
  ivec3 size = textureSize(u_stbnTexture, 0);
  ivec2 pixel = ivec2(gl_FragCoord.xy) % size.xy;
  int slice = u_temporalEnabled > 0 ? u_frame % size.z : 0;
  float noise = texelFetch(u_stbnTexture, ivec3(pixel, slice), 0).r;
  return mix(0.5, noise, clamp(u_jitterStrength, 0.0, 1.0));
}

vec2 getCubeSphereUv(vec3 position) {
  vec3 n = normalize(position);
  vec3 f = abs(n);
  vec3 c = n / max(f.x, max(f.y, f.z));
  vec2 m;
  if (f.y >= f.x && f.y >= f.z) { m = c.y > 0.0 ? vec2(-n.x, n.z) : n.xz; }
  else if (f.x >= f.y && f.x >= f.z) { m = c.x > 0.0 ? n.yz : vec2(-n.y, n.z); }
  else { m = c.z > 0.0 ? n.xy : vec2(n.x, -n.y); }
  vec2 m2 = m * m;
  float q = dot(m2.xy, vec2(-2.0, 2.0)) - 3.0;
  float q2 = q * q;
  vec2 uv;
  uv.x = sqrt(1.5 + m2.x - m2.y - 0.5 * sqrt(max(0.0, -24.0 * m2.x + q2))) * (m.x > 0.0 ? 1.0 : -1.0);
  uv.y = sqrt(6.0 / max(0.001, 3.0 - uv.x * uv.x)) * m.y;
  return uv * 0.5 + 0.5;
}
vec2 getGlobeUv(vec3 position) { return getCubeSphereUv(position); }

float getMipLevel(vec2 uv) {
  vec2 coord = uv * u_resolution;
  vec2 ddx_v = dFdx(coord);
  vec2 ddy_v = dFdy(coord);
  float deltaMaxSqr = max(dot(ddx_v, ddx_v), dot(ddy_v, ddy_v)) * 0.1;
  return max(0.0, 0.5 * log2(max(1.0, deltaMaxSqr)));
}

bool inEmptySpace(float height) {
  bvec3 gt = greaterThan(vec3(height), u_minIntervalHeights);
  bvec3 lt = lessThan(vec3(height), u_maxIntervalHeights);
  return gt.x && lt.x || gt.y && lt.y || gt.z && lt.z;
}

vec4 getLayerDensity(vec4 hf) {
  return u_densityProfileExpTerms * exp(u_densityProfileExponents * hf) + u_densityProfileLinearTerms * hf + u_densityProfileConstantTerms;
}

vec4 getHeightFractions(float height) {
  vec4 range = u_maxLayerHeights - u_minLayerHeights;
  return clamp((vec4(height) - u_minLayerHeights) / max(range, vec4(0.0001)), 0.0, 1.0);
}

struct WeatherSample { vec4 heightFraction; vec4 density; };
struct MediaSample { float density; vec4 weight; float scattering; float extinction; };

vec4 shapeAlteringFunction(vec4 hf, vec4 bias) {
  vec4 biased = pow(hf, bias);
  vec4 x = clamp(biased * 2.0 - 1.0, -1.0, 1.0);
  return 1.0 - x * x;
}

WeatherSample sampleWeather(vec2 uv, float height, float mipLevel) {
  WeatherSample w;
  w.heightFraction = getHeightFractions(height);
  vec2 wUv = uv * u_weatherRepeat + u_localWeatherOffset;
  vec4 localW = pow(textureLod(u_weatherTexture, wUv, mipLevel).rgba, u_weatherExponents);
  vec4 hs = shapeAlteringFunction(w.heightFraction, u_shapeAlteringBiases);
  vec4 factor = 1.0 - u_coverages * hs;
  w.density = remapClamped(mix(localW, vec4(1.0), u_coverageFilterWidths), factor, factor + u_coverageFilterWidths);
  return w;
}

MediaSample sampleMedia(WeatherSample weather, vec3 position, vec2 uv, float mipLevel, float jitter) {
  vec4 density = weather.density;
  vec3 sn = normalize(position);
  vec3 evolution = -sn * length(u_localWeatherOffset) * EVOLUTION_SCALE;
  vec2 tUv = uv * u_weatherRepeat * u_turbulenceRepeat;
  vec3 turb = u_turbulenceDisplacement * (texture(u_turbulenceTexture, tUv).rgb * 2.0 - 1.0)
      * dot(density, remapClamped(weather.heightFraction, vec4(0.3), vec4(0.0)));
  vec3 sp = (position + evolution + turb) * u_shapeRepeat + u_shapeOffset;
  float shapeTex = texture(u_shapeTexture, fract(sp)).r;
  density = remapClamped(density, vec4(1.0 - shapeTex) * u_shapeAmounts, vec4(1.0));
  // 距离渐退细节，不能用随机 jitter 决定是否侵蚀密度，否则邻像素/邻帧会得到不同云形。
  float detailWeight = 1.0 - smoothstep(0.5, 1.5, mipLevel);
  if (any(greaterThan(u_shapeDetailAmounts, vec4(0.0))) && detailWeight > 0.001) {
    vec3 dp = (position + turb) * u_shapeDetailRepeat + u_shapeDetailOffset;
    float detail = texture(u_shapeDetailTexture, dp).r;
    vec4 modifier = mix(vec4(pow(detail, 6.0)), vec4(1.0 - detail),
        remapClamped(weather.heightFraction, vec4(0.2), vec4(0.4), vec4(0.0), vec4(1.0)));
    modifier = mix(vec4(0.0), modifier, u_shapeDetailAmounts);
    density = mix(density, remapClamped(density * 2.0, vec4(modifier * 0.5), vec4(1.0)), detailWeight);
  }
  density = saturate(density * u_densityScales * getLayerDensity(weather.heightFraction));
  float ds = density.x + density.y + density.z + density.w;
  MediaSample m;
  m.density = ds;
  m.weight = density / max(ds, 1e-7);
  m.scattering = ds * u_scatteringCoefficient;
  m.extinction = ds * u_absorptionCoefficient + m.scattering;
  return m;
}

float henyeyGreenstein(float g, float cosTheta) {
  float g2 = g * g;
  return RECIPROCAL_PI4 * (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5);
}

float phaseFunction(float cosTheta, float attenuation) {
  return mix(henyeyGreenstein(u_scatterG1 * attenuation, cosTheta),
             henyeyGreenstein(u_scatterG2 * attenuation, cosTheta), u_scatterMix);
}

float approximateMultipleScattering(float opticalDepth, float phaseWeights[12]) {
  float attenuation = 1.0;
  float scattering = 0.0;
  for (int i = 0; i < 12; i++) {
    if (i >= u_multiScatteringOctaves) break;
    scattering += phaseWeights[i] * exp(-opticalDepth * attenuation);
    attenuation *= 0.5;
  }
  return scattering;
}

float marchOpticalDepthToSun(vec3 rayOrigin, vec3 rayDirection, float mipLevel, float jitter, out float sunRayDist) {
  float iterCount = max(0.0, remap(mipLevel, 0.0, 1.0, float(u_maxStepsToSun) + 1.0, 1.0) - jitter);
  int ic = int(iterCount);
  sunRayDist = 0.0;
  if (ic == 0) return 0.5;
  // ── 固定物理积分长度（关键）──
  // 旧实现 stepSize = u_minSecondaryStepSize / iterCount，总长度 = minStep/ic * (2^ic - 1)：
  //   ic=1 → 100m，ic=2 → 150m，ic=4 → 375m，ic=6 → 1050m。
  // 也就是说「太阳方向采样数」这个纯画质参数同时改变了光学厚度：档位越高、
  // 分辨率越高（mip 越低 → iterCount 越大），积到的云体越厚，exp(-od) 越小，
  // 厚云直接塌成黑色。现在改为总长度恒定、只改变采样密度：
  // 等比数列和 stepSize*(r^ic - 1)/(r - 1) = rayDistance，故
  //   stepSize = rayDistance * (r - 1) / (r^ic - 1)。
  // 亮度因此与 maxStepsToSun / mipLevel 解耦，只随天气与光照变化。
  float rayDistance = max(u_secondaryRayDistance, 50.0);
  float ratio = max(u_secondaryStepScale, 1.01);
  float geometric = (pow(ratio, iterCount) - 1.0) / (ratio - 1.0);
  float stepSize = rayDistance / max(geometric, 1e-3);
  float nextDist = stepSize * jitter;
  float od = 0.0;
  for (int i = 0; i < 12; i++) {
    if (i >= ic) break;
    sunRayDist = nextDist;
    vec3 pos = rayDirection * nextDist + rayOrigin;
    vec2 uv = getGlobeUv(pos);
    float h = length(pos) - u_bottomRadius;
    WeatherSample ws = sampleWeather(uv, h, mipLevel);
    if (any(greaterThan(ws.density, vec4(u_minDensity)))) {
      MediaSample ms = sampleMedia(ws, pos, uv, mipLevel, jitter);
      od += ms.extinction * stepSize;
      // 对直射光已不透明时继续太阳采样不会产生可见贡献。
      if (od > 12.0) break;
    }
    nextDist += stepSize;
    stepSize *= ratio;
  }
  return od;
}

// ══════════════════════════════════════════════════════════════════════════════
// 【层球面求交】只保留几何求交工具，供空区间跳步（nextCloudBoundary）使用。
//
// V3.7.38：删除「天空/地面分割」整套椭球判据（rayIntersectsGround / getIntersections /
// getRayNearFar / getShadowRayNearFar / getHazeRayNearFar）。理由与新增架构一致：
//   绘制顺序 = 天空 → 地面（带地形）→ 体积云，云恒为最上层的 α 合成；
//   因此云**不需要**判断自己在地平线之上还是之下——射线能否碰到云只由「沿射线是否
//   穿过云层高度区间」决定（inEmptySpace / nextCloudBoundary 已能给出答案与跳步），
//   射线在哪里被地形挡住只由深度缓冲决定（tMax = min(sceneDepth, maxRayDistance)）。
// 旧判据的三个副作用：
//   ① rayIntersectsGround 以理想 bottom 球为准，翻转位置是椭球切点 → 屏幕上一条
//      与真实山脊无关的水平接缝（用户报告的「一道线」）；
//   ② 相机低于云底时地面分支返回 nearFar=(-1)（整条射线不画云），于是体积云被
//      地平线切成「上/下两半」，下半截直接消失，露出后面的暖色天空（发黄）；
//   ③ 相机高度分档（< 云底 / 层内 / 云顶上方）各有不同 near 起点，交界处再产生接缝。
// ══════════════════════════════════════════════════════════════════════════════

void raySphereIntersections(vec3 origin, vec3 direction, vec4 radius, out vec4 i1, out vec4 i2) {
  float b = 2.0 * dot(direction, origin);
  vec4 c = dot(origin, origin) - radius * radius;
  vec4 disc = b * b - 4.0 * c;
  vec4 mask = step(disc, vec4(0.0));
  vec4 Q = sqrt(max(vec4(0.0), disc));
  i1 = mix((-b - Q) * 0.5, vec4(-1.0), mask);
  i2 = mix((-b + Q) * 0.5, vec4(-1.0), mask);
}

// ── BSM sampling ──
float sampleShadowOpticalDepth(vec3 rayPosition, float distanceOffset, float radius, float jitter);

float getDistanceToShadowTop(vec3 rayPos) {
  vec3 rd = czm_sunDirectionWC;
  float R = u_bottomRadius + u_shadowTopHeight;
  float b = dot(rayPos, rd);
  float c = dot(rayPos, rayPos) - R * R;
  float h = b * b - c;
  if (h < 0.0) return -1.0;
  return -b + sqrt(h);
}

// three.js / CloudShadowPass intervals=(d-near)/(far-near) 一致
float viewZToOrthographicDepth(float viewZ, float near, float far) {
  return (viewZ + near) / (near - far);
}

int getFadedCascadeIndex(mat4 viewMat, vec3 worldPos, vec2 intervals[4], float near, float far, float jitter) {
  vec4 vp = viewMat * vec4(worldPos, 1.0);
  float depth = viewZToOrthographicDepth(vp.z, near, far);
  int nextIndex = -1, prevIndex = -1;
  float alpha = 1.0;
  for (int i = 0; i < 4; ++i) {
    vec2 interval = intervals[i];
    float intervalCenter = (interval.x + interval.y) * 0.5;
    float closestEdge = depth < intervalCenter ? interval.x : interval.y;
    float margin = closestEdge * closestEdge * 0.5;
    interval += margin * vec2(-0.5, 0.5);
    if (i < 3) {
      if (depth >= interval.x && depth < interval.y) { prevIndex = nextIndex; nextIndex = i; alpha = saturate(min(depth - interval.x, interval.y - depth) / max(margin, 1e-6)); }
    } else {
      if (depth >= interval.x) { prevIndex = nextIndex; nextIndex = i; alpha = saturate((depth - interval.x) / max(margin, 1e-6)); }
    }
  }
  return alpha > 0.35 ? nextIndex : prevIndex;
}

vec2 getShadowUv(vec3 pos, int ci) { vec4 clip = u_shadowMatrices[ci] * vec4(pos, 1.0); clip /= clip.w; return clip.xy * 0.5 + 0.5; }
vec2 getShadowAtlasOffset(int ci) { return vec2(mod(float(ci), 2.0) * 0.5, (ci < 2) ? 0.5 : 0.0); }

float readShadowOpticalDepth(vec2 uv, int ci, float distToTop, float distOff) {
  if (u_useShadowBuffer == 0) return 0.0;
  // V3.4.7：tile UV 半 texel gutter clamp。2×2 atlas + LINEAR 过滤下，
  // PCF 偏移越过 tile 边界会读到相邻 cascade（矩阵语义不同）→ 边缘黑条。
  uv = clamp(uv, u_shadowTexelSize * 0.5, 1.0 - u_shadowTexelSize * 0.5);
  vec2 atlasUv = getShadowAtlasOffset(ci) + uv * 0.5;
  vec4 shadow = (texture(u_shadowBuffer, atlasUv) / max(u_shadowScale, 1e-6)) * u_shadowDecode;
  float distToFront = max(0.0, distToTop - distOff - shadow.r);
  return min(shadow.b + shadow.a, shadow.g * distToFront);
}

float interleavedGradientNoise(vec2 coord) {
  const vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(coord, magic.xy)));
}

vec2 vogelDisk(int index, int count, float phi) {
  const float goldenAngle = 2.39996322972865332;
  float r = sqrt(float(index) + 0.5) / sqrt(float(count));
  float theta = float(index) * goldenAngle + phi;
  return r * vec2(cos(theta), sin(theta));
}

float sampleShadowOpticalDepthPCF(vec3 worldPos, float distToTop, float distOff, float radius, int ci) {
  vec2 uv = getShadowUv(worldPos, ci);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  if (radius < 0.1) return readShadowOpticalDepth(uv, ci, distToTop, distOff);
  float sum = 0.0;
  float phi = interleavedGradientNoise(gl_FragCoord.xy) * 3.14159265 * 2.0;
  int taps = clamp(u_shadowPcfTaps, 1, 16);
  for (int i = 0; i < 16; ++i) {
    if (i >= taps) break;
    sum += readShadowOpticalDepth(uv + vogelDisk(i, 16, phi) * radius * u_shadowTexelSize, ci, distToTop, distOff);
  }
  return sum / float(taps);
}

float sampleShadowOpticalDepth(vec3 rayPos, float distOff, float radius, float jitter) {
  float distToTop = getDistanceToShadowTop(rayPos);
  if (distToTop <= 0.0) return 0.0;
  // V3.4.7：near 改用 u_shadowNear（published 快照），与 intervals/matrices 同源。
  int ci = getFadedCascadeIndex(czm_view, rayPos, u_shadowIntervals, u_shadowNear, u_shadowFar, jitter);
  return ci >= 0 ? sampleShadowOpticalDepthPCF(rayPos, distToTop, distOff, radius, ci) : 0.0;
}

float marchShadowLength(vec3 rayOrigin, vec3 rayDir, vec2 rayNearFar, float jitter) {
  float shadowLen = 0.0;
  float maxDist = rayNearFar.y - rayNearFar.x;
  float stepSize = u_minShadowLengthStepSize;
  float rayDist = stepSize * jitter;
  for (int i = 0; i < 512; i++) {
    if (float(i) >= float(u_maxShadowLengthIterationCount)) break;
    if (rayDist > maxDist) break;
    vec3 pos = rayDir * rayDist + rayOrigin;
    float od = sampleShadowOpticalDepth(pos, 0.0, 0.0, jitter);
    shadowLen += (1.0 - exp(-od)) * stepSize;
    stepSize *= u_perspectiveStepScale;
    rayDist += stepSize;
  }
  return shadowLen;
}

#ifdef USE_ATMOSPHERE_IRRADIANCE
void applyAerialPerspective(vec3 camPos, vec3 frontPos, float dist, float shadowLen, inout vec4 color) {
  vec3 transmittance;
  vec3 inscatter = GetSkyRadianceToPoint(camPos * METER_TO_LENGTH_UNIT, frontPos * METER_TO_LENGTH_UNIT, shadowLen * METER_TO_LENGTH_UNIT, sunDirection, transmittance);
  float horizonBias = smoothstep(20.0, 80.0, dist * METER_TO_LENGTH_UNIT);
  // 【新增】根据太阳高度计算可见度，晚上太阳沉下地平线时 sunVis 为 0
  float sunVis = smoothstep(-0.02, 0.05, dot(normalize(camPos), sunDirection));
  vec3 fakeHorizonColor = vec3(0.5, 0.6, 0.8) * 0.2 * sunVis;
  inscatter = mix(inscatter, inscatter * 0.4 + fakeHorizonColor, horizonBias);
  // 透射率必须与 inscatter 用同一强度缩放：只缩放 inscatter 时，40~65 km 路径的 Rayleigh 透射率
  // （约 0.84 / 0.67 / 0.38）仍会把远处白云染成奶油黄；scale=0 时严格等于原色。
  float aerialStrength = saturate(u_aerialPerspectiveScale);
  vec3 aerialTransmittance = mix(vec3(1.0), transmittance, aerialStrength);
  color.rgb = color.rgb * aerialTransmittance + inscatter * color.a * aerialStrength;
}
#else
void applyAerialPerspective(vec3 camPos, vec3 frontPos, float dist, float shadowLen, inout vec4 color) {
  vec3 rayleigh = vec3(0.005802, 0.013558, 0.033100) * 0.001;
  float h = length(frontPos) - u_bottomRadius;
  float density = exp(-h / 8000.0);
  vec3 transmittance = exp(-dist * rayleigh * density * u_aerialPerspectiveScale);
  // 【新增】太阳可见度衰减
  float sunVis = smoothstep(-0.05, 0.1, dot(normalize(camPos), sunDirection));
  vec3 skyColor = vec3(0.4, 0.6, 1.0) * u_sunIntensity * 0.02 * sunVis;
  color.rgb = color.rgb * transmittance + skyColor * (1.0 - transmittance) * color.a;
}
#endif

vec4 approximateHaze(vec3 ro, vec3 rd, float maxDist, float cosTheta, float shadowLen) {
  float modulation = remapClamped(u_coverageHaze, 0.2, 0.4);
  if (u_cameraHeight * modulation < 0.0) return vec4(0.0);
  float density = modulation * u_hazeDensityScale * exp(-u_cameraHeight * u_hazeExponent);
  if (density < 1e-7) return vec4(0.0);
  vec3 nOrigin = normalize(ro);
  float sunHeight = dot(nOrigin, sunDirection);
  float sunVis = smoothstep(-0.02, 0.05, sunHeight);
  float viewZenith = abs(rd.y);
  float horizonTaming = smoothstep(0.0, 0.15, viewZenith);
  // 即使在天际线，也要保留一点点基础亮度，但不能是 1.0
  horizonTaming = mix(0.3, 1.0, horizonTaming);
  vec3 nHoriz = (ro - dot(ro, rd) * rd) / u_bottomRadius;
  float alpha = remapClamped(dot(nOrigin, nHoriz), 0.9, 1.0);
  vec3 normal = mix(nOrigin, nHoriz, alpha);
  float angle = max(dot(normal, rd), 1e-5);
  float exponent = angle * u_hazeExponent;
  float linearTerm = density / u_hazeExponent / angle;
  float expTerm = 1.0 - exp(-maxDist * exponent);
  float shadowExpTerm = 1.0 - exp(-min(maxDist, shadowLen) * exponent);
  float opticalDepth = expTerm * linearTerm;
  float shadowOD = max((expTerm - shadowExpTerm) * linearTerm, 0.0);
  float transmittance = saturate(1.0 - exp(-opticalDepth));
  float shadowTransmittance = saturate(1.0 - exp(-shadowOD));
  // 【修改】将硬编码的光源强度乘以太阳可见度
  vec3 skyIrradiance = vec3(0.4, 0.6, 1.0) * u_sunIntensity * 0.04 * sunVis * horizonTaming;
  vec3 sunIrradiance = vec3(1.0, 0.95, 0.9) * u_sunIntensity * sunVis;
  float ph = henyeyGreenstein(u_scatterG1, cosTheta) * (1.0 - u_scatterMix) + henyeyGreenstein(u_scatterG2, cosTheta) * u_scatterMix;
  vec3 inscatter = sunIrradiance * ph * shadowTransmittance + skyIrradiance * RECIPROCAL_PI4 * u_skyLightScale * transmittance;
  inscatter *= u_hazeScatteringCoefficient / (u_hazeAbsorptionCoefficient + u_hazeScatteringCoefficient);
  return vec4(inscatter, transmittance);
}

// ── Main raymarch ──
float nextCloudBoundary(vec3 position, vec3 rd) {
  vec4 lowerFirst, lowerSecond, upperFirst, upperSecond;
  raySphereIntersections(position, rd, u_bottomRadius + u_minLayerHeights, lowerFirst, lowerSecond);
  raySphereIntersections(position, rd, u_bottomRadius + u_maxLayerHeights, upperFirst, upperSecond);
  // 未与任何云层球壳相交时返回哨兵值，让调用方直接结束射线（不能再用 maxRayDistance 充当默认值：
  // 它现在表示「进入云层后的采样预算」，相机到云层入口的距离可以远大于它）。
  float boundary = 1.0e9;
  for (int layer = 0; layer < 4; layer++) {
    if (u_coverages[layer] <= 0.0 || u_maxLayerHeights[layer] <= u_minLayerHeights[layer]) continue;
    if (lowerFirst[layer] > 1.0) boundary = min(boundary, lowerFirst[layer]);
    if (lowerSecond[layer] > 1.0) boundary = min(boundary, lowerSecond[layer]);
    if (upperFirst[layer] > 1.0) boundary = min(boundary, upperFirst[layer]);
    if (upperSecond[layer] > 1.0) boundary = min(boundary, upperSecond[layer]);
  }
  return boundary;
}

vec4 marchClouds(vec3 rayOrigin, vec3 rd, vec2 rayNearFar, float cosTheta, float jitter, float rayStartTexels, out float frontDepth, out float cloudEntry) {
  // sceneLimit 是场景深度（或天空远界），用于允许射线先「空跳」到远处的云层入口。
  // 真正的采样预算 u_maxRayDistance 从云层入口起算：相机高于云层时，近地平线云层的入口
  // 距离可达 100~200 km，若从相机处一刀切，地平线附近会留下整段无云带。
  float sceneLimit = max(rayNearFar.y - rayNearFar.x, 0.0);
  float maxDist = sceneLimit;
  float marchStart = 0.0;
  bool enteredCloud = false;
  cloudEntry = 0.0;
  vec3 radInt = vec3(0.0);
  float transInt = 1.0, wdSum = 0.0, tSum = 0.0;
  float perspDist = min(rayNearFar.x, 3000.0);
  float stepSize = u_minStepSize + (u_perspectiveStepScale - 1.0) * perspDist;
  float rayDist = 0.0;
  // 相函数只依赖观察/太阳夹角与散射阶数，每条射线预计算一次，避免每个有云步重复 pow。
  float phaseWeights[12];
  float phaseAttenuation = 1.0;
  for (int octave = 0; octave < 12; octave++) {
    phaseWeights[octave] = 0.0;
    if (octave < u_multiScatteringOctaves) {
      phaseWeights[octave] = phaseAttenuation * phaseFunction(cosTheta, phaseAttenuation);
    }
    phaseAttenuation *= 0.5;
  }
  #ifdef USE_ATMOSPHERE_IRRADIANCE
  float refRadius = u_bottomRadius;
  #else
  vec3 sunColorBase = vec3(1.0, 0.95, 0.9) * u_sunIntensity;
  vec3 skyColorBase = vec3(0.4, 0.6, 1.0) * u_sunIntensity * u_skyToSunRatio;
  float refRadius = u_bottomRadius;
  vec3 sunDirection = czm_sunDirectionWC;
  #endif

  for (int i = 0; i < 512; i++) {
    if (float(i) >= u_maxSteps) break;
    if (rayDist >= maxDist) break;
    if (transInt <= u_minTransmittance) break;
    // 步数可达性地板：几何增长步长在 maxSteps 内最坏只能走约 19~32 km，
    // 远小于云层内采样预算与 distFade 区间；步数耗尽即硬截断 → 远处云整段消失，
    // 并在「刚好够不着」的距离上留下一条水平硬边。远区按「剩余距离 / 剩余步数」给步长下限，
    // 保证循环结束时必能走到 maxDist，让淡出与距离截断在同一点收敛；近区权重为 0，采样质量不变。
    float stepsLeft = max(u_maxSteps - float(i), 1.0);
    float nearZone = min(u_maxRayDistance * 0.15, 10000.0);
    float localDist = max(rayDist - marchStart, 0.0);
    float stepFloor = max(maxDist - rayDist, 0.0) / stepsLeft
      * smoothstep(nearZone * 0.6, nearZone, localDist);
    // 采样点位于当前积分段内，积分长度也钳位到场景深度，避免最后一步穿过山体。
    float segmentLength = min(max(stepSize, stepFloor), maxDist - rayDist);
    float sampleDistance = rayDist + segmentLength * jitter;
    vec3 position = rayOrigin + rd * sampleDistance;
    float height = length(position) - refRadius;
    // 远处质量可以低：mip 随相机距离增大，近地平线云层自动用更粗的天气/细节纹理（模糊但连续）。
    float mipLevel = log2(max(1.0, rayStartTexels + rayDist * 3.0e-5));
    // 完全在云层下方（或上方）的采样点：直接跳到下一个球壳边界。
    // 这取代了旧实现「低于云层且射线指向地面 → 整条射线无效」的椭球分类：
    // 判据只看当前采样点高度，与地平线无关，所以不会再沿椭球切点切出一条接缝。
    if (height < u_minHeight - 1.0 || height > u_maxHeight + 1.0 || inEmptySpace(height)) {
      float boundary = nextCloudBoundary(position, rd);
      if (boundary > 1.0e8) break;
      float nextDist = sampleDistance + boundary + 1.0;
      if (nextDist >= maxDist) break;
      rayDist = nextDist;
      if (!enteredCloud) {
        enteredCloud = true;
        marchStart = rayDist;
        cloudEntry = rayDist;
        maxDist = min(sceneLimit, marchStart + u_maxRayDistance);
      }
      // 远处云按距离放粗步长（近大远小：地平线附近只保留低质量模糊云层，同时控制采样成本）
      stepSize = max(u_minStepSize, rayDist * 0.002);
      continue;
    }
    if (!enteredCloud) {
      enteredCloud = true;
      marchStart = rayDist;
      cloudEntry = rayDist;
      maxDist = min(sceneLimit, marchStart + u_maxRayDistance);
    }
    vec2 uv = getGlobeUv(position);
    WeatherSample weather = sampleWeather(uv, height, mipLevel);
    if (!any(greaterThan(weather.density, vec4(u_minDensity)))) {
      // 天气纹理空区可加速，但限制跳距，避免跳过下一朵云的整个边缘。
      rayDist += max(min(u_maxStepSize, stepSize * 2.0), stepFloor);
      stepSize = min(stepSize * u_perspectiveStepScale, u_maxStepSize);
      continue;
    }
    weather.density.xy *= u_lowLayerDensityBoost;
    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter);
    if (media.extinction > u_minExtinction) {
      #ifdef USE_ATMOSPHERE_IRRADIANCE
      vec3 skyIrradiance;
      vec3 sunIrradiance = GetSunAndSkyScalarIrradiance(position * METER_TO_LENGTH_UNIT, sunDirection, skyIrradiance);
      float skyGradient = dot(weather.heightFraction * 0.3 + 0.7, media.weight);
      vec3 sunColor = sunIrradiance * u_sunIntensity;
      vec3 skyColor = skyIrradiance * u_sunIntensity * u_skyToSunRatio;
      #else
      float heightAlpha = clamp((height - u_minHeight) / max(u_maxHeight - u_minHeight, 1.0), 0.0, 1.0);
      vec3 sunColor = mix(sunColorBase * 0.95, sunColorBase, heightAlpha);
      vec3 skyColor = mix(skyColorBase * 0.85, skyColorBase, heightAlpha);
      float skyGradient = dot(weather.heightFraction * 0.3 + 0.7, media.weight);
      #endif
      float sunRayDist;
      float opticalDepth = marchOpticalDepthToSun(position, sunDirection, mipLevel, jitter, sunRayDist);
      // BSM 只用于地面云影与丁达尔/空气透视辅助，不再叠加到体积云体本身。
      // 直接把地面 shadow atlas 采样到云体会在镜头移动时看起来像“阴影贴图贴到了云上”。
      // 云体自阴影仍由 marchOpticalDepthToSun(position, sunDirection, ...) 沿太阳方向实时积分负责。
      vec3 radiance = sunColor * approximateMultipleScattering(opticalDepth, phaseWeights);
      radiance += skyColor * RECIPROCAL_PI4 * skyGradient * u_skyLightScale;
      // 环境光地板：模拟地面反射 + 深层多次散射，防止云底纯黑（现实中云底为浅灰）
      radiance += skyColor * RECIPROCAL_PI4 * 0.2 * u_skyLightScale;
      radiance *= media.scattering * (1.0 - u_powderScale * exp(-media.extinction * u_powderExponent));
      float transmittance = exp(-media.extinction * segmentLength);
      vec3 scatInt = (radiance - radiance * transmittance) / max(media.extinction, 1e-7);
      radInt += transInt * scatInt;
      float contribution = transInt * (1.0 - transmittance);
      wdSum += sampleDistance * contribution;
      tSum += contribution;
      transInt *= transmittance;
    }
    rayDist += segmentLength;
    stepSize = min(stepSize * u_perspectiveStepScale, u_maxStepSize);
  }
  frontDepth = tSum > 0.0 ? wdSum / tSum : -1.0;
  float alpha = saturate(remapClamped(transInt, 1.0, u_minTransmittance));
  return vec4(radInt, alpha);
}

void main() {
  vec4 sceneColor = texture(colorTexture, v_textureCoordinates);
  float depth = czm_readDepth(depthTexture, v_textureCoordinates);
  vec3 ro, rd;
  reconstructRay(ro, rd);
  #ifndef USE_ATMOSPHERE_IRRADIANCE
  vec3 sunDirection = czm_sunDirectionWC;
  #endif
  float jitter = getSTBN();

  // depthTestAgainstTerrain 只影响 Globe/贴地物体与地形网格的深度关系，不能替后处理修正「沿像素射线」的距离。
  // 此处必须用 inverseView 还原命中点，再沿 rd 求距离；用 -viewZ/dot(rd, forward) 在离轴像素上会偏大 → 云压在地形前。
  float rayDistToScene = 0.0;
  if (depth < 1.0 - 1e-7) {
    // depthTexture 是全分辨率；gl_FragCoord 却属于低分辨率 raymarch viewport。
    // 直接从归一化 UV 反投影，两个分辨率下都指向同一条场景射线。
    vec4 eyePos = czm_inverseProjection * vec4(v_textureCoordinates * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    if (abs(eyePos.w) > 1e-6) {
      eyePos /= eyePos.w;
      if (eyePos.z < 0.0) {
        vec4 worldPos4 = czm_inverseView * eyePos;
        vec3 worldHit = worldPos4.xyz + u_altitudeCorrection;
        rayDistToScene = max(0.0, dot(worldHit - ro, rd));
      }
    }
  }

  // ── 【射线区间 = 纯深度驱动 + 云层入口预算】 ──
  // 绘制顺序：天空 → 地面（含地形）→ 体积云（最后 α 合成）。云既然画在最上层，
  // 就不需要任何「地平线之上/之下」的分类：射线一律从相机出发，远界取场景深度
  // （天空取足够大的远界），由 marchClouds 通过球壳求交直接跳到云层入口。
  // 旧实现的椭球判据会在切点处翻转（屏幕水平接缝），并把地平线以下的云整段判成
  // 「地面分支 → 无效区间」，使云被地平线切成上下两半（下半截消失、透出暖天空发黄）。
  // 注意：u_maxRayDistance 只限制进入云层后的采样预算，不能限制相机到云层入口的距离，
  // 否则相机高于云层时近地平线的云层入口（可达 100~200 km）会被整段裁掉。
  float tMax = rayDistToScene > 0.0 ? rayDistToScene : 1.0e7;
  vec2 rayNearFar = vec2(0.0, tMax);
  vec2 shadowNF = vec2(-1.0), hazeNF = vec2(-1.0);
  if (u_shadowLengthEnabled == 1) shadowNF = vec2(0.0, min(u_maxShadowLengthRayDistance, tMax));
  if (u_hazeEnabled == 1) hazeNF = vec2(0.0, tMax);

  if (tMax <= 0.0) {
#ifdef SPLIT_CLOUD_OUTPUT
    // 拆分模式：无云像素输出全透明，由全分辨率合成 stage 保留场景原色
    out_FragColor = vec4(0.0);
#else
    out_FragColor = sceneColor;
#endif
    return;
  }

  float frontDepth;
  float cloudEntry;
  float cosTheta = dot(rd, sunDirection);
  vec2 globeUv = getGlobeUv(ro + rd * rayNearFar.x);
  float mipLevel = getMipLevel(globeUv * u_weatherRepeat) * u_mipLevelScale;
  mipLevel = mix(0.0, mipLevel, min(1.0, 0.2 * u_cameraHeight / max(u_maxHeight, 1.0)));
  vec4 cloudColor = marchClouds(ro + rd * rayNearFar.x, rd, vec2(rayNearFar.x, tMax), cosTheta, jitter, pow(2.0, mipLevel), frontDepth, cloudEntry);

  // 远处淡出：度量改为「相机到云体前表面的真实距离」再减去云层入口距离（即云内深度），
  // 不再用绝对相机距离——否则相机高于云层时，近地平线的云虽然就在地平线附近，但入口距离
  // 超过淡出窗口会被整体抹掉，形成一圈无云带。云内深度与 maxRayDistance 预算同量级，
  // 既保留「淡出与截断同点收敛」避免硬边，又不裁掉远处（低质量/模糊）的云。
  float rayFrontT = rayNearFar.x + max(frontDepth, 0.0);
  float cloudPathDepth = max(rayFrontT - cloudEntry, 0.0);
  float fadeEnd = min(u_distFadeEnd, u_maxRayDistance);
  float fadeStart = min(u_distFadeStart, fadeEnd);
  float distFade = 1.0 - smoothstep(fadeStart, max(fadeEnd, fadeStart + 1.0), cloudPathDepth);
  cloudColor.a *= distFade;
  cloudColor.rgb *= distFade;

  // 相机高度渐变淡出：升过云顶后线性衰减，避免硬切消失
  float altitudeFade = 1.0 - smoothstep(u_altitudeFadeStart, u_altitudeFadeEnd, u_cameraHeight);
  cloudColor.a *= altitudeFade;
  cloudColor.rgb *= altitudeFade;

  float shadowLen = 0.0;
  bool hitClouds = frontDepth > 0.0 && cloudColor.a > max(u_edgeAlphaCutoff, 0.02);

  if (hitClouds) {
    if (u_shadowLengthEnabled == 1 && all(greaterThanEqual(shadowNF, vec2(0.0)))) {
      shadowNF.y = mix(shadowNF.y, min(rayFrontT, shadowNF.y), cloudColor.a);
      shadowLen = marchShadowLength(ro + rd * shadowNF.x, rd, shadowNF, jitter);
    }
    // 空中透视只在启用薄霾（u_hazeEnabled==1）时生效。
    // 旧代码此处缺花括号：applyAerialPerspective 落在 if 之外、对所有命中云的像素无条件执行，
    // 40~65 km 路径的 Rayleigh 透射率（约 0.84 / 0.67 / 0.38）把远处白云染成奶油黄。
    if (u_hazeEnabled == 1 && all(greaterThanEqual(hazeNF, vec2(0.0)))) {
      hazeNF.y = mix(hazeNF.y, min(rayFrontT, hazeNF.y), cloudColor.a);
      applyAerialPerspective(ro, ro + rd * rayFrontT, rayFrontT, shadowLen, cloudColor);
    }
  } else if (u_shadowLengthEnabled == 1 && all(greaterThanEqual(shadowNF, vec2(0.0)))) {
    shadowLen = marchShadowLength(ro + rd * shadowNF.x, rd, shadowNF, jitter);
  }

  if (u_hazeEnabled == 1) {
    float hazeDist = all(greaterThanEqual(hazeNF, vec2(0.0))) ? (hazeNF.y - hazeNF.x) : 0.0;
    vec4 haze = approximateHaze(ro, rd, hazeDist, cosTheta, shadowLen);
    cloudColor.rgb = mix(cloudColor.rgb, haze.rgb, haze.a);
    cloudColor.a = cloudColor.a * (1.0 - haze.a) + haze.a;
  }

  // 边缘裁剪：低 alpha 区域直接清零，避免云边缘细碎噪点与闪烁
  if (cloudColor.a < u_edgeAlphaCutoff) {
    cloudColor = vec4(0.0);
  }
  // 边缘裁剪后再判一次：防止“已被裁掉的薄云像素”仍进入 TAA，导致底层模型抖动
  hitClouds = hitClouds && (cloudColor.a > max(u_edgeAlphaCutoff, 0.02));

  // 边缘稳噪：低 alpha 处直接除以 alpha 会把随机误差放大成亮点/闪点
  // 平滑压低薄边缘，避免硬 alpha 截断产生一圈孤立亮点。
  float edgeFade = smoothstep(0.0, max(u_edgeAlphaCutoff, 0.015), cloudColor.a);
  cloudColor *= edgeFade;
  float edgeSafeAlpha = max(cloudColor.a, 0.08);
  vec3 cloudActual = cloudColor.rgb / edgeSafeAlpha;
  cloudActual = ACESFilmic(cloudActual * u_cloudExposure);
  cloudActual = pow(cloudActual, vec3(1.0 / 2.2));

#ifdef SPLIT_CLOUD_OUTPUT
  // 性能拆分模式：本 stage 以 textureScale 低分辨率运行，只输出预乘云色 (cloud*a, a)，
  // 场景混合交给全分辨率合成 stage（scene*(1-a)+cloud），底图/模型保持全分辨率清晰。
  float cloudWSplit = smoothstep(0.02, 0.3, cloudColor.a);
  vec3 premulCloud = cloudActual * cloudColor.a;
  premulCloud = mix(premulCloud, reduceMagenta(premulCloud, u_magentaFixStrength), cloudWSplit);
  out_FragColor = vec4(premulCloud, cloudColor.a);
  return;
#endif

  vec4 composited = vec4(
    sceneColor.rgb * (1.0 - cloudColor.a) + cloudActual * cloudColor.a,
    // 让 history.a 表示“云覆盖度”，用于后续 TAA 历史有效性判定
    cloudColor.a
  );
  // 在最终云合成色上去品红，按云覆盖度加权，确保无云区域不受影响
  vec3 compositedNoMagenta = reduceMagenta(composited.rgb, u_magentaFixStrength);
  float cloudW = smoothstep(0.02, 0.3, cloudColor.a);
  composited.rgb = mix(composited.rgb, compositedNoMagenta, cloudW);

  if (u_temporalEnabled > 0 && hitClouds) {
    vec3 worldPos = ro + rd * rayFrontT - u_altitudeCorrection;
    vec4 prevClip = u_prevViewProjection * vec4(worldPos, 1.0);
    vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
    if (prevUv.x >= 0.0 && prevUv.x <= 1.0 && prevUv.y >= 0.0 && prevUv.y <= 1.0) {
      vec4 history = texture(u_historyTexture, prevUv);
      // TAA 仅对“云增量”做融合，底层模型保持当前帧，减少模型虚影
      vec3 deltaNow = composited.rgb - sceneColor.rgb;
      vec3 deltaHist = history.rgb - sceneColor.rgb;
      float maxDiff = max(abs(deltaHist.r - deltaNow.r), max(abs(deltaHist.g - deltaNow.g), abs(deltaHist.b - deltaNow.b)));
      float reject = max(
        smoothstep(0.35, 0.75, maxDiff),
        smoothstep(0.004, 0.03, length(prevUv - v_textureCoordinates))
      );
      // 让低透明边缘也参与历史融合，抑制云边缘噪点“跳闪”
      float opacityW = smoothstep(0.015, 0.25, cloudColor.a);
      float a = mix(1.0, mix(u_temporalAlpha, 1.0, reject), opacityW);
      // 仅当“当前与历史”都存在足够云覆盖时才使用历史，避免把模型底色抖动带入
      float historyCloudW = smoothstep(0.02, 0.12, history.a);
      float currentCloudW = smoothstep(0.02, 0.12, cloudColor.a);
      float cloudHistoryValidity = min(historyCloudW, currentCloudW);
      a = mix(1.0, a, cloudHistoryValidity);
      vec3 deltaFiltered = mix(deltaHist, deltaNow, a);
      composited.rgb = sceneColor.rgb + deltaFiltered;
      composited.a = cloudColor.a;
    }
  }
  out_FragColor = composited;
}
`;
}

export function createGLProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string, _label?: string) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  if (!vs) return null;
  gl.shaderSource(vs, vsSource);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) { /* console.error(`[${label}] VS:`, gl.getShaderInfoLog(vs)); */ gl.deleteShader(vs); return null; }
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  if (!fs) { gl.deleteShader(vs); return null; }
  gl.shaderSource(fs, fsSource);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) { /* console.error(`[${label}] FS:`, gl.getShaderInfoLog(fs)); */ gl.deleteShader(vs); gl.deleteShader(fs); return null; }
  const prog = gl.createProgram();
  if (!prog) { gl.deleteShader(vs); gl.deleteShader(fs); return null; }
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  gl.deleteShader(vs); gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { /* console.error(`[${label}] link:`, gl.getProgramInfoLog(prog)); */ gl.deleteProgram(prog); return null; }
  return prog;
}
