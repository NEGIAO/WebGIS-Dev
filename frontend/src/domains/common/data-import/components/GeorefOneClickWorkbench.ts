/**
 * 一键全流程工作台（Mode 1：步骤 2 任务选择 + 步骤 3 生图引擎 + 统一可选参数抽屉）。
 * 遵循 X.vue + X.ts 物理分离范式；prop getter 与 prop 严格同名以兼容 Vue 3 hasOwn 语义。
 */
import { computed, defineComponent, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import {
    AlertCircle, ArrowRight, Check, CheckCircle2, Eye, EyeOff, KeyRound, Layers,
    Loader2, RefreshCw, Shapes, SlidersHorizontal, Sparkles, Trash2, Upload,
} from '@lucide/vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { useLocale } from '@common/app/useLocale';
import type { GeorefAspectRatioId } from '@common/data-import/utils/georefAspectRatio';
import {
    ONE_CLICK_PROMPT_PRESETS,
    isAutoVectorizePromptPreset,
    resolveGeorefPromptPreset,
    type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';
import {
    GEOREF_LOCAL_TIF_TIER_DEFS,
    GEOREF_QUALITY_TIER_DEFS,
    GEOREF_RATIO_PREVIEW_BOXES,
} from '../utils/georefPromptBuilder';
import {
    GEOREF_BLEND_MODE_DEFS,
    GEOREF_GRID_PRESETS,
    GEOREF_OVERLAP_PRESETS,
    getGridPresetId,
} from '../utils/georefGridUtils';
import type { GeorefAiGenerateController } from '../composables/useGeorefAiGenerate';
import type { GeorefExportController } from '../composables/useGeorefExport';
import type { GeorefPipelineController } from '../composables/useGeorefPipeline';
import type { GeorefTiffSourceController } from '../composables/useGeorefTiffSource';
import type { GeorefVectorizeController } from '../composables/useGeorefVectorize';

type EmitsType = ['select-preset', 'switch-manual'];

const propDefine = {
    pipeline: { type: Object as PropType<GeorefPipelineController>, required: true },
    aiGenerate: { type: Object as PropType<GeorefAiGenerateController>, required: true },
    vectorize: { type: Object as PropType<GeorefVectorizeController>, required: true },
    exportState: { type: Object as PropType<GeorefExportController>, default: undefined },
    tiffSource: { type: Object as PropType<GeorefTiffSourceController>, default: undefined },
    activePromptPresetId: { type: String as PropType<GeorefPromptPresetId>, required: true },
    disabled: { type: Boolean, default: false },
} as const;

export type GeorefOneClickWorkbenchProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefOneClickWorkbench',
    components: {
        AccordionCard, AlertCircle, ArrowRight, Check, CheckCircle2, Eye, EyeOff, KeyRound,
        Layers, Loader2, RefreshCw, Shapes, SlidersHorizontal, Sparkles, ThemedSelect,
        Trash2, Upload,
    },
    props: propDefine,
    emits: ['select-preset', 'switch-manual'],
    setup(props, ctx) {
        return new Instance(props as GeorefOneClickWorkbenchProps, ctx as SetupContext<EmitsType>);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: (key: string, params?: Record<string, any>) => string;
    public readonly extractPresets = ONE_CLICK_PROMPT_PRESETS.filter((p) => isAutoVectorizePromptPreset(p.id));
    public readonly enhancePresets = ONE_CLICK_PROMPT_PRESETS.filter((p) => !isAutoVectorizePromptPreset(p.id));
    public readonly gridPresets = GEOREF_GRID_PRESETS;
    public readonly overlapPresets = GEOREF_OVERLAP_PRESETS;
    public readonly blendModes = GEOREF_BLEND_MODE_DEFS;

    constructor(private props: GeorefOneClickWorkbenchProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        const { t } = useLocale();
        this.t = t;
    }

    // Getter 名必须与 prop 严格同名，避免 Vue 3 hasOwn 查找异常
    public get pipeline(): GeorefPipelineController {
        return this.props.pipeline;
    }

    public get aiGenerate(): GeorefAiGenerateController {
        return this.props.aiGenerate;
    }

    public get vectorize(): GeorefVectorizeController {
        return this.props.vectorize;
    }

    public get exportState(): GeorefExportController | undefined {
        return this.props.exportState;
    }

    public get tiffSource(): GeorefTiffSourceController | undefined {
        return this.props.tiffSource;
    }

    public get activePromptPresetId(): GeorefPromptPresetId {
        return this.props.activePromptPresetId;
    }

    public get disabled(): boolean {
        return this.props.disabled;
    }

    public isLocked = computed(() => this.props.disabled || this.props.pipeline.running.value);
    public activePreset = computed(() => resolveGeorefPromptPreset(this.props.activePromptPresetId));
    public isLocalTifMode = computed(() => this.props.tiffSource?.sourceMode.value === 'localTif');

    public qualityTiers = computed(() =>
        GEOREF_QUALITY_TIER_DEFS.map((item) => ({ value: item.value, label: this.t(item.labelKey) })),
    );

    public localTifEdgeTiers = computed(() =>
        GEOREF_LOCAL_TIF_TIER_DEFS.map((item) => ({ value: item.value, label: this.t(item.labelKey) })),
    );

    public isPlatformReady = computed(() => this.props.aiGenerate.platformConfig.value.is_configured);
    public activeGridPresetId = computed(() =>
        getGridPresetId(this.props.exportState?.gridCols?.value ?? 1, this.props.exportState?.gridRows?.value ?? 1),
    );
    public gridQuotaSummary = computed(() => {
        const es = this.props.exportState;
        if (!es || !es.isTiled?.value) return '';
        const count = es.subCount?.value ?? 1;
        const unitCost = this.props.aiGenerate.platformConfig.value.quota_cost ?? 10;
        const est = es.estimate?.value;
        const sizePart = est?.mosaic_w && est?.mosaic_h
            ? `${est.out_w}×${est.out_h} → ${est.mosaic_w}×${est.mosaic_h}`
            : `${es.gridCols?.value ?? 1}×${es.gridRows?.value ?? 1}`;
        return this.props.pipeline.engineMode.value === 'platform'
            ? this.t('georef.gridQuotaSummary', { size: sizePart, count, total: count * unitCost, unit: unitCost })
            : this.t('georef.gridSizeSummary', { size: sizePart, count });
    });
    public customUrlMissing = computed(() => !this.props.aiGenerate.apiUrl.value.trim());
    public customTokenMissing = computed(() => !this.props.aiGenerate.apiToken.value.trim());

    public customProtocolLabel = computed(() => {
        const cur = this.props.aiGenerate.protocol.value;
        const found = this.props.aiGenerate.protocolOptions.value.find((item) => item.value === cur);
        return found ? found.label : cur;
    });

    public optionalSummaryBadge = computed(() => {
        const parts: string[] = [];
        if (this.isLocalTifMode.value && this.props.tiffSource) {
            const tier = GEOREF_LOCAL_TIF_TIER_DEFS.find((d) => d.value === this.props.tiffSource!.localTifMaxEdge.value);
            parts.push(tier ? this.t(tier.labelKey) : `${this.props.tiffSource.localTifMaxEdge.value}px`);
        } else if (this.props.exportState) {
            const ratio = this.props.exportState.aspectRatioId.value === 'free'
                ? this.t('georef.ratioFree')
                : this.props.exportState.aspectRatioId.value;
            const tier = GEOREF_QUALITY_TIER_DEFS.find((d) => d.value === this.props.exportState!.maxEdge.value);
            parts.push(`${ratio} · ${tier ? this.t(tier.labelKey) : `${this.props.exportState.maxEdge.value}px`}`);
        }
        if (this.props.aiGenerate.promptCustomized.value) {
            parts.push(this.t('georef.pipelinePromptEdited'));
        } else if (!this.props.pipeline.autoLoadToMap.value) {
            parts.push(this.t('georef.pipelineManualShowTag'));
        }
        return parts.join(' · ') || this.t('georef.pipelineOptionalDefaultTag');
    });

    public aspectRatioPreviewStyle = (id: GeorefAspectRatioId) => GEOREF_RATIO_PREVIEW_BOXES[id];

    public onSelectPreset = (id: GeorefPromptPresetId): void => {
        this.emit('select-preset', id);
    };

    public onPromptInput = (event: Event): void => {
        const el = event.target as HTMLTextAreaElement | null;
        this.props.aiGenerate.onPromptInput(el?.value ?? '');
    };

    public onOutputNameInput = (event: Event): void => {
        const el = event.target as HTMLInputElement | null;
        if (this.props.exportState) {
            this.props.exportState.outputName.value = el?.value ?? '';
        }
    };

    public onMinAreaInput = (event: Event): void => {
        const el = event.target as HTMLInputElement | null;
        const val = Number(el?.value);
        if (Number.isFinite(val) && val >= 0) this.props.vectorize.minAreaM2.value = val;
    };

    public onToleranceInput = (event: Event): void => {
        const el = event.target as HTMLInputElement | null;
        const val = Number(el?.value);
        if (Number.isFinite(val) && val >= 1 && val <= 200) {
            this.props.vectorize.colorTolerance.value = val;
        }
    };

    public onSwitchManual = (): void => {
        this.emit('switch-manual');
    };
}
