/**
 * 瓦片底图定义校验（V3.7.16 层定义驱动重构）
 *
 * 纯函数，零引擎依赖。约束：
 * - 错误（error）：id/order 唯一且 order 覆盖 1..N；必填字段齐全；
 *   method 取值合法；correction != 'none' 时 proxy 不得为 'direct'；
 *   wms/wmts 方法缺少必需参数；nonStandardAdapter 只允许 method='xyz'；
 *   url 为 'None' 占位（A1 已清零，硬失败防回潮）；
 *   correction 与 coord 不一致（A2 不变量：gcj2wgs→WGS84、wgs2gcj→GCJ02、
 *   bd2wgs→WGS84、wgs2bd→BD09；none 时不约束）。
 *
 * 由 definitions/index.ts 在模块加载时调用：警告打印 console.warn，
 * 错误直接抛错（定义损坏必须启动即暴露，不得静默带病运行）。
 */

import type {
    CoordCorrection,
    ProxyMode,
    TileLayerDefinition,
    TileLoadMethod,
} from './types';

export type TileLayerValidationResult = {
    errors: string[];
    warnings: string[];
};

const VALID_METHODS: TileLoadMethod[] = ['xyz', 'wmts', 'wms', 'mvt', 'osm', 'custom'];
const VALID_CORRECTIONS: CoordCorrection[] = ['none', 'gcj2wgs', 'wgs2gcj', 'bd2wgs', 'wgs2bd'];
const VALID_PROXY_MODES: ProxyMode[] = ['direct', 'proxy', 'auto'];

/**
 * 校验一组图层定义
 * @param definitions 待校验的定义数组（应已按 order 排序）
 * @returns 错误与警告列表；错误为空才算通过
 */
