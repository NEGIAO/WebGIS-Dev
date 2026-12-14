/** TOC统一表达编辑器；组件只编排UI，地图动作经portrayal端口完成。 */
import { computed, defineComponent, ref, toRef, watch, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import { Layers, Paintbrush, Palette, SlidersHorizontal, Type, ListFilter, Eye, RotateCcw, Download, Upload, Plus, X, Sparkles, Sun, Moon } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { useLayerStore } from '@/stores';
import {
    CARTOGRAPHIC_LABEL_TEMPLATES,
    CARTOGRAPHIC_SYMBOL_TEMPLATES,
    computeSafePointLabelOffset,
    forgePointSymbol,
    getCartographicLabelTemplate,
    getCartographicSymbolTemplate,
    type CartographicSymbolTemplate,
    type LabelPresetId,
} from '@common/portrayal';
import { useStyleEditor } from '@common/layer-tree/style/useStyleEditor';
import { usePresentationEditor } from '@common/layer-tree/style/usePresentationEditor';
import { useBatchPresentationEditor, type MixedPresentationField } from '@common/layer-tree/style/useBatchPresentationEditor';
import PortrayalShowcasePanel from '@common/portrayal/components/PortrayalShowcasePanel.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';

type EmitsType = ('apply-style-template' | 'update-draw-style' | 'update-layer-style' | 'update-cesium-layer-style')[];
const propDefine = { selectedLayerIds: { type: Array as PropType<string[]>, default: () => [] } } as const;
export type TOCStyleTabProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'TOCStyleTab',
    components: { Layers, Paintbrush, Palette, SlidersHorizontal, Type, ListFilter, Eye, RotateCcw, Download, Upload, Plus, X, Sparkles, Sun, Moon, PortrayalShowcasePanel, ThemedSelect },
    props: propDefine,
    emits: ['apply-style-template', 'update-draw-style', 'update-layer-style', 'update-cesium-layer-style'],
    setup(props, ctx) { return new Instance(props, ctx); },
});

