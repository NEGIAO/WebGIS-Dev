/**
 * 受管栅格图层工厂（从 useLayerDataImport 拆出）
 *
 * 只处理「有坐标参考的 GeoTIFF → WebGLTileLayer」：元数据探测、波段合成、
 * 单波段拉伸、图层树登记；无坐标参考的情况交给 nonGeorefTiffLayer 兜底。
 *
 * 透明（NoData）统一由 style 掩膜表达，单波段与多波段都给显式 style：
 * - source 设 `normalize: false`，`['band', n]` 拿到的是**原始值**（float 纹理直通），
 *   NoData 比较因此是精确的原始值比较，与位深无关；
 * - **`['color', r, g, b, a]` 的 r/g/b 是 0~255 口径**：OL 编译成 GLSL 时会再除以 255
 *   （`ol/expr/gpu.js` → `vec4(r / 255.0, g / 255.0, b / 255.0, a)`），alpha 不做除法。
 *   所以颜色缩放必须落在 0~255；按 0~1 传入会被二次归一化，整幅压成黑色
 *   （V3.7.31 三波段 / 四波段全黑事故的根因）；
 * - 「忽略透明通道」用 `bands` 只读数据波段实现：纹理没有 alpha 通道即不透明。
 *
 * 单波段的 style 负责色带、越界与 NoData 掩膜：只有尾数无小数点的指数写法
 * （`1e-7`）会被 numberToGlsl 拼成非法 GLSL 而跳过；float32 哨兵
 * `-3.4028234663852886e+38` 尾数带小数点，原样输出为合法 GLSL，可精确掩膜。
 */

import { detectAlphaBandIndex, parseNodataSpec, readGdalNoData, type NodataSpec } from '@common/data-import/rasterUtils';
import {
    detectDefaultRasterColorRamp,
    getRasterColorRamp,
    isValidRasterColorRampId,
    type RasterColorRampId,
} from '@common/data-import/rasterColorRamp';
import { configureOlProj4Lookup, ensureProjectionAvailable } from '@common/data-import/crs/crsUtils';
import { buildCrsDatumWarning } from '@common/data-import/crs/crsPresets';
import { confirmNonNativeRasterCrs, isNativeCrs } from '@common/data-import/crs/crsConfirm';
import { ImportPipelineError } from '@common/data-import/pipeline/errors';
import {
    DESKTOP_BACKEND_OL_MAX_PIXELS,
    formatBackendFallbackReason,
    getRasterPreviewLimits,
    isMobileLikeDevice,
    MOBILE_BACKEND_MAX_PIXELS,
    MOBILE_FRONTEND_FALLBACK_MAX_BYTES,
    reprojectGeoTiffViaBackend,
    type BackendReprojectProgress,
    type RasterReprojectMode,
} from '@common/data-import/crs/rasterReproject';
import {
    createVirtualPyramidDataTileSource,
    shouldUseVirtualPyramid,
} from './geotiffOverviewSource';
import { Z_BAND } from '@ol/layer/zIndexBands';
import { readInitialRasterRange } from './rasterStatistics';

/** 地图 fit 动画持续时间（毫秒） */
const FIT_DURATION_LONG = 900;

/** 地图 fit 动画时的边距（像素） */
const FIT_PADDING = [50, 50, 50, 50];

/** 地图 fit 动画最大缩放级别 */
const FIT_MAX_ZOOM = 18;

/** 完全透明色（掩膜用） */
const TRANSPARENT_COLOR = ['color', 0, 0, 0, 0];

function readPhotometricInterpretation(image: any): number | null {
    let raw: any;
    try {
        raw = image?.fileDirectory?.getValue?.('PhotometricInterpretation');
    } catch {
        return null;
    }
    if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
}

export interface RasterLayerFactoryDeps {
    mapInstance: { value: any };
    addManagedLayerRecord: (record: any) => void;
    /** 非地理参考 TIFF 兜底构造（raster/nonGeorefTiffLayer） */
    createNonGeorefTiffLayer: (options: any) => any;
    /** 主入口的图层项构造与投影识别 */
    buildStandardLayerItem: (args: any) => any;
    resolveSupportedProjection: (...args: any[]) => Promise<any>;
    /** rasterSamplers 提供的 geotiff 源/池获取器与采样器 */
    getGeotiffFromBlob: (...args: any[]) => Promise<any>;
    getGeotiffFromUrl: (...args: any[]) => Promise<any>;
    getPool: () => Promise<any>;
    getGeoTIFFSourceCtor: () => Promise<any>;
    createGeoTiffSampler: (...args: any[]) => any;
    projectExtentToMapView: (...args: any[]) => any;
    /** 提示通道：透明画布产物的兜底提示需要主动告知用户 */
    message?: any;
}

export interface CreateManagedRasterLayerParams {
    name: string;
    type: string;
    sourceType?: any;
    data?: any;
    url?: string | null;
    fitView?: boolean;
    packet?: any;
    importContext?: import('@common/data-import/pipeline').ImportContext;
    file?: File | null;
    /** 人工指定的源坐标系（空串=自动从 GeoKeys 识别） */
    overrideCrs?: string;
}

/**
 * 该数字能否安全写成 GLSL 浮点字面量（OL `numberToGlsl`：`s.includes('.') ? s : s + '.0'`）。
 *
 * - `1e-7` / `1e+21`：尾数无小数点，`String()` 含 e 且无 '.' → 被拼成 `1e-7.0` → 非法 GLSL；
 * - `-3.4028234663852886e+38`（float32 哨兵）、`1.5e-7`：尾数带小数点 → 原样输出，
 *   GLSL ES 3.00 支持 `e±nn` 指数字面量 → **安全**，可精确比较。
 *
 * 早期用 `/e/i.test()` 一刀切，把合法的 float32 哨兵也判为不可表达 →
 * 二维 float 影像声明的 NoData 静默失效（P0-6 根因）。
 */
function isGlslSafeNumber(value: number): boolean {
    if (!Number.isFinite(value)) return false;
    const s = String(value);
    return s.includes('.') || !/[eE]/.test(s);
}