export function validateTileLayerDefinitions(
    definitions: readonly TileLayerDefinition[],
): TileLayerValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    const seenIds = new Set<string>();
    const seenOrders = new Set<number>();

    for (const def of definitions) {
        const tag = def?.id ? `图层 ${def.id}` : `图层(order=${def?.order})`;

        if (!def || typeof def !== 'object') {
            errors.push('存在非对象图层定义');
            continue;
        }
        if (!def.id || typeof def.id !== 'string') {
            errors.push(`${tag} 缺少 id`);
            continue;
        }
        if (seenIds.has(def.id)) errors.push(`${tag} 的 id 重复`);
        seenIds.add(def.id);

        if (!Number.isInteger(def.order) || def.order < 1) {
            errors.push(`${tag} 的 order 非正整数：${def.order}`);
        } else {
            if (seenOrders.has(def.order)) errors.push(`${tag} 的 order 重复：${def.order}`);
            seenOrders.add(def.order);
        }

        for (const key of ['name', 'catalogCategory', 'provider', 'coord', 'description'] as const) {
            if (!def[key]) errors.push(`${tag} 缺少 ${key}`);
        }

        if (!VALID_METHODS.includes(def.method)) {
            errors.push(`${tag} 的 method 非法：${def.method}`);
            continue;
        }

        if (def.method !== 'custom' && !def.url) {
            errors.push(`${tag} 的 url 为空（仅 custom 允许空 url）`);
        }
        if (def.url === 'None') {
            errors.push(`${tag} 的 url 为 'None' 占位条目（A1 已清零，禁止回潮）`);
        }

        const correction = def.correction || 'none';
        if (!VALID_CORRECTIONS.includes(correction)) {
            errors.push(`${tag} 的 correction 非法：${def.correction}`);
        }
        const proxy = def.proxy || 'auto';
        if (!VALID_PROXY_MODES.includes(proxy)) {
            errors.push(`${tag} 的 proxy 非法：${def.proxy}`);
        }
        if (correction !== 'none' && proxy === 'direct') {
            errors.push(`${tag} 纠偏 ${correction} 只能在 VPS 代理上做，proxy 不得为 'direct'`);
        }

        // 不变量（2026-11-28 遗留项 A2）：coord = 纠偏后输出坐标系，须与 correction
        // 的输出侧一致；correction 缺省/为 'none' 时不约束。
        const EXPECTED_OUTPUT_COORD: Record<string, string> = {
            gcj2wgs: 'WGS84',
            wgs2gcj: 'GCJ02',
            bd2wgs: 'WGS84',
            wgs2bd: 'BD09',
        };
        const expectedCoord = EXPECTED_OUTPUT_COORD[correction];
        if (expectedCoord && def.coord !== expectedCoord) {
            errors.push(`${tag} 的 coord 与 correction 不一致：correction=${correction} 要求 coord=${expectedCoord}，实际=${def.coord}`);
        }

        if (def.method === 'wms') {
            if (!def.wms?.layers) errors.push(`${tag} 的 wms 缺少 layers 参数`);
            if (def.wms?.version && !/^1\.(1\.1|3\.0)$/.test(def.wms.version)) {
                errors.push(`${tag} 的 wms.version 非法：${def.wms.version}`);
            }
            if (def.wms?.infoFormat && !/^(text\/html|text\/plain|application\/json|text\/xml)$/i.test(def.wms.infoFormat)) {
                errors.push(`${tag} 的 wms.infoFormat 非 OGC 常用值：${def.wms.infoFormat}`);
            }
        }
        if (def.method === 'wmts') {
            if (!def.wmts?.layer || !def.wmts?.matrixSet) {
                errors.push(`${tag} 的 wmts 缺少 layer 或 matrixSet 参数`);
            }
            if (def.wmts?.version && def.wmts.version !== '1.0.0') {
                errors.push(`${tag} 的 wmts.version 仅支持 1.0.0：${def.wmts.version}`);
            }
        }
        if (def.method === 'mvt') {
            if (!def.styleUrl) errors.push(`${tag} 的 mvt 缺少 styleUrl`);
            if (def.engines && (def.engines.length !== 1 || def.engines[0] !== 'ol')) {
                errors.push(`${tag} 的 mvt 只允许 engines:['ol']，实际 ${JSON.stringify(def.engines)}`);
            }
        }
        if (def.nonStandardAdapter && def.method !== 'xyz') {
            errors.push(`${tag} 的 nonStandardAdapter 只允许 method='xyz'`);
        }
        if (def.engines) {
            if (def.engines.length === 0) errors.push(`${tag} 的 engines 为空`);
            for (const engine of def.engines) {
                if (engine !== 'ol' && engine !== 'cesium') {
                    errors.push(`${tag} 的 engines 含非法值：${engine}`);
                }
            }
        }
    }

    // order 必须覆盖 1..N（URL 参数 l 的 1-based 序号契约依赖它）
    const n = definitions.length;
    for (let order = 1; order <= n; order++) {
        if (!seenOrders.has(order)) {
            errors.push(`order 缺失：${order}（应覆盖 1..${n}）`);
        }
    }

    // 聚合警告（V3.7.16）：url 含 token 占位符但未声明 needsContext——运行时占位符
    // 照常替换，但密钥池容灾（resolveRuntimeTokenPoolKey）无法按层判定所属池。
    // 天地图条目属既有缺失（见 bugfix-optimization-plan.md），聚合为单条警告防刷屏。
    const PLACEHOLDER_TO_CONTEXT: ReadonlyArray<readonly [string, 'tiandituTk' | 'ovitalTdtkey' | 'henuArcgisToken']> = [
        ['{tiandituTk}', 'tiandituTk'],
        ['{ovitalTdtkey}', 'ovitalTdtkey'],
        ['{henuArcgisToken}', 'henuArcgisToken'],
    ];
    for (const [placeholder, contextKey] of PLACEHOLDER_TO_CONTEXT) {
        const missing = definitions.filter(
            (def) => typeof def.url === 'string'
                && def.url.includes(placeholder)
                && !def.needsContext?.includes(contextKey),
        );
        if (missing.length > 0) {
            warnings.push(
                `${missing.length} 条定义 url 含 ${placeholder} 但未声明 needsContext`
                + `（token 池容灾无法按层判定，既有缺失）：${missing.map((def) => def.id).join(', ')}`,
            );
        }
    }

    return { errors, warnings };
}
