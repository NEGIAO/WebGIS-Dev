/**
 * 低分辨率云的空间重建。只过滤预乘云色，场景颜色始终取当前全分辨率像素。
 * 用实际 texel 中心对应的场景深度拒绝跨山脊/建筑轮廓的样本，防止低分辨率云漏到前景。
 * STBN 本身不是去噪器；没有有效时序累积时仍需空间过滤。
 */
export function getCloudReconstructionShader() {
  return /* glsl */ `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform sampler2D u_cloudTexture;
in vec2 v_textureCoordinates;

float sceneDistance(vec2 uv) {
  float depth = czm_readDepth(depthTexture, uv);
  if (depth >= 1.0 - 1e-7) return -1.0;
  vec4 eye = czm_inverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return length(eye.xyz / max(abs(eye.w), 1e-8));
}

void main() {
  vec4 scene = texture(colorTexture, v_textureCoordinates);
  ivec2 cloudSize = textureSize(u_cloudTexture, 0);
  vec2 cloudPosition = v_textureCoordinates * vec2(cloudSize) - 0.5;
  ivec2 center = ivec2(floor(cloudPosition + 0.5));
  float centerDistance = sceneDistance(v_textureCoordinates);
  float depthTolerance = max(25.0, centerDistance * 0.015);
  vec4 cloudSum = vec4(0.0);
  float weightSum = 0.0;
  // 兜底候选：记录深度最接近的邻居（异侧邻居排在同侧之后），用于地平线处全部邻居失配的情况。
  vec4 nearestCloud = vec4(0.0);
  float nearestDiff = 1e12;
  float nearestSampleDistance = -1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 texel = clamp(center + ivec2(x, y), ivec2(0), cloudSize - 1);
      vec2 sampleUv = (vec2(texel) + 0.5) / vec2(cloudSize);
      float sampleDistance = sceneDistance(sampleUv);
      vec2 delta = vec2(texel) - cloudPosition;
      float spatial = dot(delta, delta);
      // 天空和有几何深度的像素不能互相借色；深度阈值随距离增长，保留山坡内的平滑。
      float depthWeight = 0.0;
      float depthDiff = 1e6 + spatial;
      if (centerDistance < 0.0 && sampleDistance < 0.0) {
        depthWeight = 1.0;
        depthDiff = 0.0;
      } else if (centerDistance >= 0.0 && sampleDistance >= 0.0) {
        float difference = abs(sampleDistance - centerDistance) / depthTolerance;
        depthWeight = exp2(-difference * difference);
        depthDiff = difference;
      }
      float weight = exp2(-spatial) * depthWeight;
      vec4 sampleCloud = texelFetch(u_cloudTexture, texel, 0);
      cloudSum += sampleCloud * weight;
      weightSum += weight;
      if (depthDiff < nearestDiff) {
        nearestDiff = depthDiff;
        nearestCloud = sampleCloud;
        nearestSampleDistance = sampleDistance;
      }
    }
  }
  vec4 cloud = weightSum > 1e-5 ? cloudSum / weightSum : vec4(0.0);
  if (weightSum <= 1e-5) {
    // 远距兜底：地平线处相邻像素的地形距离可差上百公里，相对阈值下 3×3 邻居会全部失配。
    // 若直接判「无云」，被云遮住的远山轮廓行会整行透出场景色（地平线黑虚线画在云前面）。
    // 仅对远距（>12~20 km）几何启用；近距前景（建筑/近山）仍保持无云，避免把云漏到前景轮廓上。
    float rampDistance = centerDistance >= 0.0 ? centerDistance : max(nearestSampleDistance, 0.0);
    cloud = nearestCloud * smoothstep(12000.0, 20000.0, rampDistance);
  }
  out_FragColor = vec4(scene.rgb * (1.0 - cloud.a) + cloud.rgb, scene.a);
}
`;
}
