import { ref } from 'vue';
import {
    createUploadPayloadFromEntries,
    createUploadPayloadsFromFiles,
    type GisDispatchInput,
} from '@common/data-import/gisUploadPayload';
import { TOC_LAYER_DRAG_MIME } from '@common/layer-tree/protocol';
import { getTocLayerDragPayload } from '@common/layer-tree/dragPayload';

type WebkitDataTransferItem = DataTransferItem & {
    webkitGetAsEntry?: () => FileSystemEntry | null;
};

type GisDropZoneOptions = {
    onUpload?: (payload: GisDispatchInput) => void | Promise<void>;
    /**
     * TOC 图层跨引擎拖拽落点回调（仅地图容器提供；上传区不传时忽略图层拖拽）。
     * 只有 `canAcceptLayerDrop(layerId)` 放行的图层才会显示覆盖层并触发回调。
     */
    onLayerDrop?: (layerId: string) => void | Promise<void>;
    canAcceptLayerDrop?: (layerId: string) => boolean;
    /**
     * 人工指定的源坐标系（上传区下拉）。拖拽导入与点击上传走同一条管线，
     * 因此这里也必须透传，否则「拖到上传区」会静默退回自动识别。
     */
    getOverrideCrs?: () => string;
};

/** 当前拖拽是否携带 TOC 图层载荷（跨引擎拖拽） */
function hasTocLayerDrag(dataTransfer?: DataTransfer | null): boolean {
    if (!dataTransfer) return false;
    return Array.from(dataTransfer.types || []).includes(TOC_LAYER_DRAG_MIME);
}

/** 解析被拖拽的图层 id：优先内存载荷（dragover 也可用），回退 dataTransfer */
function resolveDraggedLayerId(dataTransfer?: DataTransfer | null): string {
    const payload = getTocLayerDragPayload();
    if (payload?.layerId) return payload.layerId;
    try {
        return String(dataTransfer?.getData?.(TOC_LAYER_DRAG_MIME) || '').trim();
    } catch {
        return '';
    }
}

/**
 * 判断当前拖拽是否包含本地文件/目录，避免普通 DOM 拖拽误触发导入提示。
 *
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {boolean}
 */
function hasFileItems(dataTransfer?: DataTransfer | null): boolean {
    if (!dataTransfer) return false;

    const items = Array.from(dataTransfer.items || []) as WebkitDataTransferItem[];
    if (items.some((item) => item?.kind === 'file')) return true;

    const types = Array.from(dataTransfer.types || []);
    if (types.includes('Files')) return true;

    return Boolean(dataTransfer.files?.length);
}

/**
 * 将拖拽数据转换为与 TOC 上传区完全一致的 GIS 导入载荷。
 * 优先保留 FileSystemEntry，以支持文件夹和 SHP 配套文件的递归读取；
 * 不支持 Entry API 的浏览器则回退为普通 FileList。
 *
 * @param {DataTransfer | null | undefined} dataTransfer
 * @returns {object | null}
 */
function createDropUploadPayload(
    dataTransfer?: DataTransfer | null,
    overrideCrs = '',
): GisDispatchInput | null {
    if (!dataTransfer) return null;

    const entryItems = (Array.from(dataTransfer.items || []) as WebkitDataTransferItem[])
        .filter((item) => item?.kind === 'file')
        .map((item) =>
            typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null,
        )
        .filter(Boolean);

    if (entryItems.length) {
        return createUploadPayloadFromEntries(entryItems, { overrideCrs });
    }

    const files = Array.from(dataTransfer.files || []);
    if (!files.length) return null;
    return createUploadPayloadsFromFiles(files, { overrideCrs });
}

/**
 * 通用 GIS 文件拖拽导入区。
 *
 * @param {object} options
 * @param {(payload: object) => void | Promise<void>} options.onUpload
 */
export function useGisDropZone({ onUpload, getOverrideCrs, onLayerDrop, canAcceptLayerDrop }: GisDropZoneOptions) {
    const isDragging = ref(false);
    /** 当前拖拽类型：file = 本地文件，layer = TOC 图层跨引擎拖拽 */
    const dragKind = ref<'file' | 'layer' | ''>('');

    function resolveDragKind(event: DragEvent): 'file' | 'layer' | '' {
        const transfer = event?.dataTransfer;
        if (hasFileItems(transfer)) return 'file';
        if (!onLayerDrop || !hasTocLayerDrag(transfer)) return '';
        const payload = getTocLayerDragPayload();
        if (payload) {
            if (!payload.convertible) return '';
            if (canAcceptLayerDrop && !canAcceptLayerDrop(payload.layerId)) return '';
        }
        return 'layer';
    }

    function handleDragEnter(event: DragEvent) {
        const kind = resolveDragKind(event);
        if (!kind) return;
        dragKind.value = kind;
        isDragging.value = true;
    }

    function handleDragOver(event: DragEvent) {
        const kind = resolveDragKind(event);
        if (!kind) return;
        dragKind.value = kind;
        isDragging.value = true;
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = 'copy';
        }
    }

    function handleDragLeave(event: DragEvent) {
        const currentTarget = event?.currentTarget;
        const relatedTarget = event?.relatedTarget;

        // 在拖拽经过容器内部子节点时，不关闭覆盖提示，避免闪烁。
        if (
            currentTarget instanceof Node &&
            relatedTarget instanceof Node &&
            currentTarget.contains(relatedTarget)
        ) {
            return;
        }

        isDragging.value = false;
        dragKind.value = '';
    }

    function handleDrop(event: DragEvent): GisDispatchInput | null {
        const kind = dragKind.value;
        isDragging.value = false;
        dragKind.value = '';

        // TOC 图层跨引擎拖拽：不落文件通道，交给落点容器做跨引擎导入
        if (onLayerDrop && (kind === 'layer' || hasTocLayerDrag(event?.dataTransfer))) {
            const layerId = resolveDraggedLayerId(event?.dataTransfer);
            if (!layerId) return null;
            if (canAcceptLayerDrop && !canAcceptLayerDrop(layerId)) return null;
            void onLayerDrop(layerId);
            return null;
        }

        const overrideCrs = String(getOverrideCrs?.() || '').trim();
        const payload = createDropUploadPayload(event?.dataTransfer, overrideCrs);
        if (!payload) return null;

        onUpload?.(payload);
        return payload;
    }

    return {
        isDragging,
        dragKind,
        handleDragEnter,
        handleDragOver,
        handleDragLeave,
        handleDrop,
    };
}

export { createDropUploadPayload, hasFileItems };
