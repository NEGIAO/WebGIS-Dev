/**
 * 功能名称：TOC 图层样式编辑页签组件（TOCStyleTab）
 * 说    明：自 TOCPanel 拆出的高内聚子页签，承担模板色卡一键套用、目标图层切换、
 *           填充/描边颜色、透明度与线宽配置及样式下发（2D / 绘制 / 3D 三路分发）。
 */
import { computed, defineComponent, type ExtractPropTypes, type SetupContext } from 'vue';
import { Layers, Paintbrush, Palette, SlidersHorizontal } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import { useLayerStore } from '@/stores';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import { useStyleEditor } from '@common/layer-tree/style/useStyleEditor';
import ThemedSelect from '@common/ui/ThemedSelect.vue';

type EmitsType = (
	| 'apply-style-template'
	| 'update-draw-style'
	| 'update-layer-style'
	| 'update-cesium-layer-style'
)[];

const propDefine = {} as const;

export type TOCStyleTabProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
	name: 'TOCStyleTab',
	components: {
		Layers,
		Paintbrush,
		Palette,
		SlidersHorizontal,
		ThemedSelect,
	},
	props: propDefine,
	emits: [
		'apply-style-template',
		'update-draw-style',
		'update-layer-style',
		'update-cesium-layer-style',
	],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public t!: (key: string, params?: Record<string, any>) => string;
	public layerStore: ReturnType<typeof useLayerStore>;
	public styleEditor: ReturnType<typeof useStyleEditor>;
	public styleTemplates: ReturnType<typeof useStyleEditor>['styleTemplates'];
	public styleForm: ReturnType<typeof useStyleEditor>['styleForm'];

	public selectedEditLayerId = computed({
		get: () => this.layerStore.selectedEditLayerId,
		set: (value: string) => {
			this.layerStore.setStyleTarget(value);
		},
	});

	public editableLayers = computed(() => this.layerStore.editableLayers);

	constructor(
		_props: TOCStyleTabProps,
		private ctx: SetupContext<EmitsType>
	) {
		const { t } = useLocale();
		this.t = t;
		this.layerStore = useLayerStore();
		this.styleEditor = useStyleEditor();
		this.styleTemplates = this.styleEditor.styleTemplates;
		this.styleForm = this.styleEditor.styleForm;
	}

	public applyTemplate = (templateId: string) => {
		const targetId = this.selectedEditLayerId.value;
		if (!targetId) return;

		const targetTemplate = this.styleTemplates.find((tpl: any) => tpl.id === templateId);
		if (targetTemplate) {
			this.styleForm.value.fillColor = targetTemplate.color;
			this.styleForm.value.strokeColor = targetTemplate.color;
		}

		if (!targetId.startsWith(CESIUM_NODE_PREFIX)) {
			if (targetId === 'draw') {
				this.ctx.emit('apply-style-template', { target: 'draw', templateId });
			} else {
				this.ctx.emit('apply-style-template', { target: 'layer', layerId: targetId, templateId });
			}
		}

		this.applyStyle();
	};

	public applyStyle = () => {
		const payload = this.styleEditor.buildStylePayload();
		const targetId = this.selectedEditLayerId.value;
		if (!targetId) return;

		if (targetId === 'draw') {
			this.ctx.emit('update-draw-style', payload);
			return;
		}
		if (targetId.startsWith(CESIUM_NODE_PREFIX)) {
			this.ctx.emit('update-cesium-layer-style', {
				id: targetId.slice(CESIUM_NODE_PREFIX.length),
				styleConfig: payload,
			});
			return;
		}
		this.ctx.emit('update-layer-style', { layerId: targetId, styleConfig: payload });
	};
}
