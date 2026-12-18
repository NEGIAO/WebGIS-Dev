/**
 * 坐标格式化与转换工具
 * 支持多种格式：十进制、度分秒、带方向后缀（N/S/E/W）
 */

/**
 * 格式化坐标值，保留指定小数位数
 * 用于 BBox 输入框、坐标显示等场景
 * @param {number} n - 坐标值
 * @param {number} decimals - 小数位数，默认 6
 * @returns {number} 格式化后的坐标值
 */
export function formatCoordinateValue(n: any, decimals = 6) {
    const factor = Math.pow(10, decimals);
    return Math.round(n * factor) / factor;
}

/**
 * 坐标格式配置
 */
export const COORDINATE_FORMATS = {
    format_1: {
        id: 'format_1',
        label: 'Decimal (E, N)',
        description: '十进制，经度在前；西经/南纬带负号 (E, N)',
        example: '114.302400, 34.814600',
    },
    format_2: {
        id: 'format_2',
        label: 'Decimal (N, E)',
        description: '十进制，纬度在前；西经/南纬带负号 (N, E)',
        example: '34.814600, 114.302400',
    },
    format_3: {
        id: 'format_3',
        label: 'Decimal with Direction (E, N)',
        description: '十进制带方向 (114.302400E, 34.814600N)',
        example: '114.302400E, 34.814600N',
    },
    format_4: {
        id: 'format_4',
        label: 'Decimal with Direction (N, E)',
        description: '十进制带方向，纬度在前 (34.814600N, 114.302400E)',
        example: '34.814600N, 114.302400E',
    },
    format_5: {
        id: 'format_5',
        label: 'DMS (E, N)',
        description: '度分秒，经度在前 (114°18\'08.64"E, 34°48\'52.56"N)',
        example: '114°18\'08.64"E, 34°48\'52.56"N',
    },
    format_6: {
        id: 'format_6',
        label: 'DMS (N, E)',
        description: '度分秒，纬度在前 (34°48\'52.56"N, 114°18\'08.64"E)',
        example: '34°48\'52.56"N, 114°18\'08.64"E',
    },
};

/**
 * 小数位数配置
 */
export const DECIMAL_PLACES = {
    2: { label: '2位', value: 2, example: '114.30' },
    4: { label: '4位', value: 4, example: '114.3024' },
    6: { label: '6位', value: 6, example: '114.302400' },
    8: { label: '8位', value: 8, example: '114.30240000' },
};

/**
 * 获取方向后缀（基于坐标值）
 * @param {number} value - 坐标值
 * @param {string} axis - 轴类型: 'lon' (东西经) 或 'lat' (南北纬)
 * @returns {string} 方向后缀 (E/W/N/S)
 */
export function getDirectionSuffix(value: any, axis = 'lon') {
    if (axis === 'lon') {
        return value >= 0 ? 'E' : 'W';
    } else {
        return value >= 0 ? 'N' : 'S';
    }
}

/**
 * 将十进制坐标转换为度分秒格式
 * @param {number} decimal - 十进制坐标值
 * @returns {Object} { degrees, minutes, seconds }
 */
export function decimalToDMS(decimal: any) {
    const absValue = Math.abs(decimal);
    const degrees = Math.floor(absValue);
    const minutesFull = (absValue - degrees) * 60;
    const minutes = Math.floor(minutesFull);
    const seconds = (minutesFull - minutes) * 60;

    return {
        degrees,
        minutes,
        seconds: parseFloat(seconds.toFixed(2)),
    };
}

/**
 * 将度分秒转换为十进制坐标
 * @param {number} degrees - 度
 * @param {number} minutes - 分
 * @param {number} seconds - 秒
 * @param {string} direction - 方向 (E/W/N/S)
 * @returns {number} 十进制坐标值
 */
