/**
 * 高德瓦片坐标换算（bundle tileInnerCoord2LngLat 移植）。
 *
 * 功能：把高德数据瓦片（x 同标准 slippy，y 为等距纬度行）内的整数坐标换算为全局精确
 *   整数 `(R, N)` 格网或 GCJ-02/WGS-84 经纬度；提供 `path2GlobalInt`（整数域无损解码）与
 *   `path2Coords`（首点绝对 + 逐点 zigzag 差分累加，GCJ-02 兼容入口）。
 */

import { gcj02ToWgs84 } from '../../crs/coordTransform';

const NDS = 2147483648;
const DEG = 180;

const degree2Coord = (d: number) => Math.floor((d * NDS) / DEG + 0.5);
const coord2Degree = (c: number) => (c * DEG) / NDS;

/** 第 t 级 WGS 网格尺寸（[东西向, 南北向] 整数坐标单位） */
function wgsGridSize(t: number): [number, number] {
    const r = 33 - t;
    let e = degree2Coord(180) / (1 << r);
    let q = degree2Coord(90) / (1 << r);
    e = e > 0 ? Math.floor(0.5 + e) : Math.floor(e - 0.5);
    q = q > 0 ? Math.floor(0.5 + q) : Math.floor(q - 0.5);
    return [2 * e, 2 * q];
}

/** 瓦片西南角在 (z+res) 网格下的整数坐标 */
function tileSW(x: number, y: number, z: number, res: number): [number, number] {
    const [wx, wh] = wgsGridSize(z + res);
    const n = 1 << z;
    return [-wx / 2 + (x * wx) / n, wh / 2 - ((y + 1) * wh) / n];
}

/** 瓦片在全局精确整数格网 `(R, N)` 下的边界与量化步长。 */
export interface AmapTileBoundsInt {
    minR: number;
    maxR: number;
    minN: number;
    maxN: number;
    step: number;
}

/** 计算瓦片四条接缝边在全局整数格网 `(R, N)` 中的精确范围。 */
export function tileBoundsInt(x: number, y: number, z: number, res = 12): AmapTileBoundsInt {
    const sw = tileSW(x, y, z, res);
    const swNext = tileSW(x + 1, y - 1, z, res);
    const step = 2 ** (33 - res - z);
    return {
        minR: sw[0] * step,
        maxR: swNext[0] * step,
        minN: sw[1] * step,
        maxN: swNext[1] * step,
        step,
    };
}

/** 全局精确整数 `(R, N)` → GCJ-02 经纬度。 */
export function globalIntToGcj02(R: number, N: number, sw0 = 0): [number, number] {
    return [coord2Degree(sw0 > 0 && R < 0 ? NDS - 1 : R), coord2Degree(N)];
}

/** 全局精确整数 `(R, N)` → WGS-84 经纬度。 */
export function globalIntToWgs84(R: number, N: number, sw0 = 0): [number, number] {
    const [lng, lat] = globalIntToGcj02(R, N, sw0);
    return gcj02ToWgs84(lng, lat) as [number, number];
}

/**
 * 差分坐标流直接解码为全局精确整数 `(R, N)`（奇数长度时丢弃末尾落单值，防 NaN）。
 */
export function path2GlobalInt(
    poly: number[],
    tx: number,
    ty: number,
    tz: number,
    res = 12,
): [number, number][] {
    const pts: [number, number][] = [];
    if (!Array.isArray(poly) || poly.length < 2) return pts;
    const sw = tileSW(tx, ty, tz, res);
    const step = 2 ** (33 - res - tz);
    let T = poly[0];
    let S = poly[1];
    for (let m = 0; 2 * m + 1 < poly.length; m += 1) {
        let I = poly[2 * m];
        let P = poly[2 * m + 1];
        if (m !== 0) {
            I += T;
            P += S;
        }
        T = I;
        S = P;
        pts.push([(I + sw[0]) * step, (P + sw[1]) * step]);
    }
    return pts;
}

/**
 * 瓦片内坐标转 GCJ-02 经纬度。
 */
export function amapInnerToLngLat(
    x: number,
    y: number,
    z: number,
    ix: number,
    iy: number,
    res = 12,
): [number, number] {
    const sw = tileSW(x, y, z, res);
    const shift = 33 - res - z;
    const R = (ix + sw[0]) * 2 ** shift;
    const N = (iy + sw[1]) * 2 ** shift;
    return globalIntToGcj02(R, N, sw[0]);
}

/**
 * 差分坐标流 → GCJ-02 经纬度序列（首点绝对，其后逐点累加 zigzag 差分）。
 */
export function path2Coords(
    poly: number[],
    tx: number,
    ty: number,
    tz: number,
    res: number,
): [number, number][] {
    const sw0 = tileSW(tx, ty, tz, res)[0];
    return path2GlobalInt(poly, tx, ty, tz, res).map(([R, N]) => globalIntToGcj02(R, N, sw0));
}

/** 高德数据瓦片号：x 同标准 slippy，y 为等距纬度行（y=(90-lat)*2^z/180），输入 GCJ-02。 */
export function amapLngLatToXyz(lng: number, lat: number, z: number): [number, number] {
    const n = Math.pow(2, z);
    return [Math.floor(((lng + 180) / 360) * n), Math.floor(((90 - lat) * n) / 180)];
}
