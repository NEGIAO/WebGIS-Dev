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
    FileText,
    HardDrive,
    ImagePlus,
    LayoutGrid,
    Loader2,
    Merge,
    Palette,
    Pipette,
    Plus,
    Shapes,
    SlidersHorizontal,
    Sparkles,
    Trash2,
    TriangleAlert,
    X,
} from '@lucide/vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { useLocale } from '@common/app/useLocale';
import type {
    GeorefVectorizeController,
    StagedVectorizeSource,
} from '../composables/useGeorefVectorize';
import { hexToRgbText, type VectorizeSwatchGroup } from '../utils/georefVectorizeUtils';

type WorkbenchEmits = ['use-staged', 'clear-staged'];

const propDefine = {
    controller: { type: Object as PropType<GeorefVectorizeController>, required: true },
    disabled: { type: Boolean, default: false },
    hideActionBar: { type: Boolean, default: false },
    availableStagedRaster: {
        type: Object as PropType<StagedVectorizeSource | null>,
        default: null,
    },
} as const;

export type GeorefVectorizeWorkbenchProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefVectorizeWorkbench',
    components: {
        AccordionCard,
        CheckCircle2,
        FileText,
        HardDrive,
        ImagePlus,
        LayoutGrid,
        Loader2,
        Merge,
        Palette,
        Pipette,
        Plus,
        Shapes,
        SlidersHorizontal,
        Sparkles,
        ThemedSelect,
        Trash2,
        TriangleAlert,
        X,
    },
    props: propDefine,
    emits: ['use-staged', 'clear-staged'],
    setup(props, ctx) {
        return new Instance(props as GeorefVectorizeWorkbenchProps, ctx as SetupContext<WorkbenchEmits>);
    },
});

export class Instance {
    public t!: (key: string, params?: Record<string, any>) => string;
    public imageInput = ref<HTMLInputElement | null>(null);
    public sidecarInput = ref<HTMLInputElement | null>(null);
    private emit: SetupContext<WorkbenchEmits>['emit'];

    constructor(
        private props: GeorefVectorizeWorkbenchProps,
        ctx: SetupContext<WorkbenchEmits>,
    ) {
        this.emit = ctx.emit;
        const { t } = useLocale();
        this.t = t;
    }

    get controller(): GeorefVectorizeController {
        return this.props.controller;
    }

    get disabled(): boolean {
        return Boolean(this.props.disabled);
    }

    get hideActionBar(): boolean {
        return Boolean(this.props.hideActionBar);
    }

    get availableStagedRaster(): StagedVectorizeSource | null {
        return this.props.availableStagedRaster ?? null;
    }

    public hasReusableStagedRaster = computed(() =>
        Boolean(
            this.props.availableStagedRaster
            && this.controller.stagedRaster.value?.rasterId !== this.props.availableStagedRaster.rasterId,
        ),
    );

    public connectivityOptions = computed(() => [
        { value: 8, label: this.t('georef.vectorizeConn8') },
        { value: 4, label: this.t('georef.vectorizeConn4') },
    ]);

    public borderExpandOptions = computed(() => [
        { value: 0, label: '0 px' },
        { value: 1, label: '1 px' },
        { value: 2, label: '2 px' },
        { value: 3, label: '3 px' },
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

    public parcelCandidatePct = computed(() => {
        const ratio = Number(this.controller.inspectResult.value?.parcel_candidate_ratio ?? 0);
        return Math.round(Math.max(0, Math.min(1, ratio)) * 100);
    });

    public advancedSummary = computed(() =>
        this.t('georef.vectorizeAdvancedSummary', {
            area: this.controller.minAreaM2.value,
            simplify: this.controller.simplifyPx.value,
            tol: this.controller.colorTolerance.value,
        }),
    );

    public rgbHintText = (hex: string): string => hexToRgbText(hex);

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
        void this.controller.acceptSidecarFile(event.dataTransfer?.files?.[0]);
    };

    public onSidecarInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        void this.controller.acceptSidecarFile(input.files?.[0]);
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

    public onBorderExpandChange = (value: string | number): void => {
        const num = Number(value);
        this.controller.parcelBorderExpandPx.value = Number.isFinite(num)
            ? Math.max(0, Math.min(4, Math.round(num)))
            : 1;
    };

    public onAlphaThresholdInput = (event: Event): void => {
        const raw = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(raw)) this.controller.alphaThreshold.value = Math.max(1, Math.min(255, Math.round(raw)));
    };

    public onParcelSatInput = (event: Event): void => {
        const raw = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(raw)) this.controller.parcelMinSaturation.value = Math.max(0, Math.min(240, Math.round(raw)));
    };

    public onParcelFlatTolInput = (event: Event): void => {
        const raw = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(raw)) this.controller.parcelFlatTol.value = Math.max(4, Math.min(80, Math.round(raw)));
    };

    public onColorToleranceRangeInput = (event: Event): void => {
        const raw = Number((event.target as HTMLInputElement).value);
        if (Number.isFinite(raw)) this.controller.colorTolerance.value = Math.max(1, Math.min(200, Math.round(raw)));
    };

    public onClassCnInput = (id: string, event: Event): void => {
        this.controller.updateSwatchClassCn(id, (event.target as HTMLInputElement).value);
    };

    public onRgbColorPickerInput = (id: string, event: Event): void => {
        this.controller.updateDirectRgbRule(id, { hex: (event.target as HTMLInputElement).value });
    };

    public onRgbHexTextChange = (id: string, event: Event): void => {
        this.controller.updateDirectRgbRule(id, { hex: (event.target as HTMLInputElement).value });
    };

    public onRgbClassCnInput = (id: string, event: Event): void => {
        this.controller.updateDirectRgbRule(id, { classCn: (event.target as HTMLInputElement).value });
    };

    public onRgbClassIdInput = (id: string, event: Event): void => {
        this.controller.updateDirectRgbRule(id, { classId: (event.target as HTMLInputElement).value });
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

    public onAdvancedModelUpdate = (open: boolean): void => {
        this.controller.advancedOpen.value = Boolean(open);
    };

    public sliderFillStyle = (value: number, min: number, max: number): { '--fill': string } => {
        const span = max - min;
        const pct = span > 0 ? Math.max(0, Math.min(100, ((Number(value) - min) / span) * 100)) : 0;
        return { '--fill': `${pct.toFixed(1)}%` };
    };

    public onUseStagedRaster = (): void => {
        const staged = this.props.availableStagedRaster;
        if (!staged) return;
        this.emit('use-staged', staged);
        if (this.controller.stagedRaster.value?.rasterId !== staged.rasterId) {
            this.controller.loadFromStagedRaster(staged);
        }
    };

    public onClearStagedRaster = (): void => {
        this.controller.clearStagedRaster();
        this.emit('clear-staged');
    };

    public onRunVectorize = (): void => {
        void this.controller.executeVectorize();
    };
}
