import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dispatchContextMenuCommand } from '../../src/domains/common/layer-tree/menu/commandDispatcher';
import { TOC_MENU_COMMANDS } from '../../src/domains/common/layer-tree/protocol';

/**
 * TOC 右键命令分派回归：所有以 export- 开头的命令不能互相串味。
 *
 * 背景：`export-extent-layer`（边框加入图层树）曾被通用 `startsWith('export-')`
 * 兜底成 CSV 导出，导致栅格图层弹出「当前图层不支持 CSV 导出」且落层链路被吞。
 */

const node = {
    id: 'raster-1',
    actions: { canExportCSV: false },
} as any;

describe('TOC 导出类命令分派', () => {
    it('边框加入图层树只产出 export-extent-layer，绝不落进 CSV 导出', () => {
        const events = dispatchContextMenuCommand({
            key: TOC_MENU_COMMANDS.EXPORT_EXTENT_LAYER,
            node,
        });

        expect(events).toEqual([
            { type: 'export-extent-layer', payload: { layerId: 'raster-1' } },
        ]);
        expect(events.some((event) => event.type === 'export-layer-data')).toBe(false);
    });

    it('真实的 CSV 导出命令仍走 export-layer-data', () => {
        const events = dispatchContextMenuCommand({
            key: TOC_MENU_COMMANDS.EXPORT_CSV,
            node,
        });

        expect(events).toEqual([
            { type: 'export-layer-data', payload: { layerId: 'raster-1', format: 'csv' } },
        ]);
    });

    it('导出子菜单容器不产出事件（不兜底为 CSV）', () => {
        expect(
            dispatchContextMenuCommand({ key: TOC_MENU_COMMANDS.EXPORT_SUBMENU, node }),
        ).toEqual([]);
    });

    it('未知 export-* 业务命令不再被静默兜底成 CSV', () => {
        expect(dispatchContextMenuCommand({ key: 'export-something-new', node })).toEqual([]);
    });
});

/**
 * SidePanel 事件转发回归：TOC 的 export-extent-layer 必须穿透 shell 到达 HomeView
 * 的 handleExportLayerExtent，才能触发数据源注册并入 TOC 管理。
 */
describe('SidePanel 边框落层事件转发', () => {
    const sidePanelTs = readFileSync(
        new URL('../../src/domains/common/shell/SidePanel.ts', import.meta.url),
        'utf8',
    );
    const sidePanelVue = readFileSync(
        new URL('../../src/domains/common/shell/SidePanel.vue', import.meta.url),
        'utf8',
    );

    it('emits 契约（类型与运行时数组）均声明 export-extent-layer', () => {
        expect((sidePanelTs.match(/'export-extent-layer'/g) || []).length).toBeGreaterThanOrEqual(2);
    });

    it('模板把 ToolboxPanel 的 export-extent-layer 向上转发', () => {
        expect(sidePanelVue).toMatch(
            /@export-extent-layer="\$emit\('export-extent-layer', \$event\)"/,
        );
    });
});