/** 拉伸边界等派生值：不可安全表示时收敛到合法量级，绝不让着色器编译失败 */
function glslSafeBound(value: number, fallback: number): number {
    if (!Number.isFinite(value)) return fallback;
    if (isGlslSafeNumber(value)) return value;
    return Math.abs(value) < 1e-6 ? 0 : Math.sign(value) * 1e20;
}

/**
 * 探测文件自带的 alpha 波段号（1-based）。
 *
 * 判据收敛到 rasterUtils.detectAlphaBandIndex（SSOT）：OL 受管链路、非地理参考
 * 兜底链路与 Worker 共用同一口径。不能只按波段数猜——4 波段也可能是 RGB + NIR
 * 多光谱，把 NIR 当 alpha 会让整幅按近红外亮度变透明。
 *
 * @param firstImage geotiff.js 的 GeoTIFFImage
 * @param bandCount 文件波段数
 * @returns alpha 波段号；无内嵌 alpha 时返回 null
 */
export function detectFileAlphaBand(firstImage: any, bandCount: number): number | null {
    return detectAlphaBandIndex(firstImage, bandCount);
}

/**
 * 按 GeoTIFF 的数据类型推断显示值域（用于把原始值缩放到 0~1）。
 *
 * `normalize: false` 之后颜色缩放要自己做，这里用**数据类型值域**而不是逐波段统计：
 * 与 OL 原先 `normalize` 的兜底口径一致，且不需要额外读一遍像素。
 * float 数据取 0~1（反射率惯例）——OL 的 1.2e-38 / 3.4e38 会让浮点影像直接变黑。
 *
 * @param image geotiff.js 的 GeoTIFFImage
 * @returns `{ min, max }`
 */
export function resolveBandBounds(image: any): { min: number; max: number } {
    let sampleFormat: number;
    let bits: number;
    try {
        const formats = image?.getSampleFormat?.();
        sampleFormat = Array.isArray(formats) ? Number(formats[0]) : Number(formats ?? 1);
        const bitsPerSample = image?.getBitsPerSample?.();
        bits = Array.isArray(bitsPerSample) ? Number(bitsPerSample[0]) : Number(bitsPerSample ?? 8);
    } catch {
        sampleFormat = 1;
        bits = 8;
    }
    if (!Number.isFinite(bits) || bits <= 0) bits = 8;
    if (!Number.isFinite(sampleFormat)) sampleFormat = 1;
    // 3 = IEEE float
    if (sampleFormat === 3) return { min: 0, max: 1 };
    const span = 2 ** Math.min(bits, 32);
    // 2 = 有符号整数
    if (sampleFormat === 2) return { min: -span / 2, max: span / 2 - 1 };
    return { min: 0, max: span - 1 };
}

/**
 * 由 NoData 规格生成掩膜条件（单个波段维度）。
 *
 * @param spec 解析后的规格
 * @param bandExpr 该波段的取值表达式（如 `['band', 1]`）
 * @returns 掩膜条件；规格为空、或全部字面量都无法表达时返回 null
 *
 * 核心逻辑：单值与区间都展开成「any」，因此 `0, 255, 100-120` 这类混写天然支持。
 *
 * ⚠️ 仅**尾数无小数点的指数写法**（`1e-7`、`1e+21`）无法表达：
 * OL 的 `numberToGlsl` 只给字符串补 `.0`，这类值会被拼成非法的 `1e-7.0`，
 * 片元着色器编译失败 → **整幅图层消失**（比不掩膜更糟），故跳过并显式告警
 * （见 `warnUnrepresentable`），绝不静默。
 *
 * 尾数带小数点的指数写法（float32 哨兵 `-3.4028234663852886e+38`、
 * `1.5e-7`）会原样输出，GLSL ES 3.00 合法，可精确比较——这是 V3.7.29
 * P0-6（float 影像 NoData 静默失效）的修复点。
 */
function buildBandNodataCondition(spec: NodataSpec | null | undefined, bandExpr: any): any {
    if (!spec) return null;
    const items: any[] = [];
    for (const value of spec.values) {
        if (isGlslSafeNumber(value)) items.push(['==', bandExpr, value]);
        else warnUnrepresentable(value);
    }
    for (const [lo, hi] of spec.ranges) {
        if (!isGlslSafeNumber(lo) || !isGlslSafeNumber(hi)) {
            warnUnrepresentable(`${lo}-${hi}`);
            continue;
        }
        items.push(['all', ['>=', bandExpr, lo], ['<=', bandExpr, hi]]);
    }
    if (!items.length) return null;
    return items.length === 1 ? items[0] : ['any', ...items];
}

/**
 * 规格里是否至少有一项能写成 GLSL 字面量。
 *
 * 用于「用户改值」这条路径：整条规格都表达不出来时必须报错，而不是静默成功
 * （否则表现为「点了应用，菜单显示已设置，画面完全没变」）。
 *
 * @param spec 解析后的规格
 * @returns 是否至少一项可落地
 */
function hasExpressibleNodata(spec: NodataSpec | null | undefined): boolean {
    if (!spec) return false;
    if (spec.values.some((value) => isGlslSafeNumber(value))) return true;
    return spec.ranges.some(([lo, hi]) => isGlslSafeNumber(lo) && isGlslSafeNumber(hi));
}

/** 已告警过的字面量：同一次会话内不重复刷屏 */
const warnedLiterals = new Set<string>();

/**
 * 尾数无小数点的指数写法字面量无法进着色器时的显式告警（每次会话每个值只报一次）。
 * 这类值被 numberToGlsl 拼成非法的 `1e-7.0`；float32 哨兵尾数带点，可原样编译，不触发。
 * @param value 被跳过的字面量
 */
function warnUnrepresentable(value: number | string) {
    const key = String(value);
    if (warnedLiterals.has(key)) return;
    warnedLiterals.add(key);
    console.warn(
        `[rasterLayerFactory] NoData 值 ${key} 无法写成 GLSL 字面量`
        + '（尾数无小数点的指数写法会被拼成非法的「1e-7.0」，导致着色器编译失败），'
        + '本次仅对其余取值生效',
    );
}

