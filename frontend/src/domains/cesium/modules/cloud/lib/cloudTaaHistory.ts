export function getTaaHistoryTexture(gl: any, taa: any) {
  if (!gl) return null;
  const tex = taa.current === 0 ? taa.texA : taa.texB;
  if (!tex) return null;
  return { _texture: tex, _textureTarget: gl.TEXTURE_2D, _target: gl.TEXTURE_2D };
}

export function captureTaaHistory(gl: any, canvas: HTMLCanvasElement, taa: any): void {
  if (!gl) return;
  const w = canvas.width, h = canvas.height;
  if (w !== taa.w || h !== taa.h) {
    if (taa.texA) gl.deleteTexture(taa.texA);
    if (taa.texB) gl.deleteTexture(taa.texB);
    if (taa.pbo) gl.deleteBuffer(taa.pbo);
    const mkTex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return t;
    };
    taa.texA = mkTex();
    taa.texB = mkTex();
    taa.pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, taa.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    taa.w = w; taa.h = h; taa.frameCount = 0; taa.pboReady = false;
  }
  const writeTex = taa.current === 0 ? taa.texB : taa.texA;
  if (taa.pboReady) {
    const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL), premul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    if (flipY) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (premul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, taa.pbo);
    gl.bindTexture(gl.TEXTURE_2D, writeTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindTexture(gl.TEXTURE_2D, prevTex);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    if (flipY) gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (premul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    taa.current = 1 - taa.current;
    taa.frameCount++;
  }
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, taa.pbo);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  if (prevFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  taa.pboReady = true;
}

export function updateTaaViewProjection(
  viewer: any,
  taa: any,
  temporalEnabled: boolean,
  cloudSplitMode: boolean,
  Cesium: any,
): void {
  if (!temporalEnabled || cloudSplitMode) return;
  if (!taa.prevVP) taa.prevVP = new Cesium.Matrix4();
  const cam = viewer.camera;
  if (!taa.curVP) {
    taa.curVP = new Cesium.Matrix4();
    Cesium.Matrix4.multiply(cam.frustum.projectionMatrix, cam.viewMatrix, taa.curVP);
    Cesium.Matrix4.clone(taa.curVP, taa.prevVP);
    return;
  }
  Cesium.Matrix4.clone(taa.curVP, taa.prevVP);
  Cesium.Matrix4.multiply(cam.frustum.projectionMatrix, cam.viewMatrix, taa.curVP);
}
