/* eslint-disable no-constant-binary-expression */
export function bindShadowPassUniforms(
    gl: WebGL2RenderingContext,
    locs: Record<string, WebGLUniformLocation | null>,
    state: {
        params: any;
        textures: any;
        tileSize: number;
        size: number;
        sunDirection: [number, number, number];
        altitudeCorrection: [number, number, number];
    },
): void {
    const { params, textures, tileSize, size, sunDirection, altitudeCorrection } = state;

    const sunDirLoc = locs.u_sunDirection;
    if (sunDirLoc) gl.uniform3f(sunDirLoc, -sunDirection[0], -sunDirection[1], -sunDirection[2]);

    const R = Number(params.bottomRadius) || 6371000;
    const time = Number(params.clockElapsedSeconds) || 0;

    const set1f = (name: string, v: number) => { const loc = locs[name]; if (loc != null) gl.uniform1f(loc, v); };
    const set2f = (name: string, a: number, b: number) => { const loc = locs[name]; if (loc != null) gl.uniform2f(loc, a, b); };
    const set3f = (name: string, arr: Iterable<number>) => { const loc = locs[name]; if (loc != null) gl.uniform3fv(loc, arr); };
    const set4f = (name: string, arr: Iterable<number>) => { const loc = locs[name]; if (loc != null) gl.uniform4fv(loc, arr); };
    const set1i = (name: string, v: number) => { const loc = locs[name]; if (loc != null) gl.uniform1i(loc, v); };

    set2f("u_resolution", tileSize, tileSize);
    set2f("u_atlasResolution", size, size);
    set1f("u_atlasScale", 0.5);
    set1f("u_bottomRadius", R);
    set3f("u_altitudeCorrection", altitudeCorrection);
    set1f("u_shadowTopHeight", Number(params.shadowTopHeight) ?? ((Number(params.cloudBottomHeight) || 3000) + (Number(params.cloudTopHeight) || 1500)));
    set1f("u_shadowBottomHeight", Number(params.shadowBottomHeight) ?? (Number(params.cloudBottomHeight) || 3000));
    set1f("u_weatherRepeat", Number(params.weatherRepeat) || 100.0);
    set2f("u_localWeatherOffset", Number(params.localWeatherOffset?.[0]) || 0, Number(params.localWeatherOffset?.[1]) || 0);
    set1f("u_shapeRepeat", Number(params.shapeRepeat) || 8e-4);
    set1f("u_shapeDetailRepeat", Number(params.shapeDetailRepeat) || 0.006);
    set3f("u_shapeOffset", params.shapeOffset || [0, 0, 0]);
    set3f("u_shapeDetailOffset", params.shapeDetailOffset || [0, 0, 0]);
    set1f("u_turbulenceRepeat", Number(params.turbulenceRepeat) || 2.0);
    set1f("u_turbulenceDisplacement", Number(params.turbulenceDisplacement) || 400.0);
    set4f("u_minLayerHeights", params.minLayerHeights || [0, 0, 0, 0]);
    set4f("u_maxLayerHeights", params.maxLayerHeights || [0, 0, 0, 0]);
    set3f("u_minIntervalHeights", params.minIntervalHeights || [0, 0, 0]);
    set3f("u_maxIntervalHeights", params.maxIntervalHeights || [0, 0, 0]);
    set4f("u_densityProfileExpTerms", params.densityProfileExpTerms || [0, 0, 0, 0]);
    set4f("u_densityProfileExponents", params.densityProfileExponents || [0, 0, 0, 0]);
    set4f("u_densityProfileLinearTerms", params.densityProfileLinear || [0.75, 0.75, 0.75, 0.75]);
    set4f("u_densityProfileConstantTerms", params.densityProfileConstant || [0.25, 0.25, 0.25, 0.25]);
    set4f("u_densityScales", params.densityScales || [0, 0, 0, 0]);
    set4f("u_shapeAmounts", params.shapeAmounts || [1, 1, 1, 1]);
    set4f("u_shapeDetailAmounts", params.shapeDetailAmounts || [1, 1, 1, 1]);
    set4f("u_weatherExponents", params.weatherExponents || [1, 1, 1, 1]);
    set4f("u_shapeAlteringBiases", params.shapeAlteringBiases || [0.35, 0.35, 0.35, 0.35]);
    set4f("u_coverageFilterWidths", params.coverageFilterWidths || [0.6, 0.6, 0.6, 0.6]);
    set4f("u_coverages", params.coverages || [0.3, 0.3, 0.3, 0.3]);
    set1f("u_scatteringCoefficient", Number(params.scatteringCoefficient) ?? 0.9);
    set1f("u_absorptionCoefficient", Number(params.absorptionCoefficient) ?? 1.0);
    set1f("u_time", time);
    set1f("u_evolutionSpeed", Number(params.evolutionSpeed) || 0.005);
    set1f("u_minDensity", Number(params.minDensity) ?? 1e-5);
    set1f("u_minExtinction", Number(params.minExtinction) ?? 1e-5);
    set1f("u_minTransmittance", Number(params.minTransmittance) ?? 0.01);
    set1f("u_opticalDepthTailScale", Number(params.opticalDepthTailScale) ?? 1.0);
    set1i("u_debugShadow", Number(params.debugShadow) || 0);

    let texUnit = 0;
    const bindTex = (name: string, tex: any, target: number) => {
        const loc = locs[name];
        if (loc == null) return;
        gl.uniform1i(loc, texUnit);
        if (tex && (tex._texture !== undefined || (target === gl.TEXTURE_3D && tex))) {
            gl.activeTexture(gl.TEXTURE0 + texUnit);
            const glTex = typeof tex._texture !== "undefined" ? tex._texture : tex;
            gl.bindTexture(target, glTex);
        }
        texUnit++;
    };
    bindTex("u_weatherTexture", textures.weather, gl.TEXTURE_2D);
    bindTex("u_turbulenceTexture", textures.turbulence, gl.TEXTURE_2D);
    bindTex("u_blueNoise", textures.blueNoise, gl.TEXTURE_2D);
    bindTex("u_shapeTexture", textures.shape, gl.TEXTURE_3D);
    bindTex("u_shapeDetailTexture", textures.shapeDetail, gl.TEXTURE_3D);
}