/**
 * 多波段（RGB / RGBA / LA）的 color 表达式。
 *
 * 与单波段同口径：**不做归一化**（source 设 `normalize: false`），
 * 因此 `['band', n]` 拿到的是原始值，NoData 比较是精确整数比较，
 * 不受 `normalize` 的 0~1 域影响（V3.7.29 全黑事故的根因）。
 * 颜色缩放由数据类型的值域（`bounds`）显式完成，等价于 OL 的 normalize。
 *
 * **`['color', r, g, b, a]` 的 r/g/b 是 0~255 口径**：OL 编译成 GLSL 时会再除以 255
 * （`ol/expr/gpu.js` → `vec4(r / 255.0, g / 255.0, b / 255.0, a)`），alpha 不做除法。
 * 因此缩放目标必须是 0~255；按 0~1 传入会被二次归一化，整幅压成黑色
 * （V3.7.31 三波段 / 四波段全黑事故的根因）。
 *
 * @param options.bandCount 文件波段数（2 = LA，3 = RGB，4 = RGBA…）
 * @param options.hasAlpha 是否带 alpha 波段（第 bandCount 个波段）
 * @param options.nodataSpec NoData 规格；null 表示不掩膜
 * @param options.bounds 数据类型值域，用于把原始值缩放到 0~255
 * @returns color 表达式；波段数非法时返回 null
 */
export function buildMultibandColorExpression({
    bandCount,
    hasAlpha,
    alphaBandIndex = null,
    nodataSpec,
    bounds,
}: {
    bandCount: number;
    hasAlpha: boolean;
    alphaBandIndex?: number | null;
    nodataSpec: NodataSpec | null;
    bounds: { min: number; max: number };
}): any {
    if (!Number.isFinite(bandCount) || bandCount < 2) return null;
    const minVal = glslSafeBound(bounds?.min ?? 0, 0);
    const maxVal = glslSafeBound(bounds?.max ?? 255, 255);
    const range = maxVal > minVal ? maxVal - minVal : 1;
    /** 原始值 → 0~255（`['color']` 内部再除 255，合成后才是 0~1 的显示值） */
    const scale = (band: number) => [
        '*',
        ['/', ['-', ['band', band], minVal], range],
        255,
    ];
    const hasRgb = bandCount >= 3;

    // LA：灰度铺满三通道；RGB/RGBA：前三波段直通
    const redExpr = scale(1);
    const greenExpr = hasRgb ? scale(2) : scale(1);
    const blueExpr = hasRgb ? scale(3) : scale(1);
    // alpha 恒为 8 位（ExtraSamples 不跟随主数据位深），按实际 ExtraSamples 波段号缩放；alpha 不被 color 除
    const resolvedAlphaBand =
        alphaBandIndex !== null && alphaBandIndex !== undefined && alphaBandIndex >= 1 && alphaBandIndex <= bandCount
            ? alphaBandIndex
            : bandCount;
    const alphaExpr = hasAlpha ? ['/', ['band', resolvedAlphaBand], 255] : 1;
    const baseColorExpr = ['color', redExpr, greenExpr, blueExpr, alphaExpr];

    // 逐波段求「该像元是否命中 NoData」，再取「全部波段都命中」——
    // 用「任一命中」会把纯红像素（G=B=0）整片判成背景
    const dataBandCount = hasRgb ? 3 : 1;
    const conditions: any[] = [];
    for (let band = 1; band <= dataBandCount; band += 1) {
        const condition = buildBandNodataCondition(nodataSpec, ['band', band]);
        if (condition) conditions.push(condition);
    }
    if (!conditions.length) return baseColorExpr;
    // OL 的 all/any 表达式要求至少 2 个参数；2 波段 LA 单条件时直接传入，避免渲染帧抛错白屏
    const condition = conditions.length === 1 ? conditions[0] : ['all', ...conditions];
    return ['case', condition, TRANSPARENT_COLOR, baseColorExpr];
}

/**
 * 构造**单波段**栅格渲染 style 的 color 表达式（色带拉伸 + 越界 / NoData 掩膜）。
 *
 * NoData 掩膜在此 style 表达式内表达（不再依赖 source 级 `nodata`）：
 * 规格先于单值；字面量必须能安全写成 GLSL，否则跳过（详见 buildBandNodataCondition）。
 *
 * @param options.nodataValue 单个 NoData 值（规格缺省时的回退）；null 表示不掩膜
 * @param options.nodataSpec NoData 规格（单值 / 多值 / 区间），优先于 nodataValue
 * @param options.stretchRange 单波段拉伸范围（原始值域）
 * @returns color 表达式
 */
export function buildSingleBandColorExpression({
    nodataValue,
    nodataSpec,
    stretchRange,
    colorRamp = 'classic-gyr',
}: {
    nodataValue?: number | null;
    nodataSpec?: NodataSpec | null;
    stretchRange: any;
    colorRamp?: RasterColorRampId | string | null;
}): any {
    const minVal = glslSafeBound(
        Number.isFinite(stretchRange?.min) ? stretchRange.min : 0,
        0,
    );
    const rawMax = glslSafeBound(
        Number.isFinite(stretchRange?.max) ? stretchRange.max : 1,
        1,
    );
    // min === max 会让 interpolate 生成 (x - s) / (s - s) → NaN，整条色带失效
    const maxVal = rawMax > minVal ? rawMax : minVal + 1;
    const ramp = getRasterColorRamp(colorRamp);
    const span = maxVal - minVal;
    const interpolateStops: any[] = [];
    for (let i = 0; i < ramp.stops.length; i += 1) {
        const stop = ramp.stops[i]!;
        const value = i === 0 ? minVal : i === ramp.stops.length - 1 ? maxVal : minVal + span * stop.pos;
        interpolateStops.push(value, ['color', stop.r, stop.g, stop.b, 1]);
    }
    const baseColorExpr = ['interpolate', ['linear'], ['band', 1], ...interpolateStops];
    const maskedConditions: any[] = stretchRange?.estimated ? [] : [
        ['<', ['band', 1], minVal],
        ['>', ['band', 1], maxVal],
    ];
    // NoData 规格（单值 / 多值 / 区间）优先；未给规格时回落到单个数值
    const specCondition = buildBandNodataCondition(nodataSpec, ['band', 1]);
    if (specCondition) {
        maskedConditions.unshift(specCondition);
    } else if (nodataValue !== null && nodataValue !== undefined && isGlslSafeNumber(nodataValue)) {
        maskedConditions.unshift(['==', ['band', 1], nodataValue]);
    }
    // Estimated contrast bounds cannot exclude valid pixels outside the sampled distribution.
    // OL 的 any 表达式要求至少 2 个参数；仅单个 NoData 条件时直接传入，否则渲染帧抛错导致整幅地图白屏
    if (!maskedConditions.length) return baseColorExpr;
    const condition = maskedConditions.length === 1 ? maskedConditions[0] : ['any', ...maskedConditions];
    return ['case', condition, TRANSPARENT_COLOR, baseColorExpr];
}

