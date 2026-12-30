import { captureSourcePlacement, writePlacementProperty } from './sourcePlacementSnapshot';
import { isTerrainReady } from './terrainReadiness';

/**
 * terrainClampService.js
 * Cesium 贴地辅助模块（纯函数，无 Vue 依赖）
 *
 * 架构方案：Docs/Architecture/2026-08-22-clamp-to-ground-strategy.md
 *
 * ⚠️ 职责边界（能省则省）：
 *  - geojson/kml/kmz/shp 平面和折线由 GroundPrimitive / GroundPolyline 自动跟随；
 *  - 拉伸面必须同时声明两端的相对地形高度，不能只钳制其中一端；
 *  - CZML 无加载期选项，使用本模块的实体级 heightReference 贴地；
 *  - glTF：Entity ModelGraphics 的 heightReference 官方机制承担（CLAMP_TO_GROUND /
 *    RELATIVE_TO_GROUND），见 dataImport/loaders/gltfLoader.js 的 loadGltfWithCoords；
 *  - 3D Tiles 地理配准修正走 tilesetLoader 的基底配准（另一类问题，非贴地）。
 */

/**
 * 读取图形属性的常量值。
 * 属性未设置 / 时间动态 / 取值异常时返回 undefined，调用方按"未设置"处理。
 * @param {object|undefined} property - 图形属性（如 point.heightReference）
 * @returns {*} 常量值；无法读取时 undefined
 */
function getConstantValue(property: any) {
    if (property === undefined || property === null) return undefined;
    if (typeof property.getValue !== 'function') return property;
    if (property.isConstant === false) return undefined;
    try {
        return property.getValue();
    } catch {
        return undefined;
    }
}

/** Assign only changed placement fields and retain the parser-produced Property for reset. */
function assignPlacement(entity: any, graphics: any, propertyName: string, value: unknown): boolean {
    captureSourcePlacement(entity);
    return writePlacementProperty(graphics, propertyName, value);
}

/**
 * 对单个实体施加贴地属性（点/线/面/标注/billboard/柱廊/矩形/椭圆/模型）。
 * 幂等，已设置非 NONE 高度引用则不覆盖。
 *
 * @param {Cesium} Cesium - Cesium 命名空间
 * @param {Cesium.Entity} entity - 目标实体
 * @returns {boolean} 是否发生了修改
 */
