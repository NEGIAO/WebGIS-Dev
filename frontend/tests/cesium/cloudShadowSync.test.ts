import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';
import { beginShadowDraw } from '../../src/domains/cesium/modules/cloud/lib/shadowGlState';

let CloudShadowPass: typeof import('../../src/domains/cesium/modules/cloud/lib/CloudShadowPass').CloudShadowPass;
let ShadowResolvePass: typeof import('../../src/domains/cesium/modules/cloud/lib/ShadowResolvePass').ShadowResolvePass;
let ThreeGeospatialPipeline: typeof import('../../src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline').ThreeGeospatialPipeline;

beforeAll(async () => {
    vi.stubGlobal('Cesium', C);
    ({ CloudShadowPass } = await import('../../src/domains/cesium/modules/cloud/lib/CloudShadowPass'));
    ({ ShadowResolvePass } = await import('../../src/domains/cesium/modules/cloud/lib/ShadowResolvePass'));
    ({ ThreeGeospatialPipeline } = await import('../../src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline'));
});
afterAll(() => vi.unstubAllGlobals());

/** 模拟 Cesium 留下的不同 GL 状态；记录实际绘制时可否完整写入及 VAO 所有权。 */
function gpu() {
    const gl: any = {};
    for (const key of ['DRAW_FRAMEBUFFER_BINDING', 'READ_FRAMEBUFFER_BINDING', 'FRAMEBUFFER_BINDING',
        'VIEWPORT', 'CURRENT_PROGRAM', 'VERTEX_ARRAY_BINDING', 'ARRAY_BUFFER_BINDING', 'ACTIVE_TEXTURE',
        'COLOR_WRITEMASK', 'COLOR_CLEAR_VALUE', 'TEXTURE_BINDING_2D', 'TEXTURE_BINDING_3D', 'SAMPLER_BINDING',
        'BLEND', 'DEPTH_TEST', 'CULL_FACE', 'SCISSOR_TEST', 'STENCIL_TEST', 'RASTERIZER_DISCARD',
        'DRAW_FRAMEBUFFER', 'READ_FRAMEBUFFER', 'FRAMEBUFFER', 'TEXTURE_2D', 'TEXTURE_3D', 'ARRAY_BUFFER',
        'COLOR_ATTACHMENT0', 'COLOR_ATTACHMENT1', 'COLOR_BUFFER_BIT', 'TRIANGLES', 'FLOAT', 'FRAMEBUFFER_COMPLETE']) gl[key] = key;
    gl.TEXTURE0 = 100;
    const initialVao = { cesium: true };
    const state = new Map<any, any>([
        [gl.DRAW_FRAMEBUFFER_BINDING, { draw: true }], [gl.READ_FRAMEBUFFER_BINDING, { read: true }],
        [gl.VIEWPORT, [10, 20, 800, 600]], [gl.CURRENT_PROGRAM, { program: 'cesium' }],
        [gl.VERTEX_ARRAY_BINDING, initialVao], [gl.ARRAY_BUFFER_BINDING, { buffer: 'cesium' }],
        [gl.ACTIVE_TEXTURE, 104], [gl.COLOR_WRITEMASK, [false, true, false, true]],
        [gl.COLOR_CLEAR_VALUE, [0.1, 0.2, 0.3, 0.4]],
    ]);
    const capabilities = new Set([gl.BLEND, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.STENCIL_TEST]);
    const textures = new Map<string, any>();
    const samplers = new Map<number, any>();
    for (let unit = 100; unit < 105; unit++) for (const target of [gl.TEXTURE_2D, gl.TEXTURE_3D]) {
        textures.set(`${unit}/${target}`, { unit, target });
    }
    for (let unit = 0; unit < 5; unit++) samplers.set(unit, { cesiumSampler: unit });
    gl.getParameter = (key: string) => {
        if (key === gl.FRAMEBUFFER_BINDING) return state.get(gl.DRAW_FRAMEBUFFER_BINDING);
        if (key === gl.SAMPLER_BINDING) return samplers.get(state.get(gl.ACTIVE_TEXTURE) - gl.TEXTURE0);
        if (key === gl.TEXTURE_BINDING_2D || key === gl.TEXTURE_BINDING_3D) {
            return textures.get(`${state.get(gl.ACTIVE_TEXTURE)}/${key === gl.TEXTURE_BINDING_2D ? gl.TEXTURE_2D : gl.TEXTURE_3D}`);
        }
        return state.get(key);
    };
    gl.isEnabled = (key: string) => capabilities.has(key);
    gl.enable = (key: string) => capabilities.add(key);
    gl.disable = (key: string) => capabilities.delete(key);
    gl.activeTexture = (unit: number) => state.set(gl.ACTIVE_TEXTURE, unit);
    gl.bindTexture = (target: string, value: any) => textures.set(`${state.get(gl.ACTIVE_TEXTURE)}/${target}`, value);
    gl.bindSampler = (unit: number, value: any) => samplers.set(unit, value);
    gl.bindFramebuffer = (target: string, value: any) => {
        if (target !== gl.READ_FRAMEBUFFER) state.set(gl.DRAW_FRAMEBUFFER_BINDING, value);
        if (target !== gl.DRAW_FRAMEBUFFER) state.set(gl.READ_FRAMEBUFFER_BINDING, value);
    };
    gl.viewport = (...value: number[]) => state.set(gl.VIEWPORT, value);
    gl.useProgram = (value: any) => state.set(gl.CURRENT_PROGRAM, value);
    gl.bindVertexArray = (value: any) => state.set(gl.VERTEX_ARRAY_BINDING, value);
    gl.bindBuffer = (_: any, value: any) => state.set(gl.ARRAY_BUFFER_BINDING, value);
    gl.colorMask = (...value: boolean[]) => state.set(gl.COLOR_WRITEMASK, value);
    gl.clearColor = (...value: number[]) => state.set(gl.COLOR_CLEAR_VALUE, value);
    gl.vertexAttribPointer = vi.fn(() => expect(state.get(gl.VERTEX_ARRAY_BINDING)).not.toBe(initialVao));
    gl.drawArrays = vi.fn(() => {
        expect(capabilities.size).toBe(0);
        expect(state.get(gl.COLOR_WRITEMASK)).toEqual([true, true, true, true]);
    });
    for (const key of ['drawBuffers', 'clear', 'framebufferTexture2D', 'enableVertexAttribArray', 'disableVertexAttribArray',
        'uniform1f', 'uniform2f', 'uniform3f', 'uniform3fv', 'uniform4fv', 'uniform1i', 'uniformMatrix4fv']) gl[key] = vi.fn();
    gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE;
    return { gl, state, textures, capabilities, samplers };
}

