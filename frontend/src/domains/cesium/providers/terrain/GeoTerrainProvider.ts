import { inflate } from 'pako/lib/inflate.js';
import { DecodeWorkerPool, registerTerrainDecodePoolCleanup } from './decodeWorkerPool';

/**
 * 模块级共享解码 Worker 池（V3.4.x：inflate + 逐像素编码原在主线程，
 * 瓦片风暴期堆积卡顿，与 ArcGIS LERC 同类问题，同思路下放 Worker）。
 * @type {DecodeWorkerPool | null}
 */
let sharedGeoDecodePool: DecodeWorkerPool | null = null;
function getSharedGeoDecodePool() {
    if (!sharedGeoDecodePool) {
        sharedGeoDecodePool = new DecodeWorkerPool(
            () => new Worker(new URL('./geoTerrainDecode.worker', import.meta.url), { type: 'module' }),
            2,
            'GeoTerrain',
        );
        registerTerrainDecodePoolCleanup(destroySharedGeoDecodePool);
    }
    return sharedGeoDecodePool;
}

/** 销毁共享 Worker 池，释放 Worker 线程资源（应在 Cesium 域卸载时调用） */
export function destroySharedGeoDecodePool() {
    if (sharedGeoDecodePool) {
        sharedGeoDecodePool.destroy?.();
        sharedGeoDecodePool = null;
    }
}