/** class仅暴露自有属性给模板，复用hook完成事务与生命周期。 */
export class Instance {
    public t: ReturnType<typeof useLocale>['t'];
    public layerStore: ReturnType<typeof useLayerStore>;
    public styleEditor: ReturnType<typeof useStyleEditor>;
    public presentation: ReturnType<typeof usePresentationEditor>;
    public batch: ReturnType<typeof useBatchPresentationEditor>;
    public styleTemplates: ReturnType<typeof useStyleEditor>['styleTemplates'];
    public styleForm: ReturnType<typeof useStyleEditor>['styleForm'];
    public labelForm: ReturnType<typeof useStyleEditor>['labelForm'];
    public showcaseOpen = ref(false);
    public selectedTemplateId = ref<string | null>(null);
    public selectedLabelPresetId = ref<LabelPresetId | null>(null);
    public labelTemplates = CARTOGRAPHIC_LABEL_TEMPLATES;
    public symbolCards = computed(() => {
        const archetypeNames: Record<string, string> = {
            dot: '圆点',
            pin: '水滴针',
            diamond: '菱形',
            badge: '徽标',
        };
        return CARTOGRAPHIC_SYMBOL_TEMPLATES.map((tpl: CartographicSymbolTemplate) => ({
            template: tpl,
            iconUrl: forgePointSymbol(tpl.point).dataUrl,
            archetypeLabel: archetypeNames[tpl.point.archetype] ?? tpl.point.archetype,
            dashCss: (tpl.line.lineDash === 'solid' ? 'solid' : tpl.line.lineDash === 'dot' ? 'dotted' : 'dashed') as 'solid' | 'dotted' | 'dashed',
            opacityPct: Math.round(tpl.polygon.fillOpacity * 100),
        }));
    });
    public selectedEditLayerId = computed({
        get: () => this.layerStore.selectedEditLayerId,
        set: (value: string) => this.layerStore.setStyleTarget(value),
    });
    public editableLayers = computed(() => this.layerStore.editableLayers);
    public tabs = computed(() => [
        { value: 'symbol', label: this.t('portrayal.symbol'), icon: SlidersHorizontal, disabled: this.presentation.capabilities.value?.symbol.support === 'unsupported' },
        { value: 'label', label: this.t('portrayal.label'), icon: Type, disabled: this.presentation.capabilities.value?.label.support === 'unsupported' },
        { value: 'rules', label: this.t('portrayal.rules'), icon: ListFilter, disabled: this.presentation.capabilities.value?.rules.support === 'unsupported' },
    ]);
    public shapeOptions = computed(() => ['circle', 'square', 'triangle', 'diamond', 'star'].map((value) => ({ value, label: this.t(`portrayal.${value}`) })));
    public dashOptions = computed(() => ['solid', 'dash', 'dot', 'dash-dot'].map((value) => ({ value, label: this.t(`portrayal.${value}`) })));
    public patternOptions = computed(() => ['solid', 'hatch', 'crosshatch', 'dots'].map((value) => ({ value, label: this.t(`portrayal.${value}`) })));
    public rendererOptions = computed(() => ['single', 'unique', 'class-breaks', 'rules'].map((value) => ({ value, label: this.t(`portrayal.renderer.${value}`) })));
    public sourceOptions = computed(() => ['preserve', 'merge', 'replace'].map((value) => ({ value, label: this.t(`portrayal.${value}`) })));
    public placementOptions = computed(() => ['point', 'line'].map((value) => ({ value, label: this.t(`portrayal.placement.${value}`), disabled: value === 'line' && this.presentation.capabilities.value?.linePlacement.support === 'unsupported' })));
    public fieldOptions = computed(() => [{ value: '', label: this.t('portrayal.autoField') }, ...this.presentation.fields.value.map((value) => ({ value, label: value }))]);
    public labelFieldOptions = computed(() => {
        const fields = [...this.presentation.fields.value];
        const selected = this.labelForm.value.field;
        if (selected && !fields.includes(selected)) fields.push(selected);
        return [{ value: '', label: this.t('portrayal.autoField') }, ...fields.map((value) => ({ value, label: value }))];
    });
    public operatorOptions = ['==', '!=', '<', '<=', '>', '>='].map((value) => ({ value, label: value }));

    constructor(props: TOCStyleTabProps, _ctx: SetupContext<EmitsType>) {
        this.t = useLocale().t;
        this.layerStore = useLayerStore();
        this.styleEditor = useStyleEditor();
        this.styleTemplates = this.styleEditor.styleTemplates;
        this.styleForm = this.styleEditor.styleForm;
        this.labelForm = this.styleEditor.labelForm;
        this.presentation = usePresentationEditor(this.styleEditor, this.selectedEditLayerId);
        this.batch = useBatchPresentationEditor(this.styleEditor, this.presentation, this.selectedEditLayerId, toRef(props, 'selectedLayerIds'));
        watch(() => this.presentation.capabilities.value?.symbol.support, (support) => {
            if (support === 'unsupported' && this.presentation.tab.value !== 'label') this.presentation.tab.value = 'label';
        }, { immediate: true });

        // TOC 单击的活动层由 HomeView 写入 store 的 activeTocLayerId；样式页未挂载时
        // 单击也会保存，挂载后 immediate 读回即可跟随。selectedLayerIds 是复选框多选列表，
        // attributeTableLayerId 是属性表图层，两者作为回退来源。
        // 只跟随编辑目标列表里确实存在的图层：栅格 / 路线 / 在线服务等右键菜单
        // 本就不开放样式能力，不能让它们悄悄进入目标状态；批量模式由批量编辑器自理。
        watch(() => [props.selectedLayerIds, this.layerStore.activeTocLayerId, this.layerStore.attributeTableLayerId] as const, ([ids, tocId, activeId]) => {
            if (this.batch.enabled.value) return;
            const fromMulti = Array.isArray(ids) && ids.length === 1 ? String(ids[0] || '') : '';
            const single = String(tocId || '') || fromMulti || String(activeId || '');
            if (!single || single === this.layerStore.selectedEditLayerId) return;
            if (!this.editableLayers.value.some((layer: any) => layer.id === single)) return;
            this.layerStore.setStyleTarget(single);
        }, { immediate: true });
    }

