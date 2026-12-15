/**
 * 原生云影 pass 与 Cesium 共享 WebGL2 上下文。必须同时隔离 VAO、纹理绑定与光栅状态，
 * 否则移动视图时地形/透明命令留下的 scissor、blend 或颜色掩码会阻止阴影更新，
 * vertexAttribPointer 还会改写 Cesium 缓存的 VAO。
 * 仅在实际绘制时调用；被缓存门控跳过的帧不做 driver 查询。
 */
export function beginShadowDraw(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject | null, textureUnits: number) {
    const drawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const viewport = gl.getParameter(gl.VIEWPORT);
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    const vertexArray = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const arrayBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
    const colorMask = gl.getParameter(gl.COLOR_WRITEMASK);
    const clearColor = gl.getParameter(gl.COLOR_CLEAR_VALUE);
    const capabilities = [gl.BLEND, gl.DEPTH_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD];
    const enabled = capabilities.map((capability) => gl.isEnabled(capability));
    const textures = Array.from({ length: textureUnits }, (_, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        const sampler = typeof gl.bindSampler === 'function' ? gl.getParameter(gl.SAMPLER_BINDING) : null;
        // 显式 sampler 会覆盖 Texture 的过滤/寻址参数，云噪声必须使用自身的 repeat sampler。
        if (typeof gl.bindSampler === 'function') gl.bindSampler(unit, null);
        return [gl.getParameter(gl.TEXTURE_BINDING_2D), gl.getParameter(gl.TEXTURE_BINDING_3D), sampler];
    });
    gl.bindVertexArray(vao);
    capabilities.forEach((capability) => gl.disable(capability));
    gl.colorMask(true, true, true, true);

    return () => {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFramebuffer);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
        gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
        gl.useProgram(program);
        gl.bindVertexArray(vertexArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer);
        textures.forEach(([texture2D, texture3D, sampler], unit) => {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, texture2D);
            gl.bindTexture(gl.TEXTURE_3D, texture3D);
            if (typeof gl.bindSampler === 'function') gl.bindSampler(unit, sampler);
        });
        gl.activeTexture(activeTexture);
        gl.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
        gl.clearColor(clearColor[0], clearColor[1], clearColor[2], clearColor[3]);
        capabilities.forEach((capability, index) => {
            if (enabled[index]) gl.enable(capability);
            else gl.disable(capability);
        });
    };
}