export default function createGeoTerrainProvider(Cesium: any) {
    if (!Cesium) {
        throw new Error('Cesium is required to create GeoTerrainProvider.');
    }

    const {
        defined,
        DeveloperError,
        Ellipsoid,
        Resource,
        HeightmapTerrainData,
        TileAvailability,
        CustomHeightmapTerrainProvider,
    } = Cesium;

    function createAvailability(provider: any) {
        const maxLevel = Math.max(0, (Number(provider?._bottomLevel) || 11) - 1);
        const availability = new TileAvailability(provider.tilingScheme, 19);
        const ts = provider.tilingScheme;
        for (let level = 0; level <= maxLevel; level++) {
            const maxX = ts ? ts.getNumberOfXTilesAtLevel(level) - 1 : (2 << level) - 1;
            const maxY = ts ? ts.getNumberOfYTilesAtLevel(level) - 1 : (1 << level) - 1;
            availability.addAvailableTileRange(level, 0, 0, maxX, maxY);
        }
        return availability;
    }

    /**
     * 由已完成"高程→RGBA 编码"的像素构造地形数据。
     * @param {object} provider
     * @param {Uint8Array|null} pixels - 编码后的 RGBA 像素（null 表示源数据非法）
     * @param {number} level
     * @param {number} x
     * @param {number} y
     * @returns {object} HeightmapTerrainData
     */
    function createHeightmapTerrainData(provider: any, pixels: Uint8Array | Uint8ClampedArray | null, level: number, x: number, y: number) {
        // 原实现把 null 直接传给 HeightmapTerrainData 会在内部崩溃；显式抛出交给瓦片失败处理
        if (!pixels) {
            throw new Error('Invalid terrain payload.');
        }
        const terrainData = new HeightmapTerrainData({
            buffer: pixels,
            width: provider._width,
            height: provider._height,
            childTileMask: provider._computeChildTileMask(level),
            structure: provider._terrainDataStructure,
        });
        terrainData._skirtHeight = 6000;
        provider.availability.addAvailableTileRange(level, x, y, x, y);
        return terrainData;
    }

    class GeoTerrainProvider extends CustomHeightmapTerrainProvider {
        constructor(options: any = {}) {
            super({
                ...options,
                ellipsoid: Ellipsoid.WGS84,
                width: 64,
                height: 64,
                callback() {
                    return new Float32Array(32 * 32);
                },
            });

            if (!defined(options.url)) {
                throw new DeveloperError('options.url is required.');
            }

            this._dataType = options.dataType ?? 'int16';
            this._url = options.url;
            this._subdomains = options.subdomains;
            this._token = options.token;

            // 层级范围：<topLevel 返回平高程占位；>=bottomLevel 拒绝（评估记录见
            // 2026-07-26-round1 日志：放宽 bottomLevel 需真机携 token 验证服务响应，暂维持）
            this._topLevel = 5;
            this._bottomLevel = 11;
            this._terrainDataStructure = {
                heightScale: 0.001,
                heightOffset: -1000,
                elementsPerHeight: 3,
                stride: 4,
                elementMultiplier: 256,
                isBigEndian: true,
            };
            this._availability = createAvailability(this);
        }

        get availability() {
            return this._availability;
        }

        requestTileGeometry(x: number, y: number, level: number, request?: any) {
            if (level >= this._bottomLevel) {
                return Promise.reject(new Error(`Level ${level} is outside supported range.`));
            }
            if (level < this._topLevel) {
                return Promise.resolve(
                    new HeightmapTerrainData({
                        buffer: this._getVHeightBuffer(),
                        width: this._width,
                        height: this._height,
                        childTileMask: this._computeChildTileMask(level),
                        structure: this._terrainDataStructure,
                    }),
                );
            }

            let url = this._url;
            if (Array.isArray(this._subdomains) && this._subdomains.length) {
                const subdomain = this._subdomains[(x + y) % this._subdomains.length];
                url = url.replace('{s}', subdomain);
            }
            url = url
                .replace('{token}', this._token)
                .replace('{x}', String(x))
                .replace('{y}', String(y))
                .replace('{z}', String(level + 1));

            const tileResource = Resource.fetchArrayBuffer({ url, request });
            if (!tileResource) {
                return undefined;
            }

            // V3.4.x：inflate + 逐像素编码下放 Worker（Transferable 零拷贝），
            // 主线程仅构造 HeightmapTerrainData；Worker 不可用回退原主线程路径。
            const pool = getSharedGeoDecodePool();
            if (pool.available()) {
                return tileResource
                    .then((buffer: any) =>
                        pool.submit(
                            {
                                buffer,
                                dataType: this._dataType,
                                width: this._width,
                                height: this._height,
                            },
                            [buffer],
                        ),
                    )
                    .then(({ pixels }: { pixels: Uint8Array | Uint8ClampedArray | null }) =>
                        createHeightmapTerrainData(this, pixels, level, x, y),
                    );
            }

            return tileResource
                .then((buffer: any) => {
                    if (buffer.byteLength < 1000) {
                        return Promise.reject(new Error('Invalid terrain data.'));
                    }
                    return inflate(buffer);
                })
                .then((uint8Array: any) =>
                    createHeightmapTerrainData(this, this._transformBuffer(uint8Array), level, x, y),
                );
        }

        getTileDataAvailable(_x: number, _y: number, level: number) {
            if (level < this._bottomLevel) {
                return true;
            }
            return false;
        }

        _transformBuffer(buffer: any) {
            let bytesPerSample = 2;
            if (this._dataType === 'float') {
                bytesPerSample = 4;
            }

            const data = buffer;
            if (data.length !== 22500 * bytesPerSample) {
                return null;
            }

            const scratch = new ArrayBuffer(bytesPerSample);
            const view = new DataView(scratch);
            const width = this._width;
            const height = this._height;
            const output = new Uint8Array(width * height * 4);

            for (let row = 0; row < height; row++) {
                for (let col = 0; col < width; col++) {
                    const srcRow = Math.floor((149 * row) / (height - 1));
                    const srcCol = Math.floor((149 * col) / (width - 1));
                    const offset = bytesPerSample * (150 * srcRow + srcCol);

                    let value;
                    if (bytesPerSample === 4) {
                        view.setInt8(0, data[offset]);
                        view.setInt8(1, data[offset + 1]);
                        view.setInt8(2, data[offset + 2]);
                        view.setInt8(3, data[offset + 3]);
                        value = view.getFloat32(0, true);
                    } else {
                        const raw = data[offset] | (data[offset + 1] << 8);
                        value = (raw << 16) >> 16;
                    }

                    if (!Number.isFinite(value) || value > 10000 || value < -2000) {
                        value = 0;
                    }

                    const scaled = (value + 1000) / 0.001;
                    const outIndex = 4 * (row * width + col);
                    output[outIndex] = scaled / 65536;
                    output[outIndex + 1] =
                        (scaled - 256 * output[outIndex] * 256) / 256;
                    output[outIndex + 2] =
                        scaled - 256 * output[outIndex] * 256 - 256 * output[outIndex + 1];
                    output[outIndex + 3] = 255;
                }
            }

            return output;
        }

        _getVHeightBuffer() {
            let buffer = this._vHeightBuffer;
            if (!defined(buffer)) {
                buffer = new Uint8ClampedArray(this._width * this._height * 4);
                for (let i = 0; i < this._width * this._height * 4; ) {
                    buffer[i++] = 15;
                    buffer[i++] = 66;
                    buffer[i++] = 64;
                    buffer[i++] = 255;
                }
                this._vHeightBuffer = buffer;
            }
            return buffer;
        }

        /**
         * 子瓦片可用性掩码（V3.4.x 语义修正）。
         * 旧实现依赖恒为空的 _rectangles → mask 恒 0("子瓦片全无数据")，与
         * getTileDataAvailable(恒 true) 矛盾，此前依赖 Cesium availability 优先才未出错。
         * 现明确：下一层级仍在支持范围内 → 四个子瓦片均可用(15)，否则 0。
         * @param {number} level - 当前瓦片层级
         * @returns {number} childTileMask
         */
        _computeChildTileMask(level: number) {
            return level + 1 < this._bottomLevel ? 15 : 0;
        }
    }

    return GeoTerrainProvider;
}
