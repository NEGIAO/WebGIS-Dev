/**
 * 步骤 3「分幅合并」UI 逻辑层（X.vue + X.ts 物理分离）。
 */
import { computed, defineComponent, ref, type ExtractPropTypes, type PropType } from 'vue';
import { Archive, CheckCircle2, FileJson, ImagePlus, Layers, Trash2, TriangleAlert, Upload, X } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import type { GeorefBlendMode } from '@/api/georefGrid';
import { GEOREF_BLEND_MODE_DEFS } from '../utils/georefGridUtils';
import type { GeorefGridRestoreController } from '../composables/useGeorefGridRestore';

const propDefine = {
    controller: { type: Object as PropType<GeorefGridRestoreController>, required: true },
    blendMode: { type: String as PropType<GeorefBlendMode>, required: true },
    disabled: { type: Boolean, default: false },
} as const;

export type GeorefGridRestoreBoxProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefGridRestoreBox',
    components: { Archive, CheckCircle2, FileJson, ImagePlus, Layers, Trash2, TriangleAlert, Upload, X },
    props: propDefine,
    emits: ['update:blend-mode'],
    setup(props, ctx) {
        return new Instance(props as GeorefGridRestoreBoxProps, ctx.emit);
    },
});

export class Instance {
    public t: (key: string, params?: Record<string, any>) => string;
    public manifestInputRef = ref<HTMLInputElement | null>(null);
    public imagesInputRef = ref<HTMLInputElement | null>(null);
    public readonly blendModes = GEOREF_BLEND_MODE_DEFS;

    constructor(
        private props: GeorefGridRestoreBoxProps,
        private emit: (event: 'update:blend-mode', value: GeorefBlendMode) => void,
    ) {
        this.t = useLocale().t;
    }

    public get controller(): GeorefGridRestoreController {
        return this.props.controller;
    }

    public get blendMode(): GeorefBlendMode {
        return this.props.blendMode;
    }

    public get disabled(): boolean {
        return this.props.disabled;
    }

    public gridStyle = computed(() => {
        const cols = this.props.controller.manifestData.value?.grid_cols || 2;
        return { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` };
    });

    public openManifestPicker = (): void => { this.manifestInputRef.value?.click(); };
    public openImagesPicker = (): void => { this.imagesInputRef.value?.click(); };

    public onManifestInput = (e: Event): void => {
        const file = (e.target as HTMLInputElement).files?.[0];
        void this.props.controller.acceptManifestFile(file);
    };

    public onManifestDrop = (e: DragEvent): void => {
        e.preventDefault();
        this.props.controller.draggingManifest.value = false;
        void this.props.controller.acceptManifestFile(e.dataTransfer?.files?.[0]);
    };

    public onImagesInput = (e: Event): void => {
        this.props.controller.addTileFiles((e.target as HTMLInputElement).files);
        (e.target as HTMLInputElement).value = '';
    };

    public onImagesDrop = (e: DragEvent): void => {
        e.preventDefault();
        this.props.controller.draggingImages.value = false;
        this.props.controller.addTileFiles(e.dataTransfer?.files);
    };

    public selectBlendMode = (mode: GeorefBlendMode): void => {
        this.emit('update:blend-mode', mode);
    };
}
