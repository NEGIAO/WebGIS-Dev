/**
 * 一键全流程运行态与交付态 Hero 卡片逻辑层。
 * 在 Mode 1 顶部呈现 4 阶段分段进度、渐进式前后对比预览、主次分明的上屏与按需下载动作。
 */
import { computed, defineComponent, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import {
    ArrowRight, Check, CheckCircle2, ChevronDown, ChevronUp, Circle as CircleIcon, Download,
    HardDrive, Layers, Loader2, Play, RotateCcw, Shapes, SlidersHorizontal, Sparkles, TriangleAlert, XCircle,
} from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import type { GeorefPipelineController } from '../composables/useGeorefPipeline';

type EmitsType = ['toggle-setup', 'fine-tune-step4'];

const propDefine = {
    pipeline: { type: Object as PropType<GeorefPipelineController>, required: true },
    paramsExpanded: { type: Boolean, default: false },
} as const;

export type GeorefPipelineProgressProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefPipelineProgress',
    components: {
        ArrowRight, Check, CheckCircle2, ChevronDown, ChevronUp, CircleIcon, Download,
        HardDrive, Layers, Loader2, Play, RotateCcw, Shapes, SlidersHorizontal, Sparkles, TriangleAlert, XCircle,
    },
    props: propDefine,
    emits: ['toggle-setup', 'fine-tune-step4'],
    setup(props, ctx) {
        return new Instance(props as GeorefPipelineProgressProps, ctx as SetupContext<EmitsType>);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: (key: string, params?: Record<string, any>) => string;

    constructor(private props: GeorefPipelineProgressProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        const { t } = useLocale();
        this.t = t;
    }

    // Getter 与 prop 严格同名，确保 Vue 3 hasOwn 语义正常
    public get pipeline(): GeorefPipelineController {
        return this.props.pipeline;
    }

    public get paramsExpanded(): boolean {
        return this.props.paramsExpanded;
    }

    public showCard = computed(() =>
        this.props.pipeline.running.value
        || Boolean(this.props.pipeline.snapshot.value)
        || Boolean(this.props.pipeline.errorMessage.value),
    );

    public visibleStages = computed(() => {
        const snap = this.props.pipeline.snapshot.value;
        if (!snap) return [];
        return snap.stages.filter((stage) => stage.status !== 'skipped');
    });

    public tileGrid = computed(() => {
        const g = this.props.pipeline.snapshot.value?.tile_grid;
        return g && g.total > 1 ? g : null;
    });

    public tileGridStyle = computed(() => {
        const cols = this.tileGrid.value?.cols || 2;
        return { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` };
    });

    public isCompleted = computed(() =>
        !this.props.pipeline.running.value
        && this.props.pipeline.snapshot.value?.state === 'completed'
        && Boolean(this.props.pipeline.snapshot.value?.result),
    );

    public isStopped = computed(() =>
        !this.props.pipeline.running.value
        && (
            this.props.pipeline.snapshot.value?.state === 'failed'
            || this.props.pipeline.snapshot.value?.state === 'cancelled'
            || Boolean(this.props.pipeline.errorMessage.value)
        ),
    );

    public activeStagePosition = computed(() => {
        const stages = this.visibleStages.value;
        const total = stages.length;
        if (!total) return '';
        const runningIdx = stages.findIndex((s) => s.status === 'running');
        if (runningIdx >= 0) return `${runningIdx + 1}/${total}`;
        const doneCount = stages.filter((s) => s.status === 'done').length;
        return `${Math.min(doneCount + (this.props.pipeline.running.value ? 1 : 0), total)}/${total}`;
    });

    public showPreviewGrid = computed(() => {
        const snap = this.props.pipeline.snapshot.value;
        return Boolean(
            this.props.pipeline.running.value
            || snap?.ref_preview_data_url
            || snap?.ai_preview_data_url,
        );
    });

    public stageLabel = (id: string): string => {
        if (id === 'prepare') return this.t('georef.pipelineStagePrepare');
        if (id === 'generate') return this.t('georef.pipelineStageGenerate');
        if (id === 'restore') return this.t('georef.pipelineStageRestore');
        return this.t('georef.pipelineStageVectorize');
    };

    public stageShortLabel = (id: string): string => {
        if (id === 'prepare') return this.t('georef.pipelineStagePrepareShort');
        if (id === 'generate') return this.t('georef.pipelineStageGenerateShort');
        if (id === 'restore') return this.t('georef.pipelineStageRestoreShort');
        return this.t('georef.pipelineStageVectorizeShort');
    };

    public formatMs = (ms: number): string => {
        if (!Number.isFinite(ms) || ms <= 0) return '';
        return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
    };

    public onToggleSetup = (): void => {
        this.emit('toggle-setup');
    };

    public onFineTuneStep4 = (): void => {
        this.emit('fine-tune-step4');
    };
}