export function dmsToDecimal(degrees: number, minutes: number, seconds: number, direction: string) {
    let decimal = degrees + minutes / 60 + seconds / 3600;
    if (direction === 'W' || direction === 'S') {
        decimal = -decimal;
    }
    return decimal;
}

/**
 * 格式化单个坐标值为字符串
 * @param {number} value - 坐标值
 * @param {string} format - 格式类型 ('decimal' 或 'dms')
 * @param {number} decimalPlaces - 小数位数
 * @param {string} axis - 轴类型 ('lon' 或 'lat')
 * @returns {string} 格式化后的字符串
 */
export function formatSingleCoordinate(value: any, format = 'decimal', decimalPlaces = 6, axis = 'lon') {
    if (!Number.isFinite(value)) return '';

    const absValue = Math.abs(value);
    const direction = getDirectionSuffix(value, axis);

    if (format === 'dms') {
        const { degrees, minutes, seconds } = decimalToDMS(absValue);
        return `${degrees}°${minutes}'${seconds.toFixed(2)}"${direction}`;
    } else {
        // decimal
        return `${absValue.toFixed(decimalPlaces)}${direction}`;
    }
}

/**
 * 格式化坐标对为字符串
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @param {string} formatId - 格式ID (format_1 到 format_6)
 * @param {number} decimalPlaces - 小数位数
 * @returns {string} 格式化后的坐标字符串
 */
export function formatCoordinate(lng: number, lat: number, formatId = 'format_1', decimalPlaces = 6) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return '';

    const absLng = Math.abs(lng);
    const absLat = Math.abs(lat);
    const lngDir = getDirectionSuffix(lng, 'lon');
    const latDir = getDirectionSuffix(lat, 'lat');

    switch (formatId) {
        case 'format_1': {
            // 十进制 (E, N)：保留符号，复制后按同一格式解析可原样还原（跨半球不跳位）
            return `${lng.toFixed(decimalPlaces)}, ${lat.toFixed(decimalPlaces)}`;
        }
        case 'format_2': {
            // 十进制 (N, E)：同上，纬度在前
            return `${lat.toFixed(decimalPlaces)}, ${lng.toFixed(decimalPlaces)}`;
        }
        case 'format_3': {
            // 十进制带方向 (E, N)
            return `${absLng.toFixed(decimalPlaces)}${lngDir}, ${absLat.toFixed(decimalPlaces)}${latDir}`;
        }
        case 'format_4': {
            // 十进制带方向 (N, E)
            return `${absLat.toFixed(decimalPlaces)}${latDir}, ${absLng.toFixed(decimalPlaces)}${lngDir}`;
        }
        case 'format_5': {
            // 度分秒 (E, N)
            const lngDms = decimalToDMS(absLng);
            const latDms = decimalToDMS(absLat);
            return `${lngDms.degrees}°${lngDms.minutes}'${lngDms.seconds.toFixed(2)}"${lngDir}, ${latDms.degrees}°${latDms.minutes}'${latDms.seconds.toFixed(2)}"${latDir}`;
        }
        case 'format_6': {
            // 度分秒 (N, E)
            const lngDms = decimalToDMS(absLng);
            const latDms = decimalToDMS(absLat);
            return `${latDms.degrees}°${latDms.minutes}'${latDms.seconds.toFixed(2)}"${latDir}, ${lngDms.degrees}°${lngDms.minutes}'${lngDms.seconds.toFixed(2)}"${lngDir}`;
        }
        default:
            // 未知格式退回带符号十进制，避免静默丢失半球信息
            return `${lng.toFixed(decimalPlaces)}, ${lat.toFixed(decimalPlaces)}`;
    }
}

