/**
 * 单波段栅格色带注册表与自动识别（零引擎依赖 SSOT）
 *
 * 二维（OpenLayers WebGLTileLayer / ImageStatic 预览）与三维（Cesium SingleTileImageryProvider）
 * 共用同一份色带停点、预览渐变、线性 RGB 插值与默认色带识别规则，
 * 避免双引擎各自硬编码导致显示不一致（如锁眼历史黑白卫星影像被错误套用高程色带）。
 */

export type RasterColorRampId =
    | 'grayscale'
    | 'grayscale-inv'
    | 'elevation'
    | 'terrain'
    | 'classic-gyr'
    | 'viridis'
    | 'plasma'
    | 'inferno'
    | 'magma'
    | 'turbo'
    | 'coolwarm'
    | 'blues'
    | 'reds'
    | 'spectral';

export interface RasterColorRampStop {
    /** 归一化位置 [0, 1] */
    pos: number;
    r: number;
    g: number;
    b: number;
}

export interface RasterColorRampDefinition {
    id: RasterColorRampId;
    label: string;
    stops: readonly RasterColorRampStop[];
}

export interface DefaultRasterRampMeta {
    name?: string | null;
    /** TIFF PhotometricInterpretation: 0 = WhiteIsZero, 1 = BlackIsZero, 2 = RGB, ... */
    photometric?: number | null;
}

const DEFAULT_FALLBACK_RAMP_ID: RasterColorRampId = 'elevation';

function hexToStop(pos: number, rgb: number): RasterColorRampStop {
    return { pos, r: (rgb >> 16) & 0xff, g: (rgb >> 8) & 0xff, b: rgb & 0xff };
}

function evenlySpacedStops(hexes: readonly number[]): readonly RasterColorRampStop[] {
    if (hexes.length === 1) return [hexToStop(0, hexes[0]!)];
    const maxIndex = hexes.length - 1;
    return hexes.map((hex, index) => hexToStop(index / maxIndex, hex));
}

/** 经典高程色带停点（与三维原 ELEVATION_RAMP 保持完全一致） */
export const ELEVATION_RAMP_STOPS: readonly RasterColorRampStop[] = Object.freeze([
    { pos: 0.0, r: 0x1a, g: 0x52, b: 0x2e }, // 深绿
    { pos: 0.12, r: 0x4b, g: 0x9e, b: 0x3e }, // 绿
    { pos: 0.25, r: 0x7f, g: 0xbc, b: 0x40 }, // 亮绿
    { pos: 0.35, r: 0xa8, g: 0xc8, b: 0x4b }, // 黄绿
    { pos: 0.45, r: 0xd4, g: 0xc8, b: 0x4a }, // 黄
    { pos: 0.55, r: 0xd4, g: 0x9c, b: 0x3a }, // 橙
    { pos: 0.65, r: 0xc2, g: 0x7a, b: 0x38 }, // 浅棕
    { pos: 0.75, r: 0x9c, g: 0x5c, b: 0x2e }, // 棕
    { pos: 0.84, r: 0x8c, g: 0x68, b: 0x54 }, // 粉棕
    { pos: 0.92, r: 0xc8, g: 0xbe, b: 0xb4 }, // 浅灰
    { pos: 1.0, r: 0xfa, g: 0xf5, b: 0xef }, // 近白
]);

/** 全量内置单波段栅格色带清单（顺序即 TOC 菜单展示顺序） */
export const RASTER_COLOR_RAMPS: readonly RasterColorRampDefinition[] = Object.freeze([
    {
        id: 'grayscale',
        label: '黑白灰度',
        stops: evenlySpacedStops([0x000000, 0xffffff]),
    },
    {
        id: 'grayscale-inv',
        label: '反相灰度',
        stops: evenlySpacedStops([0xffffff, 0x000000]),
    },
    {
        id: 'elevation',
        label: '经典高程',
        stops: ELEVATION_RAMP_STOPS,
    },
    {
        id: 'terrain',
        label: '地形地貌',
        stops: [
            hexToStop(0.0, 0x1d4f7a),
            hexToStop(0.18, 0x2b83ba),
            hexToStop(0.32, 0x4ea860),
            hexToStop(0.5, 0xc7dd83),
            hexToStop(0.68, 0xd49a57),
            hexToStop(0.84, 0x9b6a4f),
            hexToStop(1.0, 0xf7f7f7),
        ],
    },
    {
        id: 'classic-gyr',
        label: '绿黄红',
        stops: [
            { pos: 0.0, r: 32, g: 164, b: 72 },
            { pos: 0.5, r: 254, g: 224, b: 139 },
            { pos: 1.0, r: 215, g: 25, b: 28 },
        ],
    },
    {
        id: 'viridis',
        label: 'Viridis',
        stops: evenlySpacedStops([0x440154, 0x414487, 0x2a788e, 0x22a884, 0x7ad151, 0xfde725]),
    },
    {
        id: 'plasma',
        label: 'Plasma',
        stops: evenlySpacedStops([0x0d0887, 0x6a00a8, 0xb12a90, 0xe16462, 0xfca636, 0xf0f921]),
    },
    {
        id: 'inferno',
        label: 'Inferno',
        stops: evenlySpacedStops([0x000004, 0x420a68, 0x932667, 0xdd513a, 0xfca50a, 0xfcffa4]),
    },
    {
        id: 'magma',
        label: 'Magma',
        stops: evenlySpacedStops([0x000004, 0x3b0f70, 0x8c2981, 0xde4968, 0xfe9f6d, 0xfcfdbf]),
    },
    {
        id: 'turbo',
        label: 'Turbo',
        stops: evenlySpacedStops([0x30123b, 0x4145ab, 0x28bbec, 0x62fc6b, 0xd2e935, 0xfb8022, 0xc0230a, 0x7a0403]),
    },
    {
        id: 'coolwarm',
        label: '冷暖发散',
        stops: evenlySpacedStops([0x3b4cc0, 0x7b9ff9, 0xd8dce2, 0xf49a7b, 0xb40426]),
    },
    {
        id: 'blues',
        label: '蓝阶顺序',
        stops: evenlySpacedStops([0xf7fbff, 0xc6dbef, 0x6baed6, 0x2171b5, 0x08306b]),
    },
    {
        id: 'reds',
        label: '红阶顺序',
        stops: evenlySpacedStops([0xfff5f0, 0xfcbba1, 0xfb6a4a, 0xcb181d, 0x67000d]),
    },
    {
        id: 'spectral',
        label: '光谱彩虹',
        stops: evenlySpacedStops([0x5e4fa2, 0x3288bd, 0x66c2a5, 0xe6f598, 0xfee08b, 0xf46d43, 0xd53e4f, 0x9e0142]),
    },
]);

