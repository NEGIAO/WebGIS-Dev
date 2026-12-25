/**
 * 功能名称：API 配额与调用日志管理面板逻辑层
 * 说    明：采用视图层（ApiManagementPanel.vue）与逻辑层（ApiManagementPanel.ts）分离范式；
 *           承载按用户配额消耗、模型调用统计、调用日志分页排序、统一 API 额度池编辑与密钥管理页签。
 */
import { computed, defineComponent, markRaw, onMounted, ref, type ComputedRef, type Ref } from 'vue';
import { BarChart3, Info, KeyRound, Link2, ScrollText, Search as SearchIcon, Settings } from '@lucide/vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import {
    apiAdminApiLogs,
    apiAdminApiUsageByModel,
    apiAdminGetApiQuota,
    apiAdminQuotaUsageByUser,
    apiAdminUpdateApiQuota,
} from '@/api/backend/admin';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { formatDateTime } from '@common/utils/datetime';
import ApiKeysManagementPanel from './ApiKeysManagementPanel.vue';

function createSortedComputed(
    source: Ref<any[]>,
    sortKeyRef: Ref<string>,
    sortDirRef: Ref<string>,
) {
    return computed(() => {
        const list = [...source.value];
        const key = sortKeyRef.value;
        const multiplier = sortDirRef.value === 'asc' ? 1 : -1;

        return list.sort((a, b) => {
            let va = a[key];
            let vb = b[key];
            if (key === 'success_rate') {
                va = Number(a.call_count) > 0 ? Number(a.success_count) / Number(a.call_count) : 0;
                vb = Number(b.call_count) > 0 ? Number(b.success_count) / Number(b.call_count) : 0;
            }

            if (key === 'last_used_at' || key === 'timestamp') {
                va = new Date(va).getTime() || 0;
                vb = new Date(vb).getTime() || 0;
                return multiplier * (va - vb);
            }

            if (typeof va === 'string' && typeof vb === 'string') {
                return multiplier * (va < vb ? -1 : va > vb ? 1 : 0);
            }

            va = Number(va) || 0;
            vb = Number(vb) || 0;

            return multiplier * (va - vb);
        });
    });
}

function toggleSortField(key: string, keyRef: Ref<string>, dirRef: Ref<string>): void {
    if (keyRef.value === key) {
        dirRef.value = dirRef.value === 'asc' ? 'desc' : 'asc';
    } else {
        keyRef.value = key;
        dirRef.value = 'desc';
    }
}

export default defineComponent({
    name: 'ApiManagementPanel',
    components: {
        Info,
        SearchIcon,
        ApiKeysManagementPanel,
        ThemedSelect,
    },
    setup() {
        return new Instance();
    },
});

export class Instance {
    /** 所有可见与无障碍文案共用翻译入口，computed 保证切换语言后刷新且为实例自有属性（Vue 3 模板可访问）。 */
    public t: ReturnType<typeof useLocale>['t'];
    /** 统计天数筛选项（系统主题下拉，不使用浏览器原生 select） */
    public dayFilterOptions: ComputedRef<Array<{ value: number; label: string }>>;
    /**
     * 表格骨架的列宽节奏（V3.7.25）。
     * 按 6 列设计，实际列数更少时取前 N 项 —— 四张表（用户配额 / 模型统计 / 调用日志）
     * 共用一套比例，避免每张表各写一串魔法数字。
     */
    public skColWidths = ['16%', '12%', '20%', '16%', '14%', '22%'];
    /** 表格骨架预占行数：与首屏默认分页可见行数同量级，加载完成时高度变化最小 */
    public skRowCount = 6;
    public activeTab = ref('by-user');
    public tabs: ComputedRef<Array<{ id: string; icon: any; label: string; desc: string }>>;

    // 用户统计
    public userStats = ref<any[]>([]);
    public loadingUserStats = ref(false);
    public userStatsFilter = ref({ days: 7 });
    public userStatsSearch = ref('');
    public sortKey = ref('total_cost');
    public sortDir = ref('desc');
    public userStatsColumns: ComputedRef<Array<{ key: string; label: string }>>;

