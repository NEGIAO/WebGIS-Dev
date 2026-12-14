/**
 * 双引擎符号模板与标注组合实景预览控制器（逻辑实例层）
 *
 * 职责：
 * - 通过 showcasePort 调度当前激活引擎（OpenLayers 10 或 Cesium 1.146）加载/更新/清除 9 套复合模板实景；
 * - 实时切换 4 套标准标注模板，支持全部 9 套并排对比或单套聚焦；
 * - 渲染 SymbolForge 锻造的高清点符号缩略图与线/面色板，保持与 TOCStyleTab 所见即所得。
 */

import { computed, defineComponent, onBeforeUnmount, ref, watch, type ExtractPropTypes, type SetupContext } from 'vue';
import { Sparkles, X, Layers, Trash2, Sun, Moon, Check, Compass, Type } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { useMapEngineAdapter } from '@common/map-adapter/useMapEngineAdapter';
import {
    CARTOGRAPHIC_FONT_PRESETS,
    CARTOGRAPHIC_LABEL_TEMPLATES,
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    forgePointSymbol,
    getCartographicLabelTemplate,
    getPortrayalShowcasePort,
    subscribePortrayalShowcase,
    type CartographicFontId,
    type CartographicSymbolTemplate,
    type LabelPresetId,
} from '@common/portrayal';

type EmitsType = ('update:open')[];

const propDefine = {
    open: {
        type: Boolean,
        default: false,
    },
} as const;

export type PortrayalShowcasePanelProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'PortrayalShowcasePanel',
    components: { Sparkles, X, Layers, Trash2, Sun, Moon, Check, Compass, Type },
    props: propDefine,
    emits: ['update:open'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

const ARCHETYPE_LABELS: Record<string, string> = {
    dot: '圆点',
    pin: '水滴针',
    diamond: '菱形',
    badge: '徽标',
};

export class Instance {
    public props: PortrayalShowcasePanelProps;
    public emit: SetupContext<EmitsType>['emit'];
    public t: ReturnType<typeof useLocale>['t'];
    public busy = ref(false);
    public statusMessage = ref('');
    public selectedLabelId = ref<LabelPresetId>('carto_light_halo');
    public selectedFontId = ref<CartographicFontId>('sans');
    public focusedTemplateId = ref<string | null>(null);
    public portRevision = ref(0);

    private engineAdapter = useMapEngineAdapter();
    private unsubscribe: () => void;

    public activeEngine = computed(() => this.engineAdapter.activeEngineType.value);

    public engineBadge = computed(() =>
        this.activeEngine.value === 'cesium' ? 'Cesium 1.146 · 3D' : 'OpenLayers 10 · 2D',
    );

    public activePort = computed(() => {
        void this.portRevision.value;
        return getPortrayalShowcasePort(this.activeEngine.value);
    });

    public isLoaded = computed(() => Boolean(this.activePort.value?.isLoaded()));

    public labelTemplates = CARTOGRAPHIC_LABEL_TEMPLATES;
    public fontPresets = CARTOGRAPHIC_FONT_PRESETS;

    public symbolCards = computed(() =>
        CARTOGRAPHIC_SYMBOL_TEMPLATES.map((tpl: CartographicSymbolTemplate) => ({
            template: tpl,
            iconUrl: forgePointSymbol(tpl.point).dataUrl,
            archetypeLabel: ARCHETYPE_LABELS[tpl.point.archetype] ?? tpl.point.archetype,
            dashCss: (tpl.line.lineDash === 'solid' ? 'solid' : tpl.line.lineDash === 'dot' ? 'dotted' : 'dashed') as 'solid' | 'dotted' | 'dashed',
            opacityPct: Math.round(tpl.polygon.fillOpacity * 100),
        })),
    );

    constructor(props: PortrayalShowcasePanelProps, ctx: SetupContext<EmitsType>) {
        this.props = props;
        this.emit = ctx.emit;
        this.t = useLocale().t;
        this.unsubscribe = subscribePortrayalShowcase(() => {
            this.portRevision.value += 1;
        });
        const stopWatch = watch(
            () => [this.props.open, this.activeEngine.value],
            () => {
                this.portRevision.value += 1;
                this.statusMessage.value = '';
            },
        );
        onBeforeUnmount(() => {
            stopWatch();
            this.unsubscribe();
        });
    }

    public close = (): void => {
        this.emit('update:open', false);
    };

    /** 一键加载 9 套（或当前聚焦套）实景对比图层并飞向样板区。 */
    public loadShowcase = async (fitView = true): Promise<void> => {
        const port = getPortrayalShowcasePort(this.activeEngine.value);
        if (!port || !port.isReady()) {
            this.statusMessage.value = this.t('portrayal.showcaseEngineNotReady');
            return;
        }
        this.busy.value = true;
        this.statusMessage.value = '';
        try {
            const templateIds = this.focusedTemplateId.value ? [this.focusedTemplateId.value] : undefined;
            const layerId = await port.loadShowcase({
                templateIds,
                labelPresetId: this.selectedLabelId.value,
                fontId: this.selectedFontId.value,
                fitView,
            });
            this.statusMessage.value = layerId
                ? this.t('portrayal.showcaseLoaded')
                : this.t('portrayal.showcaseLoadFailed');
        } catch (error) {
            this.statusMessage.value = error instanceof Error ? error.message : String(error);
        } finally {
            this.busy.value = false;
        }
    };

    /** 切换 4 套标准标注模板（同步切换其默认字体）；若尚未加载则自动加载并定位预览。 */
    public selectLabelTemplate = async (labelId: LabelPresetId): Promise<void> => {
        this.selectedLabelId.value = labelId;
        this.selectedFontId.value = getCartographicLabelTemplate(labelId).fontId;
        const port = getPortrayalShowcasePort(this.activeEngine.value);
        if (!port || !port.isReady()) {
            this.statusMessage.value = this.t('portrayal.showcaseEngineNotReady');
            return;
        }
        if (!port.isLoaded()) {
            await this.loadShowcase(true);
            return;
        }
        this.busy.value = true;
        this.statusMessage.value = '';
        try {
            const templateIds = this.focusedTemplateId.value ? [this.focusedTemplateId.value] : undefined;
            await port.updateShowcase({
                templateIds,
                labelPresetId: labelId,
                fontId: this.selectedFontId.value,
            });
        } finally {
            this.busy.value = false;
        }
    };

    /** 独立切换 4 套中英混排字体方案，实时刷新当前标注字体。 */
    public selectFontPreset = async (fontId: CartographicFontId): Promise<void> => {
        this.selectedFontId.value = fontId;
        const port = getPortrayalShowcasePort(this.activeEngine.value);
        if (!port || !port.isReady()) {
            this.statusMessage.value = this.t('portrayal.showcaseEngineNotReady');
            return;
        }
        if (!port.isLoaded()) {
            await this.loadShowcase(true);
            return;
        }
        this.busy.value = true;
        try {
            const templateIds = this.focusedTemplateId.value ? [this.focusedTemplateId.value] : undefined;
            await port.updateShowcase({
                templateIds,
                labelPresetId: this.selectedLabelId.value,
                fontId,
            });
        } finally {
            this.busy.value = false;
        }
    };

    /** 点击卡片切换单套聚焦或恢复全部 9 套并排对比。 */
    public toggleTemplateFocus = async (templateId: string): Promise<void> => {
        this.focusedTemplateId.value = this.focusedTemplateId.value === templateId ? null : templateId;
        const port = getPortrayalShowcasePort(this.activeEngine.value);
        if (!port || !port.isLoaded()) return;
        await this.loadShowcase(true);
    };

    /** 清除当前引擎的预览图层并同步从 TOC 移除。 */
    public clearShowcase = async (): Promise<void> => {
        const port = getPortrayalShowcasePort(this.activeEngine.value);
        if (!port) return;
        this.busy.value = true;
        try {
            await port.clearShowcase();
            this.focusedTemplateId.value = null;
            this.statusMessage.value = this.t('portrayal.showcaseCleared');
        } finally {
            this.busy.value = false;
        }
    };
}
