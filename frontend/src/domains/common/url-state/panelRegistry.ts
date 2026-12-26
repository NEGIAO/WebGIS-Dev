/**
 * UI 面板树状逻辑 ID 与稳定 Bit 槽位注册表（SSOT）。
 *
 * 原则（2026-12-18 批准方案）：
 * - 槽位 bit 只增不复用；废弃节点标记 `deprecated: true`，确保历史分享链接长期兼容；
 * - 仅编码叶节点，恢复时沿 parent 链自动展开祖先；
 * - 同一单选容器下的互斥节点共享 group，写入新节点时自动清零同组其它 bit；
 * - 置于 domains/common/url-state/，严禁导入 ol / cesium。
 */

export type PanelEngineScope = 'common' | 'ol' | 'cesium';
export type PanelAuthScope = 'none' | 'user' | 'admin';

export interface PanelNodeDef {
    id: string;
    bit: number;
    parent?: string;
    groups?: readonly string[];
    engine?: PanelEngineScope;
    auth?: PanelAuthScope;
    deprecated?: boolean;
}

export const PANEL_NODES: readonly PanelNodeDef[] = Object.freeze([
    // ── SidePanel 主页签（0..8）──
    { id: 'side.info', bit: 0, parent: 'side', groups: ['side-main'], engine: 'common' },
    { id: 'side.chat', bit: 1, parent: 'side', groups: ['side-main'], engine: 'common' },
    // V3.7.54：公交 / 驾车页签合并为「路线规划」，旧位保留仅供历史链接还原，不再编码
    { id: 'side.bus', bit: 2, parent: 'side', groups: ['side-main'], engine: 'common', deprecated: true },
    { id: 'side.drive', bit: 3, parent: 'side', groups: ['side-main'], engine: 'common', deprecated: true },
    { id: 'side.compass', bit: 4, parent: 'side', groups: ['side-main'], engine: 'common' },
    { id: 'side.buildings', bit: 5, parent: 'side', groups: ['side-main'], engine: 'common' },
    { id: 'side.georef', bit: 6, parent: 'side', groups: ['side-main'], engine: 'ol' },
    { id: 'side.weather', bit: 7, parent: 'side', groups: ['side-main'], engine: 'common' },
    { id: 'side.route', bit: 8, parent: 'side', groups: ['side-main'], engine: 'common' },

    // ── Toolbox 与 MapDownloader（10..17）──
    { id: 'side.toolbox.layers', bit: 10, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'common' },
    { id: 'side.toolbox.download.config', bit: 11, parent: 'side.toolbox.download', groups: ['side-main', 'toolbox-sub', 'download-tab'], engine: 'ol' },
    { id: 'side.toolbox.download.tasks', bit: 12, parent: 'side.toolbox.download', groups: ['side-main', 'toolbox-sub', 'download-tab'], engine: 'ol' },
    { id: 'side.toolbox.draw', bit: 13, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'ol' },
    { id: 'side.toolbox.measure', bit: 14, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'ol' },
    { id: 'side.toolbox.analysis', bit: 15, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'ol' },
    { id: 'side.toolbox.district', bit: 16, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'ol' },
    { id: 'side.toolbox.style', bit: 17, parent: 'side.toolbox', groups: ['side-main', 'toolbox-sub'], engine: 'common' },

    // ── Account 与 Admin（20..27）──
    { id: 'account.overview', bit: 20, parent: 'account', groups: ['account-tab'], auth: 'user' },
    { id: 'account.security', bit: 21, parent: 'account', groups: ['account-tab'], auth: 'user' },
    { id: 'account.preferences', bit: 22, parent: 'account', groups: ['account-tab'], auth: 'user' },
    { id: 'account.admin.overview', bit: 23, parent: 'account.admin', groups: ['account-tab'], auth: 'admin' },
    { id: 'account.admin.system', bit: 24, parent: 'account.admin', groups: ['account-tab'], auth: 'admin' },
    { id: 'account.admin.agent', bit: 25, parent: 'account.admin', groups: ['account-tab'], auth: 'admin' },
    { id: 'account.admin.database', bit: 26, parent: 'account.admin', groups: ['account-tab'], auth: 'admin' },
    { id: 'account.api', bit: 27, parent: 'account', groups: ['account-tab'], auth: 'admin' },

    // ── 浮动面板（30..35）──
    { id: 'float.weatherBoard', bit: 30, engine: 'common' },
    { id: 'float.logMonitor', bit: 31, engine: 'common' },
    { id: 'float.olDraw', bit: 32, engine: 'ol' },
    { id: 'float.olMeasure', bit: 33, engine: 'ol' },
    { id: 'float.olSpatial', bit: 34, engine: 'ol' },
    { id: 'float.olDistrict', bit: 35, engine: 'ol' },

    // ── Cesium 控制台（40..43）──
    { id: 'cesium.console.scene', bit: 40, parent: 'cesium.console', groups: ['cesium-tab'], engine: 'cesium' },
    { id: 'cesium.console.layers', bit: 41, parent: 'cesium.console', groups: ['cesium-tab'], engine: 'cesium' },
    { id: 'cesium.console.modules', bit: 42, parent: 'cesium.console', groups: ['cesium-tab'], engine: 'cesium' },
    { id: 'cesium.console.data', bit: 43, parent: 'cesium.console', groups: ['cesium-tab'], engine: 'cesium' },

    // ── Cesium 功能模块展开态（44..53，独立于 cesium-tab 互斥组，不改变 modules 叶子判定）──
    { id: 'cesium.mod.scene', bit: 44, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.atmosphere', bit: 45, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.cloud', bit: 46, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.wind', bit: 47, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.fluid', bit: 48, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.shallowWater', bit: 49, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.player', bit: 50, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.analysis', bit: 51, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.planarRoute', bit: 52, parent: 'cesium.console', engine: 'cesium' },
    { id: 'cesium.mod.routeFly', bit: 53, parent: 'cesium.console', engine: 'cesium' },
]);

