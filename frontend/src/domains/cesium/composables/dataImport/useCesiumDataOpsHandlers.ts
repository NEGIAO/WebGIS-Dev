/**
 * Cesium 数据导入/操作事件处理器（自 CesiumContainer 抽离，行为保持一致）。
 *
 * 职责：把 CesiumToolPanel / 拖拽导入 / GLTF 坐标弹窗发出的数据操作事件
 * 转发到 useCesiumDataImport 实例，容器组件仅做一次工厂装配。
 *
 * 依赖注入：
 * - dataImport：useCesiumDataImport 实例
 * - repositionTargetRef：当前待调整位置的模型（computed ref）
 * - getCesium：Cesium 运行时获取函数
 * - isComponentUnmounted：宿主组件卸载标记 getter（卸载后拒绝异步操作）
 */
import { setTilesetBrightness, setTilesetMaterialMode } from './dataSourceDisplay';

export function createCesiumDataOpsHandlers({
    dataImport,
    repositionTargetRef,
    getCesium,
    isComponentUnmounted,
}: {
    dataImport: any;
    repositionTargetRef?: any;
    getCesium: any;
    isComponentUnmounted: () => boolean;
}) {
    /** Return the pipeline receipt so callers can distinguish failure and partial imports. */
    async function handleDataImport({ files, overrideCrs = '', silent = false }: { files: FileList | File[]; overrideCrs?: string; silent?: boolean }) {
        if (isComponentUnmounted()) return;
        return dataImport.loadDataFiles(Array.from(files), { overrideCrs, silent });
    }

    /**
     * 移除单个已加载数据源
     * @param {{ id: string }} payload
     */
    function handleDataRemove({ id }: { id: string }) {
        dataImport.removeDataSource(id);
    }

    /**
     * 定位/缩放到指定数据源
     * @param {{ id: string }} payload
     */
    function handleDataFlyTo({ id }: { id: string }) {
        dataImport.flyToDataSource(id);
    }

    /** 清除所有已加载数据源 */
    function handleDataClearAll() {
        dataImport.clearAllDataSources();
    }

    /**
     * 调整 GLTF 模型位置
     * @param {{ id: string }} payload
     */
    function handleDataReposition({ id }: { id: string }) {
        dataImport.startGltfReposition(id);
    }

    /** 拉伸 GeoTIFF 单波段到高程 */
    async function handleDataStretchHeight({ id }: { id: string }) {
        if (isComponentUnmounted()) return;
        try {
            await dataImport.stretchRasterToHeight(id);
        } catch {
            // stretchRasterToHeight 内部已通过 message 提示
        }
    }

    /** 手动设置 3D Tiles 贴地高度（滑杆） */
    function handleDataSetHeight({ id, height }: { id: string; height: number }) {
        if (isComponentUnmounted()) return;
        dataImport.setTilesetHeight(id, height);
    }

    /**
     * 加载样例数据。
     * @param {Object} [payload]
     * @param {string} [payload.type] - 'city' | 'ion' | 'i3s'
     */
    async function handleImportTilesetSample(payload: any) {
        if (isComponentUnmounted()) return;
        const type = payload?.type || 'city';
        if (type === 'ion') {
            return dataImport.loadSampleIonTileset();
        } else if (type === 'i3s') {
            return dataImport.loadSampleI3sTileset();
        } else if (type === 'discreteLOD') {
            return dataImport.loadSampleDiscreteLODTileset();
        } else if (type === 'drone' || type === 'baimo') {
            return dataImport.loadSampleBaimoTileset();
        } else if (type === 'player' || type === 'gxu') {
            return dataImport.loadSamplePlayerModel();
        } else if (type === 'henuJinming') {
            return dataImport.loadSampleHenuJinmingTileset();
        } else {
            return dataImport.loadSampleTileset();
        }
    }

    /**
     * 切换 3D Tiles 或拉伸合批建筑图层的材质模式（保留当前透明度，互不覆盖）
     */
    function handleDataSetMaterial({ id, mode }: { id: string; mode: string }) {
        if (isComponentUnmounted()) return;
        const CesiumRuntime = getCesium();
        if (!CesiumRuntime) return;
        const record = dataImport.loadedDataSources.value.find((ds: any) => ds.id === id);
        if (!record) return;
        if (typeof record.buildingBatch?.setMaterialMode === 'function') {
            record.buildingBatch.setMaterialMode(mode);
            record.materialMode = mode;
            dataImport.getViewer?.()?.scene?.requestRender?.();
            return;
        }
        if (record.type !== '3dtiles') return;
        setTilesetMaterialMode(CesiumRuntime, record, mode);
        record.materialMode = mode;
        // tileset.style 直改不经 Cesium 自动触发通道，按需渲染模式下补一帧（连续模式无害）
        dataImport.getViewer?.()?.scene?.requestRender?.();
    }

    /**
     * 调整 3D Tiles 环境光亮度系数（主要影响保留原始 PBR 材质的模型）
     */
    function handleDataSetBrightness({ id, brightness }: { id: string; brightness: number }) {
        if (isComponentUnmounted()) return;
        const CesiumRuntime = getCesium();
        if (!CesiumRuntime) return;
        const record = dataImport.loadedDataSources.value.find((ds: any) => ds.id === id);
        if (!record || record.type !== '3dtiles') return;
        const rawBrightness = Number(brightness);
        const next = Math.min(4, Math.max(0.2, Number.isFinite(rawBrightness) ? rawBrightness : 1));
        setTilesetBrightness(CesiumRuntime, record, next);
        record.brightness = next;
        dataImport.getViewer?.()?.scene?.requestRender?.();
    }

    /**
     * 打开文件选择器选择 3D Tiles ZIP 包
     * 选中后通过 loadDataFiles 自动路由到 loadTilesetFromZip
     * 注意：input 必须挂载到 DOM 中才能可靠触发 click 事件
     */
    function handleImportTilesetZip() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zip';
        input.style.display = 'none';
        document.body.appendChild(input);

        let focusTimer: ReturnType<typeof setTimeout> | null = null;

        /** 清理 DOM 中的 input 元素、focus 监听与定时器 */
        function cleanup() {
            window.removeEventListener('focus', onFocus);
            if (focusTimer !== null) {
                clearTimeout(focusTimer);
                focusTimer = null;
            }
            if (input.parentNode) {
                document.body.removeChild(input);
            }
        }

        input.onchange = async (e) => {
            cleanup();
            // onchange 事件目标为文件 input，需收窄到 HTMLInputElement 才能读取 files
            const file = (e.target as HTMLInputElement | null)?.files?.[0];
            if (!file) return;
            await dataImport.loadDataFiles([file]);
        };

        // 用户取消选择：通过 window focus 事件检测
        const onFocus = () => {
            window.removeEventListener('focus', onFocus);
            focusTimer = setTimeout(() => {
                focusTimer = null;
                if (!input.files || input.files.length === 0) {
                    cleanup();
                }
            }, 300);
        };
        window.addEventListener('focus', onFocus);

        input.click();
    }

    /**
     * 打开系统目录选择器，选取 3D Tiles 文件夹
     * 使用 File System Access API（showDirectoryPicker）
     */
    async function handleImportTilesetFolder() {
        return dataImport.importTilesetFromDirectory();
    }

    /**
     * GLTF 坐标弹窗确认回调
     * 同时处理：首次导入坐标确认（pendingGltfFile）和已加载模型位置调整（repositionTarget）
     * @param {{ lng: number, lat: number, height: number }} coords
     */
    async function handleGltfCoordConfirm(coords: any) {
        if (isComponentUnmounted()) return;
        try {
            if (repositionTargetRef.value) {
                await dataImport.confirmGltfReposition(coords);
            } else {
                await dataImport.loadGltfWithUserCoords(coords);
            }
        } catch (error) {
            // Validation stays inline in the coordinate dialog; the import remains pending.
            dataImport.gltfLoadError.value = error instanceof Error ? error.message : String(error);
        }
    }

    /** GLTF 坐标弹窗取消回调 */
    function handleGltfCoordCancel() {
        if (repositionTargetRef.value) {
            dataImport.cancelGltfReposition();
        } else {
            dataImport.cancelPendingGltf();
        }
    }

    return {
        handleDataImport,
        handleDataRemove,
        handleDataFlyTo,
        handleDataClearAll,
        handleDataReposition,
        handleDataStretchHeight,
        handleDataSetHeight,
        handleImportTilesetSample,
        handleDataSetMaterial,
        handleDataSetBrightness,
        handleImportTilesetZip,
        handleImportTilesetFolder,
        handleGltfCoordConfirm,
        handleGltfCoordCancel,
    };
}
