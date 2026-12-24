/**
 * 与 three-geospatial 完全一致的 .bin 加载方式：
 * 解析结果为 Three.js 的 Data3DTexture（parseUint8Array）。解析阶段不涉及 Cesium。
 *
 * 网络层改用带进度 + 可取消的 fetch（见 ./assetFetch），以便全局 loading 遮罩实时显示进度。
 *
 * 参考：Clouds.tsx useLoad3DTexture、DataTextureLoader.ts
 */
import {
  Data3DTexture,
  LinearFilter,
  NoColorSpace,
  RedFormat,
  RepeatWrapping,
} from "three";
import { fetchArrayBufferWithProgress, type AssetLoadOptions } from "./assetFetch";
// getCesium 不在此处调用：Cesium 作为参数由 bindData3DTextureToCesiumContext 的调用方传入

// --- 与 packages/core 一致：parseUint8Array、ArrayBufferLoader、TypedArrayLoader、DataTextureLoader 逻辑 ---

const parseUint8Array = (buffer: ArrayBuffer): Uint8Array => new Uint8Array(buffer);

/**
 * 与 Clouds.tsx useLoad3DTexture 相同：返回 Promise<Data3DTexture>，解析仅在此完成，不涉及 Cesium。
 * @param url 资源地址
 * @param size 体积尺寸（width=height=depth=size）
 * @param options 进度 / 取消选项（可选）
 */
export async function loadBinThreeGeospatial(
  url: string,
  size: number,
  options: AssetLoadOptions = {}
): Promise<Data3DTexture> {
  const buffer = await fetchArrayBufferWithProgress(url, options);
  const array = parseUint8Array(buffer);

  const texture = new Data3DTexture();
  texture.image.data = array;
  texture.image.width = size;
  texture.image.height = size;
  texture.image.depth = size;
  texture.format = RedFormat;
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.wrapR = RepeatWrapping;
  texture.colorSpace = NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * 将已解析好的 Three.js Data3DTexture 绑定到 Cesium 上下文并返回可供着色器使用的纹理。
 * 与 three-geospatial 一致使用单通道（RedFormat → Cesium PixelFormat.RED），直接传 data，不扩成 RGBA。
 * 此处不做解析，仅做「解析结果 → 传给着色器」的绑定。Cesium 由调用方传入，避免全局依赖。
 */
export function bindData3DTextureToCesiumContext(viewer: any, data3DTexture: Data3DTexture, Cesium: any) {
  const raw = data3DTexture.image.data;
  const w = data3DTexture.image.width;
  const h = data3DTexture.image.height;
  const d = data3DTexture.image.depth;
  return new Cesium.Texture3D({
    context: viewer.scene.context,
    width: w,
    height: h,
    depth: d,
    pixelFormat: Cesium.PixelFormat.RED,
    pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
    flipY: false,
    source: {
      arrayBufferView: raw,
      width: w,
      height: h,
      depth: d,
    },
    sampler: new Cesium.Sampler({
      minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
      magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
      wrapS: Cesium.TextureWrap.REPEAT,
      wrapT: Cesium.TextureWrap.REPEAT,
      wrapR: Cesium.TextureWrap.REPEAT,
    }),
  });
}
