import { ownImportBlob, importSignal, importContext } from '../cesiumImportResources';
import type { ImportContext } from '@common/data-import/pipeline';
import { createModelImportResource } from './modelResource';
import { readImportJson } from '@common/data-import/jsonReader';
/**
 * gltfLoader.ts
 * GLTF/GLB 三维模型加载器
 *
 * 功能：加载 GLTF/GLB 到 Cesium，提取嵌入坐标，自动放置无坐标模型。
 * 贴地：Cesium Model + heightReference=CLAMP_TO_GROUND（官方机制，
 * Cesium 内部采样地表并随地形切换自动跟随）。
 */

import { getExtension, createBlobUrl, revokeBlobUrl } from './utils';
import { isViewerAlive } from '../../../utils/viewerGuard';

/**
 * 加载 GLTF/GLB 三维模型到 Cesium
 *
 * 流程：
 * 1. 读取文件转为 Blob URL
 * 2. 尝试从模型中提取嵌入坐标（CESIUM_RTC 扩展或 asset.extras）
 * 3. 如无嵌入坐标 → 尝试自动放置到相机视野中心 + 地形采样
 * 4. 自动放置失败 → 返回 { needsCoordInput: true }，由调用方弹窗收集坐标
 */
/** loadGLTF 装配上下文（由 useCesiumDataImport 注入） */
export interface GltfLoaderCtx {
    /** 地形采样器（loadGLTF 贴地采样可选依赖） */
    heightSampler?: any;
    file: any;
    getCesium: any;
    getViewer: any;
    loadedDataSources: any;
    message: any;
    nextId: any;
}

export async function loadGLTF({ file, getCesium, getViewer, message, loadedDataSources, nextId }: GltfLoaderCtx): Promise<any> {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');

    const blobUrl = ownImportBlob(getViewer, createBlobUrl(file));
    const context = importContext(getViewer);
    context?.reportProgress({ stage: 'parsing', message: '正在读取模型坐标信息…' });
    await context?.yieldToMain();

    let embeddedCoords: any = null;
    try {
        embeddedCoords = await extractGlbEmbeddedCoords(file, getCesium, context?.signal);
    } catch (e) {
        console.warn('[CesiumDataImport] GLTF 坐标提取失败:', e);
    }

    let coords;
    if (embeddedCoords) {
        // 贴地由 Entity heightReference 官方机制承担，无需手动采样：
        // - 语义高度 > 0 → RELATIVE_TO_GROUND（高度解释为离地高，随地形切换跟随）
        // - 否则 → CLAMP_TO_GROUND（模型原点贴合地表）
        coords = embeddedCoords;
    } else {
        coords = await getAutoPlaceCoords(viewer, Cesium);
        if (!coords) {
            return { needsCoordInput: true, file, blobUrl };
        }
    }

    try {
        const model = await loadGltfWithCoords(Cesium, viewer, blobUrl, file.name, coords, importSignal(getViewer), context);
        const id = `gltf_${++nextId.current}`;

        const isEllipsoidal = coords?.heightSemantics === 'ellipsoidal';
        const initialOffset = isEllipsoidal ? 0 : Math.max(0, Number(coords?.height) || 0);
        const record = {
            id,
            name: file.name,
            type: 'gltf',
            entity: model,
            blobUrl,
            position: { ...coords },
            // 高程滑杆的初值与 reset 基准：导入时的语义高度（0 = 贴地）
            modelHeightOffset: initialOffset,
            modelBaseHeight: initialOffset,
        };
        loadedDataSources.value = [...loadedDataSources.value, record];

        if (!embeddedCoords) {
            message.success(
                `3D 模型 "${file.name}" 已放置在相机视野中心 (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}, 海拔 ${coords.height.toFixed(1)}m)`,
            );
        } else {
            message.success(
                `3D 模型 "${file.name}" 加载成功 (${coords.lng.toFixed(4)}, ${coords.lat.toFixed(4)}, ${coords.height.toFixed(1)}m)`,
            );
        }
        return record;
    } catch (error) {
        revokeBlobUrl(blobUrl);
        throw error;
    }
}

/**
 * 按远程 URL 加载 GLTF/GLB（不下载为本地 File）。
 *
 * 说明：
 * - Cesium Model.fromGltfAsync 可直接加载 https URL，无需先转 Blob。
 * - 远程大模型不整包下载做坐标提取；无可靠嵌入坐标时自动放到相机视野中心。
 * - 跨域失败由调用方 message 提示（需源站允许 CORS，或改走同源/后端代理）。
 *
 * @param {Object} p
 * @param {string} p.url - 远程 .glb / .gltf 地址
 * @param {string} [p.name] - 显示名
 */