function fixture(interval = 4) {
    const { gl, ...gpuState } = gpu();
    const positionWC = C.Cartesian3.fromDegrees(110, 30, 2500);
    const camera = { positionWC, directionWC: new C.Cartesian3(0, 0, -1),
        inverseViewMatrix: C.Matrix4.fromTranslation(positionWC),
        frustum: new C.PerspectiveFrustum({ fov: 1, aspectRatio: 1.6, near: 0.1, far: 30000 }) };
    const viewer = { camera, scene: { camera, canvas: { clientWidth: 800, clientHeight: 600 },
        globe: { ellipsoid: C.Ellipsoid.WGS84 },
        context: { _gl: gl, uniformState: { sunDirectionWC: new C.Cartesian3(0.3, 0.4, Math.sqrt(0.75)) } } } };
    const pass = new CloudShadowPass(viewer, { updateInterval: interval, size: 512, params: {
        bottomRadius: 6371030, cloudBottomHeight: 1800, cloudTopHeight: 1500,
        shadowFar: 30000, windSpeed: 0.001, evolutionSpeed: 0.008, clockElapsedSeconds: 0,
    } }) as any;
    Object.assign(pass, { _fbo: {}, _fboComplete: true, _program: {}, _locations: {}, _vao: {},
        _positionLoc: 0, _vbo: {}, _cesiumColorTextureRead: { _texture: 'read', _target: gl.TEXTURE_2D },
        _cesiumColorTextureWrite: { _texture: 'write', _target: gl.TEXTURE_2D }, _colorTextureHandle: 'write' });
    return { pass, viewer, gl, ...gpuState };
}

