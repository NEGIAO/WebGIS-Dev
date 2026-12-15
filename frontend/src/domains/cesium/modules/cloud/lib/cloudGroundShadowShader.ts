/**
 * 体积云地面云影专用片元着色器（PostProcessStage）。
 *
 * 体积云启用时不再接管 Cesium 原生天空/大气：本 pass 只读取深度重建地面 ECEF 坐标，
 * 采样 BSM 云影光学深度并乘到 Cesium 已渲染好的场景颜色上，原样保留原生天空、太阳、
 * 晨昏与地表光照；不做 Bruneton 空中透视，也不做二次 ACES/gamma。
 */

export function getCloudGroundShadowFragmentShader() {
  return /* glsl */ `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;

uniform vec3 u_cameraPosition; // km
uniform vec3 u_altitudeCorrection; // km
uniform vec3 u_sunDirection;

uniform sampler2D u_cloudShadowBuffer;
uniform float u_cloudShadowScale;
uniform vec4 u_cloudShadowDecode;
uniform int u_cloudShadowEnabled;
uniform mat4 u_cloudShadowMatrices[4];
uniform vec2 u_cloudShadowIntervals[4];
uniform float u_cloudShadowNear;
uniform float u_cloudShadowFar;
uniform float u_cloudShadowTopHeight;
uniform float u_cloudShadowBottomRadius;
uniform float u_cloudShadowAltitudeFadeStart;
uniform float u_cloudShadowAltitudeFadeEnd;
uniform float u_bsmGroundOpticalDepthScale;
uniform vec2 u_cloudShadowTexelSize;
uniform int u_cloudShadowPcfTaps;
uniform float u_geometricErrorCorrectionAmount;
uniform float u_cloudShadowFloor;

const float METER_TO_LENGTH_UNIT = 0.001;

float saturateShadow(float x) { return clamp(x, 0.0, 1.0); }

// 2×2 图集：cascade 0=左上, 1=右上, 2=左下, 3=右下
vec2 getCloudShadowAtlasOffset(int ci) {
  float x = mod(float(ci), 2.0) * 0.5;
  float y = (ci < 2) ? 0.5 : 0.0;
  return vec2(x, y);
}

float viewZToOrthographicDepth(float viewZ, float near, float far) {
  return (viewZ + near) / (near - far);
}

int getFadedCascadeIndex(mat4 viewMat, vec3 worldPos, vec2 intervals[4], float near, float far, float jitter) {
  vec4 vp = viewMat * vec4(worldPos, 1.0);
  float depth = viewZToOrthographicDepth(vp.z, near, far);
  int nextIndex = -1;
  int prevIndex = -1;
  float alpha = 1.0;
  for (int i = 0; i < 4; ++i) {
    vec2 interval = intervals[i];
    float intervalCenter = (interval.x + interval.y) * 0.5;
    float closestEdge = depth < intervalCenter ? interval.x : interval.y;
    float margin = closestEdge * closestEdge * 0.5;
    interval += margin * vec2(-0.5, 0.5);
    if (i < 3) {
      if (depth >= interval.x && depth < interval.y) {
        prevIndex = nextIndex;
        nextIndex = i;
        alpha = saturateShadow(min(depth - interval.x, interval.y - depth) / max(margin, 1e-6));
      }
    } else {
      if (depth >= interval.x) {
        prevIndex = nextIndex;
        nextIndex = i;
        alpha = saturateShadow((depth - interval.x) / max(margin, 1e-6));
      }
    }
  }
  return alpha > jitter ? nextIndex : prevIndex;
}

vec2 getShadowUv(vec3 worldPos, int ci) {
  vec4 clip = u_cloudShadowMatrices[ci] * vec4(worldPos, 1.0);
  clip /= clip.w;
  return clip.xy * 0.5 + 0.5;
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

float readShadowOpticalDepth(vec2 uv, int ci, float distToTop) {
  float scale = max(u_cloudShadowScale, 1e-6);
  vec2 gutter = max(u_cloudShadowTexelSize, vec2(1e-4)) * 0.5;
  uv = clamp(uv, gutter, 1.0 - gutter);
  vec2 atlasUv = getCloudShadowAtlasOffset(ci) + uv * 0.5;
  vec4 shadow = (texture(u_cloudShadowBuffer, atlasUv) / scale) * u_cloudShadowDecode;
  float od = min(shadow.b + shadow.a, shadow.g * max(0.0, distToTop - shadow.r));
  return od * max(u_bsmGroundOpticalDepthScale, 0.0);
}

float sampleShadowOpticalDepthPCF(vec3 worldPos, float distToTop, float radius, int ci) {
  vec2 uv = getShadowUv(worldPos, ci);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  vec2 texel = max(u_cloudShadowTexelSize, vec2(1e-4));
  int taps = clamp(u_cloudShadowPcfTaps, 1, 16);
  if (radius < 0.1 || taps <= 1) return readShadowOpticalDepth(uv, ci, distToTop);
  float sum = 0.0;
  float phi = interleavedGradientNoise(gl_FragCoord.xy) * 6.28318530718;
  for (int i = 0; i < 16; ++i) {
    if (i >= taps) break;
    sum += readShadowOpticalDepth(uv + vogelDisk(i, 16, phi) * radius * texel, ci, distToTop);
  }
  return sum / float(taps);
}

vec3 correctBsmPosition(vec3 posMeters, float amount) {
  if (amount <= 0.0) return posMeters;
  vec3 sphereNormal = normalize(posMeters);
  vec3 spherePosition = u_cloudShadowBottomRadius * sphereNormal;
  return mix(posMeters, spherePosition, saturateShadow(amount));
}

vec3 stabilizeBsmSamplePosition(vec3 posMeters, float viewDistMeters) {
  float geoAmt = max(u_geometricErrorCorrectionAmount, 0.0);
  float amount = saturateShadow(geoAmt);
  vec3 corrected = correctBsmPosition(posMeters, amount);
  if (amount < 0.01) return corrected;
  vec3 n = normalize(corrected);
  float h = length(posMeters) - u_cloudShadowBottomRadius;
  float stableH = mix(h, max(h, 0.0) * (1.0 - 0.85 * amount), amount);
  return n * (u_cloudShadowBottomRadius + stableH);
}

float getCloudShadowCameraAltitudeFade(vec3 cameraMeters) {
  float cameraHeight = length(cameraMeters) - u_cloudShadowBottomRadius;
  float fadeStart = max(u_cloudShadowAltitudeFadeStart, 0.0);
  float fadeEnd = max(u_cloudShadowAltitudeFadeEnd, fadeStart + 1.0);
  return 1.0 - smoothstep(fadeStart, fadeEnd, cameraHeight);
}

float getGroundSunTransmittance(vec3 rawWorldPosMeters) {
  if (u_cloudShadowEnabled == 0) return 1.0;

  vec3 camMeters = (u_cameraPosition + u_altitudeCorrection) / METER_TO_LENGTH_UNIT;
  float altitudeFade = getCloudShadowCameraAltitudeFade(camMeters);
  if (altitudeFade <= 0.0) return 1.0;
  float viewDist = length(rawWorldPosMeters - u_cameraPosition / METER_TO_LENGTH_UNIT);
  vec3 samplePos = stabilizeBsmSamplePosition(rawWorldPosMeters, viewDist);

  vec3 shellSamplePos = samplePos + u_altitudeCorrection / METER_TO_LENGTH_UNIT;
  vec3 groundNormal = normalize(shellSamplePos);
  float sunSinElev = dot(u_sunDirection, groundNormal);

  float horizonFade = smoothstep(-0.02, 0.02, sunSinElev);
  if (horizonFade <= 0.0) return 1.0;

  float topShellR = u_cloudShadowBottomRadius + u_cloudShadowTopHeight;
  vec3 rd = u_sunDirection;
  float bS = dot(rd, shellSamplePos);
  float cTop = dot(shellSamplePos, shellSamplePos) - topShellR * topShellR;
  float discTop = bS * bS - cTop;
  if (discTop <= 0.0) return 1.0;
  float distToShadowTop = -bS + sqrt(discTop);
  if (distToShadowTop <= 0.0) return 1.0;

  float lowSunFade = smoothstep(0.0, 0.087, sunSinElev);
  float rayLenFade = 1.0 - smoothstep(u_cloudShadowTopHeight * 6.0,
                                       u_cloudShadowTopHeight * 20.0,
                                       distToShadowTop);
  float fade = horizonFade * lowSunFade * rayLenFade * altitudeFade;
  if (fade <= 0.0) return 1.0;

  float jitter = interleavedGradientNoise(gl_FragCoord.xy);
  float near = max(u_cloudShadowNear, 1e-3);
  float far = max(u_cloudShadowFar, near + 1.0);
  int ci = getFadedCascadeIndex(czm_view, samplePos, u_cloudShadowIntervals, near, far, jitter);
  if (ci < 0) return 1.0;

  float pcfRadius = 2.0;
  float opticalDepth = sampleShadowOpticalDepthPCF(samplePos, distToShadowTop, pcfRadius, ci);
  float shade = exp(-opticalDepth);
  // 云下地面仍受天空漫射光照明：阴影只压暗直射分量，保留环境光地板。
  float floorValue = clamp(u_cloudShadowFloor, 0.0, 1.0);
  shade = floorValue + (1.0 - floorValue) * shade;
  return mix(1.0, shade, fade);
}

void main() {
  vec4 originalColor = texture(colorTexture, v_textureCoordinates);
  if (u_cloudShadowEnabled == 0) {
    out_FragColor = originalColor;
    return;
  }
  float depth = czm_readDepth(depthTexture, v_textureCoordinates);
  if (depth >= 1.0 - 1e-7) {
    out_FragColor = originalColor;
    return;
  }
  vec4 eyePos = czm_windowToEyeCoordinates(vec4(gl_FragCoord.xy, depth, 1.0));
  if (abs(eyePos.w) < 1e-6) {
    out_FragColor = originalColor;
    return;
  }
  eyePos /= eyePos.w;
  if (eyePos.z >= 0.0) {
    out_FragColor = originalColor;
    return;
  }
  vec4 worldPos4 = czm_inverseView * eyePos;
  float shade = getGroundSunTransmittance(worldPos4.xyz);
  out_FragColor = vec4(originalColor.rgb * shade, originalColor.a);
}
`;
}