export interface GltfUrlLoaderCtx {
    url: string;
    name?: string;
    getCesium: () => any;
    getViewer: () => any;
    message?: any;
    loadedDataSources: { value: any[] };
    nextId?: { current: number };
}

export async function loadGltfFromUrl({
    url,
    name,
    getCesium,
    getViewer,
    message,
    loadedDataSources,
    nextId,
}: GltfUrlLoaderCtx) {
    const Cesium = getCesium();
    const viewer = getViewer();
    if (!Cesium || !viewer) throw new Error('Cesium 未初始化');
    if (!loadedDataSources?.value) throw new Error('数据源列表未就绪');
    const idCounter = nextId && typeof nextId.current === 'number' ? nextId : { current: 0 };

    const trimmed = String(url || '').trim();
    if (!trimmed) throw new Error('GLB URL 为空');
    if (!/^https?:\/\//i.test(trimmed)) throw new Error('GLB 需要完整的 http(s) 直链');

    const displayName = name || trimmed.split('/').pop()?.split('?')[0] || 'remote-glb';
    const coords = await getAutoPlaceCoords(viewer, Cesium);
    if (!coords) {
        throw new Error('无法确定模型放置位置（请先将相机对准目标区域）');
    }

    const context = importContext(getViewer);
    const resource = context ? createModelImportResource(Cesium, trimmed, context) : trimmed;
    const model = await loadGltfWithCoords(Cesium, viewer, resource, displayName, coords, importSignal(getViewer), context);
    if (!isViewerAlive(viewer)) return null;
    const id = `gltf_${++idCounter.current}`;
    // 与本地 File 导入同一 record 契约：type='gltf' → TOC 显隐/透明度/定位/重定位/移除全链路可用
    // blobUrl 仅本地 Blob 使用；远程用 sourceUrl（confirmGltfReposition 会优先 sourceUrl）
    const record = {
        id,
        name: displayName,
        type: 'gltf',
        entity: model,
        blobUrl: null,
        sourceUrl: trimmed,
        position: { ...coords },
        // 高程滑杆的初值与 reset 基准：导入时的语义高度（0 = 贴地）
        modelHeightOffset: Math.max(0, Number(coords?.height) || 0),
        modelBaseHeight: Math.max(0, Number(coords?.height) || 0),
        visible: true,
        opacity: 1,
    };
    loadedDataSources.value = [...loadedDataSources.value, record];

    try {
        const pos = Cesium.Cartesian3.fromDegrees(coords.lng, coords.lat, coords.height + 800);
        viewer.camera.flyTo({
            destination: pos,
            orientation: {
                heading: 0,
                pitch: Cesium.Math.toRadians(-40),
                roll: 0,
            },
            duration: 1.5,
        });
    } catch (e) {
        console.warn('[CesiumDataImport] 远程 GLB 飞行定位失败:', e);
    }
    try { viewer.scene.requestRender?.(); } catch { /* ignore */ }

    message?.success?.(
        `远程模型 "${displayName}" 已加载并放置在 (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`,
    );
    return record;
}

/**
 * 按坐标创建可观察真实就绪状态的 Cesium Model 图元
 *
 * 贴地（官方机制，Cesium 内部采样地表、切换地形自动跟随）：
 * - coords.height > 0 → RELATIVE_TO_GROUND：嵌入语义高度解释为离地高，保留数据意图，
 *   同时规避 CLAMP_TO_GROUND 把模型原点钉死在地表导致的"半截入土"问题；
 * - 否则 → CLAMP_TO_GROUND：模型原点贴合当前地形面。
 * 姿态：默认 ENU 局部系（east-north-up），与模型管理器及 cesium-skills demo 一致。
 */
export interface GltfPlacementCoords {
    lng: number;
    lat: number;
    height?: number;
    heightSemantics?: string;
}

export async function loadGltfWithCoords(
    Cesium: any,
    viewer: any,
    blobUrl: string | object,
    name: string,
    coords: GltfPlacementCoords,
    signal?: AbortSignal,
    context?: ImportContext,
) {
    const { lng, lat } = coords;

    const isEllipsoidal = coords?.heightSemantics === 'ellipsoidal';
    // 当带有绝对椭球高程（如 CESIUM_RTC 或地固矩阵）：
    // 若开启了贴地/地面模型，使用 CLAMP_TO_GROUND，避免把绝对海拔（如 400m）
    // 误作为 RELATIVE_TO_GROUND 的离地偏移叠加上去，导致模型悬浮于高空；
    // 仅当用户显式指定相对高度（非绝对椭球高）且 > 0 时才使用 RELATIVE_TO_GROUND。
    const rawHeight = coords.height;
    const semanticHeight = (!isEllipsoidal && typeof rawHeight === 'number' && Number.isFinite(rawHeight)) ? rawHeight : 0;
    const heightReference = semanticHeight > 0
        ? Cesium.HeightReference.RELATIVE_TO_GROUND
        : Cesium.HeightReference.CLAMP_TO_GROUND;

    const position = Cesium.Cartesian3.fromDegrees(lng, lat, Math.max(0, semanticHeight));
    const headingPitchRoll = new Cesium.HeadingPitchRoll(0, 0, 0);
    // 默认 ENU 固定系，不再沿用 ('north','west') 旧约定，避免与模型管理器朝向分叉
    const orientation = Cesium.Transforms.headingPitchRollQuaternion(position, headingPitchRoll);

    const modelMatrix = Cesium.Matrix4.fromTranslationQuaternionRotationScale(position, orientation, new Cesium.Cartesian3(1, 1, 1));
    context?.reportProgress({ stage: 'preparing', message: '正在初始化模型…' });
    await context?.yieldToMain();
    const model = await Cesium.Model.fromGltfAsync({
        url: blobUrl, modelMatrix, scene: viewer.scene, heightReference,
        incrementallyLoadTextures: false,
        asynchronous: true,
        releaseGltfJson: true,
    });
    if (signal?.aborted) { if (!model.isDestroyed?.()) model.destroy(); throw signal.reason || new DOMException('已取消', 'AbortError'); }
    model.name = name;
    viewer.scene.primitives.add(model);
    try {
        context?.reportProgress({ stage: 'preparing', message: '正在解码模型与纹理并准备首次渲染…' });
        await waitForModelReady(model, viewer, signal);
        return model;
    } catch (error) {
        viewer.scene.primitives.remove(model);
        if (!model.isDestroyed?.()) model.destroy();
        throw error;
    }
}

/** Await the public renderer readiness/error events instead of treating Entity creation as success. */
export function waitForModelReady(model: any, viewer: any, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason || new DOMException('已取消', 'AbortError'));
    if (!isViewerAlive(viewer)) return Promise.reject(new Error('Viewer destroyed while waiting for model ready'));
    if (model.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const cleanups: Array<() => void> = [];
        let settled = false;
        const finish = (error?: unknown) => {
            if (settled) return;
            settled = true;
            cleanups.splice(0).forEach((cleanup) => cleanup());
            if (error) reject(error); else resolve();
        };
        cleanups.push(model.readyEvent.addEventListener(() => finish()));
        cleanups.push(model.errorEvent.addEventListener((error: unknown) => finish(error)));
        const abort = () => finish(signal?.reason || new DOMException('已取消', 'AbortError'));
        signal?.addEventListener('abort', abort, { once: true });
        cleanups.push(() => signal?.removeEventListener('abort', abort));
        const destroyTimer = setInterval(() => {
            if (!isViewerAlive(viewer)) {
                finish(new Error('Viewer destroyed while waiting for model ready'));
            }
        }, 250);
        cleanups.push(() => clearInterval(destroyTimer));
        // GPU uploads can require several render frames under requestRenderMode.
        const offRender = viewer.scene.postRender?.addEventListener(() => {
            if (!isViewerAlive(viewer)) {
                finish(new Error('Viewer destroyed while waiting for model ready'));
                return;
            }
            if (!model.ready) viewer.scene.requestRender?.();
        });
        if (offRender) cleanups.push(offRender);
        viewer.scene.requestRender?.();
        if (model.ready) finish();
    });
}

