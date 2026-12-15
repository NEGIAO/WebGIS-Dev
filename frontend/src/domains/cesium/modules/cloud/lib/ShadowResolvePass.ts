/**
 * ShadowResolvePass - three-geospatial shadowResolve.frag 的 Cesium 适配版：
 * - 输入：BSM atlas (rgba) + depthVelocity atlas (r=depth, g=velx(px), b=vely(px))
 * - 输出：时间域解析后的 BSM atlas（variance clipping + temporalAlpha）
 */
import { getCesium } from "./getCesium";
import { beginShadowDraw } from "./shadowGlState";
/* eslint-disable @typescript-eslint/no-unused-vars */
const Cesium = getCesium();
export class ShadowResolvePass {
    textures: any;
    params: any;

    temporalAlpha: any;
    varianceGamma: any;
  inputTexture: any;
    _externalMotion: any;
    _fbo: any;
    _forceResetHistory: any;
    _gl: any;
    _hasValidHistory: any;
    _historyTex: any;
    _locations: any;
    _motionAlpha: any;
    _outTex: any;
    _preRenderListener: any;
    _prevCamDir: any;
    _prevCamPos: any;
    _program: any;
    _renderFrame: any;
    _useFloatRT: any;
    _vbo: any;
    depthVelocityTexture: any;
    enabled: any;
    size: any;
    updateInterval: any;
    viewer: any;
    private _vao: WebGLVertexArrayObject | null = null;


    constructor(viewer: any, options: any = {}) {
        this.viewer = viewer;
        this.size = options.size || 1024;
        // 对齐 three-geospatial ShadowResolveMaterial 默认≈0.01；运动时 render() 内会抬高
        this.temporalAlpha = options.temporalAlpha ?? 0.01;
        this.varianceGamma = options.varianceGamma ?? 1.0;
        this.updateInterval = Math.max(1, Number(options.updateInterval) || 1);
        this.enabled = options.enabled !== false;
        this._renderFrame = 0;
        this._gl = null;
        this._program = null;
        this._fbo = null;
        this._outTex = null;
        this._historyTex = null;
        this._vbo = null;
        this._locations = null;
        this._useFloatRT = true;
        this._preRenderListener = null;
        this.inputTexture = null;
        this.depthVelocityTexture = null;
        // 相机运动检测：移动时提高 temporalAlpha(多用当前帧)，避免 BSM temporal 累积在
        // 相机移动期产生拖影/抖动(reprojection 不准：cascade 切换 + ortho frustum 滑动 + 低分辨率)。
        // 静止时回退到低 alpha 做时间域降噪。用户现象：移动抖、停止 1~2s 后稳。
        this._prevCamPos = null;
        this._prevCamDir = null;
        this._motionAlpha = this.temporalAlpha;
        this._forceResetHistory = false;
        this._externalMotion = 0.0;
        this._hasValidHistory = false;
    }

    setInputTextures(inputTexture: any, depthVelocityTexture: any) {
        this.inputTexture = inputTexture;
        this.depthVelocityTexture = depthVelocityTexture;
    }

    /**
     * 通知 resolve 本帧是否应重置历史。
     * @param {{ forceReset?: boolean, motion?: number }} state
     */
    setFrameState(state: any = {}) {
        this._forceResetHistory = state.forceReset === true;
        this._externalMotion = Math.max(0.0, Number(state.motion) || 0.0);
    }

    getTexture() {
        // 每帧 render() 末尾做了 swap：刚写入的是 _historyTex。Cesium 仅支持 sampler2D，故返回 2D 纹理。
        if (!this.enabled || !this._hasValidHistory || !this._gl || !this._outTex || !this._historyTex) return null;
        return { _texture: this._historyTex, _textureTarget: this._gl.TEXTURE_2D, _target: this._gl.TEXTURE_2D };
    }

    _createTexture() {
        const gl = this._gl;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (this._useFloatRT) {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, this.size, this.size, 0, gl.RGBA, gl.HALF_FLOAT, null);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.size, this.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return tex;
    }

