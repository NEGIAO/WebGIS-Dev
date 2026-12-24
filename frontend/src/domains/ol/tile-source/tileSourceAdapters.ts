/**
 * 非标准 XYZ 瓦片坐标适配工具。
 */

/**
 * 百度瓦片常见偏移（示意）：
 * - 以中心为原点，x/y 需要平移到百度内部坐标。
 * - 不同百度服务参数可能略有差异，需以实际服务文档为准。
 */
export function toBaiduTileXY(x: number, y: number, z: number): { x: number; y: number } {
    const offset = 1 << (z - 1);
    return {
        x: x - offset,
        y: offset - y - 1,
    };
}
