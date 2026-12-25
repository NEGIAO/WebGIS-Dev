import { beginShadowDraw } from "./shadowGlState";
import { createGLProgram } from "./cloudFragmentShader";

export interface BsmResourceSignature {
  size: number;
  updateInterval: number;
  resolveEnabled: boolean;
}

export function getBsmResourceSignature(params: any, defaultSize: number): BsmResourceSignature {
  return {
    size: Math.max(256, Number(params.shadowMapSize) || defaultSize),
    updateInterval: Math.max(1, Number(params.bsmUpdateInterval) || 1),
    resolveEnabled: params.shadowResolveEnabled !== false,
  };
}

export function sameBsmResourceSignature(a: any, b: any): boolean {
  return !!a && !!b && a.size === b.size && a.updateInterval === b.updateInterval && a.resolveEnabled === b.resolveEnabled;
}

export function blitBsmTexture(
  gl: any,
  bsm: any,
  sourceTex: any,
  targetCesiumTex: any,
  scale: any,
  fallbackSize: number,
): boolean {
  if (!gl || !sourceTex?._texture || !targetCesiumTex?._texture) return false;
  if (!bsm.blitVao) bsm.blitVao = gl.createVertexArray();
  const restoreGl = beginShadowDraw(gl, bsm.blitVao, 1);
  try {
    if (!bsm.blitFbo) {
      bsm.blitFbo = gl.createFramebuffer();
      bsm.blitProg = createGLProgram(
        gl,
        `#version 300 es\nin vec2 a_pos;\nout vec2 v_uv;\nvoid main(){v_uv=a_pos*0.5+0.5;gl_Position=vec4(a_pos,0,1);}`,
        `#version 300 es\nprecision highp float;\nuniform sampler2D u_src;\nuniform float u_scale;\nin vec2 v_uv;\nout vec4 o;\nvoid main(){vec4 raw=texture(u_src,v_uv);\n  o=vec4(raw.rgb*u_scale, raw.a*u_scale);}`,
        "BSMBlit",
      );
      bsm.blitLoc = {
        src: gl.getUniformLocation(bsm.blitProg, "u_src"),
        scale: gl.getUniformLocation(bsm.blitProg, "u_scale"),
        pos: gl.getAttribLocation(bsm.blitProg, "a_pos"),
      };
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      bsm.blitVbo = vbo;
    }
    const targetWidth = Number(targetCesiumTex.width ?? targetCesiumTex._width) || fallbackSize;
    const targetHeight = Number(targetCesiumTex.height ?? targetCesiumTex._height) || fallbackSize;
    gl.bindFramebuffer(gl.FRAMEBUFFER, bsm.blitFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, targetCesiumTex._texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
    gl.viewport(0, 0, targetWidth, targetHeight);
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(bsm.blitProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex._texture);
    if (bsm.blitLoc?.src) gl.uniform1i(bsm.blitLoc.src, 0);
    if (bsm.blitLoc?.scale) gl.uniform1f(bsm.blitLoc.scale, scale);
    gl.bindBuffer(gl.ARRAY_BUFFER, bsm.blitVbo);
    const aloc = bsm.blitLoc?.pos ?? gl.getAttribLocation(bsm.blitProg, "a_pos");
    if (aloc >= 0) {
      gl.enableVertexAttribArray(aloc);
      gl.vertexAttribPointer(aloc, 2, gl.FLOAT, false, 0, 0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (aloc >= 0) gl.disableVertexAttribArray(aloc);
    return true;
  } finally {
    restoreGl();
  }
}