    // 模型调用统计
    public endpointStats = ref<any[]>([]);
    public loadingEndpointStats = ref(false);
    public endpointStatsFilter = ref({ days: 7 });
    public endpointSortKey = ref('call_count');
    public endpointSortDir = ref('desc');
    public endpointStatsColumns: ComputedRef<Array<{ key: string; label: string }>>;

    // API 日志
    public apiLogs = ref<any[]>([]);
    public loadingLogs = ref(false);
    public logsFilter = ref({
        username: '',
        endpoint: '',
        days: 7,
        limit: 50,
        offset: 0,
    });
    public logsSortKey = ref('timestamp');
    public logsSortDir = ref('desc');
    public logsColumns: ComputedRef<Array<{ key: string; label: string }>>;

    // 统一 API 额度池
    public apiQuota = ref({ guest: 100, registered: 1000, admin: 9999 });
    public loadingQuota = ref(false);
    public editingQuota = ref(false);
    public savingQuota = ref(false);
    public quotaDraft = ref({ guest_limit: 100, registered_limit: 1000, admin_limit: 9999 });

    public sortedUserStats: ReturnType<typeof createSortedComputed>;
    public sortedEndpointStats: ReturnType<typeof createSortedComputed>;
    public sortedLogs: ReturnType<typeof createSortedComputed>;

    private message = useMessage();

    constructor() {
        const { t } = useLocale();
        this.t = t;

        // Vue 3 的 setupState 只识别实例自有属性（hasOwn），class 原型 getter 在模板中会解析为 undefined；
        // 用 computed 挂载为自有属性，既能被 proxyRefs 自动解包，又保持语言切换响应性。
        this.dayFilterOptions = computed(() => [
            { value: 7, label: this.t('apiManagement.last7d') },
            { value: 30, label: this.t('apiManagement.last30d') },
            { value: 90, label: this.t('apiManagement.last90d') },
        ]);

        this.tabs = computed(() => [
            { id: 'by-user', icon: markRaw(BarChart3), label: this.t('apiManagement.tabs.byUser'), desc: this.t('apiManagement.tabs.byUserDesc') },
            { id: 'by-endpoint', icon: markRaw(Link2), label: this.t('apiManagement.tabs.byEndpoint'), desc: this.t('apiManagement.tabs.byEndpointDesc') },
            { id: 'logs', icon: markRaw(ScrollText), label: this.t('apiManagement.tabs.logs'), desc: this.t('apiManagement.tabs.logsDesc') },
            { id: 'quota', icon: markRaw(Settings), label: this.t('apiManagement.tabs.quota'), desc: this.t('apiManagement.tabs.quotaDesc') },
            { id: 'api-keys', icon: markRaw(KeyRound), label: this.t('apiManagement.tabs.apiKeys'), desc: this.t('apiManagement.tabs.apiKeysDesc') },
        ]);

        this.userStatsColumns = computed(() => [
            { key: 'username', label: this.t('apiManagement.username') },
            { key: 'role', label: this.t('apiManagement.role') },
            { key: 'total_cost', label: this.t('apiManagement.totalCost') },
            { key: 'today_cost', label: this.t('apiManagement.todayCost') },
            { key: 'active_days', label: this.t('apiManagement.activeDays') },
            { key: 'last_used_at', label: this.t('apiManagement.lastUsed') },
        ]);

        this.endpointStatsColumns = computed(() => [
            { key: 'base_url', label: this.t('apiManagement.baseUrl') },
            { key: 'model', label: this.t('apiManagement.model') },
            { key: 'call_count', label: this.t('apiManagement.callCount') },
            { key: 'success_count', label: this.t('apiManagement.success') },
            { key: 'error_count', label: this.t('apiManagement.errorCount') },
            { key: 'success_rate', label: this.t('apiManagement.successRate') },
            { key: 'avg_response_time_ms', label: this.t('apiManagement.avgResponseTime') },
            { key: 'max_response_time_ms', label: this.t('apiManagement.maxMinResponseTime') },
            { key: 'last_used_at', label: this.t('apiManagement.lastUsed') },
        ]);

        this.logsColumns = computed(() => [
            { key: 'timestamp', label: this.t('apiManagement.time') },
            { key: 'username', label: this.t('apiManagement.username') },
            { key: 'role', label: this.t('apiManagement.role') },
            { key: 'api_endpoint', label: this.t('apiManagement.endpoint') },
            { key: 'status_code', label: this.t('apiManagement.statusCode') },
            { key: 'response_time_ms', label: this.t('apiManagement.responseTime') },
        ]);

        const filteredUserStats = computed(() => {
            const keyword = this.userStatsSearch.value.trim().toLowerCase();
            return keyword
                ? this.userStats.value.filter((s: any) =>
                      String(s.username || '').toLowerCase().includes(keyword),
                  )
                : this.userStats.value;
        });

        this.sortedUserStats = createSortedComputed(filteredUserStats, this.sortKey, this.sortDir);
        this.sortedEndpointStats = createSortedComputed(
            this.endpointStats,
            this.endpointSortKey,
            this.endpointSortDir,
        );
        this.sortedLogs = createSortedComputed(this.apiLogs, this.logsSortKey, this.logsSortDir);

        onMounted(async () => {
            await Promise.allSettled([
                this.loadUserStats(),
                this.loadEndpointStats(),
                this.loadLogs(),
                this.loadQuotaConfig(),
            ]);
        });
    }

