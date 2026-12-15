import { afterEach, describe, expect, it, vi } from 'vitest';
import * as C from '../../node_modules/cesium/Source/Cesium.js';

vi.stubGlobal('Cesium', C);
const { ThreeGeospatialPipeline } = await import('../../src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline');

afterEach(() => vi.restoreAllMocks());

function viewer() {
    const postProcessStages = new C.PostProcessStageCollection();
    return {
        scene: { postProcessStages, context: { drawingBufferWidth: 1839, drawingBufferHeight: 793 }, requestRender: vi.fn() },
    };
}

describe('volumetric cloud reconstruction pipeline', () => {
    it('switches raymarch resolution without destroying the Aerial shadow consumer or changing visibility', () => {
        const state = viewer();
        const pipeline = new ThreeGeospatialPipeline(state, { initialCloudParams: { quality: 'smooth', cloudResolutionScale: 0.55 } });
        const stages = state.scene.postProcessStages;
        const aerial = stages.add(new C.PostProcessStage({ fragmentShader: 'void main() { out_FragColor = vec4(1.0); }' }));
        const aerialDestroy = vi.spyOn(aerial, 'destroy');
        pipeline._cloudResolutionScale = 0.55;
        pipeline._cloudSplitMode = true;
        pipeline._cloudShaderSplit = 'void main() { out_FragColor = vec4(0.0); }';
        pipeline._cloudShaderLegacy = pipeline._cloudShaderSplit;
        pipeline._cloudUniforms = {};
        const initial = pipeline._createCloudStage(pipeline._cloudShaderSplit, pipeline._cloudUniforms);
        pipeline.cloudStage = stages.add(initial);
        pipeline.cloudStage.enabled = false;
        expect(pipeline.setCloudResolutionScale(0.7)).toBe(true);
        expect(initial.isDestroyed()).toBe(true);
        expect(aerialDestroy).not.toHaveBeenCalled();
        expect(stages.get(0)).toBe(aerial);
        expect(stages.get(1)).toBe(pipeline.cloudStage);
        expect(pipeline.cloudStage.enabled).toBe(false);
        expect(pipeline.cloudStage.get(0).textureScale).toBe(0.7);
        expect(pipeline.consumeCloudStageRebuilt()).toBe(true);
        expect(pipeline.consumeCloudStageRebuilt()).toBe(false);
        expect(pipeline.setCloudResolutionScale(0.7)).toBe(false);
        stages.destroy();
    });

    it.each([
        ['smooth', 0], ['balanced', 1], ['ultra', 1],
    ])('applies %s detail and jitter consistently before GPU allocation', (quality, detail) => {
        const state = viewer();
        const pipeline = new ThreeGeospatialPipeline(state, { initialCloudParams: { quality, jitterStrength: 0.35 } });
        expect(pipeline.params.layers.map((layer: any) => layer.shapeDetailAmount).slice(0, 3)).toEqual([detail, detail, 0]);
        expect(pipeline.params.jitterStrength).toBe(0.35);
        state.scene.postProcessStages.destroy();
    });

    it('keeps Cesium native sky and only applies ground cloud shadow in the auxiliary pass', async () => {
        const { getCloudGroundShadowFragmentShader } = await import(
            '../../src/domains/cesium/modules/cloud/lib/cloudGroundShadowShader'
        );
        const source = getCloudGroundShadowFragmentShader();
        expect(source).toContain('u_cloudShadowFloor');
        expect(source).not.toContain('GetSkyRadianceToPoint');
        expect(source).not.toContain('tonemapDisplay');
        const pipeline = new ThreeGeospatialPipeline(viewer());
        expect(pipeline.params.groundShadowFloor).toBe(0.3);
        pipeline.viewer.scene.postProcessStages.destroy();
    });

    it('uses the active raymarch target dimensions for density LOD after resolution changes', () => {
        const state = viewer();
        const pipeline = new ThreeGeospatialPipeline(state);
        pipeline.atmosphere = { getAtmosphereForClouds: () => ({ getUniforms: () => ({}) }) };
        const uniforms = pipeline._buildCloudUniforms();
        pipeline._cloudResolutionScale = 0.55;
        expect(uniforms.u_resolution()).toEqual(new C.Cartesian2(1012, 437));
        pipeline._cloudResolutionScale = 0.85;
        expect(uniforms.u_resolution()).toEqual(new C.Cartesian2(1564, 675));
        state.scene.postProcessStages.destroy();
    });

    it('measures the cloud march budget from cloud entry so horizon clouds stay visible', async () => {
        const { getCloudFragmentShader } = await import(
            '../../src/domains/cesium/modules/cloud/lib/cloudFragmentShader'
        );
        const source = getCloudFragmentShader();
        // 相机到云层入口的距离不再被 maxRayDistance 截断：否则相机高于云层时
        // 近地平线（入口 100~200 km）整段无云，形成一圈不自然的空带。
        expect(source).not.toContain('float tMax = u_maxRayDistance');
        expect(source).toContain('float tMax = rayDistToScene > 0.0 ? rayDistToScene : 1.0e7');
        expect(source).toContain('out float frontDepth, out float cloudEntry');
        expect(source).toContain('maxDist = min(sceneLimit, marchStart + u_maxRayDistance)');
        expect(source).toContain('float boundary = 1.0e9');
        // 远处淡出按云内深度计算，不按相机绝对距离裁掉地平线云层
        expect(source).toContain('float cloudPathDepth = max(rayFrontT - cloudEntry, 0.0)');
        expect(source).toContain('rayDist * 3.0e-5');
    });
});
