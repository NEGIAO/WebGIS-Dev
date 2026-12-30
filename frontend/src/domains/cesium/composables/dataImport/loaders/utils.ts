/**
 * utils.js
 * 数据导入共享工具函数
 *
 * 提供文件扩展名提取、相机定位、Blob URL 管理、GIS 解析器懒加载等通用能力。
 */


/**
 * 获取文件扩展名（小写）
 * @param {string} filename - 文件名
 * @returns {string} 小写扩展名（不含点）
 */
export function getExtension(filename: any) {
    const lastDot = filename.lastIndexOf('.');
    return lastDot === -1 ? '' : filename.slice(lastDot + 1).toLowerCase();
}

import { deterministicColor } from '@common/portrayal';
import { captureSourcePlacement, writePlacementProperty } from '../../terrain/sourcePlacementSnapshot';
import { frameBoundingSphere, frameEntities, frameRectangle } from '../../camera/blenderFrameCamera';

/**
 * 功能：为一次三维矢量导入生成描边 / 填充 / 点标记颜色。
 * 参数：Cesium —— 运行时命名空间（沿用 loader 的按需注入约定，不在模块顶层静态依赖）。
 * 返回：{ fill, stroke, markerColor }，三者 alpha 均为 1（不透明）。
 * 核心逻辑：白模口径要求「纯色实体」——半透明填充会让相邻建筑互相透色，
 *   叠在一起读不出体块边界，因此不再使用 withAlpha(0.2~0.3)；
 *   色相由稳定文件键确定，同名输入重复导入保持一致，来源simplestyle优先。
 */
export function pickVectorImportColors(Cesium: any, sourceKey = 'import') {
    const hex = deterministicColor(sourceKey);
    // fromCssColorString 对 6 位 hex 返回 alpha=1，此处不再叠加 withAlpha
    const fill = Cesium.Color.fromCssColorString(hex);
    return { fill, stroke: fill, markerColor: fill };
}

/**
 * 从 DataSource 或 Tileset 中计算相机定位目标
 * @param {Cesium.Viewer} viewer - Cesium 场景
 * @param {Cesium} Cesium - Cesium 命名空间
 * @param {Cesium.DataSource|Cesium.Cesium3DTileset} entity - 加载后的数据源
 * @param {string} format - 数据格式
 */
export function flyToEntity(viewer: any, Cesium: any, entity: any, format?: string): void {
    if (!viewer || !Cesium || !entity) return;

    try {
        if (format === '3dtiles' && entity.boundingSphere) {
            if (frameBoundingSphere(viewer, Cesium, entity.boundingSphere, { duration: 1.2, is3D: true, minRadius: 20 })) {
                return;
            }
            viewer.flyTo(entity, { duration: 1.2 });
        } else if (format === 'gltf' && entity.modelMatrix && entity.boundingSphere) {
            if (frameBoundingSphere(viewer, Cesium, entity.boundingSphere, { duration: 1.2, is3D: true, minRadius: 15 })) {
                return;
            }
            viewer.camera.flyToBoundingSphere(entity.boundingSphere, { duration: 1.2 });
        } else if (entity.boundingSphere || entity._batchBoundingSphere) {
            const sphere = entity.boundingSphere || entity._batchBoundingSphere;
            if (frameBoundingSphere(viewer, Cesium, sphere, { duration: 1.2, is3D: true, minRadius: 20 })) {
                return;
            }
            viewer.camera?.flyToBoundingSphere?.(sphere, { duration: 1.2 });
        } else if (format === 'gltf' && entity.model) {
            if (frameEntities(viewer, Cesium, [entity], { duration: 1.2, is3D: true, minRadius: 15 })) {
                return;
            }
            viewer.flyTo(entity, { duration: 1.2 });
        } else if (format === 'tif') {
            const rect = entity.imageryProvider?.rectangle;
            if (rect) {
                frameRectangle(viewer, Cesium, rect, { duration: 1.2 });
            }
        } else if (entity.entities?.values?.length > 0) {
            if (frameEntities(viewer, Cesium, entity.entities.values, { duration: 1.2 })) {
                return;
            }
            viewer.flyTo(entity, { duration: 1.2 });
        } else if (frameEntities(viewer, Cesium, [entity], { duration: 1.2 })) {
            return;
        }
    } catch (e) {
        console.warn('[CesiumDataImport] flyTo 定位失败:', e);
    }
}

