import { describe, expect, it } from 'vitest';
import {
    DEFAULT_GEOREF_PROMPT_PRESET_ID,
    GEOREF_PROMPT_PRESETS,
    LAND_COVER_FIXED_PALETTE,
    SINGLE_EXTRACT_COLOR_MAP,
    resolveGeorefPromptPreset,
} from '../../src/domains/common/data-import/utils/georefPromptPresets';
import { buildGeorefPromptText } from '../../src/domains/common/data-import/utils/georefPromptBuilder';
import { loadLocaleMessages, setLocaleLanguage, translate } from '../../src/domains/common/app/useLocale';
import zhCN from '../../src/locales/zh-CN/misc';
import enUS from '../../src/locales/en-US/misc';

type LocaleNode = Record<string, unknown>;

function pick(locale: LocaleNode, path: string): unknown {
    return path.split('.').reduce<unknown>((node, key) => {
        if (node && typeof node === 'object') return (node as LocaleNode)[key];
        return undefined;
    }, locale);
}

describe('GeorefStudio prompt presets', () => {
    it('keeps preset ids unique, includes croplandParcel and drops vectorGeojson', () => {
        const ids = GEOREF_PROMPT_PRESETS.map((preset) => preset.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toContain(DEFAULT_GEOREF_PROMPT_PRESET_ID);
        expect(ids).toContain('croplandParcel');
        expect(ids).not.toContain('vectorGeojson');
    });

    it('resolves unknown or missing ids back to the default preset', () => {
        const fallback = resolveGeorefPromptPreset(DEFAULT_GEOREF_PROMPT_PRESET_ID);
        expect(resolveGeorefPromptPreset('vectorGeojson').id).toBe(fallback.id);
        expect(resolveGeorefPromptPreset('not-a-preset').id).toBe(fallback.id);
        expect(resolveGeorefPromptPreset(null).id).toBe(fallback.id);
        expect(resolveGeorefPromptPreset(undefined).id).toBe(fallback.id);
    });

    it('has label, hint and task text in both locales for every preset', () => {
        for (const preset of GEOREF_PROMPT_PRESETS) {
            for (const [name, locale] of [['zh-CN', zhCN], ['en-US', enUS]] as const) {
                for (const key of [preset.labelKey, preset.hintKey, preset.taskKey, preset.modeRuleKey]) {
                    const value = pick(locale as unknown as LocaleNode, key);
                    expect(typeof value, `${name} 缺少 ${key}`).toBe('string');
                    expect((value as string).trim().length, `${name} 的 ${key} 为空`).toBeGreaterThan(0);
                }
            }
        }
    });

    it('keeps placeholders well-formed in every task template', () => {
        for (const preset of GEOREF_PROMPT_PRESETS) {
            for (const locale of [zhCN, enUS]) {
                const task = pick(locale as unknown as LocaleNode, preset.taskKey) as string;
                const braces = task.match(/[{}]/g) || [];
                expect(braces.length % 2, `${preset.id} 占位符括号不配对`).toBe(0);
                const names = [...task.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
                for (const name of names) {
                    expect(['w', 'h', 'ratio', 'res', 'gw', 'gh', 'tw', 'th', 'landCoverPalette', 'extractColor']).toContain(name);
                }
            }
        }
    });

    it('interpolates LAND_COVER_FIXED_PALETTE hex/RGB values into both locale prompts', async () => {
        expect(LAND_COVER_FIXED_PALETTE).toHaveLength(6);
        for (const lang of ['zh-CN', 'en-US'] as const) {
            const locale = lang === 'zh-CN' ? zhCN : enUS;
            setLocaleLanguage(lang);
            await loadLocaleMessages();
            const rendered = buildGeorefPromptText({
                estimate: null,
                expectedSize: { width: 1024, height: 1024 },
                aspectRatioId: '1:1',
                bbox: { minLat: 34.8, maxLat: 34.82 },
                taskKey: 'georef.promptTask.landCoverClassify',
                t: translate,
            });
            expect(rendered).not.toContain('{landCoverPalette}');
            for (const entry of LAND_COVER_FIXED_PALETTE) {
                expect(rendered.toLowerCase()).toContain(entry.hex.toLowerCase());
                expect(rendered).toContain(`RGB(${entry.rgb[0]}, ${entry.rgb[1]}, ${entry.rgb[2]})`);
                expect(typeof pick(locale as unknown as LocaleNode, entry.labelKey)).toBe('string');
            }
        }
    });

    it('uses in-place chroma-key flat overlay without alpha=0 or lighting contradictions', async () => {
        const singleIds = ['roadExtract', 'buildingExtract', 'waterExtract', 'vegetationExtract'] as const;
        for (const lang of ['zh-CN', 'en-US'] as const) {
            setLocaleLanguage(lang);
            await loadLocaleMessages();
            for (const id of singleIds) {
                const preset = resolveGeorefPromptPreset(id);
                const spec = SINGLE_EXTRACT_COLOR_MAP[id];
                const rendered = buildGeorefPromptText({
                    estimate: null,
                    expectedSize: { width: 1024, height: 1024 },
                    aspectRatioId: '1:1',
                    bbox: { minLat: 34.8, maxLat: 34.82 },
                    taskKey: preset.taskKey,
                    presetId: id,
                    t: translate,
                });
                expect(rendered).not.toContain('{extractColor}');
                expect(rendered).not.toContain('{modeRule}');
                expect(rendered.toLowerCase()).toContain(spec.hex.toLowerCase());
                expect(rendered).toContain(`RGB(${spec.rgb[0]}, ${spec.rgb[1]}, ${spec.rgb[2]})`);
                expect(rendered).not.toMatch(/alpha\s*=\s*0/i);
                expect(rendered).not.toContain('光照方向与阴影关系');
                expect(rendered).not.toContain('lighting direction, and cast shadows');
            }

            // 地类分类不得再自相矛盾地要求保留原图或光照阴影
            const landCoverRendered = buildGeorefPromptText({
                estimate: null,
                expectedSize: { width: 1024, height: 1024 },
                aspectRatioId: '1:1',
                bbox: { minLat: 34.8, maxLat: 34.82 },
                taskKey: 'georef.promptTask.landCoverClassify',
                presetId: 'landCoverClassify',
                t: translate,
            });
            expect(landCoverRendered).not.toContain('其余尽量保持原样');
            expect(landCoverRendered).not.toContain('keep everything else unchanged');
            expect(landCoverRendered).not.toContain('光照方向与阴影关系');
            expect(landCoverRendered).not.toContain('lighting direction, and cast shadows');
        }
    });

    it('interpolates latitude-corrected ground size into the Blender task prompt', async () => {
        const preset = resolveGeorefPromptPreset('model3dBlender');
        for (const locale of [zhCN, enUS]) {
            const task = pick(locale as unknown as LocaleNode, preset.taskKey) as string;
            expect(task).toContain('{tw}');
            expect(task).toContain('{th}');
        }

        setLocaleLanguage('en-US');
        await loadLocaleMessages();
        const task = translate(preset.taskKey, {
            w: 1024,
            h: 768,
            ratio: '4:3',
            res: '0.123 m',
            gw: '256',
            gh: '192',
            tw: '192.09',
            th: '144.07',
        });
        expect(task).toContain('192.09 m');
        expect(task).toContain('144.07 m');
        expect(task).not.toContain('{tw}');
        expect(task).not.toContain('{th}');
    });
});
