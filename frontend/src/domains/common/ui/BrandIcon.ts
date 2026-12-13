/**
 * BrandIcon — 统一第三方/技术栈品牌徽标（Google / GitHub / Vue / Docker）
 *
 * 替代已下线的 Font Awesome 品牌字形与分散在各页面中的重复内联 SVG。
 */
import { computed, defineComponent, useId, type ExtractPropTypes, type PropType } from 'vue';

export type BrandIconName = 'google' | 'github' | 'vue' | 'docker';

/** GitHub 官方 mark path（16×16 viewBox） */
export const GITHUB_MARK_PATH =
    'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z';

const VUE_MARK_PATH =
    'M2 3h4.4L12 12.7 17.6 3H22L12 20.5 2 3zm5.9 0L12 10.1 16.1 3h-2.9L12 5.2 10.8 3H7.9z';

const DOCKER_MARK_PATH =
    'M13.5 3.5h2.2v2.2h-2.2V3.5zm-2.8 2.8h2.2v2.2h-2.2V6.3zm2.8 0h2.2v2.2h-2.2V6.3zm-5.6 0h2.2v2.2H7.9V6.3zm-2.8 2.8h2.2v2.2H5.1V9.1zm2.8 0h2.2v2.2H7.9V9.1zm2.8 0h2.2v2.2h-2.2V9.1zm2.8 0h2.2v2.2h-2.2V9.1zm2.8 0h2.2v2.2h-2.2V9.1zm4.8.7c-.5-.3-1.4-.4-2.1-.2-.2-1-.9-1.8-1.8-2.3l-.4-.3-.3.4c-.4.6-.5 1.5-.3 2.3.1.4.3.9.6 1.2-.4.2-.9.4-1.5.4H2.1l-.1.6c-.2 2 .3 4 1.6 5.6 1.2 1.4 3 2.1 5.3 2.1 5 0 8.7-2.3 10.5-6.6.7 0 2.2.1 3-1.5.1-.1.2-.4.3-.6l.1-.3-.7-.4z';

const propDefine = {
    name: {
        type: String as PropType<BrandIconName>,
        required: true,
    },
    size: {
        type: Number,
        default: 16,
    },
} as const;

export type BrandIconProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'BrandIcon',
    props: propDefine,
    setup(props) {
        return new Instance(props);
    },
});

export class Instance {
    public clipId: string;
    public filterId: string;

    constructor(private props: BrandIconProps) {
        const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
        this.clipId = `brand-g-clip-${uid}`;
        this.filterId = `brand-g-blur-${uid}`;
    }

    get name() {
        return this.props.name;
    }

    get size() {
        return this.props.size;
    }

    public viewBox = computed(() => {
        if (this.props.name === 'google') return '0 0 23.5 24';
        if (this.props.name === 'github') return '0 0 16 16';
        return '0 0 24 24';
    });

    public monoPath = computed(() => {
        if (this.props.name === 'github') return GITHUB_MARK_PATH;
        if (this.props.name === 'vue') return VUE_MARK_PATH;
        if (this.props.name === 'docker') return DOCKER_MARK_PATH;
        return '';
    });
}