/**
 * 数据源句柄的场景卸载（对象级宿主探测版）。
 *
 * 以句柄在 Cesium 各容器中的「真实挂载关系」为准分派卸载
 * （viewer.entities / viewer.dataSources / viewer.imageryLayers /
 * scene.primitives 的 contains 均为 === 引用比较），而非依赖注册方的
 * type 元数据字符串 —— 注册侧类型错配时（如影像图层被记成 '3dtiles'），
 * 字符型分派会产生 primitives.remove(ImageryLayer) 一类静默 no-op，
 * 导致「TOC 已删档、场景仍渲染」的不同步缺陷。
 *
 * @param {{ viewer: object, Cesium: object, entity: object, type?: string }} params
 * @param {object} params.viewer - Cesium Viewer 实例
 * @param {object} [params.Cesium] - Cesium 命名空间（地形复位与实例判定用）
 * @param {object} params.entity - loadedDataSources 记录的原始句柄（调用方须已 toRaw）
 * @param {string} [params.type] - 记录 type（'terrain' 显式声明时强制走地形复位分支）
 * @returns {boolean} 是否成功从某个宿主容器卸载（或完成地形复位）
 */
export interface DetachEntityParams {
    viewer: any;
    Cesium?: any;
    entity: any;
    type?: string;
}

export function detachEntityFromScene({ viewer, Cesium, entity, type }: DetachEntityParams): boolean {
    if (!viewer || !entity || typeof entity !== 'object') return false;

    // 1) Entity 形态句柄（GLTF Entity 等）：viewer.entities
    const viewerEntities = viewer.entities;
    if (viewerEntities?.contains?.(entity)) {
        viewerEntities.remove(entity);
        return true;
    }

    // 2) DataSource（GeoJSON/KML/CZML/SHP/Custom…）：viewer.dataSources（destroy=true 级联销毁）
    const dataSources = viewer.dataSources;
    if (dataSources?.contains?.(entity)) {
        dataSources.remove(entity, true);
        return true;
    }

    // 3) 栅格覆盖层（ImageryLayer）：viewer.imageryLayers（destroy=true 级联销毁）
    const imageryLayers = viewer.imageryLayers;
    if (imageryLayers?.contains?.(entity)) {
        imageryLayers.remove(entity, true);
        return true;
    }

    // 4) 场景级图元（Cesium3DTileset / Model / 复合 I3S provider…）：scene.primitives
    const primitives = viewer.scene?.primitives;
    if (primitives?.contains?.(entity)) {
        primitives.remove(entity);
        return true;
    }

    // 4b) 贴地合批图元（GroundPrimitive / GroundPolylinePrimitive / groundCollection）：scene.groundPrimitives
    const groundPrimitives = viewer.scene?.groundPrimitives;
    if (groundPrimitives?.contains?.(entity)) {
        groundPrimitives.remove(entity);
        return true;
    }

    // 5) 地形 Provider：非容器型对象，唯一合法处置是复位为默认椭球地形
    const isTerrainProvider =
        String(type || '') === 'terrain' ||
        (typeof Cesium?.TerrainProvider === 'function' && entity instanceof Cesium.TerrainProvider) ||
        (typeof Cesium?.EllipsoidTerrainProvider === 'function' &&
            entity instanceof Cesium.EllipsoidTerrainProvider);
    if (isTerrainProvider && viewer.scene && typeof Cesium?.EllipsoidTerrainProvider === 'function') {
        viewer.scene.terrainProvider = new Cesium.EllipsoidTerrainProvider();
        return true;
    }

    return false;
}

/**
 * 从文件创建 Object URL
 * @param {File|Blob} file - 文件对象
 * @returns {string} Blob URL
 */
export function createBlobUrl(file: any) {
    return URL.createObjectURL(file);
}

