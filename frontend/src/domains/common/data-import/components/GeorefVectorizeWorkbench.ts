/**
 * 影像矢量化工作台组件实例层（与 GeorefVectorizeWorkbench.vue 物理分离）。
 */
import {
    computed,
    defineComponent,
    ref,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import {
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    FileText,
    ImagePlus,
    Loader2,
    Merge,
    Palette,
    Shapes,
    Sparkles,
    TriangleAlert,
    X,
} from '@lucide/vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { useLocale } from '@common/app/useLocale';
import type { GeorefVectorizeController } from '../composables/useGeorefVectorize';
import type { VectorizeSwatchGroup } from '../utils/georefVectorizeUtils';

const propDefine = {
    controller: { type: Object as PropType<GeorefVectorizeController>, required: true },
    disabled: { type: Boolean, default: false },
} as const;

export type GeorefVectorizeWorkbenchProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefVectorizeWorkbench',
    components: {
        CheckCircle2,
        ChevronDown,
        ChevronUp,
        FileText,
        ImagePlus,
        Loader2,
        Merge,
        Palette,
        Shapes,
        Sparkles,
        ThemedSelect,
        TriangleAlert,
        X,
    },
    props: propDefine,
    setup(props, ctx) {
        return new Instance(props as GeorefVectorizeWorkbenchProps, ctx as SetupContext);
    },
});

export class Instance {
    public t!: (key: string, params?: Record<string, any>) => string;
    public imageInput = ref<HTMLInputElement | null>(null);
    public sidecarInput = ref<HTMLInputElement | null>(null);

    constructor(
        private props: GeorefVectorizeWorkbenchProps,
        _ctx: SetupContext,
    ) {
        const { t } = useLocale();
        this.t = t;
    }

    get controller(): GeorefVectorizeController {
        return this.props.controller;
    }

    get disabled(): boolean {
        return Boolean(this.props.disabled);
    }

    public connectivityOptions = computed(() => [
        { value: 8, label: this.t('georef.vectorizeConn8') },
        { value: 4, label: this.t('georef.vectorizeConn4') },
    ]);

    public georefStatusText = computed(() => {
        const info = this.controller.inspectResult.value;
        if (!info) return '';
        if (info.georef_source === 'geotiff') return this.t('georef.vectorizeGeorefGeotiff');
        if (info.georef_source === 'embedded_png') return this.t('georef.vectorizeGeorefEmbedded');
        if (info.georef_source === 'sidecar') return this.t('georef.vectorizeGeorefSidecar');
        return this.t('georef.vectorizeGeorefMissing');
    });

    public pixelSizeLabel = computed(() => {
        const info = this.controller.inspectResult.value;
        if (!info || !info.has_georef || !Array.isArray(info.pixel_size_m)) return '';
        const dx = Number(info.pixel_size_m[0]);
        if (!Number.isFinite(dx) || dx <= 0) return '';
        return `~${dx.toFixed(2)} m/px`;
    });

    public advancedSummary = computed(() =>
        this.t('georef.vectorizeAdvancedSummary', {
            area: this.controller.minAreaM2.value,
            simplify: this.controller.simplifyPx.value,
            tol: this.controller.colorTolerance.value,
        }),
    );

    public openImagePicker = (): void => {
        this.imageInput.value?.click();
    };

    public openSidecarPicker = (): void => {
        this.sidecarInput.value?.click();
    };

    public onImageDragOver = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.imageDragging.value = true;
    };

    public onImageDragLeave = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.imageDragging.value = false;
    };

    public onImageDrop = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.imageDragging.value = false;
        this.controller.acceptImageFile(event.dataTransfer?.files?.[0]);
    };

    public onImageInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        this.controller.acceptImageFile(input.files?.[0]);
        input.value = '';
    };

    public onSidecarDragOver = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.sidecarDragging.value = true;
    };

    public onSidecarDragLeave = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.sidecarDragging.value = false;
    };

    public onSidecarDrop = (event: DragEvent): void => {
        event.preventDefault();
        this.controller.sidecarDragging.value = false;
        this.controller.acceptSidecarFile(event.dataTransfer?.files?.[0]);
    };

    public onSidecarInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        this.controller.acceptSidecarFile(input.files?.[0]);
        input.value = '';
    };

    public onRemoveImage = (): void => {
        this.controller.removeImage();
        if (this.imageInput.value) this.imageInput.value.value = '';
    };

    public onRemoveSidecar = (): void => {
        this.controller.removeSidecar();
        if (this.sidecarInput.value) this.sidecarInput.value.value = '';
    };

    public mergeOptionsFor = (groupId: string): Array<{ value: string; label: string }> =>
        this.controller.swatchGroups.value
            .filter((item) => item.id !== groupId)
            .map((item) => ({
                value: item.id,
                label: item.classCn || item.displayColor,
            }));

    public onMergeSelect = (sourceId: string, targetValue: string | number): void => {
        const targetId = String(targetValue || '');
        if (!targetId) return;
        this.controller.mergeGroupInto(sourceId, targetId);
    };

    public formatRatioPct = (ratio: number): string =>
        `${(Math.max(0, Number(ratio) || 0) * 100).toFixed(1)}%`;

    public ratioBarWidth = (group: VectorizeSwatchGroup): string =>
        `${Math.max(2, Math.min(100, (Number(group.totalRatio) || 0) * 100))}%`;

    public onConnectivityChange = (value: string | number): void => {
        this.controller.connectivity.value = Number(value) === 4 ? 4 : 8;
    };

    public onAlphaThresholdInput = (event: Event): void => {
        const raw = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(raw)) this.controller.alphaThreshold.value = Math.max(1, Math.min(255, Math.round(raw)));
    };

    public onClassCnInput = (id: string, event: Event): void => {
        this.controller.updateSwatchClassCn(id, (event.target as HTMLInputElement).value);
    };

    public onAlphaCnInput = (event: Event): void => {
        this.controller.setAlphaClassCn((event.target as HTMLInputElement).value);
    };

    public onAlphaIdInput = (event: Event): void => {
        this.controller.setAlphaClassId((event.target as HTMLInputElement).value);
    };

    public toggleAdvanced = (): void => {
        this.controller.advancedOpen.value = !this.controller.advancedOpen.value;
    };

    public onRunVectorize = (): void => {
        void this.controller.executeVectorize();
    };
}
