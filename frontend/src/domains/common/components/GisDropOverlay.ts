/**
 * GisDropOverlay.ts — 双引擎统一拖拽投放覆盖层逻辑层
 *
 * 视图层（GisDropOverlay.vue）与逻辑层分离范式。
 * 二维 MapContainer 与三维 CesiumContainer 共用同一份 HUD 视觉，
 * 避免两个容器各自维护一套样式导致观感漂移。
 */
import { defineComponent, type ExtractPropTypes, type PropType } from 'vue';
import { Upload } from '@lucide/vue';

const propDefine = {
    /** 主标题（如「释放图层，导入到二维地图」） */
    title: { type: String as PropType<string>, default: '' },
    /** 副标题左侧标签（FORMATS / TOC） */
    tag: { type: String as PropType<string>, default: 'FORMATS' },
    /** 副标题说明（支持格式 / 图层类型） */
    hint: { type: String as PropType<string>, default: '' },
} as const;

export type GisDropOverlayProps = ExtractPropTypes<typeof propDefine>;

export class Instance {
    constructor(private props: GisDropOverlayProps) {}

    get title() {
        return this.props.title;
    }

    get tag() {
        return this.props.tag;
    }

    get hint() {
        return this.props.hint;
    }
}

export default defineComponent({
    name: 'GisDropOverlay',
    components: { Upload },
    props: propDefine,
    setup(props) {
        return new Instance(props);
    },
});