/**
 * 从 GLTF/GLB 文件中提取嵌入的地理坐标
 *
 * 支持的坐标来源（按优先级）：
 * 1. CESIUM_RTC 扩展
 * 2. asset.extras 自定义坐标
 * 3. 首个 node 的 matrix 平移分量（地固坐标）
 */
export async function extractGlbEmbeddedCoords(
    file: Blob & { name?: string },
    getCesium: () => any,
    signal?: AbortSignal,
) {
    const ext = getExtension(file.name || '');
    let json;

    if (ext === 'gltf') {
        json = await readImportJson(file, { signal });
    } else {
        // Coordinate metadata lives before BIN data: do not copy the entire model into JS memory.
        const header = await file.slice(0, 20).arrayBuffer();
        if (header.byteLength < 20) return null;
        const view = new DataView(header);
        if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(16, true) !== 0x4e4f534a) return null;
        const length = view.getUint32(12, true);
        if (length > file.size - 20) return null;
        try { json = await readImportJson(file.slice(20, 20 + length), { signal }); }
        catch { return null; }
    }

    if (!json) return null;

    // 1) CESIUM_RTC 扩展
    if (json.extensionsUsed?.includes('CESIUM_RTC') && json.extensions?.CESIUM_RTC?.center) {
        const center = json.extensions.CESIUM_RTC.center;
        if (center.length >= 3) {
            const Cesium = getCesium();
            if (Cesium) {
                const cartesian = new Cesium.Cartesian3(center[0], center[1], center[2]);
                const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
                if (cartographic) {
                    return {
                        lng: Cesium.Math.toDegrees(cartographic.longitude),
                        lat: Cesium.Math.toDegrees(cartographic.latitude),
                        height: cartographic.height,
                        heightSemantics: 'ellipsoidal',
                    };
                }
            }
        }
    }

    // 2) asset.extras 自定义坐标
    const extras = json.asset?.extras;
    if (extras) {
        const lng = extras.longitude ?? extras.lng;
        const lat = extras.latitude ?? extras.lat;
        const height = extras.height ?? extras.altitude ?? extras.alt ?? 0;

        if (lng != null && lat != null) {
            return { lng: Number(lng), lat: Number(lat), height: Number(height) };
        }
    }

    // 3) node matrix 平移分量（地固坐标）
    if (json.nodes?.length > 0 && json.nodes[0].matrix) {
        const matrix = json.nodes[0].matrix;
        if (matrix.length >= 16) {
            const tx = matrix[12];
            const ty = matrix[13];
            const tz = matrix[14];

            if (Math.abs(tx) > 100000 || Math.abs(ty) > 100000) {
                const Cesium = getCesium();
                if (Cesium) {
                    try {
                        const cartesian = new Cesium.Cartesian3(tx, ty, tz);
                        const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
                        if (cartographic) {
                            return {
                                lng: Cesium.Math.toDegrees(cartographic.longitude),
                                lat: Cesium.Math.toDegrees(cartographic.latitude),
                                height: cartographic.height,
                                heightSemantics: 'ellipsoidal',
                            };
                        }
                    } catch { /* 转换失败，忽略 */ }
                }
            }
        }
    }

    return null;
}

