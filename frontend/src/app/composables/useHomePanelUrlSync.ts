/**
 * HomeView 壳层与 UI 面板 URL 压缩状态（`ui` 参数）双向同步。
 *
 * 三阶段消费：
 * - Stage 1（壳层立即恢复）：恢复 SidePanel 主页签、Toolbox 子页签、weatherBoard、logMonitor；
 * - Stage 2（子面板按需认领）：保留 side.toolbox.download.* 与 cesium.console.* 待对应懒组件认领；
 * - Stage 3（鉴权就绪后校验消费）：游客可恢复 account.overview/security/preferences；未获取身份或非管理员时静默剥离受限 account.* 节点并回写 URL。
 */

import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue';
import { getAuthUser } from '@common/user/services/auth';
import { useAuthStore } from '@common/user/stores/useAuthStore';
import { usePanelUrlStore } from '@common/url-state/stores/usePanelUrlStore';

const DIRECT_SIDE_TABS = new Set([
    'info',
    'chat',
    'route',
    'compass',
    'buildings',
    'georef',
    'weather',
]);

const TOOLBOX_SUB_TABS = new Set([
    'layers',
    'draw',
    'style',
    'measure',
    'analysis',
    'district',
]);

export interface UseHomePanelUrlSyncDeps {
    is3DMode: Ref<boolean>;
    isSidePanelCollapsed: Ref<boolean>;
    shouldLoadSidePanel: Ref<boolean>;
    activeSidePanelTab: Ref<string>;
    /** 路线规划面板初始交通方式（还原旧 bus / drive 链接时落到对应方式） */
    routeInitialMode: Ref<string>;
    toolboxTab: Ref<string>;
    isWeatherBoardMode: Ref<boolean>;
    shouldLoadWeatherChartPanel: Ref<boolean>;
    logMonitorVisible: Ref<boolean>;
    isAccountPanelOpen: Ref<boolean>;
    openCompassPanel: () => Promise<void>;
    openGeorefPanel: () => Promise<void>;
}

export function useHomePanelUrlSync(deps: UseHomePanelUrlSyncDeps): void {
    const panelUrlStore = usePanelUrlStore();
    const authStore = useAuthStore();

    function syncSidePanelToUrl(): void {
        if (deps.isSidePanelCollapsed.value) {
            panelUrlStore.clearGroup('side-main');
            return;
        }
        const tab = deps.activeSidePanelTab.value;
        if (tab === 'toolbox') {
            const sub = deps.toolboxTab.value;
            if (sub === 'download') {
                // download 子页签由 MapDownloader 细化到 config / tasks
                const currentDownload = panelUrlStore.activeIds.find((id) =>
                    id.startsWith('side.toolbox.download.'),
                );
                panelUrlStore.setNodeActive(currentDownload || 'side.toolbox.download.config', true);
                return;
            }
            const subId = TOOLBOX_SUB_TABS.has(sub) ? `side.toolbox.${sub}` : 'side.toolbox.layers';
            panelUrlStore.setNodeActive(subId, true);
            return;
        }
        if (DIRECT_SIDE_TABS.has(tab)) {
            panelUrlStore.setNodeActive(`side.${tab}`, true);
        }
    }

    function applyStage1ShellRestore(): void {
        const sidePending = panelUrlStore.peekPendingByPrefix('side.');
        for (const id of sidePending) {
            if (id.startsWith('side.toolbox.download.')) {
                // 仅展开父级，保留具体叶节点待 MapDownloader 挂载后认领
                deps.toolboxTab.value = 'download';
                deps.activeSidePanelTab.value = 'toolbox';
                deps.shouldLoadSidePanel.value = true;
                deps.isSidePanelCollapsed.value = false;
                continue;
            }
            if (id.startsWith('side.toolbox.')) {
                const sub = id.slice('side.toolbox.'.length);
                if (TOOLBOX_SUB_TABS.has(sub)) {
                    deps.toolboxTab.value = sub;
                    deps.activeSidePanelTab.value = 'toolbox';
                    deps.shouldLoadSidePanel.value = true;
                    deps.isSidePanelCollapsed.value = false;
                }
                panelUrlStore.claimByPrefix(id);
                continue;
            }
            const tab = id.slice('side.'.length);
            if (tab === 'compass') {
                void deps.openCompassPanel();
            } else if (tab === 'georef' && !deps.is3DMode.value) {
                void deps.openGeorefPanel();
            } else if (tab === 'bus' || tab === 'drive') {
                // V3.7.54：旧分享链接的公交 / 驾车页签已合并为路线规划，落到对应交通方式
                deps.routeInitialMode.value = tab === 'bus' ? 'transit' : 'drive';
                deps.activeSidePanelTab.value = 'route';
                deps.shouldLoadSidePanel.value = true;
                deps.isSidePanelCollapsed.value = false;
            } else if (DIRECT_SIDE_TABS.has(tab)) {
                if (tab === 'weather') deps.shouldLoadWeatherChartPanel.value = true;
                deps.activeSidePanelTab.value = tab;
                deps.shouldLoadSidePanel.value = true;
                deps.isSidePanelCollapsed.value = false;
            }
            panelUrlStore.claimByPrefix(id);
        }

        const weatherClaimed = panelUrlStore.claimByPrefix('float.weatherBoard');
        if (weatherClaimed.includes('float.weatherBoard')) {
            deps.shouldLoadWeatherChartPanel.value = true;
            deps.isWeatherBoardMode.value = true;
        }
        const logClaimed = panelUrlStore.claimByPrefix('float.logMonitor');
        if (logClaimed.includes('float.logMonitor')) {
            deps.logMonitorVisible.value = true;
        }
    }

    function tryConsumeAuthStage3(): void {
        if (authStore.isAuthChecking) return;
        if (panelUrlStore.peekPendingByPrefix('account.').length === 0) return;
        const user = authStore.user || getAuthUser();
        const role = String(user?.role || '').toLowerCase();
        const isAuthenticated = Boolean(user);
        const isAdmin = isAuthenticated && role === 'admin';
        const allowed = panelUrlStore.consumeAuthPending({ isAuthenticated, isAdmin });
        if (allowed.length > 0) {
            deps.isAccountPanelOpen.value = true;
        }
    }

    onMounted(() => {
        panelUrlStore.beginRestore(undefined, deps.is3DMode.value ? 'cesium' : 'ol');
        applyStage1ShellRestore();
        tryConsumeAuthStage3();
    });

    watch(
        [() => authStore.user, () => authStore.isAuthChecking],
        () => {
            tryConsumeAuthStage3();
        },
    );

    watch(
        () => deps.is3DMode.value,
        (is3D) => {
            if (is3D) {
                panelUrlStore.clearByPrefix('float.ol');
            } else {
                panelUrlStore.clearByPrefix('cesium.');
            }
        },
    );

    watch(
        [deps.isSidePanelCollapsed, deps.activeSidePanelTab, deps.toolboxTab],
        () => syncSidePanelToUrl(),
    );

    watch(
        () => deps.isWeatherBoardMode.value,
        (open) => panelUrlStore.setNodeActive('float.weatherBoard', open),
    );

    watch(
        () => deps.logMonitorVisible.value,
        (open) => panelUrlStore.setNodeActive('float.logMonitor', open),
    );

    watch(
        () => deps.isAccountPanelOpen.value,
        (open) => {
            if (!open) panelUrlStore.clearGroup('account-tab');
        },
    );

    onBeforeUnmount(() => {
        panelUrlStore.flushSync();
    });
}
