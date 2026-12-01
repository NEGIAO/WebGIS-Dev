/**
 * AdministrativeDivisionPanel.vue 实例逻辑（行政区划面板）
 */
import { computed, defineComponent, ref, watch, type ComputedRef, type Ref } from 'vue';
import { Globe, Search, X } from '@lucide/vue';
import { useTOCStore } from '@/stores';
import { ASSET_BASE_URL } from '@/config/publicRuntime';
import { DISTRICT_YEAR_OPTIONS } from '@common/district/fiveLevelDistrictTypes';
import AdministrativeDivisionTreeNode from './AdministrativeDivisionTreeNode.vue';

export class Instance {
    public emit: any;
    public tocStore: any;
    public ASSET_BASE_URL = ASSET_BASE_URL;
    public searchKeyword: Ref<string>;
    public selectedAdcode: Ref<string>;
    public keywordLower: ComputedRef<string>;
    public filteredTreeData: ComputedRef<any[]>;
    public matchedNodeCount: ComputedRef<number>;
    public autoExpand: ComputedRef<boolean>;
    public years: readonly string[];

    constructor(props: any, emit: any) {
        this.emit = emit;
        this.tocStore = useTOCStore();
        // 年份选项来自数据契约常量（与上游 /get-years 一致），不在组件内另写一份
        this.years = DISTRICT_YEAR_OPTIONS;

        this.searchKeyword = ref('');
        this.selectedAdcode = ref('');

        this.keywordLower = computed(() =>
            String(this.searchKeyword.value || '')
                .trim()
                .toLowerCase(),
        );
        this.filteredTreeData = computed(() => this.filterTreeNodes(this.tocStore.districtTree, this.keywordLower.value));
        this.matchedNodeCount = computed(() => this.countTreeNodes(this.filteredTreeData.value));
        this.autoExpand = computed(() => this.keywordLower.value.length > 0);

        watch(
            () => props.visible,
            (nextVisible) => {
                if (!nextVisible) return;
                void this.tocStore.loadDistrictTree(ASSET_BASE_URL);
            },
            { immediate: true },
        );

        // 年份切换后重建树骨架，后续展开按新年重新拉五级子节点
        watch(
            () => this.tocStore.districtYear,
            () => {
                void this.tocStore.loadDistrictTree(ASSET_BASE_URL, true);
            },
        );
    }

    public filterTreeNodes = (nodes: any[] = [], keyword = ''): any[] => {
        const query = String(keyword || '')
            .trim()
            .toLowerCase();
        if (!query) return nodes;

        const result: any[] = [];
        nodes.forEach((node: any) => {
            const label = String(node.label || '').toLowerCase();
            const value = String(node.value || '').toLowerCase();
            const childMatches = this.filterTreeNodes(node.children || [], query);
            const currentMatch = label.includes(query) || value.includes(query);

            if (currentMatch || childMatches.length > 0) {
                result.push({
                    ...node,
                    children: childMatches,
                });
            }
        });

        return result;
    };

    public countTreeNodes = (nodes: any[] = []): number => {
        let total = 0;
        for (const node of nodes) {
            total += 1;
            if (Array.isArray(node.children) && node.children.length) {
                total += this.countTreeNodes(node.children);
            }
        }
        return total;
    };

    public handleNodeSelect = (payload: any) => {
        const adcode = String(payload?.value || '').trim();
        if (!adcode) return;

        this.selectedAdcode.value = adcode;
        this.emit('select', {
            label: String(payload?.label || '').trim(),
            value: adcode,
        });
    };
}

export default defineComponent({
    name: 'AdministrativeDivisionPanel',
    components: {
        Globe,
        // eslint-disable-next-line vue/no-reserved-component-names
        Search,
        X,
        AdministrativeDivisionTreeNode,
    },
    props: {
        visible: {
            type: Boolean,
            default: false,
        },
    },
    emits: ['close', 'select'],
    setup(props, { emit }) {
        return new Instance(props, emit);
    },
});