/**
 * 解析 GLB 二进制文件的 JSON chunk
 * GLB 格式：12 字节头 | JSON chunk（长度 + 类型 + 数据）| 可选 BIN chunk
 */
export function parseGlbJsonChunk(buffer: any) {
    if (buffer.byteLength < 20) return null;

    const headerView = new DataView(buffer);
    if (headerView.getUint32(0, true) !== 0x46546c67) return null;

    const jsonChunkLength = headerView.getUint32(12, true);
    if (headerView.getUint32(16, true) !== 0x4e4f534a) return null;
    if (jsonChunkLength > buffer.byteLength - 20) return null;

    const jsonBytes = new Uint8Array(buffer, 20, jsonChunkLength);
    const jsonText = new TextDecoder().decode(jsonBytes);

    try {
        return JSON.parse(jsonText);
    } catch {
        return null;
    }
}

/**
 * 自动获取相机视野中心的地面位置（含地形高度）
 * 用于 GLTF 无嵌入坐标时的自动放置
 */
export async function getAutoPlaceCoords(viewer: any, Cesium: any) {
    try {
        const center = new Cesium.Cartesian2(
            viewer.canvas.clientWidth / 2,
            viewer.canvas.clientHeight / 2,
        );

        let cartesian;
        if (viewer.scene.pickPositionSupported) {
            cartesian = viewer.scene.pickPosition(center);
        }
        if (!cartesian) {
            cartesian = viewer.camera.pickEllipsoid(center, viewer.scene.globe.ellipsoid);
        }
        if (!cartesian) {
            if (!viewer?.camera?.positionWC) return null;
            const camCarto = Cesium.Cartographic.fromCartesian(viewer.camera.positionWC);
            if (!camCarto) return null;
            cartesian = Cesium.Cartesian3.fromRadians(camCarto.longitude, camCarto.latitude, 0);
        }

        if (!cartesian) return null;
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        if (!carto) return null;
        const lng = Cesium.Math.toDegrees(carto.longitude);
        const lat = Cesium.Math.toDegrees(carto.latitude);

        // 高度无需采样：Entity 贴地（CLAMP_TO_GROUND）由 Cesium 自动落到地表
        return { lng, lat, height: 0 };
    } catch (e) {
        console.warn('[CesiumDataImport] 自动定位失败:', e);
        return null;
    }
}

