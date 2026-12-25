/**
 * 功能名称：管理后台控制面板
 * 日    期：2026/11/13
 * 说    明：视图层逻辑入口。表格数据、系统配置分别由 useAdminTable / useAdminSettings
 *          承担，页签模板拆分至 ./admin/Admin*Tab.vue，共享样式在 ./admin/admin-panel-shared.css。
 */
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch, type ExtractPropTypes, type SetupContext } from 'vue';
import { ArrowDown, ArrowUp, ArrowUpDown, Bot, Database, LayoutDashboard, Settings } from '@lucide/vue';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { registerPanelPort } from '@common/url-state/panelPort';
import { usePanelUrlStore } from '@common/url-state/stores/usePanelUrlStore';
import { BASEMAP_OPTIONS } from '@common/basemap/basemapOptions';
import { useAdminTable } from '../composables/useAdminTable';
import { useAdminSettings } from '../composables/useAdminSettings';
import { getRowKey } from '../composables/adminTableFormat';
import AdminOverviewTab from './admin/AdminOverviewTab.vue';
import AdminSystemTab from './admin/AdminSystemTab.vue';
import AdminAgentTab from './admin/AdminAgentTab.vue';
import AdminDatabaseTab from './admin/AdminDatabaseTab.vue';
import './admin/admin-panel-shared.css';

type EmitsType = [];
const propDefine = {} as const;
export type AdminControlPanelProps = ExtractPropTypes<typeof propDefine>;

type AdminPanelBindings = Instance
    & ReturnType<typeof useAdminTable>
    & ReturnType<typeof useAdminSettings>;

export default defineComponent({
    name: 'AdminControlPanel',
    components: {
        AdminOverviewTab,
        AdminSystemTab,
        AdminAgentTab,
        AdminDatabaseTab,
    },
    props: propDefine,
    emits: [],
    setup(props, ctx): AdminPanelBindings {
        const inst = new Instance(props, ctx);
        return {
            ...inst.table,
            ...inst.settings,
            getRowKey: inst.getRowKey,
            skColWidths: inst.skColWidths,
            sortIcon: inst.sortIcon,
            basemapSelectOptions: inst.basemapSelectOptions,
            envSummary: inst.envSummary,
            activeTab: inst.activeTab,
            tabs: inst.tabs,
            tabsNavRef: inst.tabsNavRef,
            t: inst.t,
            table: inst.table,
            settings: inst.settings,
            selectTab: inst.selectTab,
            onTabsNavDragStart: inst.onTabsNavDragStart,
            onTabsNavDragMove: inst.onTabsNavDragMove,
            onTabsNavDragEnd: inst.onTabsNavDragEnd,
            onTabsNavClickCapture: inst.onTabsNavClickCapture,
            scrollTabIntoView: inst.scrollTabIntoView,
            updateAgentDraftField: inst.updateAgentDraftField,
            updateInsertField: inst.updateInsertField,
            toggleInsertRow: inst.toggleInsertRow,
        } as AdminPanelBindings;
    },
});

export class Instance {
    public getRowKey = getRowKey;
    public skColWidths = ['14%', '18%', '22%', '16%', '12%', '18%'];

    public sortIcon = (columnName: string) => {
        const sortKey = this.table.dbSortKey.value ?? '';
        const sortDir = this.table.dbSortDir.value ?? 'desc';
        if (sortKey !== columnName) return ArrowUpDown;
        return sortDir === 'asc' ? ArrowUp : ArrowDown;
    };

    public basemapSelectOptions = computed(() =>
        BASEMAP_OPTIONS.map((opt: any, i: number) => ({
            value: i,
            label: this.t('admin.basemapOptionLabel', { label: opt.label, index: i }),
        }))
    );

    public envSummary = computed(() => {
        const status = (this.settings.overview.value?.l3_env_status || {}) as Record<string, unknown>;
        const labels = Object.keys(status);
        return { total: labels.length, configured: labels.filter((label) => Boolean(status[label])).length };
    });

    public activeTab = ref('overview');
    public tabs = [
        { id: 'overview', icon: LayoutDashboard, label: '概览与环境', desc: '系统指标 / 密钥状态' },
        { id: 'system', icon: Settings, label: '系统配置', desc: '公告 / 联系方式 / 限额' },
        { id: 'agent', icon: Bot, label: '模型与地图', desc: 'LLM 参数 / 默认底图' },
        { id: 'database', icon: Database, label: '数据管理', desc: '表浏览 / 行编辑 / 插入' },
    ];
    public tabsNavRef = ref<HTMLElement | null>(null);

    private isDragging = false;
    private dragMoved = false;
    private dragStartX = 0;
    private scrollStartLeft = 0;
    private readonly DRAG_MOVE_THRESHOLD = 10;

