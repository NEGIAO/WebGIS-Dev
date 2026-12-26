/**
 * 功能名称：驾车途经点编辑器
 * 日    期：2026/12/26
 * 说    明：支持地名联想搜索添加与地图点选添加（高德 waypoints / 天地图 mid 上限对齐 16 个）、
 *          顺序上移/下移、单个删除与清空。仅维护数据并抛出 `change` 事件，不发规划请求。
 */
import {
    computed,
    defineComponent,
    onBeforeUnmount,
    ref,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import { ArrowDown, ArrowUp, Crosshair, MapPinPlus, Search as SearchIcon, X } from '@lucide/vue';
import { locationToAddress } from '@/api';
import { useLocale } from '@common/app/useLocale';
import { usePlaceSearch } from '../composables/usePlaceSearch';
import { MAX_ROUTE_WAYPOINTS, type WaypointItem } from '../model/routePlan';

type EmitsType = ['change'];

const propDefine = {
    /** 当前途经点列表（WGS-84 坐标 + 展示地址） */
    items: { type: Array as PropType<WaypointItem[]>, default: () => [] },
    /** 天地图搜索 token */
    token: { type: String, default: '' },
    maxCount: { type: Number, default: MAX_ROUTE_WAYPOINTS },
    /** 地图点选函数（复用宿主面板 startPointPick） */
    startPointPick: {
        type: Function as PropType<(type: string) => Promise<{ lng: number; lat: number } | null>>,
        default: undefined,
    },
} as const;

export type RouteWaypointEditorProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'RouteWaypointEditor',
    components: {
        ArrowDown,
        ArrowUp,
        Crosshair,
        MapPinPlus,
        SearchIcon,
        X,
    },
    props: propDefine,
    emits: ['change'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public t!: (key: string, params?: Record<string, any>) => string;

    // 搜索框状态（与 MapPointPickerCard 同一 usePlaceSearch 模式，ref 由模板自动解包）
    public keyword: any;
    public results: any;
    public searching: any;
    public showDropdown: any;
    public highlightIdx: any;
    public onSearchInput: any;
    public onSearchBlur: any;
    public selectSearchResult: any;
    public onSearchKeyDown: any;
    public onSearchKeyUp: any;
    public onSearchKeyEnter: any;

    public picking = ref(false);
    public localError = ref('');

    private search: ReturnType<typeof usePlaceSearch>;
    private pickSeq = 0;

    constructor(
        private props: RouteWaypointEditorProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        const { t } = useLocale();
        this.t = t;

        this.search = usePlaceSearch({
            getToken: () => this.props.token,
            onSelect: (payload) => {
                const added = this.addWaypoint({
                    coord: [payload.lng, payload.lat],
                    address: String(payload.address || '').trim(),
                });
                if (added) {
                    this.search.keyword.value = '';
                    this.localError.value = '';
                }
            },
        });
        this.keyword = this.search.keyword;
        this.results = this.search.results;
        this.searching = this.search.searching;
        this.showDropdown = this.search.showDropdown;
        this.highlightIdx = this.search.highlightIdx;
        this.onSearchInput = this.search.onInput;
        this.onSearchBlur = this.search.onBlur;
        this.selectSearchResult = this.search.select;
        this.onSearchKeyDown = this.search.onKeyDown;
        this.onSearchKeyUp = this.search.onKeyUp;
        this.onSearchKeyEnter = this.search.onKeyEnter;

        onBeforeUnmount(() => {
            this.pickSeq += 1;
            this.picking.value = false;
            this.search.dispose();
        });
    }

    public canAdd = computed(() => this.props.items.length < this.props.maxCount);

    public counterText = computed(() => `${this.props.items.length}/${this.props.maxCount}`);

    private emitItems = (next: WaypointItem[]) => {
        this.ctx.emit('change', next);
    };

    private coordText = (coord: [number, number]): string =>
        `${Number(coord[0]).toFixed(5)}, ${Number(coord[1]).toFixed(5)}`;

    public itemPrimaryText = (item: WaypointItem): string =>
        String(item.address || '').trim() || this.coordText(item.coord);

    public itemCoordText = (item: WaypointItem): string => this.coordText(item.coord);

    public addWaypoint = (item: WaypointItem): boolean => {
        if (this.props.items.length >= this.props.maxCount) {
            this.localError.value = this.t('routing.waypointMaxReached', { n: this.props.maxCount });
            return false;
        }
        const next: WaypointItem = {
            coord: [Number(item.coord[0]), Number(item.coord[1])],
            address: String(item.address || '').trim(),
        };
        this.emitItems([...this.props.items, next]);
        return true;
    };

    public addViaMapPick = async () => {
        if (!this.canAdd.value) {
            this.localError.value = this.t('routing.waypointMaxReached', { n: this.props.maxCount });
            return;
        }
        if (!this.props.startPointPick || this.picking.value) return;
        const seq = ++this.pickSeq;
        this.picking.value = true;
        this.localError.value = '';
        try {
            // 独立 type='waypoint' 让地图临时选点标记独立于 'start'/'end' 不覆盖起点图标
            const point = await this.props.startPointPick('waypoint');
            if (seq !== this.pickSeq || !point) return;
            const lng = Number(point.lng);
            const lat = Number(point.lat);
            if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
                this.localError.value = this.t('routing.invalidMapCoord');
                return;
            }
            let address = '';
            try {
                const reverse: any = await locationToAddress(lng, lat, 'base');
                address = String(reverse?.formattedAddress || '').trim();
            } catch {
                address = '';
            }
            if (seq !== this.pickSeq) return;
            this.addWaypoint({ coord: [lng, lat], address });
        } catch (err: any) {
            if (seq !== this.pickSeq) return;
            const msg = String(err?.message || '').trim();
            // 用户点了其它取点按钮导致的互斥取消不算错误
            if (!msg || /已取消|canceled|abort/i.test(msg)) return;
            this.localError.value = msg || this.t('routing.waypointPickFailed');
        } finally {
            if (seq === this.pickSeq) this.picking.value = false;
        }
    };

    public removeAt = (index: number) => {
        if (index < 0 || index >= this.props.items.length) return;
        this.emitItems(this.props.items.filter((_item, i) => i !== index));
        this.localError.value = '';
    };

    public moveUp = (index: number) => {
        if (index <= 0 || index >= this.props.items.length) return;
        const next = [...this.props.items];
        [next[index - 1], next[index]] = [next[index], next[index - 1]];
        this.emitItems(next);
    };

    public moveDown = (index: number) => {
        if (index < 0 || index >= this.props.items.length - 1) return;
        const next = [...this.props.items];
        [next[index], next[index + 1]] = [next[index + 1], next[index]];
        this.emitItems(next);
    };

    public clearAll = () => {
        if (!this.props.items.length) return;
        this.emitItems([]);
        this.localError.value = '';
    };
}