    createRT() {
        const gl = this._gl;
        if (!gl) return;

        gl.getExtension("EXT_color_buffer_float");
        gl.getExtension("OES_texture_half_float_linear");

        // 粗略探测 float FBO 可用性
        this._useFloatRT = true;
        const test = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, test);
        try {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
        } catch (e) {
            this._useFloatRT = false;
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.deleteTexture(test);

        if (this._outTex) gl.deleteTexture(this._outTex);
        if (this._historyTex) gl.deleteTexture(this._historyTex);
        if (this._fbo) gl.deleteFramebuffer(this._fbo);

        this._outTex = this._createTexture();
        this._historyTex = this._createTexture();

        this._fbo = gl.createFramebuffer();
    }

    getVertexShader() {
        return `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
    v_uv = a_position * 0.5 + 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
}`;
    }

    getFragmentShader() {
        return `#version 300 es
precision highp float;

uniform sampler2D u_inputBuffer;
uniform sampler2D u_depthVelocityBuffer;
uniform sampler2D u_historyBuffer;

uniform vec2 u_texelSize;
uniform float u_varianceGamma;
uniform float u_temporalAlpha;
uniform int u_resetHistory;

in vec2 v_uv;
out vec4 out_color;

vec4 clipAABB(const vec4 current, const vec4 history, const vec4 minColor, const vec4 maxColor) {
  vec3 pClip = 0.5 * (maxColor.rgb + minColor.rgb);
  vec3 eClip = 0.5 * (maxColor.rgb - minColor.rgb) + 1e-7;
  vec4 vClip = history - vec4(pClip, current.a);
  vec3 vUnit = vClip.xyz / eClip;
  vec3 aUnit = abs(vUnit);
  float maUnit = max(aUnit.x, max(aUnit.y, aUnit.z));
  if (maUnit > 1.0) {
    return vec4(pClip, current.a) + vClip / maUnit;
  }
  return history;
}

#define ACCUMULATE_VARIANCE(buf, coord, ox, oy) { \
  vec2 tileOrigin = floor(coord * 2.0) * 0.5; \
  vec2 uv = clamp(coord + vec2(ox, oy) * u_texelSize, tileOrigin + 0.5 * u_texelSize, tileOrigin + 0.5 - 0.5 * u_texelSize); \
  vec4 n = texture(buf, uv); \
  moment1 += n; moment2 += n * n; }

vec4 varianceClipping(const sampler2D inputBuffer, const vec2 coord, const vec4 current, const vec4 history, const float gamma) {
  vec4 moment1 = current;
  vec4 moment2 = current * current;
  ACCUMULATE_VARIANCE(inputBuffer, coord, -1, -1)
  ACCUMULATE_VARIANCE(inputBuffer, coord, -1,  1)
  ACCUMULATE_VARIANCE(inputBuffer, coord,  1, -1)
  ACCUMULATE_VARIANCE(inputBuffer, coord,  1,  1)
  ACCUMULATE_VARIANCE(inputBuffer, coord,  1,  0)
  ACCUMULATE_VARIANCE(inputBuffer, coord,  0, -1)
  ACCUMULATE_VARIANCE(inputBuffer, coord,  0,  1)
  ACCUMULATE_VARIANCE(inputBuffer, coord, -1,  0)
  const float N = 9.0;
  vec4 mean = moment1 / N;
  vec4 vg = sqrt(max(moment2 / N - mean * mean, 0.0)) * gamma;
  vec4 minColor = mean - vg;
  vec4 maxColor = mean + vg;
  return clipAABB(clamp(mean, minColor, maxColor), history, minColor, maxColor);
}

#define CHECK_CLOSEST(buf, coord, ox, oy) { \
  vec4 n = texelFetch(buf, clamp(coord + ivec2(ox, oy), tileMin, tileMax), 0); \
  if (n.r < result.r) result = n; }

vec4 getClosestFragment() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  ivec2 tileSize = textureSize(u_depthVelocityBuffer, 0) / 2;
  ivec2 tileMin = (coord / tileSize) * tileSize;
  ivec2 tileMax = tileMin + tileSize - 1;
  vec4 result = texelFetch(u_depthVelocityBuffer, coord, 0);
  CHECK_CLOSEST(u_depthVelocityBuffer, coord, -1, -1)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord, -1,  0)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord, -1,  1)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord,  0, -1)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord,  0,  1)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord,  1, -1)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord,  1,  0)
  CHECK_CLOSEST(u_depthVelocityBuffer, coord,  1,  1)
  return result;
}

void main() {
  vec4 current = texture(u_inputBuffer, v_uv);
  if (u_resetHistory == 1) {
    out_color = current;
    return;
  }
  vec4 depthVelocity = getClosestFragment();
  vec2 velocityUv = depthVelocity.gb * u_texelSize;
  vec2 prevUv = v_uv - velocityUv;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    out_color = current;
    return;
  }
  // V3.4.12：history 采样必须限制在本 fragment 所属 cascade tile 内（2×2 atlas），
  // 否则速度重投影会把相邻 cascade（矩阵语义不同）的 history 混进来。
  vec2 tileOrigin = floor(v_uv * 2.0) * 0.5;
  vec2 tileHalfTexel = u_texelSize * 0.5;
  if (any(lessThan(prevUv, tileOrigin + tileHalfTexel)) ||
      any(greaterThan(prevUv, tileOrigin + 0.5 - tileHalfTexel))) {
    out_color = current;
    return;
  }
  vec4 history = texture(u_historyBuffer, prevUv);
  vec4 clipped = varianceClipping(u_inputBuffer, v_uv, current, history, u_varianceGamma);
  out_color = mix(clipped, current, u_temporalAlpha);
}
`;
    }