export function clampEntityToGround(Cesium: any, entity: any) {
    if (!Cesium || !entity) return false;

    // 时间动态实体（CZML 采样轨迹 / 回调位置等）跳过：贴地会拍平动画语义高度
    if (
        entity.position?.isConstant === false ||
        entity.polyline?.positions?.isConstant === false ||
        entity.polygon?.hierarchy?.isConstant === false
    ) {
        return false;
    }

    const HR = Cesium.HeightReference.CLAMP_TO_GROUND;
    let modified = false;
    captureSourcePlacement(entity);

    // ---- 点：贴地 + 关闭深度测试（地形起伏下始终可见）----
    if (entity.point) {
        const hr = getConstantValue(entity.point.heightReference);
        if (hr === undefined || hr === Cesium.HeightReference.NONE) {
            modified = assignPlacement(entity, entity.point, 'heightReference', HR) || modified;
        }
        const ddt = getConstantValue(entity.point.disableDepthTestDistance);
        if (ddt === undefined || ddt === 0) {
            modified = assignPlacement(entity, entity.point, 'disableDepthTestDistance', Number.POSITIVE_INFINITY) || modified;
        }
    }

    // ---- 标注：贴地 + 关闭深度测试 ----
    if (entity.label) {
        const hr = getConstantValue(entity.label.heightReference);
        if (hr === undefined || hr === Cesium.HeightReference.NONE) {
            modified = assignPlacement(entity, entity.label, 'heightReference', HR) || modified;
        }
        const ddt = getConstantValue(entity.label.disableDepthTestDistance);
        if (ddt === undefined || ddt === 0) {
            modified = assignPlacement(entity, entity.label, 'disableDepthTestDistance', Number.POSITIVE_INFINITY) || modified;
        }
    }

    // ---- billboard（KML 图标点）：贴地 + 关闭深度测试 ----
    if (entity.billboard) {
        const hr = getConstantValue(entity.billboard.heightReference);
        if (hr === undefined || hr === Cesium.HeightReference.NONE) {
            modified = assignPlacement(entity, entity.billboard, 'heightReference', HR) || modified;
        }
        const ddt = getConstantValue(entity.billboard.disableDepthTestDistance);
        if (ddt === undefined || ddt === 0) {
            modified = assignPlacement(entity, entity.billboard, 'disableDepthTestDistance', Number.POSITIVE_INFINITY) || modified;
        }
    }

    // ---- 线：clampToGround ----
    if (entity.polyline) {
        const clamped = getConstantValue(entity.polyline.clampToGround);
        if (clamped !== true) {
            modified = assignPlacement(entity, entity.polyline, 'clampToGround', true) || modified;
        }
    }

    // ---- 面 / 柱廊 / 矩形 / 椭圆：使用官方高度参考（后三者没有 clampToGround 属性）----
    for (const graphics of [entity.polygon, entity.corridor, entity.rectangle, entity.ellipse]) {
        if (!graphics) continue;
        // 不把动态高程改成固定地形偏移，也不拍平动态的逐点高度面。
        if ([graphics.height, graphics.extrudedHeight, graphics.perPositionHeight]
            .some((property) => property?.isConstant === false)) continue;
        const extrusion = getConstantValue(graphics.extrudedHeight);
        const isExtruded = typeof extrusion === 'number' && Number.isFinite(extrusion);
        const perPosH = getConstantValue(graphics.perPositionHeight);
        if (isExtruded) {
            if (graphics === entity.polygon && perPosH !== false) {
                modified = assignPlacement(entity, graphics, 'perPositionHeight', false) || modified;
            }
            if (getConstantValue(graphics.height) === undefined) {
                modified = assignPlacement(entity, graphics, 'height', 0) || modified;
            }
            for (const key of ['heightReference', 'extrudedHeightReference']) {
                const reference = getConstantValue(graphics[key]);
                if (reference === undefined || reference === Cesium.HeightReference.NONE) {
                    modified = assignPlacement(entity, graphics, key, Cesium.HeightReference.RELATIVE_TO_GROUND) || modified;
                }
            }
            continue;
        }
        if (perPosH !== true) {
            if (graphics === entity.polygon) {
                if (perPosH !== false) {
                    modified = assignPlacement(entity, graphics, 'perPositionHeight', false) || modified;
                }
                if (graphics.height !== undefined) {
                    modified = assignPlacement(entity, graphics, 'height', undefined) || modified;
                }
                // Cesium GroundGeometryUpdater._isOnTerrain 仅依赖 !defined(height) && !defined(extrudedHeight) && !perPositionHeight；
                // 无 height 却设 heightReference 会触发 SDK 告警并为每个面挂载 TerrainOffsetProperty 地形监听。
                if (graphics.heightReference?.isConstant === false) continue;
                const hr = getConstantValue(graphics.heightReference);
                if (
                    graphics.heightReference !== undefined
                    && (hr === undefined || hr === Cesium.HeightReference.NONE || hr === HR)
                ) {
                    modified = assignPlacement(entity, graphics, 'heightReference', undefined) || modified;
                }
                continue;
            }
            if (graphics.heightReference?.isConstant === false) continue;
            const hr = getConstantValue(graphics.heightReference);
            if (hr === undefined || hr === Cesium.HeightReference.NONE) {
                modified = assignPlacement(entity, graphics, 'heightReference', HR) || modified;
            }
            // 无显式高度才会生成 GroundPrimitive，沿整片面随地形起伏。
            if ((hr === undefined || hr === Cesium.HeightReference.NONE || hr === HR) &&
                graphics.height !== undefined) {
                modified = assignPlacement(entity, graphics, 'height', undefined) || modified;
            }
        }
    }

    // ---- 模型图形：贴地 ----
    if (entity.model) {
        const hr = getConstantValue(entity.model.heightReference);
        if (hr === undefined || hr === Cesium.HeightReference.NONE) {
            modified = assignPlacement(entity, entity.model, 'heightReference', HR) || modified;
        }
    }

    return modified;
}