    public selectTab = (tabId: string) => {
        if (!this.tabs.value.some((tab) => tab.id === tabId)) return;
        this.activeTab.value = tabId;
    };

    /** 切换页签并把目标页签滚入可视区（窄屏横向滚动时避免选中项留在屏外） */
    public selectTabAndReveal = (tabId: string, event: MouseEvent) => {
        this.selectTab(tabId);
        const el = event.currentTarget as HTMLElement | null;
        el?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    };

    public toggleSort = (key: string) => {
        toggleSortField(key, this.sortKey, this.sortDir);
    };

    public toggleEndpointSort = (key: string) => {
        toggleSortField(key, this.endpointSortKey, this.endpointSortDir);
    };

    public toggleLogsSort = (key: string) => {
        toggleSortField(key, this.logsSortKey, this.logsSortDir);
    };

    public formatTime = (isoString: any) => {
        return formatDateTime(isoString, {
            locale: 'zh-CN',
            withSeconds: true,
            invalidText: null,
        });
    };

    public formatEndpoint = (endpoint: string) => {
        if (!endpoint) return 'N/A';
        const parts = endpoint.split('/');
        return parts.slice(-2).join('/') || endpoint;
    };

    public calcSuccessRate = (successCount: number, totalCount: number) => {
        if (totalCount === 0) return '0';
        return ((successCount / totalCount) * 100).toFixed(1);
    };

    public getStatusClass = (statusCode: number) => {
        if (statusCode >= 200 && statusCode < 300) return 'success';
        if (statusCode >= 400 && statusCode < 500) return 'client-error';
        if (statusCode >= 500) return 'server-error';
        return 'info';
    };

    public loadUserStats = async () => {
        this.loadingUserStats.value = true;
        try {
            const result = await apiAdminQuotaUsageByUser(this.userStatsFilter.value.days, 100);
            this.userStats.value = result?.data || [];
        } catch (error: any) {
            this.message.error(this.t('apiManagement.loadUserStatsFailed', { error: error.message }));
        } finally {
            this.loadingUserStats.value = false;
        }
    };