    createProgram() {
        const gl = this._gl;
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, this.getVertexShader());
        gl.compileShader(vs);
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
            // console.error("ShadowResolvePass VS:", gl.getShaderInfoLog(vs));
            gl.deleteShader(vs);
            return;
        }
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, this.getFragmentShader());
        gl.compileShader(fs);
        if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
            // console.error("ShadowResolvePass FS:", gl.getShaderInfoLog(fs));
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return;
        }
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            // console.error("ShadowResolvePass link:", gl.getProgramInfoLog(prog));
            gl.deleteProgram(prog);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return;
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        this._program = prog;
        this._locations = {
            texelSize: gl.getUniformLocation(prog, "u_texelSize"),
            varianceGamma: gl.getUniformLocation(prog, "u_varianceGamma"),
            temporalAlpha: gl.getUniformLocation(prog, "u_temporalAlpha"),
            resetHistory: gl.getUniformLocation(prog, "u_resetHistory"),
            inputBuffer: gl.getUniformLocation(prog, "u_inputBuffer"),
            depthVelocityBuffer: gl.getUniformLocation(prog, "u_depthVelocityBuffer"),
            historyBuffer: gl.getUniformLocation(prog, "u_historyBuffer"),
            position: gl.getAttribLocation(prog, "a_position")
        };
    }

    render(force = false) {
        if (!this.enabled && !force) return;
        const interval = Math.max(1, Number(this.updateInterval) || 1);
        if (!force && interval > 1 && (this._renderFrame++ % interval) !== 0) return;
        const gl = this._gl;
        if (!gl || !this._fbo || !this._program || !this._outTex || !this._historyTex) return;
        if (!this.inputTexture || !this.depthVelocityTexture) return;

        // 相机运动量 → temporalAlpha：移动越大 alpha 越高(趋近1=纯当前帧，无累积拖影)，
        // 静止时回到 this.temporalAlpha 做时间域降噪。
        const cam = this.viewer?.scene?.camera;
        let motion = 0.0;
        if (cam) {
            const pos = cam.positionWC; const dir = cam.directionWC;
            if (this._prevCamPos) {
                const dp = Cesium.Cartesian3.distance(pos, this._prevCamPos);
                const dot = Math.min(1.0, Math.max(-1.0, Cesium.Cartesian3.dot(dir, this._prevCamDir)));
                // V3.4.7：与 CloudShadowPass 一致改用角度度量 sqrt(2(1-dot))（≈弧度）。
                // 旧的 (1-dot) 对小角度二次方弱化，慢旋转时 alpha 过低，
                // 过期 history（对应旧 cascade 盒）在 atlas 空间被大权重复用 → 拖影/粘屏。
                const ang = Math.sqrt(Math.max(0.0, 2.0 * (1.0 - dot)));
                motion = Math.min(1.0, dp * 2e-3 + ang * 8.0);
                motion = Math.max(motion, this._externalMotion || 0.0);
            }
            this._prevCamPos = Cesium.Cartesian3.clone(pos, this._prevCamPos);
            this._prevCamDir = Cesium.Cartesian3.clone(dir, this._prevCamDir);
        }
        const stillAlpha = this.temporalAlpha;
        // V3.4.12：texel snap 与监听顺序修复后，cascade 窗口平移可被逐 texel velocity 精确重投影，
        // 运动期不再需要断开 history（此前 0.005 阈值使垂直移动几乎每帧硬重置，
        // BSM snap 跳变重噪失去时域平滑 → 表现为升降抖动）。
        // reset 仅保留给真正的不连续（预设切换/大幅跳变）；运动期 alpha 上限 0.5。
        const t = Math.min(1.0, Math.max(0.0, motion / 0.02));
        const resetHistory = this._forceResetHistory || !this._hasValidHistory || motion > 0.05;
        const MOTION_ALPHA_MAX = 0.5;
        this._motionAlpha = resetHistory
            ? 1.0
            : stillAlpha + (MOTION_ALPHA_MAX - stillAlpha) * (t * t * (3.0 - 2.0 * t));

        const restoreGl = beginShadowDraw(gl, this._vao, 3);
        try {

        gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._outTex, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.viewport(0, 0, this.size, this.size);
        gl.useProgram(this._program);

        const loc = this._locations || {};
        if (loc.texelSize) gl.uniform2f(loc.texelSize, 1.0 / this.size, 1.0 / this.size);
        if (loc.varianceGamma) gl.uniform1f(loc.varianceGamma, this.varianceGamma);
        if (loc.temporalAlpha) gl.uniform1f(loc.temporalAlpha, this._motionAlpha);
        if (loc.resetHistory) gl.uniform1i(loc.resetHistory, resetHistory ? 1 : 0);

        let unit = 0;
        const bind = (locRef: any, texObj: any) => {
            if (locRef === null || locRef === undefined) return;
            gl.uniform1i(locRef, unit);
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, texObj._texture ?? texObj);
            unit++;
        };
        bind(loc.inputBuffer, this.inputTexture);
        bind(loc.depthVelocityBuffer, this.depthVelocityTexture);
        bind(loc.historyBuffer, { _texture: this._historyTex });

        const posLoc = loc.position ?? -1;
        if (posLoc >= 0 && this._vbo) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.disableVertexAttribArray(posLoc);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
        }

        // swap out/history
        const tmp = this._historyTex;
        this._historyTex = this._outTex;
        this._outTex = tmp;
        this._hasValidHistory = true;
        this._forceResetHistory = false;
        this._externalMotion = 0.0;
        } finally {
            restoreGl();
        }
    }

    init() {
        const scene = this.viewer.scene;
        const gl = scene.context._gl;
        if (!gl) return;
        this._gl = gl;
        this._vao = gl.createVertexArray();
        const restoreGl = beginShadowDraw(gl, this._vao, 3);
        try {
        this.createRT();
        this.createProgram();
        // fullscreen 三角形 VBO 只创建一次，避免 resolve pass 每帧触发 GL buffer 分配/删除。
        this._vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        // Resolve 依赖 CloudShadowPass 当帧写完的 color/depthVelocity 配对纹理，不能独立 preRender。
        // 由 ThreeGeospatialPipeline._syncBSM 在 pass 完成后显式调用 render(true)，保证 atlas/matrix/history 同步。
        } finally {
            restoreGl();
        }
    }

    destroy() {
        if (this._preRenderListener) {
            this._preRenderListener();
            this._preRenderListener = null;
        }
        const gl = this._gl;
        if (gl) {
            if (this._program) gl.deleteProgram(this._program);
            if (this._outTex) gl.deleteTexture(this._outTex);
            if (this._historyTex) gl.deleteTexture(this._historyTex);
            if (this._fbo) gl.deleteFramebuffer(this._fbo);
            if (this._vbo) gl.deleteBuffer(this._vbo);
            if (this._vao) gl.deleteVertexArray(this._vao);
        }
        this._program = null;
        this._outTex = null;
        this._historyTex = null;
        this._vbo = null;
        this._vao = null;
        this._locations = null;
        this._fbo = null;
        this._gl = null;
    }
}