/**
 * 调整 GLTF 模型相对地形的高度偏移（TOC 高程滑杆 / 「贴合地形」）。
 *
 * 为什么需要它：CLAMP_TO_GROUND 把**模型原点**钉在地表，
 * 若 GLB 原点位于几何中心（不少建模工具导出如此），模型会「半截入土」；
 * 而 RELATIVE_TO_GROUND + offset 既保留随地形起伏跟随的能力，又能整体抬升。
 *
 * @param {object} Cesium Cesium 命名空间
 * @param {object} record loadedDataSources 记录（entity 为 Entity）
 * @param {number|null} meters 相对地形的高度偏移；传 null 表示复位为 CLAMP_TO_GROUND
 * @returns {boolean} 是否受理（句柄非 Entity/ModelGraphics 时 false）
 */
/**
 * 设置 glTF / GLB 的离地高度（米）。
 *
 * **关键事实**：Cesium `ModelGraphics` 没有 `height` 属性——1.146 构建中该类仅有
 * `heightReference` / `heightReferenceSubscription`，不存在 `height` / `heightSubscription`
 * （可在 `public/cesium/Cesium.js` 中核对）。历史实现写 `entity.model.height = offset`
 * 属于**静默无效赋值**：对象上凭空多出一个非 schema 字段，Cesium 从不读取它，
 * 于是「GLB 高程滑杆拖动无任何反应」。
 *
 * 正确做法：把高度写进 **position 的 z 分量**，由 `heightReference` 解释其语义：
 * - `RELATIVE_TO_GROUND` → z 视为「离地高度」，随地形起伏跟随（滑杆可整体抬升）；
 * - `CLAMP_TO_GROUND` → z 被忽略，模型原点贴地（导入时语义高度为 0 的原始状态）。
 *
 * @param {object} Cesium Cesium 命名空间
 * @param {object} record 导入记录（就地写 modelHeightOffset / modelBaseHeight）
 * @param {number|null} meters 目标离地高度（米）；null = 恢复导入时的原始高度
 * @returns {boolean} 是否生效（句柄缺失 / 位置不可解析时 false）
 */
export function setModelHeightOffset(
    Cesium: any,
    record: any,
    meters: number | null | undefined,
): boolean {
    const entity = record?.entity;
    if (!Cesium || !entity) return false;

    if (!entity.model && entity.modelMatrix && record.position) {
        const reset = meters === null || meters === undefined;
        const target = reset ? Number(record.modelBaseHeight) || 0 : Number(meters);
        if (!Number.isFinite(target)) return false;
        const position = Cesium.Cartesian3.fromDegrees(record.position.lng, record.position.lat, target);
        entity.modelMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(position);
        entity.heightReference = reset && target === 0 ? Cesium.HeightReference.CLAMP_TO_GROUND : Cesium.HeightReference.RELATIVE_TO_GROUND;
        record.modelHeightOffset = target;
        return true;
    }
    if (!entity.model || !entity.position) return false;

    const time = Cesium.JulianDate?.now?.() ?? new Cesium.JulianDate();
    const current = entity.position.getValue?.(time) || entity.position;
    const carto = current ? Cesium.Cartographic.fromCartesian(current) : null;
    if (!carto) return false;

    // 首次调用时把「导入时的原始高度」记为基准（自愈式：无需改 3 条加载路径）。
    // 后续 reset 恢复到此值，避免把语义高度 50 m 的模型重置到 0。
    if (!Number.isFinite(Number(record.modelBaseHeight))) {
        record.modelBaseHeight = Math.max(0, Number(carto.height) || 0);
    }
    const base = Number(record.modelBaseHeight) || 0;

    const reset = meters === null || meters === undefined;
    // 保留负值：能力表 offsetRange 允许 −20（让模型微微下沉坐进地面），
    // 负 z 配 RELATIVE_TO_GROUND 由 Cesium 正常解释为「地表以下」。
    const raw = Number(meters);
    const target = reset ? base : (Number.isFinite(raw) ? raw : 0);

    // target=0 且非 reset：用 RELATIVE_TO_GROUND + z=0，等价贴地但保留「可再抬升」语义；
    // reset 且原始高度为 0：回到 CLAMP_TO_GROUND，与导入时完全一致。
    entity.model.heightReference = (target > 0 || !reset)
        ? Cesium.HeightReference.RELATIVE_TO_GROUND
        : Cesium.HeightReference.CLAMP_TO_GROUND;

    entity.position = Cesium.Cartesian3.fromRadians(carto.longitude, carto.latitude, target);
    record.modelHeightOffset = target;
    return true;
}