/**
 * 解析坐标字符串，返回 { lng, lat }
 * 支持多种格式的自动识别：
 * - "114.302, 34.814" (十进制)
 * - "114.302E, 34.814N" (带方向)
 * - "114°18'08.64\"E, 34°48'52.56\"N" (度分秒)
 * - 以及纬度在前的各种格式
 * - 中文逗号
 *
 * @param {string} input - 坐标字符串
 * @param {string} formatId - 当前显示格式ID，用于判断纯十进制坐标的顺序 (可选)
 *   - format_1, format_3, format_5: 经度在前
 *   - format_2, format_4, format_6: 纬度在前
 * @returns {Object|null} { lng, lat } 或 null (解析失败)
 */
export function parseCoordinate(input: any, formatId: string | null = null) {
    if (!input || typeof input !== 'string') return null;

    // 统一出口：越界坐标（|lat|>90 或 |lng|>180）一律判为无效，不做折叠/镜像
    const finalize = (lng: number, lat: number) => (isValidCoordinate(lng, lat) ? { lng, lat } : null);

    // 标准化：中文逗号替换为英文逗号
    const normalized = String(input).trim().replace(/，/g, ',');

    const commaParts = normalized.split(',');
    if (commaParts.length === 2) {
        const part1 = commaParts[0].trim();
        const part2 = commaParts[1].trim();

        // ========== 第一种格式：度分秒（支持后缀 114°...E 与前缀 E114°...） ==========
        const dmsTokenRe = /^(?:([EWNS])\s*)?(\d+)°(\d+)'([\d.]+)"(?:\s*([EWNS]))?$/i;
        const dm1 = part1.match(dmsTokenRe);
        const dm2 = part2.match(dmsTokenRe);
        if (dm1 && dm2) {
            const dir1 = (dm1[1] || dm1[5] || '').toUpperCase();
            const dir2 = (dm2[1] || dm2[5] || '').toUpperCase();
            const hasBoth1 = Boolean(dm1[1] && dm1[5]);
            const hasBoth2 = Boolean(dm2[1] && dm2[5]);
            if (!dir1 || !dir2 || hasBoth1 || hasBoth2) return null;
            const is1EW = dir1 === 'E' || dir1 === 'W';
            const is2EW = dir2 === 'E' || dir2 === 'W';
            if (is1EW === is2EW) return null;
            const value1 = dmsToDecimal(Number(dm1[2]), Number(dm1[3]), Number(dm1[4]), dir1);
            const value2 = dmsToDecimal(Number(dm2[2]), Number(dm2[3]), Number(dm2[4]), dir2);
            return is1EW ? finalize(value1, value2) : finalize(value2, value1);
        }

        // ========== 第二种格式：十进制带方向（支持前缀 W122.4、后缀 122.4W 与单侧混合 W122.4, -33.9） ==========
        const decDirTokenRe = /^(?:([EWNS])\s*)?([-+]?(?:\d+\.?\d*|\.\d+))(?:\s*([EWNS]))?$/i;
        const dd1 = part1.match(decDirTokenRe);
        const dd2 = part2.match(decDirTokenRe);
        if (dd1 && dd2) {
            const dir1 = (dd1[1] || dd1[3] || '').toUpperCase();
            const dir2 = (dd2[1] || dd2[3] || '').toUpperCase();
            if ((dd1[1] && dd1[3]) || (dd2[1] && dd2[3])) return null;
            if (dir1 || dir2) {
                const num1 = Number(dd1[2]);
                const num2 = Number(dd2[2]);
                if (!Number.isFinite(num1) || !Number.isFinite(num2)) return null;
                // 方向字母与负号不可混用（如 W-122.4），避免双重取反歧义
                if ((dir1 && num1 < 0) || (dir2 && num2 < 0)) return null;

                const v1 = dir1 ? dmsToDecimal(num1, 0, 0, dir1) : num1;
                const v2 = dir2 ? dmsToDecimal(num2, 0, 0, dir2) : num2;

                if (dir1 && dir2) {
                    const is1EW = dir1 === 'E' || dir1 === 'W';
                    const is2EW = dir2 === 'E' || dir2 === 'W';
                    if (is1EW === is2EW) return null;
                    return is1EW ? finalize(v1, v2) : finalize(v2, v1);
                }

                // 仅一侧带方向：凭该方向判断其是经度还是纬度，另一侧保留自身正负号
                const onlyDir = dir1 || dir2;
                const directedIsEW = onlyDir === 'E' || onlyDir === 'W';
                if (dir1) {
                    return directedIsEW ? finalize(v1, v2) : finalize(v2, v1);
                }
                return directedIsEW ? finalize(v2, v1) : finalize(v1, v2);
            }
        }
    }

    // 含方向字母但未通过上方定向解析时直接判无效，绝不落入纯十进制正则而丢掉方向字母
    if (/[EWNS]/i.test(normalized)) {
        return null;
    }

    // ========== 第三种格式：纯十进制 ==========
    // 匹配格式如：114.302, 34.814
    const decimalPattern = /([-+]?[\d.]+)\s*,\s*([-+]?[\d.]+)/;
    const decimalMatch = normalized.match(decimalPattern);
    if (decimalMatch) {
        const [, val1, val2] = decimalMatch;
        const num1 = Number(val1);
        const num2 = Number(val2);

        if (!Number.isFinite(num1) || !Number.isFinite(num2)) return null;

        // 验证坐标的范围
        // 经度范围：-180 到 180
        // 纬度范围：-90 到 90
        const isValid1EW = Math.abs(num1) <= 180;
        const isValid1NS = Math.abs(num1) <= 90;
        const isValid2EW = Math.abs(num2) <= 180;
        const isValid2NS = Math.abs(num2) <= 90;

        // ===== 优先级 1：指定了格式时按格式顺序判断，不做自动推断 =====
        if (formatId) {
            const isLatFirst = ['format_2', 'format_4', 'format_6'].includes(formatId);

            if (isLatFirst) {
                // 纬度-经度格式（N, E）：第一个数是纬度，第二个数是经度
                // 只要两个值都在各自的有效范围内，就返回
                if (isValid1NS && isValid2EW) {
                    return { lng: num2, lat: num1 };
                }
            } else {
                // 经度-纬度格式（E, N）：第一个数是经度，第二个数是纬度
                // 只要两个值都在各自的有效范围内，就返回
                if (isValid1EW && isValid2NS) {
                    return { lng: num1, lat: num2 };
                }
            }

            // 范围检查失败即视为无效输入，不再「信任格式」放行越界值
            // （越界值曾被 normalizeCoordinate 静默镜像成另一个地点）
            return null;
        }

        // ===== 优先级 2：没有格式指示时，进行自动判断 =====
        // 首选：num1 是经度(> 90)，num2 是纬度(<= 90)
        if (isValid1EW && isValid2NS && Math.abs(num1) > 90) {
            return { lng: num1, lat: num2 };
        }

        // 次选：num1 是纬度(<= 90)，num2 是经度(> 90)
        if (isValid1NS && isValid2EW && Math.abs(num2) > 90) {
            return { lng: num2, lat: num1 };
        }

        // 都在范围内：默认经度在前
        if (isValid1EW && isValid2NS) {
            return { lng: num1, lat: num2 };
        }

        return null;
    }

    return null;
}

/**
 * 验证经纬度是否在合法范围内
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @returns {boolean}
 */
export function isValidCoordinate(lng: number, lat: number) {
    return (
        Number.isFinite(lng) &&
        Number.isFinite(lat) &&
        lng >= -180 &&
        lng <= 180 &&
        lat >= -90 &&
        lat <= 90
    );
}

/**
 * 校验坐标是否在合法范围内
 * 越界（|lng|>180 或 |lat|>90）返回 null —— 不再镜像纬度或回绕经度静默折叠到另一位置。
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @returns {Object|null} { lng, lat } 或 null（越界 / 非有限数）
 */
export function normalizeCoordinate(lng: number, lat: number) {
    if (!isValidCoordinate(lng, lat)) return null;
    return { lng, lat };
}
