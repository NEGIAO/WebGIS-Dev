/**
 * 步骤 3「AI 生图与自动坐标重建」工作台实例层（物理分离范式）。
 * 注意：Vue 3 运行时通过 hasOwn 查找 setupState，透出 prop 的 getter 必须与 prop 严格同名。
 */
import { computed, defineComponent, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import {
    AlertCircle, CheckCircle2, Download, Eye, EyeOff, FileText, ImagePlus,
    KeyRound, Loader2, RefreshCw, Sparkles, Trash2, TriangleAlert, Upload, X,
} from '@lucide/vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { useLocale } from '@common/app/useLocale';
import type { GeorefAiGenerateController } from '../composables/useGeorefAiGenerate';

type EmitsType = [
    'go-step1',
    'go-step2',
    'switch-channel',
    'open-sidecar-picker',
    'remove-sidecar',
    'sidecar-drag-over',
    'sidecar-drag-leave',
    'sidecar-drop',
];

const propDefine = {
    controller: { type: Object as PropType<GeorefAiGenerateController>, required: true },
    sidecarFile: { type: Object as PropType<File | null>, default: null },
    sidecarAutoFilled: { type: Boolean, default: false },
    sidecarAutoReadyTitle: { type: String, default: '' },
    sidecarDragging: { type: Boolean, default: false },
    presetLabel: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
} as const;

export type GeorefAiGenerateWorkbenchProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GeorefAiGenerateWorkbench',
    components: {
        AccordionCard, AlertCircle, CheckCircle2, Download, Eye, EyeOff, FileText,
        ImagePlus, KeyRound, Loader2, RefreshCw, Sparkles, ThemedSelect, Trash2,
        TriangleAlert, Upload, X,
    },
    props: propDefine,
    emits: [
        'go-step1',
        'go-step2',
        'switch-channel',
        'open-sidecar-picker',
        'remove-sidecar',
        'sidecar-drag-over',
        'sidecar-drag-leave',
        'sidecar-drop',
    ],
    setup(props, ctx) {
        return new Instance(props as GeorefAiGenerateWorkbenchProps, ctx as SetupContext<EmitsType>);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: (key: string, params?: Record<string, any>) => string;

    constructor(private props: GeorefAiGenerateWorkbenchProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        const { t } = useLocale();
        this.t = t;
    }

    // Getter 名必须与 prop 严格同名，避免 Vue 3 hasOwn 回退异常
    public get controller(): GeorefAiGenerateController {
        return this.props.controller;
    }

    public get sidecarFile(): File | null {
        return this.props.sidecarFile;
    }

    public get sidecarAutoFilled(): boolean {
        return this.props.sidecarAutoFilled;
    }

    public get sidecarAutoReadyTitle(): string {
        return this.props.sidecarAutoReadyTitle;
    }

    public get sidecarDragging(): boolean {
        return this.props.sidecarDragging;
    }

    public get presetLabel(): string {
        return this.props.presetLabel;
    }

    public get disabled(): boolean {
        return this.props.disabled;
    }

    public protocolBadge = computed(() => {
        const gen = this.props.controller.lastGeneration.value;
        if (!gen) return '';
        const found = this.props.controller.protocolOptions.value.find((o) => o.value === gen.protocolUsed);
        return found ? found.label : gen.protocolUsed;
    });

    public platformProtocolLabel = computed(() => {
        const p = this.props.controller.platformConfig.value.protocol;
        const found = this.props.controller.protocolOptions.value.find((o) => o.value === p);
        return found ? found.label : p;
    });

    public onPromptChange = (event: Event): void => {
        const el = event.target as HTMLTextAreaElement | null;
        this.props.controller.onPromptInput(el?.value ?? '');
    };

    public onGoStep1 = (): void => this.emit('go-step1');
    public onGoStep2 = (): void => this.emit('go-step2');
    public onSwitchCustom = (): void => this.emit('switch-channel', 'custom');
    public onSwitchManual = (): void => this.emit('switch-channel', 'manual');
    public onOpenSidecarPicker = (): void => this.emit('open-sidecar-picker');
    public onRemoveSidecar = (): void => this.emit('remove-sidecar');
    public onSidecarDragOver = (event: DragEvent): void => this.emit('sidecar-drag-over', event);
    public onSidecarDragLeave = (event: DragEvent): void => this.emit('sidecar-drag-leave', event);
    public onSidecarDrop = (event: DragEvent): void => this.emit('sidecar-drop', event);
}
