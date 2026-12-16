/**
 * 高德瓦片坐标换算（bundle tileInnerCoord2LngLat 移植）。
 *
 * 功能：把高德数据瓦片（x 同标准 slippy，y 为等距纬度行）内的整数坐标换算为 GCJ-02 经纬度；
 *   提供 `path2Coords`（首点绝对 + 逐点 zigzag 差分累加，bundle buildingPath 同款）。
 * 参数：瓦片号 (x,y,z)、组内 resolution（缺省 12）、瓦片内整数坐标序列。
 * 返回：GCJ-02 经纬度 `[lng, lat]`（数据层即 GCJ-02，WGS-84 纠偏由上层调用 coordTransform）。
 * 核心逻辑：与参考脚本 `amap_vector_fetch.mjs` 数值逐行一致，防手抄漂移。
 */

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

/**
 * 瓦片内坐标转 GCJ-02 经纬度。
 * @param {number} x/y/z 数据瓦片号（x 同 slippy，y 为等距纬度行）
 * @param {number} ix/iy 瓦片内整数坐标
 * @param {number} [res=12] 该组数据的 resolution（tile 内自带，缺省 12）
 * @returns {[number, number]} [经度, 纬度]（GCJ-02）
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
    return [coord2Degree(sw[0] > 0 && R < 0 ? NDS - 1 : R), coord2Degree(N)];
}

/**
 * 差分坐标流 → GCJ-02 经纬度序列（首点绝对，其后逐点累加 zigzag 差分）。
 * @param {number[]} poly 扁平整数坐标流 [I0,P0,dI1,dP1,...]
 * @param {number} tx/ty/tz 数据瓦片号
 * @param {number} res 组内 resolution
 * @returns {[number, number][]} GCJ-02 坐标序列
 */
export function path2Coords(
    poly: number[],
    tx: number,
    ty: number,
    tz: number,
    res: number,
): [number, number][] {
    const pts: [number, number][] = [];
    if (!Array.isArray(poly) || poly.length < 2) return pts;
    let T = poly[0];
    let S = poly[1];
    // 差分流按 (I, P) 成对编码：奇数长度时丢弃末尾落单值，避免 undefined 运算产出 NaN 坐标
    for (let m = 0; 2 * m + 1 < poly.length; m += 1) {
        let I = poly[2 * m];
        let P = poly[2 * m + 1];
        if (m !== 0) {
            I += T;
            P += S;
        }
        T = I;
        S = P;
        pts.push(amapInnerToLngLat(tx, ty, tz, I, P, res));
    }
    return pts;
}

/** 高德数据瓦片号：x 同标准 slippy，y 为等距纬度行（y=(90-lat)*2^z/180），输入 GCJ-02。 */
export function amapLngLatToXyz(lng: number, lat: number, z: number): [number, number] {
    const n = Math.pow(2, z);
    return [Math.floor(((lng + 180) / 360) * n), Math.floor(((90 - lat) * n) / 180)];
}