/**
 * 回收 Blob URL，释放内存
 * @param {string} url - 要回收的 URL
 */
export function revokeBlobUrl(url: any) {
    if (url && url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
    }
}

/** @type {Promise<{decompressBuffer: Function, parseShpPartsToGeoJSON: Function}>|null} */
let gisParserCache: any = null;

/**
 * 懒加载 GIS 解析器（shpjs + 自定义 dbfParser）
 * @returns {Promise<{decompressBuffer: Function, parseShpPartsToGeoJSON: Function}>}
 */
export async function ensureGisParsers() {

    if (gisParserCache) return gisParserCache;

    const [{ decompressBuffer }, { parseShpPartsToGeoJSON }] = await Promise.all([
        import('@common/data-import/decompressFile'),
        import('@common/data-import/parsers/shpParser'),
    ]);

    gisParserCache = { decompressBuffer, parseShpPartsToGeoJSON };
    return gisParserCache;
}

/**
 * 单实体级贴地强制兜底（加载期 clampToGround 选项之外的第二道保险）：
 * - 折线：clampToGround = true（GroundPolyline，随地形起伏）
 * - 点/模型：heightReference = CLAMP_TO_GROUND
 * - 平面：清除显式高度与 perPositionHeight（走 GroundPrimitive 贴地分类）
 * - 拉伸面：保留 height / extrudedHeight / 高度参考，避免注册后的二次兜底抹掉体块
 *
 * 背景：当源文件带 <altitudeMode>absolute</altitudeMode> 等显式声明时，
 * Cesium 会优先尊重文件语义而绕过 load 期 clampToGround 选项；
 * 项目要求「矢量数据全部贴地」，故由 vectorGroundStrategy 在加载后逐实体强制。
 *
 * @param {object} entity - Cesium Entity
 * @param {Cesium} Cesium - Cesium 命名空间
 * @returns {boolean} 是否修改了任一贴地属性
 */
export function forceEntityClampToGround(entity: any, Cesium: any): boolean {
    if (!entity || !Cesium?.HeightReference) return false;
    if (entity.position?.isConstant === false || entity.polyline?.positions?.isConstant === false ||
        entity.polygon?.hierarchy?.isConstant === false) return false;
    captureSourcePlacement(entity);
    const clampRef = Cesium.HeightReference.CLAMP_TO_GROUND;
    let changed = false;
    const assign = (graphics: any, property: string, value: unknown) => {
        changed = writePlacementProperty(graphics, property, value) || changed;
    };
    assign(entity.polyline, 'clampToGround', true);
    assign(entity.point, 'heightReference', clampRef);
    assign(entity.model, 'heightReference', clampRef);
    if (entity.polygon) {
        if ([entity.polygon.height, entity.polygon.perPositionHeight, entity.polygon.extrudedHeight]
            .some((property) => property?.isConstant === false)) return changed;
        // A defined extrusion means this is a volume; retain both source elevations.
        const extrusion = entity.polygon.extrudedHeight;
        if (extrusion === undefined || extrusion === null) {
            assign(entity.polygon, 'perPositionHeight', false);
            assign(entity.polygon, 'height', undefined);
        }
    }
    return changed;
}

/**
 * 贴地广告牌防裁切：关掉 CLAMP_TO_GROUND 广告牌的深度测试。
 *
 * 背景：`GeoJsonDataSource` / `KmlDataSource` 造点要素时生成的是
 * `BillboardGraphics`（见 Cesium `createPoint`：只设 verticalOrigin=BOTTOM、
 * heightReference=CLAMP_TO_GROUND、image、position 四项，**没有 point**），
 * 图标底部锚在地形上。斜视时更靠近相机的地形面在深度缓冲里压过图标下半部分，
 * 表现为「图标下半截被裁掉」；俯视/平视时又完好——正是「某些缩放层级显示不全」。
 *
 * Cesium 官方对贴地广告牌的处理是 `disableDepthTestDistance = Infinity`
 * （Sandcastle Billboards 示例同做法），使图标不再参与深度测试。
 * 只处理 `heightReference === CLAMP_TO_GROUND` 的广告牌：非贴地广告牌被山体遮挡
 * 是正确行为，不应一并关掉。
 *
 * @param {Cesium.CustomDataSource|Cesium.GeoJsonDataSource|Cesium.KmlDataSource} dataSource
 * @param {Cesium} Cesium - Cesium 命名空间
 * @returns {number} 被处理的广告牌数量
 */