const NODE_BY_ID = new Map<string, PanelNodeDef>();
const NODE_BY_BIT = new Map<number, PanelNodeDef>();
const NODES_BY_GROUP = new Map<string, string[]>();
const PARENT_IDS = new Set<string>();

for (const node of PANEL_NODES) {
    NODE_BY_ID.set(node.id, node);
    NODE_BY_BIT.set(node.bit, node);
    if (node.parent) {
        PARENT_IDS.add(node.parent);
    }
    for (const group of node.groups || []) {
        const list = NODES_BY_GROUP.get(group) || [];
        list.push(node.id);
        NODES_BY_GROUP.set(group, list);
    }
}

export function getPanelNode(id: string): PanelNodeDef | undefined {
    return NODE_BY_ID.get(id);
}

export function getPanelNodeByBit(bit: number): PanelNodeDef | undefined {
    return NODE_BY_BIT.get(bit);
}

export function isLeafPanelId(id: string): boolean {
    return NODE_BY_ID.has(id) && !PARENT_IDS.has(id);
}

export function getAncestors(id: string): string[] {
    const ancestors: string[] = [];
    let current = NODE_BY_ID.get(id)?.parent;
    while (current) {
        ancestors.unshift(current);
        const parentNode = NODE_BY_ID.get(current);
        if (parentNode?.parent) {
            current = parentNode.parent;
            continue;
        }
        const dotIdx = current.lastIndexOf('.');
        current = dotIdx > 0 ? current.slice(0, dotIdx) : undefined;
    }
    return ancestors;
}

export function getConflictIds(id: string): string[] {
    const node = NODE_BY_ID.get(id);
    if (!node?.groups?.length) return [];
    const conflicts = new Set<string>();
    for (const group of node.groups) {
        for (const memberId of NODES_BY_GROUP.get(group) || []) {
            if (memberId !== id) conflicts.add(memberId);
        }
    }
    return Array.from(conflicts);
}

export function getGroupNodeIds(group: string): string[] {
    return [...(NODES_BY_GROUP.get(group) || [])];
}
