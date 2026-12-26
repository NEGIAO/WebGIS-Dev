import { ref, type Ref } from 'vue';
import type { useMessage } from '@common/shell/useMessage';
import { extractSidecarFromZipFile } from '@common/data-import/utils/georefTransfer';
import {
    formatGeorefFileSize,
    validateGeorefUploadFile,
    type GeorefUploadMode,
} from '../utils/georefPromptBuilder';

export interface GeorefDropzoneDeps {
    getRestoreMode: () => GeorefUploadMode;
    onImageAccepted: () => void;
    message: ReturnType<typeof useMessage>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefDropzone(deps: GeorefDropzoneDeps) {
    const editedFile: Ref<File | null> = ref(null);
    const sidecarFile: Ref<File | null> = ref(null);
    /** 当前 sidecar 是否来自本会话的导出自动回填（区别于用户手动选择） */
    const sidecarAutoFilled = ref(false);
    const imageDragging = ref(false);
    const sidecarDragging = ref(false);
    const fileError = ref('');
    const imageInput = ref<HTMLInputElement | null>(null);
    const sidecarInput = ref<HTMLInputElement | null>(null);

    /** 统一文件校验：按用途限制类型与体积；sidecar 支持直接投放步骤 1 导出的 .zip 自动解包。 */
    const acceptFile = async (kind: 'image' | 'sidecar', file: File | undefined): Promise<void> => {
        fileError.value = '';
        if (!file) return;
        const result = validateGeorefUploadFile({
            kind,
            file,
            restoreMode: deps.getRestoreMode(),
            t: deps.t,
        });
        if (!result.ok) {
            fileError.value = result.error;
            deps.message.error(result.error);
            return;
        }
        if (kind === 'image') {
            editedFile.value = file;
            deps.onImageAccepted();
            return;
        }
        if (/\.zip$/i.test(file.name)) {
            const extracted = await extractSidecarFromZipFile(file);
            if (!extracted) {
                const errMsg = deps.t('georef.errSidecarZipEmpty');
                fileError.value = errMsg;
                deps.message.error(errMsg);
                return;
            }
            sidecarFile.value = extracted;
            sidecarAutoFilled.value = false;
            deps.message.success(deps.t('georef.sidecarZipExtracted', { name: extracted.name }));
            return;
        }
        sidecarFile.value = file;
        sidecarAutoFilled.value = false;
    };

    const onDragOver = (event: DragEvent, kind: 'image' | 'sidecar'): void => {
        event.preventDefault();
        if (kind === 'image') imageDragging.value = true;
        else sidecarDragging.value = true;
    };

    const onDragLeave = (event: DragEvent, kind: 'image' | 'sidecar'): void => {
        event.preventDefault();
        if (kind === 'image') imageDragging.value = false;
        else sidecarDragging.value = false;
    };

    const onImageDrop = (event: DragEvent): void => {
        event.preventDefault();
        imageDragging.value = false;
        void acceptFile('image', event.dataTransfer?.files?.[0]);
    };

    const onSidecarDrop = (event: DragEvent): void => {
        event.preventDefault();
        sidecarDragging.value = false;
        void acceptFile('sidecar', event.dataTransfer?.files?.[0]);
    };

    const openImagePicker = (): void => {
        imageInput.value?.click();
    };

    const openSidecarPicker = (): void => {
        sidecarInput.value?.click();
    };

    const onImageInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        void acceptFile('image', input.files?.[0]);
    };

    const onSidecarInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        void acceptFile('sidecar', input.files?.[0]);
    };

    const removeImage = (): void => {
        editedFile.value = null;
        fileError.value = '';
        if (imageInput.value) imageInput.value.value = '';
    };

    const removeSidecar = (): void => {
        sidecarFile.value = null;
        sidecarAutoFilled.value = false;
        fileError.value = '';
        if (sidecarInput.value) sidecarInput.value.value = '';
    };

    return {
        editedFile,
        sidecarFile,
        sidecarAutoFilled,
        imageDragging,
        sidecarDragging,
        fileError,
        imageInput,
        sidecarInput,
        formatFileSize: formatGeorefFileSize,
        onDragOver,
        onDragLeave,
        onImageDrop,
        onSidecarDrop,
        openImagePicker,
        openSidecarPicker,
        onImageInput,
        onSidecarInput,
        removeImage,
        removeSidecar,
    };
}