    /** 应用 9 套高精复合模板到草稿表单（同步点/线/面全量参数，不误改其它图层）。 */
    public applyTemplate = (templateId: string): void => {
        const tpl = getCartographicSymbolTemplate(templateId);
        if (!tpl) return;
        this.selectedTemplateId.value = tpl.id;
        this.styleForm.value.fillColor = tpl.polygon.fillColor;
        this.styleForm.value.fillOpacityPct = Math.round(tpl.polygon.fillOpacity * 100);
        this.styleForm.value.strokeColor = tpl.line.strokeColor;
        this.styleForm.value.strokeOpacityPct = Math.round(tpl.line.strokeOpacity * 100);
        this.styleForm.value.strokeWidth = tpl.line.strokeWidth;
        this.styleForm.value.casingColor = tpl.line.casingColor;
        this.styleForm.value.casingWidth = tpl.line.casingWidth;
        this.styleForm.value.lineDash = tpl.line.lineDash;
        this.styleForm.value.pointShape = tpl.point.archetype === 'diamond' ? 'diamond' : 'circle';
        this.styleForm.value.pointArchetype = tpl.point.archetype;
        this.styleForm.value.pointEmblem = tpl.point.emblem ?? 'none';
        this.styleForm.value.iconSize = tpl.point.sizePx;
        this.styleForm.value.pointRadius = Math.max(5, Math.round(tpl.point.sizePx / 4));
        const labelTpl = getCartographicLabelTemplate(tpl.recommendedLabelId);
        const safeOffset = computeSafePointLabelOffset(tpl.point, labelTpl);
        this.labelForm.value.offsetX = safeOffset.offsetX;
        this.labelForm.value.offsetY = safeOffset.offsetY;
    };

    /** 应用 4 套标准标注模板到草稿表单（保留当前开启状态，仅同步字体/光晕/底板/偏移）。 */
    public applyLabelTemplate = (labelPresetId: LabelPresetId): void => {
        const labelTpl = getCartographicLabelTemplate(labelPresetId);
        this.selectedLabelPresetId.value = labelTpl.id;
        const currentEnabled = this.labelForm.value.enabled;
        const currentField = this.labelForm.value.field;
        const currentText = this.labelForm.value.text;
        Object.assign(this.labelForm.value, {
            ...labelTpl.label,
            enabled: currentEnabled,
            field: currentField,
            text: currentText,
            borderColor: labelTpl.borderColor,
            borderWidth: labelTpl.borderWidth,
            paddingX: labelTpl.paddingX,
            paddingY: labelTpl.paddingY,
        });
    };

    /** 保留既有方法名，实际提交统一表达事务。 */
    public applyStyle = (): Promise<void> => this.batch.enabled.value ? this.batch.apply() : this.presentation.applyStyle();

    /** 混合值使用面板中的同一字段名称，避免向用户暴露内部协议路径。 */
    public mixedFieldLabel = (field: MixedPresentationField): string => {
        const names: Record<string, string> = { fillColor: 'fill', strokeColor: 'stroke', strokeWidth: 'width', pointRadius: 'radius', pointShape: 'shape', casingColor: 'casing', iconUrl: 'icon', color: 'textColor', backgroundEnabled: 'background', fontWeight: 'bold', field: 'field', placement: 'placementLabel' };
        return this.t(`portrayal.${names[field.key] ?? field.key}`);
    };

    /** 打开双引擎 9 套符号模板 + 4 套标注实景预览浮窗。 */
    public openShowcase = (): void => {
        this.showcaseOpen.value = true;
    };

    public setFontWeight = (event: Event): void => {
        const input = event.currentTarget;
        if (!(input instanceof HTMLInputElement)) return;
        this.labelForm.value.fontWeight = input.checked ? 'bold' : 'normal';
    };
}