export function raiseClampedBillboards(dataSource: any, Cesium: any): number {
    const entities = dataSource?.entities?.values;
    if (!Cesium?.HeightReference || !Array.isArray(entities)) return 0;
    const clampRef = Cesium.HeightReference.CLAMP_TO_GROUND;
    const now = Cesium.JulianDate.now();
    let count = 0;
    dataSource?.entities?.suspendEvents?.();
    try {
        for (const entity of entities) {
            const billboard = entity?.billboard;
            if (!billboard) continue;
            try {
                const raw = billboard.heightReference;
                const value = raw && typeof raw.getValue === 'function' ? raw.getValue(now) : raw;
                if (value !== clampRef) continue;
                captureSourcePlacement(entity);
                writePlacementProperty(billboard, 'disableDepthTestDistance', Number.POSITIVE_INFINITY);
                count += 1;
            } catch {
                /* 单个实体失败不影响其余 */
            }
        }
    } finally {
        dataSource?.entities?.resumeEvents?.();
    }
    return count;
}

/**
 * 解析 KML 文本中地面几何要素的「Folder run」叠放序号。
 *
 * 背景：一个 KML/KMZ 内常按 Folder 组织多个面数据图层（如 HENU.kmz：
 * Folder line_Clip 线层 + Folder LandParcel 下并排的 建筑/体育/水体/绿地/居住区/学校
 * 面层）。Cesium 贴地面（GroundPrimitive）等高几何的定序机制（本地 1.132 bundle 实证）：
 * - GroundPrimitiveBatcher 把（材质, zIndex）相同的几何合并进**同一个** GroundPrimitive，
 *   批内等高三角形 depth-test **先写入者胜出**；
 * - OrderedGroundPrimitiveCollection 按 zIndex 分桶、桶间升序渲染，**zIndex 越大越靠上**。
 * 所有地面几何 zIndex 默认相同（0）时，绘制顺序退化为实体集合顺序，导致「地块」大面
 * 覆盖建筑等顶部图层。需要按文档 Folder 结构给地面实体分配递进 zIndex。
 *
 * 定序方向（V3.6.19，与 2D 统一；对标 QGIS 图例：文档在前的 Folder 在上）：
 * 文档首 run 拿最高 zIndex，文档末 run 拿最低。线/面同体系编号（PolylineGraphics.zIndex
 * 要求 clampToGround，调用方须先执行 forceEntityClampToGround）。
 *
 * 规则：按文档顺序遍历，统计含 <Polygon> 或 <LineString> 的 Placemark
 *（MultiGeometry 内的也算；纯点 Placemark 不参与地面定序）；
 * 记录每个地面要素的「最内层 Folder 名」，Folder 变化即开新 run（rank+1），
 * 保证 rank 沿文档单调不减（兼容嵌套 Folder，避免按最外层 Folder 编号时
 * 嵌套子文件夹全部同 rank 导致定序失效）。
 *
 * @param {string} kmlText - 归一化（去 kml: 前缀）后的 KML 文本
 * @returns {number[]} 每个地面几何 Placemark 的 run 序号，与文档中地面要素顺序一一对应
 */