    private message: ReturnType<typeof useMessage>;
    public readonly table: ReturnType<typeof useAdminTable>;
    public readonly settings: ReturnType<typeof useAdminSettings>;
    public t!: (key: string, params?: Record<string, any>) => string;

    constructor(
        _props: AdminControlPanelProps,
        _ctx: SetupContext<EmitsType>
    ) {
        this.message = useMessage();
        const { t } = useLocale();
        this.t = t;

        const holder: { settings?: ReturnType<typeof useAdminSettings> } = {};
        this.table = useAdminTable({
            message: this.message as any,
            t,
            onMutated: () => holder.settings?.loadOverview(),
        });
        this.settings = useAdminSettings({ message: this.message as any, t });
        holder.settings = this.settings;

        this.init();
    }

    private init() {
        const panelUrlStore = usePanelUrlStore();
        const unbindAdminPort = registerPanelPort('account.admin.', (ids) => {
            const first = ids.find((id) => id.startsWith('account.admin.'));
            if (!first) return;
            const tab = first.slice('account.admin.'.length);
            if (this.tabs.some((item) => item.id === tab)) {
                this.activeTab.value = tab;
            }
        });
        watch(
            () => this.activeTab.value,
            (tab) => {
                if (this.tabs.some((item) => item.id === tab)) {
                    panelUrlStore.setNodeActive(`account.admin.${tab}`, true);
                }
            },
        );
        onBeforeUnmount(() => {
            unbindAdminPort();
        });
        onMounted(async () => {
            await this.settings.loadOverview();
            await this.table.loadTables();
            await this.table.loadRows();
            await this.settings.loadAgentConfig();
            await this.settings.loadDefaultBasemapIndex();
            await this.settings.loadDownloadTtl();
            await this.settings.loadAgentTokensPerUnit();
            await this.settings.loadProxyRateLimit();
        });
    }

    public updateAgentDraftField = (key: string, value: string | number) => {
        // agentConfigDraft 为 ref<对象>：必须写入 .value 才会触发子组件重渲染并被保存逻辑读取
        (this.settings.agentConfigDraft.value as Record<string, any>)[key] = value;
    };

    public updateInsertField = (colName: string, value: string) => {
        // insertRowData 为 ref<对象>：模板展开绑定改为事件回调后必须显式写 .value
        this.table.insertRowData.value[colName] = value;
    };

    public toggleInsertRow = () => {
        this.table.showInsertRow.value = !this.table.showInsertRow.value;
    };

    public selectTab = (tabId: string) => {
        if (!this.tabs.some((tab) => tab.id === tabId)) return;
        this.activeTab.value = tabId;
    };

    public onTabsNavDragStart = (e: MouseEvent | TouchEvent) => {
        const el = this.tabsNavRef.value;
        if (!el) return;
        this.isDragging = true;
        this.dragMoved = false;
        this.dragStartX = (e as TouchEvent).touches ? (e as TouchEvent).touches[0].clientX : (e as MouseEvent).clientX;
        this.scrollStartLeft = el.scrollLeft;
        el.style.scrollBehavior = 'auto';
        if (e.type === 'mousedown') e.preventDefault();
    };

    public onTabsNavDragMove = (e: MouseEvent | TouchEvent) => {
        if (!this.isDragging) return;
        const el = this.tabsNavRef.value;
        if (!el) return;
        const x = (e as TouchEvent).touches ? (e as TouchEvent).touches[0].clientX : (e as MouseEvent).clientX;
        if (!this.dragMoved && Math.abs(x - this.dragStartX) > this.DRAG_MOVE_THRESHOLD) {
            this.dragMoved = true;
            e.preventDefault();
        }
        if (this.dragMoved) el.scrollLeft = this.scrollStartLeft - (x - this.dragStartX);
    };

    public onTabsNavDragEnd = () => {
        this.isDragging = false;
        const el = this.tabsNavRef.value;
        if (el) el.style.scrollBehavior = '';
        if (this.dragMoved) {
            setTimeout(() => {
                this.dragMoved = false;
            }, 0);
        }
    };

    public onTabsNavClickCapture = (e: MouseEvent) => {
        if (this.dragMoved) {
            e.preventDefault();
            e.stopPropagation();
        }
    };

    public scrollTabIntoView = (tabId: string) => {
        const el = this.tabsNavRef.value;
        if (!el) return;
        const btn = el.querySelector(`#admin-tab-${tabId}`) as HTMLElement | null;
        if (btn) {
            const offset = btn.offsetLeft - el.offsetWidth / 2 + btn.offsetWidth / 2;
            el.scrollTo({ left: offset, behavior: 'smooth' });
        }
    };
}
