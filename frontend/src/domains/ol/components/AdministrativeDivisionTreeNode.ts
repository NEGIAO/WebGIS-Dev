import { districtLevelOf } from '@common/district/fiveLevelDistrictClient';
/**
 * AdministrativeDivisionTreeNode.vue 实例逻辑（行政区划树节点）
 */
import { computed, defineComponent, ref, watch, type ComputedRef, type Ref } from 'vue';
import { ChevronRight, Folder, FolderOpen, MapPin } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';

export class Instance {
    public props: any;
    public emit: any;
    public t = useLocale().t;
    public expanded: Ref<boolean>;
    public hasChildren: ComputedRef<boolean>;
    public childrenLoading: ComputedRef<boolean>;
    public childrenError: ComputedRef<boolean>;
    public isSelected: ComputedRef<boolean>;
    public levelLabel: ComputedRef<string>;

    constructor(props: any, emit: any) {
        this.props = props;
        this.emit = emit;
        this.expanded = ref(false);

        this.hasChildren = computed(() => {
            const node = props.node || {};
            return node.expandable === true || (Array.isArray(node.children) && node.children.length > 0);
        });

        this.childrenLoading = computed(() => !!props.node?.childrenLoading);
        this.childrenError = computed(() => !!props.node?.childrenError);

        this.levelLabel = computed(() => {
            const level = districtLevelOf(String(props.node?.value || ''));
            return level ? ({ province: '省', city: '市', county: '县区', town: '乡镇', village: '村' }[level] || '') : '';
        });

        this.isSelected = computed(() => {
            const activeAdcode = String(props.selectedAdcode || '').trim();
            const currentAdcode = String(props.node?.value || '').trim();
            return !!activeAdcode && !!currentAdcode && activeAdcode === currentAdcode;
        });

        watch(
            () => props.autoExpand,
            (nextAutoExpand) => {
                if (nextAutoExpand) {
                    // 搜索态只自动展开「子节点已就绪」的层级：未加载的懒加载节点若一并展开，
                    // 会一次性对 Worker 打出上百个请求且展开后是空列表；留给用户点击触发。
                    const lazyUnloaded =
                        props.node?.expandable === true && !props.node?.childrenLoaded;
                    this.expanded.value = !lazyUnloaded;
                    return;
                }

                if (props.level >= 1) {
                    this.expanded.value = false;
                }
            },
            { immediate: true },
        );
    }

    public toggleExpand = () => {
        if (!this.hasChildren.value) return;
        this.expanded.value = !this.expanded.value;
        if (
            this.expanded.value &&
            this.props.node?.expandable &&
            !this.props.node?.childrenLoaded &&
            !this.props.node?.childrenLoading
        ) {
            this.emit('load-children', this.props.node);
        }
    };

    public selectNode = () => {
        const label = String(this.props.node?.label || '').trim();
        const value = String(this.props.node?.value || '').trim();
        // 虚拟聚合节点（市辖区 / 省直辖县级行政区划）没有独立边界：点击只做展开，不派发选中
        if (this.props.node?.selectable === false) {
            this.toggleExpand();
            return;
        }
        if (!value) return;

        this.emit('select', {
            label,
            value,
            level: Number(this.props.level) || 0,
        });
    };

    public emitSelect = (payload: any) => {
        this.emit('select', payload);
    };

    /** 子节点懒加载事件冒泡（递归组件） */
    public emitLoadChildren = (payload: any) => {
        this.emit('load-children', payload);
    };
}

export default defineComponent({
    name: 'AdministrativeDivisionTreeNode',
    components: {
        ChevronRight,
        Folder,
        FolderOpen,
        MapPin,
    },
    props: {
        node: {
            type: Object,
            required: true,
        },
        level: {
            type: Number,
            default: 0,
        },
        autoExpand: {
            type: Boolean,
            default: false,
        },
        selectedAdcode: {
            type: String,
            default: '',
        },
    },
    emits: ['select', 'load-children'],
    setup(props, { emit }) {
        return new Instance(props, emit);
    },
});