/**
 * 判定单个静态业务实体当前是否已处于贴地 / 相对地形稳态（纯只读）。
 * 供 vectorGroundStrategy 统计真实贴地终态 `grounded`，避免导入期已拉伸/已贴地的图层被误判为贴地失败。
 */
export function isEntityGrounded(Cesium: any, entity: any): boolean {
    if (!Cesium?.HeightReference || !entity) return false;
    if (
        entity.position?.isConstant === false ||
        entity.polyline?.positions?.isConstant === false ||
        entity.polygon?.hierarchy?.isConstant === false
    ) {
        return false;
    }
    const clampRef = Cesium.HeightReference.CLAMP_TO_GROUND;
    const relativeRef = Cesium.HeightReference.RELATIVE_TO_GROUND;
    const isTerrainRef = (ref: unknown) => ref === clampRef || ref === relativeRef;

    for (const marker of [entity.point, entity.billboard, entity.label, entity.model]) {
        if (marker && isTerrainRef(getConstantValue(marker.heightReference))) return true;
    }
    if (entity.polyline && getConstantValue(entity.polyline.clampToGround) === true) return true;

    for (const graphics of [entity.polygon, entity.corridor, entity.rectangle, entity.ellipse]) {
        if (!graphics) continue;
        if ([graphics.height, graphics.extrudedHeight, graphics.perPositionHeight]
            .some((property) => property?.isConstant === false)) continue;
        const extrusion = getConstantValue(graphics.extrudedHeight);
        const isExtruded = typeof extrusion === 'number' && Number.isFinite(extrusion);
        const perPosH = getConstantValue(graphics.perPositionHeight);
        if (isExtruded) {
            if (graphics === entity.polygon && perPosH === true) continue;
            if (
                isTerrainRef(getConstantValue(graphics.heightReference))
                && isTerrainRef(getConstantValue(graphics.extrudedHeightReference))
            ) {
                return true;
            }
            continue;
        }
        if (getConstantValue(graphics.height) === undefined && perPosH !== true) {
            return true;
        }
    }
    return false;
}

/**
 * 统一贴地入口：先判断地形是否开启，开启后对数据源全部实体施加贴地。
 * 供 CZML loader 调用（其余矢量格式由 DataSource.load 期 clampToGround 承担）；
 * 地形关闭时不动作，由 terrainProviderChanged 监听在切换后补贴地（幂等）。
 *
 * @param {Cesium.Viewer} viewer
 * @param {Cesium} Cesium - Cesium 命名空间
 * @param {Cesium.DataSource} dataSource - 已加载的矢量数据源
 * @returns {{ clamped: number, total: number, terrainEnabled: boolean }}
 *          clamped=实际修改的实体数；terrainEnabled=是否处于真实地形（未开启时 clamped=0）
 */
export function clampDataSourceToGround(viewer: any, Cesium: any, dataSource: any) {
    const terrainEnabled = isTerrainReady(viewer, Cesium);
    const entities = dataSource?.entities?.values;
    if (!terrainEnabled || !Array.isArray(entities)) {
        return { clamped: 0, total: Array.isArray(entities) ? entities.length : 0, terrainEnabled };
    }

    let clamped = 0;
    dataSource?.entities?.suspendEvents?.();
    try {
        for (const entity of entities) {
            if (clampEntityToGround(Cesium, entity)) clamped++;
        }
    } finally {
        dataSource?.entities?.resumeEvents?.();
    }
    return { clamped, total: entities.length, terrainEnabled: true };
}