const RAMP_MAP = new Map<string, RasterColorRampDefinition>(
    RASTER_COLOR_RAMPS.map((ramp) => [ramp.id, ramp]),
);

/** 判定给定字符串是否为合法的内置色带 ID */
export function isValidRasterColorRampId(id: string | null | undefined): id is RasterColorRampId {
    if (!id) return false;
    return RAMP_MAP.has(String(id).trim());
}

/** 获取色带定义（未知 ID 回落至经典高程） */
export function getRasterColorRamp(id?: string | null): RasterColorRampDefinition {
    if (id && RAMP_MAP.has(id)) return RAMP_MAP.get(id)!;
    return RAMP_MAP.get(DEFAULT_FALLBACK_RAMP_ID)!;
}

/** 生成用于 UI 色带预览条的 CSS linear-gradient 字符串 */
export function buildRasterRampGradientCss(id?: string | null): string {
    const ramp = getRasterColorRamp(id);
    const segments = ramp.stops.map(
        (stop) => `rgb(${stop.r}, ${stop.g}, ${stop.b}) ${Math.round(stop.pos * 100)}%`,
    );
    return `linear-gradient(to right, ${segments.join(', ')})`;
}

/** 构造可供 TOC 菜单直接消费的色带选项列表 */
export function getRasterColorRampOptions(): Array<{
    value: RasterColorRampId;
    label: string;
    gradient: string;
}> {
    return RASTER_COLOR_RAMPS.map((ramp) => ({
        value: ramp.id,
        label: ramp.label,
        gradient: buildRasterRampGradientCss(ramp.id),
    }));
}

/**
 * 在指定色带中线性插值查询 t ∈ [0, 1] 对应的 RGB（原地写入 out 对象避免热循环分配）
 */
export function sampleRasterRampRgb(
    id: string | null | undefined,
    t: number,
    out: { r: number; g: number; b: number },
): void {
    const stops = getRasterColorRamp(id).stops;
    const last = stops.length - 1;
    if (!Number.isFinite(t) || t <= 0 || last === 0) {
        out.r = stops[0]!.r;
        out.g = stops[0]!.g;
        out.b = stops[0]!.b;
        return;
    }
    if (t >= 1) {
        out.r = stops[last]!.r;
        out.g = stops[last]!.g;
        out.b = stops[last]!.b;
        return;
    }

    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (t < stops[mid]!.pos) hi = mid;
        else lo = mid;
    }

    const a = stops[lo]!;
    const b = stops[hi]!;
    const span = b.pos - a.pos;
    const f = span > 0 ? (t - a.pos) / span : 0;
    out.r = Math.round(a.r + (b.r - a.r) * f);
    out.g = Math.round(a.g + (b.g - a.g) * f);
    out.b = Math.round(a.b + (b.b - a.b) * f);
}

const ELEVATION_KEYWORD_RE =
    /(?:^|[\s_\-./])((?:dem|dsm|dtm)(?:\d+m?)?|elev(?:ation)?|height|slope|aspect|bathymetry)(?:$|[\s_\-./])|高程|地形|海拔|坡度|坡向|水深|等高/i;

const GRAYSCALE_KEYWORD_RE =
    /锁眼|全色|黑白|灰度|山影|晕渲|老照片|历史影像|(?:^|[\s_\-./])(keyhole|corona|kh[-_ ]?[4789][ab]?|gray(?:scale)?|grey(?:scale)?|hillshade)(?:$|[\s_\-./])/i;

/**
 * 按文件名与 TIFF 光度解释推断单波段栅格默认色带：
 * 1. 显式灰度 / 锁眼 / 全色 / 黑白 / 山影关键词 → 黑白灰度（grayscale），优先于高程（如 dem_hillshade / slope_gray / keyhole_dem）
 * 2. 显式 DEM / 高程关键词 → 经典高程（elevation）
 * 3. PhotometricInterpretation === 0（WhiteIsZero）→ 反相灰度（grayscale-inv）
 * 4. 其余单波段默认经典高程（elevation），兼容既有 DEM 体验
 */
export function detectDefaultRasterColorRamp(meta?: DefaultRasterRampMeta): RasterColorRampId {
    const name = String(meta?.name ?? '').trim();
    if (name && GRAYSCALE_KEYWORD_RE.test(name)) {
        return 'grayscale';
    }
    if (name && ELEVATION_KEYWORD_RE.test(name)) {
        return 'elevation';
    }
    if (meta?.photometric === 0) {
        return 'grayscale-inv';
    }
    return DEFAULT_FALLBACK_RAMP_ID;
}