    public loadEndpointStats = async () => {
        this.loadingEndpointStats.value = true;
        try {
            const result = await apiAdminApiUsageByModel(this.endpointStatsFilter.value.days, 50);
            this.endpointStats.value = result?.data || [];
        } catch (error: any) {
            this.message.error(this.t('apiManagement.loadEndpointStatsFailed', { error: error.message }));
        } finally {
            this.loadingEndpointStats.value = false;
        }
    };

    public loadLogs = async () => {
        this.loadingLogs.value = true;
        try {
            const result = await apiAdminApiLogs(
                this.logsFilter.value.limit,
                this.logsFilter.value.offset,
                this.logsFilter.value.username || undefined,
                this.logsFilter.value.endpoint || undefined,
                this.logsFilter.value.days,
            );
            this.apiLogs.value = result?.data || [];
        } catch (error: any) {
            this.message.error(this.t('apiManagement.loadLogsFailed', { error: error.message }));
        } finally {
            this.loadingLogs.value = false;
        }
    };

    public prevLogsPage = async () => {
        if (this.loadingLogs.value || this.logsFilter.value.offset === 0) return;
        this.logsFilter.value.offset = Math.max(
            0,
            this.logsFilter.value.offset - this.logsFilter.value.limit,
        );
        await this.loadLogs();
    };

    public nextLogsPage = async () => {
        if (this.loadingLogs.value || this.apiLogs.value.length < this.logsFilter.value.limit) return;
        this.logsFilter.value.offset += this.logsFilter.value.limit;
        await this.loadLogs();
    };

    public loadQuotaConfig = async () => {
        this.loadingQuota.value = true;
        try {
            const result = await apiAdminGetApiQuota();
            const src = result?.data;
            if (
                src &&
                typeof src.guest_daily_quota === 'number' &&
                typeof src.registered_daily_quota === 'number'
            ) {
                this.apiQuota.value = {
                    guest: src.guest_daily_quota,
                    registered: src.registered_daily_quota,
                    // V3.7.26：兼容旧后端未返回 admin 字段的场景，回落默认 9999
                    admin: typeof src.admin_daily_quota === 'number' ? src.admin_daily_quota : 9999,
                };
            } else {
                this.apiQuota.value = { guest: 100, registered: 1000, admin: 9999 };
            }
        } catch (error: any) {
            console.warn('[ApiManagementPanel] 读取 API 额度失败:', error);
            this.message.error(this.t('apiManagement.loadQuotaFailed', { error: error.message }));
        } finally {
            this.loadingQuota.value = false;
        }
    };

    public startEditQuota = () => {
        this.quotaDraft.value = {
            guest_limit: this.apiQuota.value.guest,
            registered_limit: this.apiQuota.value.registered,
            admin_limit: this.apiQuota.value.admin,
        };
        this.editingQuota.value = true;
    };

    public cancelEditQuota = () => {
        this.editingQuota.value = false;
    };

    public saveQuotaConfig = async () => {
        const guestLimit = Number(this.quotaDraft.value.guest_limit);
        const registeredLimit = Number(this.quotaDraft.value.registered_limit);
        const adminLimit = Number(this.quotaDraft.value.admin_limit);

        if (!Number.isFinite(guestLimit) || guestLimit < 1) {
            this.message.error(this.t('apiManagement.guestMinQuota'));
            return;
        }
        if (!Number.isFinite(registeredLimit) || registeredLimit < 1) {
            this.message.error(this.t('apiManagement.registeredMinQuota'));
            return;
        }
        if (!Number.isFinite(adminLimit) || adminLimit < 1) {
            this.message.error(this.t('apiManagement.adminMinQuota'));
            return;
        }

        this.savingQuota.value = true;
        try {
            await apiAdminUpdateApiQuota(guestLimit, registeredLimit, adminLimit);
            this.message.success(this.t('apiManagement.quotaSaved'));
            this.editingQuota.value = false;
            await this.loadQuotaConfig();
        } catch (error: any) {
            this.message.error(this.t('apiManagement.saveQuotaFailed', { error: error.message }));
        } finally {
            this.savingQuota.value = false;
        }
    };
}
