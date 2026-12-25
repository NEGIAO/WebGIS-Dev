/**
 * CloudShadowPass - 从太阳方向渲染云光学深度到 RT，供体积云主 Pass 采样（云阴影/遮挡）
 * 对应 three-geospatial 的 ShadowPass + shadow.frag：SVS + 与主 pass 一致的 sampleWeather/sampleMedia。
 */

import { getShadowFragmentSource } from "./CloudShadowFrag.glsl";
import { dist3, expandBBox, getAltitudeCorrectionOffset, invert, lerp4, lookAt, mulMat4Vec4, multiply, ortho } from "./shadowMath";
import { getCesium } from "./getCesium";
import { beginShadowDraw } from "./shadowGlState";
import {
    SHADOW_CASCADE_COUNT,
    SHADOW_MAP_SIZE,
    SHADOW_RAY_FAR,
    computeShadowCascades,
} from "./shadowCascadeMath";
import { bindShadowPassUniforms } from "./shadowPassUniforms";

const Cesium = getCesium();

/**
 * 云场偏移的「内容已变」阈值（天气 uv 单位）。
 * weatherRepeat=100、天气纹理 512² 时 1 texel ≈ 1.95e-5，
 * 取半个 texel 作为门限：更小的位移在主云与云影上都无法分辨。
 */
const OFFSET_DIRTY_EPSILON = 1e-5;
/** 相机距上次 BSM 重绘点超过该距离时强制重绘：级联窗口必然已过期。 */
const SHADOW_REBASE_DISTANCE = 20000;

export class CloudShadowPass {
    autoRender: any;
    enabled: any;
    params: any;
    size: any;
    textures: any;
    updateInterval: any;
    viewer: any;
    private _cascadeSignature: any;
    private _cesiumColorTextureRead: any;
    private _cesiumColorTextureWrite: any;
    private _cesiumDepthTexture: any;
    private _colorTextureHandle: any;
    private _colorTextureTarget: any;
    private _depthVelocityTextureHandle: any;
    private _fbo: any;
    private _fboComplete: any;
    private _framesSinceRender: any;
    private _gl: any;
    private _hasPublishedShadowState: any;
    private _hasRendered: any;
    private _hasValidColorTexture: any;
    private _inverseShadowMatrices: any;
    private _jitterOffsets: any;
    private _lastMotion: any;
    private _lastRenderedFrame: any;
    private _locations: any;
    private _paramsRev: any;
    private _positionLoc: any;
    private _preRenderListener: any;
    private _prevCamDir: any;
    private _prevCamPos: any;
    private _prevShadowMatrices: any;
    private _program: any;
    private _publishedShadowFar: any;
    private _publishedShadowIntervals: any;
    private _publishedShadowMatrices: any;
    private _publishedShadowNear: any;
    private _renderedParamsRev: any;
    private _renderedSignature: any;
    private _shadowFar: any;
    private _shadowIntervals: any;
    private _shadowMatrices: any;
    private _shadowNear: any;
    private _sunDirection: any;
    private _tileSize: any;
    private _updatedThisFrame: any;
    private _vbo: any;
    private _vao: WebGLVertexArrayObject | null = null;
    private _altitudeCorrection: [number, number, number] = [0, 0, 0];
    private _cameraChangedSinceRender = false;
    private _renderedSunDirection: [number, number, number] | null = null;
    /** 云场相对地面是否已移动（由 updateDynamicParams 置位，重绘后清零） */
    private _offsetDirty = true;
    /** 上次 BSM 重绘时的相机位置（ECEF），用于超远位移兜底重绘 */
    private _lastRenderCamPos: any = null;
    private _cascadeScratch = {
        sunFallback: null as any,
        toSun: null as any,
        invLightOri: null as Float32Array | null,
        camInvView: null as any,
        camWorld: null as Float32Array | null,
    };