describe('cloud shadow frame synchronization', () => {
    it('isolates Cesium raster/VAO/texture state and restores it after drawing', () => {
        const { gl, state, textures, capabilities, samplers } = gpu();
        const before = new Map(state); const texturesBefore = new Map(textures); const enabledBefore = new Set(capabilities);
        const samplersBefore = new Map(samplers);
        const restore = beginShadowDraw(gl, { shadow: true } as WebGLVertexArrayObject, 5);
        expect([...samplers.values()]).toEqual([null, null, null, null, null]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, {}); gl.useProgram({ shadow: true });
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, {}); gl.bindTexture(gl.TEXTURE_3D, {});
        gl.vertexAttribPointer(); gl.drawArrays();
        restore();
        expect(state).toEqual(before);
        expect(textures).toEqual(texturesBefore);
        expect(capabilities).toEqual(enabledBefore);
        expect(samplers).toEqual(samplersBefore);
    });

    it('refreshes evolving clouds at the requested interval, including while moving, and reuses paused frames', () => {
        const { pass, gl, viewer } = fixture(3);
        pass.render();
        const firstMatrices = pass.getShadowMatrices().map((matrix: Float32Array) => Array.from(matrix));
        expect(gl.drawArrays).toHaveBeenCalledTimes(4);
        for (let frame = 1; frame <= 3; frame++) {
            pass.params.clockElapsedSeconds = frame / 60;
            // 亚 texel 小移动：旧实现会等待至少 8 帧，新实现仍按声明的预算更新。
            viewer.camera.positionWC.x += 0.01;
            viewer.camera.inverseViewMatrix = C.Matrix4.fromTranslation(viewer.camera.positionWC);
            pass.render();
        }
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        expect(pass.getShadowMatrices().map((matrix: Float32Array) => Array.from(matrix))).toEqual(firstMatrices);
        for (let frame = 0; frame < 8; frame++) pass.render();
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
    });

    it('invalidates the shadow when camera-dependent cloud sphere correction changes within one snapped tile', () => {
        const { pass, gl } = fixture();
        let correction: [number, number, number] = [0, 0, 0];
        pass._getAltitudeCorrectionOffset = () => correction;
        pass.render();
        const oldMatrices = pass.getShadowMatrices().map((matrix: Float32Array) => Array.from(matrix));
        correction = [1, 0, 0];
        pass.render();
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
        expect(pass.getShadowMatrices().map((matrix: Float32Array) => Array.from(matrix))).toEqual(oldMatrices);
    });

    it('respects the shadow interval as the sun advances, while large sunlight or camera changes refresh immediately', () => {
        const { pass, viewer, gl } = fixture(4);
        pass.render();
        for (let frame = 1; frame < 4; frame++) {
            viewer.scene.context.uniformState.sunDirectionWC.x += 1e-6;
            pass.params.clockElapsedSeconds = frame / 60;
            pass.render();
            expect(pass.wasUpdatedThisFrame()).toBe(false);
        }
        viewer.scene.context.uniformState.sunDirectionWC.x += 1e-6;
        pass.params.clockElapsedSeconds = 4 / 60;
        pass.render();
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
        viewer.scene.context.uniformState.sunDirectionWC.x += 0.001;
        pass.render();
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        viewer.camera.positionWC.x += 1000;
        viewer.camera.inverseViewMatrix = C.Matrix4.fromTranslation(viewer.camera.positionWC);
        pass.render();
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        expect(gl.drawArrays).toHaveBeenCalledTimes(16);
    });

    it('rebuilds the shadow atlas when the cloud field drifts even if the clock is frozen', () => {
        // 用户可见缺陷：主云随风漂移，但地面云影停在原地，只在相机/时钟跳变时「弹」到新位置。
        // 根因是演化偏移被排除在内容签名之外、只靠 clockElapsedSeconds 差值兜底。
        const { pass, gl } = fixture(3);
        pass.render();
        expect(gl.drawArrays).toHaveBeenCalledTimes(4);

        // 时钟完全静止（时间轴暂停/倍率 0）：偏移由外部推进，云场相对地面移动。
        const offset = [0, 0];
        const step = () => {
            offset[0] += 4e-5; // 约 2 个天气 texel，超过门限
            pass.updateDynamicParams({ localWeatherOffset: offset });
            pass.render();
        };

        step();
        expect(pass.wasUpdatedThisFrame()).toBe(false);
        step();
        expect(pass.wasUpdatedThisFrame()).toBe(false);
        step();
        expect(pass.wasUpdatedThisFrame()).toBe(true);
        expect(gl.drawArrays).toHaveBeenCalledTimes(8);
    });

    it('does not redraw when neither the cloud field nor the camera changed', () => {
        const { pass, gl } = fixture(3);
        const offset = [0, 0];
        // 先喂一次偏移建立内部副本（首次赋值必然置脏），再进入稳态观察。
        pass.updateDynamicParams({ localWeatherOffset: offset });
        pass.render();
        for (let frame = 0; frame < 12; frame++) {
            // 亚门限抖动：真实位移无法在云体/云影上分辨，不应触发整张 atlas 重绘。
            offset[0] += 1e-7;
            pass.updateDynamicParams({ localWeatherOffset: offset });
            pass.render();
        }
        expect(gl.drawArrays).toHaveBeenCalledTimes(4);
    });

    it('uses the same terrain offset for cloud shells, empty intervals and shadow shells', () => {
        const viewer: any = {
            camera: { positionWC: C.Cartesian3.fromDegrees(110, 30, 2500) },
            scene: { globe: { ellipsoid: C.Ellipsoid.WGS84, getHeight: () => 900 } },
        };
        const pipeline = new ThreeGeospatialPipeline(viewer);
        pipeline.params.altitudeMode = 'terrain';
        pipeline.atmosphere = { getAtmosphereForClouds: () => ({ getUniforms: () => ({
            bottomRadius: () => pipeline.params.bottomRadius,
            cameraPosition: () => viewer.camera.positionWC,
        }) }) };
        const uniforms = pipeline._buildCloudUniforms();
        const shadow = pipeline._getShadowPassParams();
        expect(C.Cartesian3.pack(uniforms.u_minIntervalHeights(), [])).toEqual(shadow.minIntervalHeights);
        expect(C.Cartesian3.pack(uniforms.u_maxIntervalHeights(), [])).toEqual(shadow.maxIntervalHeights);
        expect(C.Cartesian3.pack(uniforms.u_minIntervalHeights(), [])).toEqual(shadow.minIntervalHeights);
        expect(C.Cartesian4.pack(uniforms.u_minLayerHeights(), [])).toEqual(shadow.minLayerHeights);
        expect(C.Cartesian4.pack(uniforms.u_maxLayerHeights(), [])).toEqual(shadow.maxLayerHeights);
    });

    it('uses raw completed shadows until temporal history exists and respects disabling resolve', () => {
        const resolve = new ShadowResolvePass({});
        Object.assign(resolve, { _gl: { TEXTURE_2D: 3553 }, _outTex: {}, _historyTex: {} });
        const pipeline = Object.create(ThreeGeospatialPipeline.prototype);
        pipeline._bsm = { resolve };
        expect(pipeline._bsmResolveGetTexture()).toBeNull();
        resolve._hasValidHistory = true;
        expect(pipeline._bsmResolveGetTexture()).not.toBeNull();
        resolve.enabled = false;
        expect(pipeline._bsmResolveGetTexture()).toBeNull();
    });

    it('blits despite terrain raster state and restores state on incomplete framebuffer failure', () => {
        const { gl, state, textures, capabilities } = gpu();
        const before = new Map(state); const texturesBefore = new Map(textures); const enabledBefore = new Set(capabilities);
        const pipeline = Object.create(ThreeGeospatialPipeline.prototype);
        pipeline.viewer = { scene: { context: { _gl: gl } } };
        pipeline._bsmBlitSize = 512;
        pipeline._bsm = { blitFbo: {}, blitProg: {}, blitVbo: {}, blitVao: {}, blitLoc: { src: {}, scale: {}, pos: 0 } };
        expect(pipeline._blitBSM({ _texture: {} }, { _texture: {}, width: 512, height: 512 }, 1)).toBe(true);
        expect(gl.drawArrays).toHaveBeenCalledOnce();
        expect(state).toEqual(before); expect(textures).toEqual(texturesBefore); expect(capabilities).toEqual(enabledBefore);
        gl.checkFramebufferStatus = () => 'incomplete';
        expect(pipeline._blitBSM({ _texture: {} }, { _texture: {} }, 1)).toBe(false);
        expect(gl.drawArrays).toHaveBeenCalledOnce();
        expect(state).toEqual(before); expect(textures).toEqual(texturesBefore); expect(capabilities).toEqual(enabledBefore);
    });
});