export function parseKmlPolygonStackingRanks(input: string | Document): number[] {
    if (!input) return [];

    if (typeof input === 'string' && typeof DOMParser !== 'function') return [];
    const xml = typeof input === 'string' ? new DOMParser().parseFromString(input, 'text/xml') : input;
    if (!xml?.documentElement || xml.documentElement.tagName === 'parsererror') return [];

    const ranks: number[] = [];
    let currentFolder: string | null = null;
    let currentRank = -1;

    const visit = (node: Element, folderStack: string[]) => {
        if (node.tagName === 'Folder') {
            // 无 name 的 Folder 用路径序号占位，保证不同 Folder 恒定产生不同 run
            const nameNode = Array.from(node.children).find((child) => child.tagName === 'name');
            const folderName = String(nameNode?.textContent || '').trim() || `__folder_${folderStack.length}__`;
            const nextStack = folderStack.concat(folderName);
            Array.from(node.children).forEach((child) => visit(child, nextStack));
            return;
        }

        if (node.tagName === 'Placemark') {
            const hasGroundGeometry =
                node.getElementsByTagName('Polygon').length > 0 ||
                node.getElementsByTagName('LineString').length > 0;
            if (hasGroundGeometry) {
                const innermost = folderStack.length > 0 ? folderStack[folderStack.length - 1] : null;
                if (innermost !== currentFolder) {
                    currentRank += 1;
                    currentFolder = innermost;
                }
                ranks.push(currentRank);
            }
            return;
        }

        Array.from(node.children).forEach((child) => visit(child, folderStack));
    };

    Array.from(xml.documentElement.children).forEach((child) => visit(child, []));
    return ranks;
}

/**
 * 为 DataSource 中的地面实体分配递进 zIndex（V3.6.19：方向与 2D 统一，对标 QGIS 图例）。
 *
 * 策略 A（ranks 与地面实体数量对齐，如 KML 经 parseKmlPolygonStackingRanks 解析，
 * 含线要素；线/面同体系，混合 Placemark 的 polygon/polyline 取同一 zIndex）：
 *   zIndex = (buckets - 1) - floor((rank + 1) / (maxRank + 2) * buckets)
 *   例 HENU：8 个 run（maxRank=7, span=9, buckets=64）→ 56/49/42/35/28/21/14/0，
 *   文档首 Folder（道路线层）最高在顶，文档末 Folder（学校基底）最低垫底。
 *
 * 扁平单层（GeoJSON/SHP 无 Folder ranks）保持默认 zIndex，确保所有同材质面合并进单个
 * GroundPrimitive 批处理，并避免高 zIndex 桶盖住派生描边折线（zIndex: 2）。
 *
 * 仅当存在多于一个 run（策略 A）时才生效；单一图层保持默认 zIndex。
 *
 * @param {Cesium.CustomDataSource|Cesium.GeoJsonDataSource|Cesium.KmlDataSource} dataSource
 * @param {number} [buckets=64] - zIndex 量化档位数（0~63，留余量给其它业务层）
 * @param {number[]|null} [ranks=null] - parseKmlPolygonStackingRanks 的 run 序号数组
 */
export function applyGroundStackingZIndex(
    dataSource: any,
    buckets = 64,
    ranks: number[] | null = null,
): void {
    const groundEntities: any[] = (dataSource?.entities?.values || []).filter(
        (entity: any) => entity.polygon || entity.polyline,
    );
    if (!groundEntities.length) return;

    const clampZ = (value: number): number => Math.min(buckets - 1, Math.max(0, Math.floor(value)));

    if (Array.isArray(ranks) && ranks.length === groundEntities.length) {
        // Large KML imports can exceed the JS argument limit when ranks are spread into Math.max.
        const maxRank = ranks.reduce((maximum, rank) => Math.max(maximum, rank), 0);
        if (maxRank >= 1) {
            const span = maxRank + 2;
            dataSource?.entities?.suspendEvents?.();
            try {
                groundEntities.forEach((entity: any, index: number) => {
                    // 文档在前 → zIndex 更高 → 渲染在上（与 2D renderOrder rank 语义对齐）
                    const z = buckets - 1 - clampZ(((ranks[index] + 1) / span) * buckets);
                    if (entity.polygon) entity.polygon.zIndex = z;
                    if (entity.polyline) entity.polyline.zIndex = z;
                });
            } finally {
                dataSource?.entities?.resumeEvents?.();
            }
            return;
        }
        // 全部同 run（单一地面图层），无需定序
        return;
    }
    // 扁平单层无 Folder 结构：保留默认 zIndex，交由 Cesium GroundPrimitive 单批次渲染
}
