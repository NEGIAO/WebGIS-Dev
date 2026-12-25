import { describe, expect, it, vi } from 'vitest';
import {
    buildTriggerPatterns,
    CAPABILITY_GROUPS,
    CORE_CAPABILITIES,
    REGISTERED_TOOL_NAMES,
} from '@common/chat/constants/agentCapabilityRegistry';
import {
    AGENT_TOOLS,
    formatToolResultForLLM,
    formatToolResultForUser,
    parseToolCallsFromText,
} from '@common/chat/constants/agentToolsSchema';
import { createMapCommandBus } from '@common/chat/agent/MapCommandBus';
import { createGISCommander } from '@common/command-bus/GISCommander';

describe('R2-W5 Agent capability registry, schema parity & tool boundaries', () => {
    it('keeps agentCapabilityRegistry and AGENT_TOOLS tool names in exact 1:1 parity with valid triggers', () => {
        const schemaNames = AGENT_TOOLS.map((tool) => tool.function.name);
        expect(new Set(schemaNames).size).toBe(schemaNames.length);

        const registryList = [...CORE_CAPABILITIES, ...CAPABILITY_GROUPS.flatMap((g) => g.names)];
        expect(new Set(registryList).size).toBe(registryList.length);
        expect([...REGISTERED_TOOL_NAMES].sort()).toEqual([...schemaNames].sort());

        for (const group of CAPABILITY_GROUPS) {
            const patterns = buildTriggerPatterns(group.group);
            expect(patterns.length).toBeGreaterThan(0);
            for (const p of patterns) {
                expect(p).toBeInstanceOf(RegExp);
            }
        }
    });

    it('rejects 3D-only commands on 2D engine, unknown commands, and missing adapters with structured codes', async () => {
        const bus = createMapCommandBus({
            getActiveView: () => 'ol',
            adapters: {
                ol: {
                    setLayerVisibility: vi.fn(async () => ({ success: true, code: 'OK' })),
                },
                cesium: {
                    setCameraOrientation: vi.fn(async () => ({ success: true, code: 'OK' })),
                },
            },
        });

        const rejected3D = await bus.execute('setCameraOrientation', { heading: 10, pitch: -30 });
        expect(rejected3D).toMatchObject({
            success: false,
            code: 'COMMAND_UNSUPPORTED_FOR_VIEW',
            view: 'ol',
            supportedViews: ['cesium'],
        });

        const unknown = await bus.execute('deleteEverythingNow');
        expect(unknown).toMatchObject({ success: false, code: 'UNKNOWN_COMMAND' });

        const missingHandler = await bus.execute('exportLayerGeoJson', { layerId: 'abc' });
        expect(missingHandler).toMatchObject({ success: false, code: 'MAP_RUNTIME_NOT_READY' });

        const commander = createGISCommander({ commandBus: bus });
        expect(await commander.getLayerInfo({ layerId: '  ' })).toMatchObject({
            success: false,
            code: 'INVALID_ARGUMENT',
        });
        expect(await commander.getWeather({ city: '', adcode: '' })).toMatchObject({
            success: false,
            code: 'INVALID_ARGUMENT',
        });
        expect(commander.readMeasureResult()).toMatchObject({
            success: false,
        });
    });

    it('handles malformed JSON tool blocks safely and truncates oversized GeoJSON previews for LLM context', () => {
        expect(parseToolCallsFromText('')).toBeNull();
        expect(parseToolCallsFromText('```tool_call\n{not valid json}\n```')).toBeNull();
        expect(
            parseToolCallsFromText('```json\n[{"name":"list_layers","arguments":{}},{"broken":1}]\n```'),
        ).toEqual([{ name: 'list_layers', arguments: {} }]);

        const hugeGeoJson = 'x'.repeat(7000);
        const formatted = formatToolResultForLLM('export_layer_geojson', {
            success: true,
            code: 'OK',
            message: 'ok',
            geojson: hugeGeoJson,
        });
        expect(formatted).toContain('"geojsonPreviewTruncated":true');
        expect(formatted).toContain('(truncated)');
        expect(formatToolResultForUser('remove_layer', { success: false, message: 'missing id' })).toContain('失败');
    });
});
