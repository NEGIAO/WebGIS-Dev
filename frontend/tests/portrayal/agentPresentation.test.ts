import { afterEach, describe, expect, it } from 'vitest';
import { createStyleDocument, getPresentation, registerPresentationPort, resolvePresentation } from '../../src/domains/common/portrayal';
import type { StyleDocument, TargetCapabilities, TargetRef } from '../../src/domains/common/portrayal';
import { AgentExecutor } from '../../src/domains/common/chat/agent/AgentExecutor';
import { createGISCommander } from '../../src/domains/common/command-bus/GISCommander';
import { createMapCommandBus } from '../../src/domains/common/chat/agent/MapCommandBus';
import { createOlMapCommandAdapter } from '../../src/domains/common/chat/agent/mapCommand/olAdapter';
import { createCesiumMapCommandAdapter } from '../../src/domains/common/chat/agent/mapCommand/cesiumAdapter';
import { AGENT_TOOLS } from '../../src/domains/common/chat/constants/agentToolsSchema';
import { REGISTERED_TOOL_NAMES } from '../../src/domains/common/chat/constants/agentCapabilityRegistry';

const disposers: Array<() => void> = [];
const capabilities: TargetCapabilities = { renderer: 'ol-canvas', symbol: { support: 'native' }, label: { support: 'native' }, linePlacement: { support: 'native' }, declutter: { support: 'native' }, fillPattern: { support: 'native' }, rules: { support: 'native' } };

/** 注册隔离的真实文档端口，读取写入结果而非验证 mock 调用次数。 */
function bind(engine: TargetRef['engine'], layerId: string) {
    const target: TargetRef = { sceneId: `agent-${engine}`, engine, layerId };
    let document: StyleDocument = createStyleDocument({ sourcePolicy: 'preserve', sourceStyles: { a: { symbol: { fillColor: '#ff0000' }, label: { enabled: true, color: '#123456' } } } });
    disposers.push(registerPresentationPort({ target, capabilities: { ...capabilities, ...(engine === 'cesium' ? { renderer: 'cesium-entity', linePlacement: { support: 'unsupported' } } : {}) }, exists: () => true, read: () => document, apply: (next) => { document = next; } }));
    return { target, document: () => document };
}

afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });

describe('Agent unified presentation commands', () => {
    it('routes tools through commander, fixed bus and both active engine adapters', async () => {
        const ol = bind('openlayers', 'roads'); const cesium = bind('cesium', 'roads');
        let active = 'ol';
        const bus = createMapCommandBus({ getActiveView: () => active, adapters: { ol: createOlMapCommandAdapter(), cesium: createCesiumMapCommandAdapter() } });
        const executor = new AgentExecutor({ gisCommander: createGISCommander({ commandBus: bus }) });
        expect((await executor.executeToolCall({ name: 'set_layer_style', arguments: { layerId: 'roads', style: { strokeWidth: 5, fillColor: '#00ff00' } } })).result.success).toBe(true);
        expect(resolvePresentation(ol.document(), { featureId: 'a' }).symbol.fillColor).toBe('#00ff00');
        expect(resolvePresentation(cesium.document(), { featureId: 'a' }).symbol.fillColor).toBe('#ff0000');
        active = 'cesium';
        const result = await executor.executeToolCall({ name: 'set_layer_label', arguments: { layerId: 'cesium:roads', featureId: 'a', label: { enabled: false, color: '#654321' } } });
        expect(result.result.success).toBe(true);
        expect(getPresentation({ ...cesium.target, featureId: 'a' })?.resolved.label.enabled).toBe(false);
        expect(cesium.document().sourcePolicy).toBe('preserve');
        expect(getPresentation({ ...cesium.target, featureId: 'a' })?.resolved.label.color).toBe('#654321');
    });

    it('keeps source graphics and explicit layer label edits independent', async () => {
        const { target, document } = bind('openlayers', 'labels'); const adapter = createOlMapCommandAdapter();
        await adapter.setLayerLabel({ layerId: 'labels', label: { color: '#fedcba', fontSize: 20, enabled: false } });
        const resolved = getPresentation({ ...target, featureId: 'a' })!.resolved;
        expect(document().sourcePolicy).toBe('preserve');
        expect(resolved.symbol.fillColor).toBe('#ff0000');
        expect(resolved.label).toMatchObject({ color: '#fedcba', fontSize: 20, enabled: false });
    });

    it('rejects invalid, unknown and unsupported fields without a committed revision', async () => {
        const { target } = bind('cesium', 'invalid'); const adapter = createCesiumMapCommandAdapter();
        for (const style of [{ strokeWidth: -1 }, { arbitraryScript: 'alert(1)' }, {}, { fillColor: null }]) {
            expect((await adapter.setLayerStyle({ layerId: 'invalid', style })).code).toBe('INVALID_ARGUMENT');
        }
        expect((await adapter.setLayerLabel({ layerId: 'invalid', label: { enabled: true, placement: 'line' } })).code).toBe('CAPABILITY_UNSUPPORTED');
        expect((await adapter.setLayerStyle({ layerId: 'invalid', style: { strokeWidth: 4 }, expectedRevision: 99 })).code).toBe('REVISION_CONFLICT');
        expect(getPresentation(target)?.revision).toBe(0);
        expect((await adapter.setLayerStyle({ layerId: 'missing', style: { strokeWidth: 4 } })).code).toBe('TARGET_NOT_FOUND');
    });

    it('declares and routes both tools from the capability registry with closed schemas', () => {
        for (const name of ['set_layer_style', 'set_layer_label']) {
            expect(REGISTERED_TOOL_NAMES.has(name)).toBe(true);
            const schema = AGENT_TOOLS.find((tool) => tool.function.name === name)!.function.parameters;
            expect(schema.additionalProperties).toBe(false);
            expect(schema.required).toContain('layerId');
        }
    });
});
