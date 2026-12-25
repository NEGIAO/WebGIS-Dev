import ThemedSelect from '@common/ui/ThemedSelect.vue';
/**
 * AdministrativeDivisionPanel.vue 实例逻辑（行政区划面板）
 */
import { computed, defineComponent, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { Globe, Search, X } from '@lucide/vue';
import { useTOCStore } from '@common/layer-tree/stores/useTOCStore';
import { useLocale } from '@common/app/useLocale';
import { ASSET_BASE_URL } from '@/config/publicRuntime';
import { districtLevelOf, queryDistrictByPoint, searchDistricts } from '@common/district/fiveLevelDistrictClient';
import type { DistrictSearchItem } from '@common/district/fiveLevelDistrictTypes';
import { DISTRICT_YEAR_OPTIONS } from '@common/district/fiveLevelDistrictTypes';
import {
    createDebouncedDistrictSearch,
    parseDistrictCoordinateQuery,
    type DistrictSearchState,
} from './administrativeDivisionSearch';
import AdministrativeDivisionTreeNode from './AdministrativeDivisionTreeNode.vue';

export class Instance {
    public emit: any;
    public t = useLocale().t;
    public tocStore: any;
    public ASSET_BASE_URL = ASSET_BASE_URL;
    public searchKeyword: Ref<string>;
    public selectedAdcode: Ref<string>;
    public keywordLower: ComputedRef<string>;
    public filteredTreeData: ComputedRef<any[]>;
    public matchedNodeCount: ComputedRef<number>;
    public autoExpand: ComputedRef<boolean>;
    public remoteSearchResults: Ref<DistrictSearchItem[]>;
    public remoteSearchLoading: Ref<boolean>;
    public remoteSearchError: Ref<string>;
    public isRemoteSearch: ComputedRef<boolean>;
    public years: readonly string[];

    constructor(props: any, emit: any) {
        this.emit = emit;
        this.tocStore = useTOCStore();
        // 年份选项来自数据契约常量（与上游 /get-years 一致），不在组件内另写一份
        this.years = DISTRICT_YEAR_OPTIONS;

        this.searchKeyword = ref('');
        this.selectedAdcode = ref('');
        this.remoteSearchResults = ref([]);
        this.remoteSearchLoading = ref(false);
        this.remoteSearchError = ref('');

        const remoteSearch = createDebouncedDistrictSearch(
            async (keyword, signal) => {
                const coordinate = parseDistrictCoordinateQuery(keyword);
                if (!coordinate) return searchDistricts(keyword, signal);

                const result = await queryDistrictByPoint(
                    coordinate.lng,
                    coordinate.lat,
                    String(this.tocStore.districtYear),
                    signal,
                );
                return [
                    {
                        name: result.name || result.code,
                        code: result.code,
                        level: districtLevelOf(result.code) || 'district',
                        provinceName: '',
                        cityName: '',
                        countyName: '',
                        townName: '',
                    },
                ];
            },
            (state: DistrictSearchState<DistrictSearchItem>) => {
                this.remoteSearchResults.value = state.results;
                this.remoteSearchLoading.value = state.loading;
                this.remoteSearchError.value = state.error;
            },
        );

        this.keywordLower = computed(() =>
            String(this.searchKeyword.value || '')
                .trim()
                .toLowerCase(),
        );
        this.isRemoteSearch = computed(() => this.keywordLower.value.length >= 2);
        this.filteredTreeData = computed(() => this.filterTreeNodes(this.tocStore.districtTree, this.keywordLower.value));
        this.matchedNodeCount = computed(() =>
            this.isRemoteSearch.value
                ? this.remoteSearchResults.value.length
                : this.countTreeNodes(this.filteredTreeData.value),
        );
        this.autoExpand = computed(() => this.keywordLower.value.length > 0);

        watch(
            () => this.keywordLower.value,
            (keyword) => remoteSearch.schedule(keyword),
        );
        onBeforeUnmount(() => remoteSearch.cancel());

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
                const keyword = this.keywordLower.value;
                if (parseDistrictCoordinateQuery(keyword)) remoteSearch.schedule(keyword);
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

    /** 按结果编码显示区划层级，避免上游层级字段命名不一致。 */
    public getDistrictResultLevel = (item: DistrictSearchItem): string => ({ province: '省', city: '市', county: '县区', town: '乡镇', village: '村' }[districtLevelOf(item.code) || 'county']);

    /** 格式化服务端搜索结果的层级路径，空层级自动略过。 */
    public getDistrictResultPath = (item: DistrictSearchItem): string =>
        [item.provinceName, item.cityName, item.countyName, item.townName]
            .map((part) => String(part || '').trim())
            .filter(Boolean)
            .join(' / ');

    /** 服务端结果复用树节点相同的地图定位事件。 */
    public handleRemoteResultSelect = (item: DistrictSearchItem) => {
        this.handleNodeSelect({ label: item.name, value: item.code });
    };
}

export default defineComponent({
    name: 'AdministrativeDivisionPanel',
    components: {
        ThemedSelect,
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
