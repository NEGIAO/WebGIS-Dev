import { loadBinThreeGeospatial, bindData3DTextureToCesiumContext } from "./loadBinThreeGeospatial";
import {
  fetchArrayBufferWithProgress,
  fetchBlobWithProgress,
  isAbortError,
} from "./assetFetch";
import { getCloudFragmentShader } from "./cloudFragmentShader";

async function load3DTexture(viewer: any, Cesium: any, url: string, size: number, options: any = {}) {
  const data3D = await loadBinThreeGeospatial(url, size, options);
  return bindData3DTextureToCesiumContext(viewer, data3D, Cesium);
}

async function load3DTextureWHD(
  viewer: any,
  Cesium: any,
  url: string,
  width: number,
  height: number,
  depth: number,
  options: any = {},
) {
  const arrayBuffer = await fetchArrayBufferWithProgress(url, options);
  const raw = new Uint8Array(arrayBuffer);
  return new Cesium.Texture3D({
    context: viewer.scene.context,
    width,
    height,
    depth,
    pixelFormat: Cesium.PixelFormat.RED,
    pixelDatatype: Cesium.PixelDatatype.UNSIGNED_BYTE,
    source: {
      arrayBufferView: raw,
      width,
      height,
      depth,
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

async function load2DTexture(viewer: any, Cesium: any, url: string, options: any = {}) {
  const blob = await fetchBlobWithProgress(url, options);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await Cesium.Resource.fetchImage(objectUrl);
    if (!img || img.width <= 2 || img.height <= 2) throw new Error(`Invalid image: ${url}`);
    return new Cesium.Texture({
      context: viewer.scene.context,
      source: img,
      sampler: new Cesium.Sampler({
        minificationFilter: Cesium.TextureMinificationFilter.LINEAR,
        magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
        wrapS: Cesium.TextureWrap.REPEAT,
        wrapT: Cesium.TextureWrap.REPEAT,
      }),
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function loadCloudTextures(params: {
  viewer: any;
  Cesium: any;
  assetsBase: string;
  blueNoiseUrl: string;
  options?: any;
  onLoaded: (textures: Record<string, any>) => void;
}): Promise<void> {
  const { viewer, Cesium, assetsBase: bp, blueNoiseUrl, options = {}, onLoaded } = params;
  const soft = (p: Promise<any>) => p.catch((error: any) => {
    if (isAbortError(error)) throw error;
    return null;
  });
  const results = await Promise.allSettled([
    soft(load3DTexture(viewer, Cesium, bp + "shape.bin", 128, options)),
    soft(load3DTexture(viewer, Cesium, bp + "shape_detail.bin", 32, options)),
    soft(load3DTextureWHD(viewer, Cesium, bp + "stbn.bin", 128, 128, 64, options)),
    soft(load2DTexture(viewer, Cesium, bp + "local_weather.png", options)),
    soft(load2DTexture(viewer, Cesium, bp + "turbulence.png", options)),
    soft(load2DTexture(viewer, Cesium, blueNoiseUrl, options)),
  ]);
  const pick = (i: number) => {
    const r = results[i];
    return r.status === "fulfilled" ? r.value : null;
  };
  const textures = {
    shape: pick(0),
    shapeDetail: pick(1),
    stbn: pick(2),
    weather: pick(3),
    turbulence: pick(4),
    blueNoise: pick(5),
  };
  onLoaded(textures);
  const aborted = results.find((r) => r.status === "rejected" && isAbortError((r as PromiseRejectedResult).reason));
  if (aborted) throw (aborted as PromiseRejectedResult).reason;
  console.warn("[Pipeline] textures:", Object.fromEntries(Object.entries(textures).map(([k, v]) => [k, !!v])));
}

export async function assembleCloudFragmentShader(params: {
  provider: any;
  loadShader: (name: string) => Promise<string>;
  splitMode: boolean;
}): Promise<string> {
  const { provider, loadShader, splitMode } = params;
  const [definitions, common, runtime] = await Promise.all([
    loadShader("definitions.glsl"),
    loadShader("common.glsl"),
    loadShader("runtime.glsl"),
  ]);
  const defines = "precision highp float;\nprecision highp sampler2D;\nprecision highp sampler3D;\n"
    + provider.constants.getShaderDefines()
    + "\n#define METER_TO_LENGTH_UNIT 0.001\n#define USE_ATMOSPHERE_IRRADIANCE\n"
    + (splitMode ? "#define SPLIT_CLOUD_OUTPUT\n" : "");
  const globalU = `
uniform vec3 sunDirection;
uniform AtmosphereParameters ATMOSPHERE;
uniform vec3 SUN_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform vec3 SKY_SPECTRAL_RADIANCE_TO_LUMINANCE;
uniform sampler2D transmittance_texture;
uniform sampler3D scattering_texture;
uniform sampler3D single_mie_scattering_texture;
uniform sampler2D irradiance_texture;
`;
  return defines + definitions + "\n" + common + "\n" + globalU + "\n" + runtime + "\n" + getCloudFragmentShader();
}