/**
 * 创建受管栅格图层构造函数
 * @param deps 依赖注入（见 RasterLayerFactoryDeps）
 * @returns createManagedRasterLayer
 */
export function createRasterLayerFactory(deps: RasterLayerFactoryDeps) {
    const {
        mapInstance,
        message,
        addManagedLayerRecord,
        createNonGeorefTiffLayer,
        buildStandardLayerItem,
        resolveSupportedProjection,
        getGeotiffFromBlob,
        getGeotiffFromUrl,
        getPool,
        getGeoTIFFSourceCtor,
        createGeoTiffSampler,
        projectExtentToMapView,
    } = deps;
    /**
     * 创建受管理的栅格图层
     *
     * 两种加载模式：
     * - URL 模式：GeoTIFFSource 直接从 URL 按需加载瓦片，支持 Range Requests
     * - Blob 模式（上传）：将 ArrayBuffer 转为 Blob 传给 GeoTIFFSource
     *
     * 自动检测地理配准：有坐标参考使用 WebGLTileLayer（GPU 加速），
     * 无坐标参考降级为 ImageLayer（WebGL 着色器渲染）
     *
     * @param {Object} params
     * @param {string} params.name - 图层名称
     * @param {string} params.type - 数据类型（tif/tiff）
     * @param {string} params.sourceType - 数据来源（upload/shared）
     * @param {ArrayBuffer|null} [params.data=null] - TIFF ArrayBuffer（上传模式）
     * @param {string|null} [params.url=null] - TIFF URL（URL 模式，支持 Range Requests）
     * @param {boolean} [params.fitView=false] - 是否自动缩放到图层范围
     * @param {Object|null} [params.packet=null] - 原始数据包
     * @returns {Promise<string|null>} 图层 ID，失败时返回 null
     */
    async function createManagedRasterLayer({
        name,
        type,
        sourceType,
        data = null,
        url = null,
        fitView = false,
        packet = null,
        /** 传入原始 File 对象，用于大文件 Worker 解码路径 */
        file = null,
        overrideCrs = '',
        importContext,
    }: CreateManagedRasterLayerParams) {
        if (!mapInstance.value) return null;
        if (!url && !(data && data instanceof ArrayBuffer)) return null;
        importContext?.assertCurrent();

        const GeoTIFFSource = await getGeoTIFFSourceCtor();
        const pool = await getPool();
        importContext?.assertCurrent();
        importContext?.reportProgress({ stage: 'preparing', message: '正在读取栅格元数据…' });

        // 阶段 1：读取元数据（波段数、NoData、单波段拉伸参数）
        // URL 模式使用 fromUrl（仅读元数据，不下载全部像素）
        // Blob 模式使用 fromBlob
        // 使用 Worker Pool 在后台线程解码，不阻塞 UI
        let sampleBandCount = 0;
        let nodataValue: number | null = null;
        let singleBandStretch: any = null;
        let firstImageRef: any = null;
        let activeData: ArrayBuffer | null = data instanceof ArrayBuffer ? data : null;
        let activeUrl: string | null = url || null;
        let activeBlob: Blob | null = null;
        let activeFile: File | null = file || null;
        let activeTiff: any = null;
        let tiffAdopted = false;
        const closeActiveTiff = async () => {
            const target = activeTiff;
            activeTiff = null;
            try {
                await target?.close?.();
            } catch {
                /* ignore */
            }
        };
        importContext?.defer(() => {
            if (!tiffAdopted) void closeActiveTiff();
        });
        let reprojectedByBackend = false;
        let reprojectMode: RasterReprojectMode | 'native' = 'native';
        let datumWarning = '';
        let sourceBytesHint: number | undefined = activeData
            ? activeData.byteLength
            : Number((activeFile as any)?.size) || undefined;

        const readImageMeta = async (firstImage: any, bytesForStats?: number) => {
            firstImageRef = firstImage;
            sampleBandCount = Number(
                firstImage?.getSamplesPerPixel?.() ??
                    firstImage?.fileDirectory?.SamplesPerPixel ??
                    0,
            );
            // 必须用共享的 readGdalNoData：geotiff.js 的 getGDALNoData() 会无条件截掉
            // 字符串最后一个字符（`-9999` → `-999`、`-3.4e38` → `-3402.8`），
            // 值错了就永远匹配不上，表现为「声明了 NoData 但背景没透明」
            const nd = readGdalNoData(firstImage);
            nodataValue = nd === null ? null : nd;

            // 单波段：只读取有界空间采样；全分辨率像素仍交给 source 按需加载。
            if (sampleBandCount === 1) {
                const dataRange = await readInitialRasterRange(firstImage, nodataValue, pool, importContext, bytesForStats);
                nodataValue = dataRange.nodataValue;
                singleBandStretch = { min: dataRange.min, max: dataRange.max, estimated: dataRange.estimated };
            } else {
                singleBandStretch = null;
            }
        };

        const ensureTiffFileName = () => (/\.(tiff?)$/i.test(name) ? name : `${name}.tif`);

        try {
            if (activeUrl) {
                const fromUrl = await getGeotiffFromUrl();
                activeTiff = await fromUrl(activeUrl, {}, importContext?.signal);
            } else {
                activeBlob = new Blob([activeData as ArrayBuffer], { type: 'image/tiff' });
                const fromBlob = await getGeotiffFromBlob();
                activeTiff = await fromBlob(activeBlob);
            }
            const firstImage = await activeTiff.getImage();
            importContext?.assertCurrent();
            if (sourceBytesHint === undefined) {
                const remoteSize = Number(activeTiff?.source?.fileSize);
                if (Number.isFinite(remoteSize) && remoteSize > 0) {
                    sourceBytesHint = remoteSize;
                }
            }
            await readImageMeta(firstImage, sourceBytesHint);
        } catch (_e) {
            importContext?.assertCurrent();
            sampleBandCount = 0;
            nodataValue = null;
            singleBandStretch = null;
        }
        importContext?.assertCurrent();

        // 阶段 2：配置 CRS、双模重投影选择与安全渲染路径分流
        // 配置 OL proj4 异步查找器（走本地公式表 + 后端 pyproj，不再访问外网 spatialreference.org）
        configureOlProj4Lookup();
        let resolvedSourceProjection: string | undefined;
        let loadMissingProjection = true;
        const forcedCrs = String(overrideCrs || '').trim();
        let detectedCrs = '';
        if (forcedCrs) {
            detectedCrs = forcedCrs;
        } else {
            try {
                const geoKeys = firstImageRef?.getGeoKeys?.();
                // 与 OL GeoTIFF 取投影口径一致：优先 ProjectedCSTypeGeoKey，32767（用户自定义）时回退 GeographicTypeGeoKey
                const projectedKey = Number(geoKeys?.ProjectedCSTypeGeoKey || 0);
                const geographicKey = Number(geoKeys?.GeographicTypeGeoKey || 0);
                const isValidGeoKey = (value: number) => Number.isFinite(value) && value > 0 && value !== 32767;
                const epsgNum = isValidGeoKey(projectedKey)
                    ? projectedKey
                    : isValidGeoKey(geographicKey)
                      ? geographicKey
                      : 0;
                if (epsgNum > 0) {
                    detectedCrs = epsgNum === 900913 ? 'EPSG:3857' : `EPSG:${epsgNum}`;
                }
            } catch {
                detectedCrs = '';
            }
        }

        if (detectedCrs && !isNativeCrs(detectedCrs)) {
            const chosenMode = await confirmNonNativeRasterCrs(importContext, {
                code: detectedCrs,
                datasetName: name,
                confidence: forcedCrs ? 'override' : 'declared',
                forceConfirm: !!forcedCrs,
                sourceLabel: forcedCrs ? '手动指定' : 'GeoTIFF GeoKeys',
                fileSizeBytes: sourceBytesHint,
            });
            reprojectMode = chosenMode;

            if (chosenMode === 'backend') {
                let uploadFile: File | null = null;
                if (activeFile instanceof File) {
                    uploadFile = activeFile;
                } else if (activeData) {
                    uploadFile = new File([activeData], ensureTiffFileName(), { type: 'image/tiff' });
                } else if (activeUrl) {
                    try {
                        const fetchResp = await fetch(activeUrl, { signal: importContext?.signal });
                        if (!fetchResp.ok) {
                            throw new Error(`下载源影像失败（HTTP ${fetchResp.status}）`);
                        }
                        const fetchedBlob = await fetchResp.blob();
                        uploadFile = new File([fetchedBlob], ensureTiffFileName(), { type: 'image/tiff' });
                        if (sourceBytesHint === undefined && uploadFile.size > 0) {
                            sourceBytesHint = uploadFile.size;
                        }
                    } catch (fetchErr: any) {
                        if (fetchErr?.name === 'AbortError' || importContext?.signal?.aborted) {
                            throw new ImportPipelineError('CANCELLED', 'GeoTIFF 导入已取消');
                        }
                        message?.warning?.(`后端重投影不可用，已自动回退前端在线解析：${fetchErr?.message || fetchErr}`);
                        reprojectMode = 'frontend';
                    }
                }

                if (uploadFile) {
                    const formatMb = (bytes?: number) => `${((bytes || 0) / (1024 * 1024)).toFixed(1)} MB`;
                    importContext?.reportProgress({
                        stage: 'preparing',
                        message: `正在后端重投影 GeoTIFF（${detectedCrs} → EPSG:3857）…`,
                    });
                    const warped = await reprojectGeoTiffViaBackend(uploadFile, detectedCrs, 'EPSG:3857', {
                        signal: importContext?.signal,
                        maxPixels: isMobileLikeDevice()
                            ? MOBILE_BACKEND_MAX_PIXELS
                            : DESKTOP_BACKEND_OL_MAX_PIXELS,
                        includeOverviews: true,
                        onProgress: (p: BackendReprojectProgress) => {
                            if (p.phase === 'uploading') {
                                importContext?.reportProgress({
                                    stage: 'preparing',
                                    message: p.total
                                        ? `正在上传 GeoTIFF 至后端（${formatMb(p.loaded)} / ${formatMb(p.total)}）…`
                                        : `正在上传 GeoTIFF 至后端（${formatMb(p.loaded)}）…`,
                                });
                            } else if (p.phase === 'processing') {
                                importContext?.reportProgress({
                                    stage: 'preparing',
                                    message: `后端重投影计算中（已等待 ${p.elapsedSec ?? 0}s）…`,
                                });
                            } else {
                                importContext?.reportProgress({
                                    stage: 'preparing',
                                    message: p.total
                                        ? `正在下载重投影结果（${formatMb(p.loaded)} / ${formatMb(p.total)}）…`
                                        : `正在下载重投影结果（${formatMb(p.loaded)}）…`,
                                });
                            }
                        },
                    });
                    if (warped.file) {
                        await closeActiveTiff();
                        activeFile = warped.file;
                        activeBlob = warped.file;
                        activeData = null;
                        activeUrl = null;
                        const fromBlob = await getGeotiffFromBlob();
                        activeTiff = await fromBlob(activeBlob);
                        const warpedFirstImage = await activeTiff.getImage();
                        importContext?.assertCurrent();
                        await readImageMeta(warpedFirstImage, warped.file.size);
                        resolvedSourceProjection = 'EPSG:3857';
                        reprojectedByBackend = true;
                        datumWarning = warped.datumWarning || '';
                    } else if (warped.aborted) {
                        await closeActiveTiff();
                        throw new ImportPipelineError('CANCELLED', 'GeoTIFF 导入已取消');
                    } else {
                        const reason = formatBackendFallbackReason(warped);
                        const fallbackBytes = uploadFile.size || sourceBytesHint || 0;
                        if (isMobileLikeDevice() && fallbackBytes > MOBILE_FRONTEND_FALLBACK_MAX_BYTES) {
                            await closeActiveTiff();
                            throw new Error(
                                `${reason}。当前文件超过移动端安全回退上限（25 MB），建议在桌面端操作，或提前用 QGIS/GDAL 投影为 EPSG:3857 / EPSG:4326 后上传。`,
                            );
                        }
                        if (!activeBlob && !activeFile && activeUrl) {
                            activeBlob = uploadFile;
                        }
                        message?.warning?.(
                            `${reason}，已自动回退前端在线解析（大栅格建议提前转为 EPSG:3857 / EPSG:4326 后上传）`,
                            { duration: 6000 },
                        );
                        reprojectMode = 'frontend';
                    }
                }
            }

            if (!reprojectedByBackend) {
                datumWarning = buildCrsDatumWarning(detectedCrs);
            }
        }

        if (!reprojectedByBackend) {
            if (forcedCrs) {
                const ensured = await ensureProjectionAvailable(forcedCrs);
                if (!ensured) {
                    await closeActiveTiff();
                    throw new Error(`GeoTIFF 指定的源坐标系 ${forcedCrs} 无法解析`);
                }
                resolvedSourceProjection = ensured;
            } else if (detectedCrs) {
                try {
                    const ensured = await ensureProjectionAvailable(detectedCrs);
                    if (ensured) resolvedSourceProjection = ensured;
                    else loadMissingProjection = false;
                } catch (crsError: any) {
                    if (crsError?.code === 'CANCELLED') {
                        await closeActiveTiff();
                        throw crsError;
                    }
                    // 解析失败时关闭 OL 的异步查找：否则 GeoTIFFSource.configure_ 的异常会让 getView() 永不 settle；
                    // 后续 resolveSupportedProjection 仍会给出明确的「坐标系不支持」错误
                    loadMissingProjection = false;
                }
            }
        }

        // 提取源图像几何/分块/金字塔元信息，供非 3857 安全分流与虚拟金字塔源共用
        let sourceExtent: number[] | null = null;
        try {
            const rawBbox = firstImageRef?.getBoundingBox?.(true);
            if (Array.isArray(rawBbox) && rawBbox.length === 4 && rawBbox.every((v: any) => Number.isFinite(v))) {
                sourceExtent = rawBbox;
            }
        } catch {
            sourceExtent = null;
        }
        const srcW = Number(firstImageRef?.getWidth?.() || 0);
        const srcH = Number(firstImageRef?.getHeight?.() || 0);
        const rawTileW = Number(firstImageRef?.getTileWidth?.() || 256);
        const rawTileH = Number(firstImageRef?.getTileHeight?.() || 256);
        let hasOverviews: boolean;
        try {
            hasOverviews = typeof activeTiff?.getImageCount === 'function'
                ? (await activeTiff.getImageCount()) > 1
                : false;
        } catch {
            hasOverviews = false;
        }
        const photometric = readPhotometricInterpretation(firstImageRef);
        let hasRotationMatrix = false;
        try {
            const mt = firstImageRef?.fileDirectory?.getValue?.('ModelTransformation');
            if (mt && mt.length >= 6) {
                hasRotationMatrix = Math.abs(Number(mt[1]) || 0) > 0 || Math.abs(Number(mt[4]) || 0) > 0;
            }
        } catch {
            hasRotationMatrix = false;
        }

        // 前端安全重投影分流：移动端或「无金字塔且像素 > 2M」的非 3857 栅格绕过 OL 10 glreproj.js WebGL1 重投影，
        // 改为 ImageLayer + ImageStatic 有界预览（避免 Float32Array stitchTexture 峰值与显存泄漏）。
        if (!reprojectedByBackend && resolvedSourceProjection && resolvedSourceProjection !== 'EPSG:3857') {
            if (sourceExtent && (isMobileLikeDevice() || (!hasOverviews && srcW * srcH > 2_000_000))) {
                if (!activeBlob && !activeFile && activeUrl) {
                    try {
                        const fetchResp = await fetch(activeUrl, { signal: importContext?.signal });
                        if (!fetchResp.ok) {
                            throw new Error(`下载源影像失败（HTTP ${fetchResp.status}）`);
                        }
                        activeBlob = await fetchResp.blob();
                    } catch (fetchErr: any) {
                        await closeActiveTiff();
                        if (fetchErr?.name === 'AbortError' || importContext?.signal?.aborted) {
                            throw new ImportPipelineError('CANCELLED', 'GeoTIFF 导入已取消');
                        }
                        throw fetchErr;
                    }
                }
                const limits = getRasterPreviewLimits();
                await closeActiveTiff();
                return createNonGeorefTiffLayer({
                    blob: activeBlob,
                    file: activeFile,
                    name,
                    type,
                    sourceType,
                    fitView,
                    imageExtent: sourceExtent,
                    projection: resolvedSourceProjection,
                    alertMessage: '',
                    datumWarning,
                    metadata: {
                        noGeorefFallback: false,
                        frontendReprojected: true,
                        reprojectMode: 'frontend',
                    },
                    nodataValue,
                    stretchRange: singleBandStretch?.estimated ? null : singleBandStretch,
                    packet,
                    maxPreviewSide: limits.maxSide,
                    maxPreviewPixels: limits.maxPixels,
                    transferFile: activeFile,
                    transferData: activeData,
                    transferUrl: activeUrl,
                    importContext,
                });
            }
        }

        /** 数据类型值域：把原始值显式缩放到 0~1，等价于 OL 原先的 normalize */
        const bandBounds = resolveBandBounds(firstImageRef);
        /** 文件自带 alpha 波段号（1-based）：只有它存在时才把最后一个波段当不透明度 */
        const alphaBandIndex = detectFileAlphaBand(firstImageRef, sampleBandCount);
        const colorRampState: { value: RasterColorRampId } = {
            value:
                sampleBandCount === 1
                    ? detectDefaultRasterColorRamp({
                          name,
                          photometric,
                      })
                    : 'elevation',
        };
        // NoData 规格用可变容器承载：右键菜单改值后，采样器读到的必须是新值
        const nodataState: { spec: NodataSpec | null; text: string } = {
            spec: null,
            text: '',
        };
        {
            const initial = parseNodataSpec(nodataValue === null ? '' : nodataValue);
            nodataState.spec = initial.error ? null : initial.spec;
            nodataState.text = initial.error ? '' : initial.spec.raw;
        }

        let source: any;
        let activeExtent: number[] | null;
        let sourceProjection: string;
        let effectiveSampleBandCount = sampleBandCount;
        let effectiveAlphaBandIndex = alphaBandIndex;
        let disposeOverview: (() => void) | null = null;
        let tileCacheSize = 512;

        const canUseVirtualPyramid = Boolean(
            sourceExtent &&
                shouldUseVirtualPyramid({
                    hasOverviews,
                    width: srcW,
                    height: srcH,
                    tileWidth: rawTileW,
                    tileHeight: rawTileH,
                    bandCount: sampleBandCount,
                    alphaBandIndex,
                    photometric,
                    hasRotationMatrix,
                }),
        );

        if (canUseVirtualPyramid && sourceExtent && (resolvedSourceProjection || detectedCrs)) {
            sourceProjection = await resolveSupportedProjection(
                resolvedSourceProjection || detectedCrs,
                'EPSG:4326',
                'GeoTIFF',
            );
            importContext?.reportProgress({ stage: 'preparing', message: '正在构建多级栅格金字塔预览…' });
            const pyramid = await createVirtualPyramidDataTileSource({
                image: firstImageRef,
                extent: sourceExtent,
                projection: sourceProjection,
                sampleBandCount,
                alphaBandIndex,
                nodataValue,
                maxOverviewPixels: isMobileLikeDevice() ? 1024 * 1024 : 2048 * 2048,
                pool,
                importContext,
                sourceBytes: reprojectedByBackend ? activeFile?.size : sourceBytesHint,
            });
            source = pyramid.source;
            disposeOverview = pyramid.disposeOverview;
            activeExtent = pyramid.extent;
            effectiveSampleBandCount = pyramid.effectiveBandCount;
            effectiveAlphaBandIndex =
                alphaBandIndex !== null && alphaBandIndex <= effectiveSampleBandCount
                    ? alphaBandIndex
                    : null;
            importContext?.defer(() => {
                disposeOverview?.();
                source.dispose?.();
            });
        } else {
            const baseSourceOpts: Record<string, any> = activeUrl
                ? { url: activeUrl }
                : { blob: activeBlob || new Blob([activeData as ArrayBuffer], { type: 'image/tiff' }) };
            source = new GeoTIFFSource({
                convertToRGB: 'auto',
                // 波段数探测失败时退回 OL 默认归一化：此时给不出颜色缩放，原始值会整幅溢出成白
                normalize: sampleBandCount >= 1 ? false : undefined,
                sources: [baseSourceOpts],
                maximumConnections: 6,
                loadMissingProjection,
                ...(resolvedSourceProjection ? { projection: resolvedSourceProjection } : null),
            });
            const releaseSourceRollback = importContext?.defer(() => source.dispose?.());
            let viewCfg: any = null;
            let hasGeorefExtent;
            try {
                viewCfg = await source.getView();
                hasGeorefExtent = !!(
                    viewCfg?.extent && viewCfg.extent.every((v: any) => Number.isFinite(v))
                );
            } catch (_e) {
                importContext?.assertCurrent();
                hasGeorefExtent = false;
            }
            importContext?.assertCurrent();

            if (!hasGeorefExtent) {
                source.dispose?.(); releaseSourceRollback?.();
                await closeActiveTiff();
                return createNonGeorefTiffLayer({
                    blob: activeBlob,
                    name,
                    type,
                    sourceType,
                    fitView,
                    alertMessage:
                        sampleBandCount === 1
                            ? '该 TIF 为单波段且未检测到坐标参考，已按当前视图中心临时加载。'
                            : '该 TIF 未检测到坐标参考，已按当前视图中心临时加载。',
                    metadata: {
                        noGeorefFallback: true,
                        singleBandRendered: sampleBandCount === 1,
                    },
                    nodataValue,
                    stretchRange: singleBandStretch?.estimated ? null : singleBandStretch,
                    packet,
                    file: activeFile,
                    transferData: activeData,
                    importContext,
                });
            }

            sourceProjection = await resolveSupportedProjection(
                resolvedSourceProjection || viewCfg?.projection,
                'EPSG:4326',
                'GeoTIFF',
            );
            activeExtent = viewCfg.extent;
            const estimatedLevel0Tiles =
                Math.ceil(srcW / Math.max(1, rawTileW)) * Math.ceil(srcH / Math.max(1, rawTileH));
            tileCacheSize = Math.max(512, Math.min(2048, hasOverviews ? 512 : estimatedLevel0Tiles + 64));
        }

        const layerOptions: any = {
            source,
            zIndex: Z_BAND.DATA,
            preload: 1,
            cacheSize: tileCacheSize,
            properties: { name },
        };
        /**
         * 统一在这里构造 color 表达式。
         *
         * `normalize: false` 后 OL 默认 style 不可用（原始值会溢出成白/黑），
         * 所以单波段与多波段都必须给显式 style。
         */
        const buildColorExpression = (): any => {
            if (effectiveSampleBandCount === 1) {
                return buildSingleBandColorExpression({
                    nodataValue: null,
                    nodataSpec: nodataState.spec,
                    stretchRange: singleBandStretch,
                    colorRamp: colorRampState.value,
                });
            }
            return buildMultibandColorExpression({
                bandCount: effectiveSampleBandCount,
                hasAlpha: effectiveAlphaBandIndex !== null,
                alphaBandIndex: effectiveAlphaBandIndex,
                nodataSpec: nodataState.spec,
                bounds: bandBounds,
            });
        };
        const initialColorExpression = buildColorExpression();
        if (initialColorExpression) {
            layerOptions.style = { color: initialColorExpression };
        }

        const { default: WebGLTileLayer } = await import('ol/layer/WebGLTile.js');
        const layer = new WebGLTileLayer(layerOptions);

        const ownerMap = mapInstance.value;
        importContext?.defer(() => { ownerMap?.removeLayer(layer); layer.dispose?.(); });
        importContext?.assertCurrent();
        try {
        ownerMap.addLayer(layer);
        const rasterSampler = createGeoTiffSampler({
            image: firstImageRef,
            projection: sourceProjection,
            getNodataSpec: () => nodataState.spec,
            stretchRange: effectiveSampleBandCount === 1 && !singleBandStretch?.estimated ? singleBandStretch : null,
            alphaBandIndex: effectiveAlphaBandIndex,
        });
        const standardTocItem = buildStandardLayerItem({
            name,
            layerType: type || 'tif',
            sourceType,
            featureCount: 1,
            packet,
            metadata: {
                sourceProjection,
                sourceExtent: activeExtent,
                nodataValue: nodataState.text,
                rasterBandCount: effectiveSampleBandCount,
                rasterColorRamp: effectiveSampleBandCount === 1 ? colorRampState.value : null,
                canExportTif: Boolean(activeFile || data instanceof ArrayBuffer || activeUrl),
            },
        });
        const id = addManagedLayerRecord({
            disposeResources: () => {
                disposeOverview?.();
                source.dispose?.();
                void closeActiveTiff();
            },
            name,
            type,
            sourceType,
            featureCount: 1,
            styleConfig: null,
            metadata: {
                standardTocItem,
                rasterSampler,
                rasterBandCount: effectiveSampleBandCount,
                rasterColorRamp: effectiveSampleBandCount === 1 ? colorRampState.value : null,
                nodataValue: nodataState.text,
                stretchRange: effectiveSampleBandCount === 1 ? singleBandStretch : null,
                sourceProjection,
                sourceExtent: activeExtent,
                /**
                 * 跨引擎转换（2D → 3D）源数据句柄：保留导入时的原始 GeoTIFF，
                 * 避免转换时丢失精度或依赖网络；不复制 ArrayBuffer（File/Data 引用同一份数据）。
                 */
                transferFile: activeFile || null,
                transferData: reprojectedByBackend ? null : (data instanceof ArrayBuffer ? data : null),
                transferUrl: activeUrl || null,
                reprojectMode,
                datumWarning,
                /**
                 * 右键「设置 NoData」的唯一落地入口。
                 *
                 * NoData 只影响 style（不碰 source）：改值即时生效，不重建 source、
                 * 不重载瓦片，也不存在并发重入。
                 * 但**必须先校验可表达性再改状态**：仅尾数无小数点的指数写法
                 * （如 `1e-7`，会被拼成非法 GLSL）不可表达；float32 哨兵
                 * `-3.4028234663852886e+38` 尾数带点，可原样编译、支持精确掩膜。
                 * 若先改 `nodataState` 再发现表达不出来，就会出现「元数据显示已设置、
                 * 画面完全没变」的不一致。此处直接抛错，由调用方转成
                 * NODATA_APPLY_FAILED 明确告知用户。
                 * @param value NoData 规格文本（如 `0`、`0,255`、`0-10`）；null / 空串 = 清除
                 * @returns 实际生效的规格文本
                 */
                applyRasterNodata: async (value: string | null) => {
                    const parsed = parseNodataSpec(value ?? '');
                    if (parsed.error) {
                        throw new Error(parsed.error);
                    }
                    const nextSpec = parsed.spec.values.length || parsed.spec.ranges.length
                        ? parsed.spec
                        : null;
                    if (nextSpec && !hasExpressibleNodata(nextSpec)) {
                        throw new Error(
                            `NoData 值 ${parsed.spec.raw} 无法在二维着色器中表达（指数写法），`
                            + '本次未改动；如需该值请改用文件自带 alpha 或整数型 NoData',
                        );
                    }
                    nodataState.spec = nextSpec;
                    nodataState.text = nextSpec ? parsed.spec.raw : '';
                    const nextColorExpression = buildColorExpression();
                    layer.setStyle(nextColorExpression ? { color: nextColorExpression } : {});
                    return { nodataValue: nodataState.text };
                },
                /** 单波段色带即时切换（只换 WebGL style，不重载瓦片） */
                applyRasterColorRamp:
                    effectiveSampleBandCount === 1
                        ? async (rampId: string) => {
                              if (!isValidRasterColorRampId(rampId)) {
                                  throw new Error(`不支持的色带：${rampId}`);
                              }
                              colorRampState.value = rampId;
                              const nextColorExpression = buildColorExpression();
                              layer.setStyle(nextColorExpression ? { color: nextColorExpression } : {});
                              return { colorRamp: colorRampState.value };
                          }
                        : undefined,
            },
            layer,
        });
        tiffAdopted = true;

        try {
        if (fitView && mapInstance.value && activeExtent) {
            const fitExtent =
                projectExtentToMapView(activeExtent, sourceProjection) || activeExtent;
            mapInstance.value.getView().fit(fitExtent, {
                padding: FIT_PADDING,
                duration: FIT_DURATION_LONG,
                maxZoom: FIT_MAX_ZOOM,
            });
        }

        if (datumWarning) {
            message?.warning?.(datumWarning, { duration: 6000 });
        }

        } catch (viewError) { if (importContext) importContext.warning(viewError); else message.warning('图层已加载，视图定位失败'); }
        return id;
        } catch (error) {
            ownerMap?.removeLayer(layer);
            layer.dispose?.();
            await closeActiveTiff();
            throw error;
        }
    }
    return { createManagedRasterLayer };
}