    constructor(viewer: any, options: any = {}) {
        this.viewer = viewer;
        this.size = options.size ?? SHADOW_MAP_SIZE;
        this.textures = options.textures || {};
        this.params = options.params || {};
        this.updateInterval = Math.max(1, Number(options.updateInterval ?? this.params.bsmUpdateInterval) || 1);
        this.enabled = options.enabled !== false;
        this.autoRender = options.autoRender !== false;
        this._hasRendered = false;
        this._gl = null;
        this._fbo = null;
        this._cesiumColorTextureRead = null;
        this._cesiumColorTextureWrite = null;
        this._cesiumDepthTexture = null;
        this._colorTextureHandle = null;
        this._depthVelocityTextureHandle = null;
        this._hasValidColorTexture = false;
        this._lastRenderedFrame = -1;
        this._updatedThisFrame = false;
        this._prevCamPos = null;
        this._prevCamDir = null;
        this._lastMotion = 1.0;
        this._program = null;
        this._colorTextureTarget = null;
        this._tileSize = Math.floor(this.size / 2);
        this._shadowNear = 0.1;
        this._shadowFar = 0.0;
        this._shadowIntervals = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array([0, 0]));
        this._shadowMatrices = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array(16));
        this._publishedShadowIntervals = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array([0, 0]));
        this._publishedShadowMatrices = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array(16));
        this._publishedShadowNear = 0.1;
        this._publishedShadowFar = 0.0;
        this._hasPublishedShadowState = false;
        this._inverseShadowMatrices = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array(16));
        this._jitterOffsets = Array.from({ length: SHADOW_CASCADE_COUNT }, () => new Float32Array(2));
        this._cascadeSignature = "";
        this._renderedSignature = null;
        this._paramsRev = 1;
        this._renderedParamsRev = -1;
        this._framesSinceRender = Number.MAX_SAFE_INTEGER;
        this._prevShadowMatrices = Array.from({ length: SHADOW_CASCADE_COUNT }, () => {
            const m = new Float32Array(16);
            m[0] = m[5] = m[10] = m[15] = 1.0;
            return m;
        });
        this._sunDirection = [1.0, 0.0, 0.0];
        this._preRenderListener = null;
    }

    updateDynamicParams(dynamicParams: any) {
        const p = this.params;
        let changed = false;
        const setNum = (key: any, v: any) => {
            if (v === undefined) return;
            if (p[key] !== v) { p[key] = v; changed = true; }
        };
        const setArr = (key: any, v: any) => {
            if (v === undefined || v === null) return;
            const cur = p[key];
            if (!Array.isArray(cur) || cur === v || cur.length !== v.length) {
                p[key] = Array.prototype.slice.call(v);
                changed = true;
                return;
            }
            for (let i = 0; i < v.length; i++) {
                if (cur[i] !== v[i]) {
                    for (let j = 0; j < v.length; j++) cur[j] = v[j];
                    changed = true;
                    return;
                }
            }
        };
        const markOffset = (key: string, value: any) => {
            if (value === undefined || value === null) return;
            const arr = Array.isArray(value) ? value : [value];
            const cur = p[key];
            if (!Array.isArray(cur) || cur.length !== arr.length) {
                p[key] = arr.slice();
                this._offsetDirty = true;
                return;
            }
            for (let i = 0; i < arr.length; i++) {
                const next = Number(arr[i]);
                if (!Number.isFinite(next)) continue;
                if (Math.abs(next - cur[i]) > OFFSET_DIRTY_EPSILON) {
                    this._offsetDirty = true;
                }
                cur[i] = next;
            }
        };
        markOffset("localWeatherOffset", dynamicParams.localWeatherOffset);
        markOffset("shapeOffset", dynamicParams.shapeOffset);
        markOffset("shapeDetailOffset", dynamicParams.shapeDetailOffset);
        if (dynamicParams.windSpeed !== undefined) p.windSpeed = dynamicParams.windSpeed;
        if (dynamicParams.evolutionSpeed !== undefined) p.evolutionSpeed = dynamicParams.evolutionSpeed;
        if (dynamicParams.clockElapsedSeconds !== undefined) p.clockElapsedSeconds = dynamicParams.clockElapsedSeconds;

        setNum("bottomRadius", dynamicParams.bottomRadius);
        setNum("shadowBottomHeight", dynamicParams.shadowBottomHeight);
        setNum("shadowTopHeight", dynamicParams.shadowTopHeight);
        setNum("debugShadow", dynamicParams.debugShadow);
        setNum("shadowFar", dynamicParams.shadowFar);
        setNum("maxShadowLengthRayDistance", dynamicParams.maxShadowLengthRayDistance);
        setNum("shadowSplitLambda", dynamicParams.shadowSplitLambda);
        setNum("shadowFadeScale", dynamicParams.shadowFadeScale);
        setArr("coverages", dynamicParams.coverages);
        setArr("densityScales", dynamicParams.densityScales);
        setArr("shapeAmounts", dynamicParams.shapeAmounts);
        setArr("shapeDetailAmounts", dynamicParams.shapeDetailAmounts);
        setArr("weatherExponents", dynamicParams.weatherExponents);
        setArr("shapeAlteringBiases", dynamicParams.shapeAlteringBiases);
        setArr("coverageFilterWidths", dynamicParams.coverageFilterWidths);
        setNum("scatteringCoefficient", dynamicParams.scatteringCoefficient);
        setNum("absorptionCoefficient", dynamicParams.absorptionCoefficient);
        setArr("minLayerHeights", dynamicParams.minLayerHeights);
        setArr("maxLayerHeights", dynamicParams.maxLayerHeights);
        setArr("minIntervalHeights", dynamicParams.minIntervalHeights);
        setArr("maxIntervalHeights", dynamicParams.maxIntervalHeights);
        setArr("densityProfileLinear", dynamicParams.densityProfileLinear);
        setArr("densityProfileConstant", dynamicParams.densityProfileConstant);
        setArr("densityProfileExpTerms", dynamicParams.densityProfileExpTerms);
        setArr("densityProfileExponents", dynamicParams.densityProfileExponents);
        if (changed) this._paramsRev++;
    }

    /** 创建 RT：纹理 + 帧缓冲（read/write 双缓冲） */
    createRT() {
        const context = this.viewer.scene.context;
        const gl = context._gl;
        if (!gl) return;

        if (this._cesiumColorTextureRead) this._cesiumColorTextureRead.destroy();
        if (this._cesiumColorTextureWrite) this._cesiumColorTextureWrite.destroy();
        if (this._cesiumDepthTexture) this._cesiumDepthTexture.destroy();
        if (this._fbo) { gl.deleteFramebuffer(this._fbo); this._fbo = null; }

        const makeOptions = (pixelDatatype: any) => ({
            context,
            width: this.size,
            height: this.size,
            pixelFormat: Cesium.PixelFormat.RGBA,
            pixelDatatype,
            sampler: new Cesium.Sampler({
                minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
                magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
                wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
                wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
            }),
        });

        try {
            const options = makeOptions(Cesium.PixelDatatype.HALF_FLOAT);
            this._cesiumColorTextureRead = new Cesium.Texture(options);
            this._cesiumColorTextureWrite = new Cesium.Texture(options);
            this._cesiumDepthTexture = new Cesium.Texture(options);
        } catch {
            console.warn("CloudShadowPass: HALF_FLOAT 不支持，降级为 UNSIGNED_BYTE");
            const options = makeOptions(Cesium.PixelDatatype.UNSIGNED_BYTE);
            this._cesiumColorTextureRead = new Cesium.Texture(options);
            this._cesiumColorTextureWrite = new Cesium.Texture(options);
            this._cesiumDepthTexture = new Cesium.Texture(options);
        }

        this._colorTextureHandle = this._cesiumColorTextureWrite._texture;
        this._depthVelocityTextureHandle = this._cesiumDepthTexture._texture;
        this._colorTextureTarget = this._cesiumColorTextureWrite._target;
        this._hasValidColorTexture = false;

        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._colorTextureHandle, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this._depthVelocityTextureHandle, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

        this._fboComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this._fbo = fbo;
    }

    /** three-geospatial CascadedShadowMaps 等价实现 */
    updateShadowCascades(force = false) {
        const result = computeShadowCascades({
            viewer: this.viewer,
            params: this.params,
            tileSize: this._tileSize,
            force,
            updateInterval: this.updateInterval,
            framesSinceRender: this._framesSinceRender,
            renderedSunDirection: this._renderedSunDirection,
            scratch: this._cascadeScratch,
            getAltitudeCorrectionOffset: (bottomRadius: number) => this._getAltitudeCorrectionOffset(bottomRadius),
            shadowIntervals: this._shadowIntervals,
            shadowMatrices: this._shadowMatrices,
            inverseShadowMatrices: this._inverseShadowMatrices,
            jitterOffsets: this._jitterOffsets,
        });
        this._sunDirection = result.sunDirection;
        this._shadowNear = result.shadowNear;
        this._shadowFar = result.shadowFar;
        this._altitudeCorrection = result.altitudeCorrection;
        this._cascadeSignature = result.cascadeSignature;
    }

    _publishShadowState() {
        for (let ci = 0; ci < SHADOW_CASCADE_COUNT; ci++) {
            this._publishedShadowIntervals[ci].set(this._shadowIntervals[ci]);
            this._publishedShadowMatrices[ci].set(this._shadowMatrices[ci]);
        }
        this._publishedShadowNear = this._shadowNear;
        this._publishedShadowFar = this._shadowFar;
        this._hasPublishedShadowState = true;
    }

    /** 估算相机帧间运动量：0 近似静止，1 明显运动。 */
    _measureCameraMotion() {
        const cam = this.viewer?.scene?.camera;
        if (!cam?.positionWC || !cam?.directionWC) return 1.0;
        let motion = 1.0;
        if (this._prevCamPos && this._prevCamDir) {
            const dp = Cesium.Cartesian3.distance(cam.positionWC, this._prevCamPos);
            const dot = Math.min(1.0, Math.max(-1.0, Cesium.Cartesian3.dot(cam.directionWC, this._prevCamDir)));
            const ang = Math.sqrt(Math.max(0.0, 2.0 * (1.0 - dot)));
            motion = Math.min(1.0, dp * 2e-3 + ang * 8.0);
        }
        this._prevCamPos = Cesium.Cartesian3.clone(cam.positionWC, this._prevCamPos);
        this._prevCamDir = Cesium.Cartesian3.clone(cam.directionWC, this._prevCamDir);
        this._lastMotion = motion;
        return motion;
    }

    /** 交换 BSM color read/write 纹理。 */
    _swapColorTextures() {
        const read = this._cesiumColorTextureRead;
        this._cesiumColorTextureRead = this._cesiumColorTextureWrite;
        this._cesiumColorTextureWrite = read;
        this._colorTextureHandle = this._cesiumColorTextureWrite?._texture || null;
        this._colorTextureTarget = this._cesiumColorTextureWrite?._target || this._colorTextureTarget;
        this._hasValidColorTexture = true;
    }

    /** 数学工具委托（实现见 ./shadowMath） */
    _getAltitudeCorrectionOffset(bottomRadius: any) { return getAltitudeCorrectionOffset(this.viewer, bottomRadius); }
    _lerp4(a: any, b: any, t: any) { return lerp4(a, b, t); }
    _dist3(a: any, b: any) { return dist3(a, b); }
    _mulMat4Vec4(m: any, v: any) { return mulMat4Vec4(m, v); }
    _expandBBox(bbox: any, v4: any) { return expandBBox(bbox, v4); }
    _lookAt(eye: any, center: any, up: any) { return lookAt(eye, center, up); }
    _ortho(left: any, right: any, bottom: any, top: any, near: any, far: any) { return ortho(left, right, bottom, top, near, far); }
    _multiply(out: any, a: any, b: any) { return multiply(out, a, b); }
    _invert(out: any, m: any) { return invert(out, m); }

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
        const opts = {
            SHADOW_RAY_FAR: Number(this.params.maxShadowLengthRayDistance) || SHADOW_RAY_FAR,
            maxSteps: Math.min(Number(this.params.maxSteps) || 500, 512),
            minStepSize: Number(this.params.minStepSize) || 50.0,
            maxStepSize: Number(this.params.maxStepSize) || 1000.0,
        };
        return getShadowFragmentSource(opts);
    }

    createProgram() {
        const gl = this._gl;
        const vs = gl.createShader(gl.VERTEX_SHADER);
        gl.shaderSource(vs, this.getVertexShader());
        gl.compileShader(vs);
        if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
            gl.deleteShader(vs);
            return;
        }
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(fs, this.getFragmentShader());
        gl.compileShader(fs);
        if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return;
        }
        const prog = gl.createProgram();
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
            gl.deleteProgram(prog);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return;
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        this._program = prog;
        const locations = Object.create(null);
        const uniformCount = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < uniformCount; i++) {
            const info = gl.getActiveUniform(prog, i);
            if (info) locations[info.name] = gl.getUniformLocation(prog, info.name);
        }
        this._locations = locations;
        this._positionLoc = gl.getAttribLocation(prog, "a_position");
    }

    render(force = false) {
        this._updatedThisFrame = false;
        if (!this.enabled && !force) return;
        const scene = this.viewer.scene;
        const context = scene.context;
        const gl = context._gl;
        if (!gl || !this._fbo || !this._program || !this._fboComplete) return;

        this._gl = gl;
        this.updateShadowCascades(force);
        this._cameraChangedSinceRender = this._measureCameraMotion() > 1e-5 || this._cameraChangedSinceRender;
        const interval = Math.max(1, Number(this.updateInterval || this.params.bsmUpdateInterval) || 1);
        if (this._framesSinceRender < Number.MAX_SAFE_INTEGER) this._framesSinceRender++;
        const signatureChanged = this._cascadeSignature !== this._renderedSignature;
        const paramsChanged = this._paramsRev !== this._renderedParamsRev;
        const offsetsDirty = this._offsetDirty === true;
        const cam = this.viewer?.scene?.camera;
        const rebase = !this._lastRenderCamPos || !cam?.positionWC
            ? false
            : Cesium.Cartesian3.distance(cam.positionWC, this._lastRenderCamPos) > SHADOW_REBASE_DISTANCE;
        const shouldRender = force || !this._hasRendered || signatureChanged || paramsChanged
            || (this._cameraChangedSinceRender && (this._lastMotion > 1e-3 || rebase))
            || (offsetsDirty && this._framesSinceRender >= interval)
            || ((this._cameraChangedSinceRender || rebase) && this._framesSinceRender >= interval);
        if (!shouldRender) return;

        const restoreGl = beginShadowDraw(gl, this._vao, 5);
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._colorTextureHandle, 0);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this._depthVelocityTextureHandle, 0);
            if (gl.getParameter(gl.FRAMEBUFFER_BINDING) !== this._fbo) return;
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
            gl.clearColor(0.0, 0.0, 0.0, 0.0);
            gl.clear(gl.COLOR_BUFFER_BIT);

            gl.useProgram(this._program);
            const locs = this._locations || Object.create(null);
            bindShadowPassUniforms(gl, locs, {
                params: this.params,
                textures: this.textures,
                tileSize: this._tileSize,
                size: this.size,
                sunDirection: this._sunDirection,
                altitudeCorrection: this._altitudeCorrection,
            });

            const locInv = locs.u_inverseSunViewProj;
            const locReproj = locs.u_reprojectionMatrix;
            const locAtlasOffset = locs.u_atlasOffset;
            const locJitterOffset = locs.u_jitterOffset;
            const posLoc = this._positionLoc != null ? this._positionLoc : gl.getAttribLocation(this._program, "a_position");
            if (posLoc >= 0 && this._vbo) {
                gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
                gl.enableVertexAttribArray(posLoc);
                gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
            }

            const tiles = [
                { x: 0, y: this._tileSize },
                { x: this._tileSize, y: this._tileSize },
                { x: 0, y: 0 },
                { x: this._tileSize, y: 0 },
            ];
            for (let ci = 0; ci < SHADOW_CASCADE_COUNT; ci++) {
                const t = tiles[ci];
                gl.viewport(t.x, t.y, this._tileSize, this._tileSize);
                if (locInv) gl.uniformMatrix4fv(locInv, false, this._inverseShadowMatrices[ci]);
                if (locReproj) gl.uniformMatrix4fv(locReproj, false, this._prevShadowMatrices[ci]);
                if (locAtlasOffset) gl.uniform2f(locAtlasOffset, t.x / this.size, t.y / this.size);
                if (locJitterOffset) gl.uniform2f(locJitterOffset, this._jitterOffsets[ci][0], this._jitterOffsets[ci][1]);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            }

            for (let ci = 0; ci < SHADOW_CASCADE_COUNT; ci++) {
                this._prevShadowMatrices[ci].set(this._shadowMatrices[ci]);
            }
            if (posLoc >= 0) {
                gl.disableVertexAttribArray(posLoc);
            }

            this._swapColorTextures();
            this._publishShadowState();
            this._hasRendered = true;
            this._updatedThisFrame = true;
            this._lastRenderedFrame++;
            this._renderedSignature = this._cascadeSignature;
            this._renderedParamsRev = this._paramsRev;
            this._framesSinceRender = 0;
            this._cameraChangedSinceRender = false;
            this._renderedSunDirection = [this._sunDirection[0], this._sunDirection[1], this._sunDirection[2]];
            this._offsetDirty = false;
            this._lastRenderCamPos = cam?.positionWC
                ? Cesium.Cartesian3.clone(cam.positionWC, this._lastRenderCamPos ?? new Cesium.Cartesian3())
                : this._lastRenderCamPos;
        } finally {
            restoreGl();
        }
    }

    getTexture() { return this._hasValidColorTexture ? this._cesiumColorTextureRead : null; }
    getDepthVelocityTexture() { return this._hasValidColorTexture ? this._cesiumDepthTexture : null; }
    wasUpdatedThisFrame() { return this._updatedThisFrame === true; }
    getLastMotion() { return this._lastMotion || 0.0; }
    getShadowMatrices() { return this._hasPublishedShadowState ? this._publishedShadowMatrices : this._shadowMatrices; }
    getShadowIntervals() { return this._hasPublishedShadowState ? this._publishedShadowIntervals : this._shadowIntervals; }
    getShadowFar() { return this._hasPublishedShadowState ? this._publishedShadowFar : this._shadowFar; }
    getShadowNear() { return this._hasPublishedShadowState ? this._publishedShadowNear : this._shadowNear; }
    getTileSize() { return this._tileSize; }

    init() {
        const scene = this.viewer.scene;
        const gl = scene.context._gl;
        if (!gl) return;
        this._gl = gl;
        this._vao = gl.createVertexArray();
        const restoreGl = beginShadowDraw(gl, this._vao, 5);
        try {
            this.createRT();
            this.createProgram();
            const vbo = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, null);
            this._vbo = vbo;
            if (this.autoRender) {
                this._preRenderListener = scene.preRender.addEventListener(() => this.render());
            }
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
            try { this._cesiumColorTextureRead?.destroy?.(); } catch { /* ignore */ }
            try { this._cesiumColorTextureWrite?.destroy?.(); } catch { /* ignore */ }
            try { this._cesiumDepthTexture?.destroy?.(); } catch { /* ignore */ }
            if (this._fbo) gl.deleteFramebuffer(this._fbo);
            if (this._vbo) gl.deleteBuffer(this._vbo);
            if (this._vao) gl.deleteVertexArray(this._vao);
        }
        this._program = null;
        this._locations = null;
        this._positionLoc = null;
        this._cesiumColorTextureRead = null;
        this._cesiumColorTextureWrite = null;
        this._cesiumDepthTexture = null;
        this._colorTextureHandle = null;
        this._depthVelocityTextureHandle = null;
        this._hasValidColorTexture = false;
        this._prevCamPos = null;
        this._prevCamDir = null;
        this._lastRenderCamPos = null;
        this._offsetDirty = true;
        this._fbo = null;
        this._vbo = null;
        this._vao = null;
        this._gl = null;
    }
}
