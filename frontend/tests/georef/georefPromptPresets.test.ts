import { describe, expect, it } from 'vitest';
import {
    DEFAULT_GEOREF_PROMPT_PRESET_ID,
    GEOREF_PROMPT_PRESETS,
    resolveGeorefPromptPreset,
} from '../../src/domains/common/data-import/utils/georefPromptPresets';
import { loadLocaleMessages, setLocaleLanguage, translate } from '../../src/domains/common/app/useLocale';
import zhCN from '../../src/locales/zh-CN/misc';
import enUS from '../../src/locales/en-US/misc';

type LocaleNode = Record<string, unknown>;

/** 按点路径取值，模拟 useLocale 的嵌套遍历语义。 */
function pick(locale: LocaleNode, path: string): unknown {
    return path.split('.').reduce<unknown>((node, key) => {
        if (node && typeof node === 'object') return (node as LocaleNode)[key];
        return undefined;
    }, locale);
}

describe('GeorefStudio prompt presets', () => {
    it('keeps preset ids unique and the default id present', () => {
        const ids = GEOREF_PROMPT_PRESETS.map((preset) => preset.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toContain(DEFAULT_GEOREF_PROMPT_PRESET_ID);
    });

    it('resolves unknown or missing ids back to the default preset', () => {
        const fallback = resolveGeorefPromptPreset(DEFAULT_GEOREF_PROMPT_PRESET_ID);
        expect(resolveGeorefPromptPreset('not-a-preset').id).toBe(fallback.id);
        expect(resolveGeorefPromptPreset(null).id).toBe(fallback.id);
        expect(resolveGeorefPromptPreset(undefined).id).toBe(fallback.id);
    });

    // 新增方向时最容易漏的是语言包：任一语言缺键都会让用户看到裸 key（georef.promptTask.xxx）
    it('has label, hint and task text in both locales for every preset', () => {
        for (const preset of GEOREF_PROMPT_PRESETS) {
            for (const [name, locale] of [['zh-CN', zhCN], ['en-US', enUS]] as const) {
                for (const key of [preset.labelKey, preset.hintKey, preset.taskKey]) {
                    const value = pick(locale as unknown as LocaleNode, key);
                    expect(typeof value, `${name} 缺少 ${key}`).toBe('string');
                    expect((value as string).trim().length, `${name} 的 ${key} 为空`).toBeGreaterThan(0);
                }
            }
        }
    });

    // 任务描述会被两级插值注入第 6 条，未闭合的花括号会污染最终提示词
    it('keeps placeholders well-formed in every task template', () => {
        for (const preset of GEOREF_PROMPT_PRESETS) {
            for (const locale of [zhCN, enUS]) {
                const task = pick(locale as unknown as LocaleNode, preset.taskKey) as string;
                const braces = task.match(/[{}]/g) || [];
                expect(braces.length % 2, `${preset.id} 占位符括号不配对`).toBe(0);
                // 只允许已被 promptText 提供的占位符，避免出现原样输出的 {xxx}
                const names = [...task.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
                for (const name of names) {
                    expect(['w', 'h', 'ratio', 'res', 'gw', 'gh', 'tw', 'th']).toContain(name);
                }
            }
        }
    });

    // 3D Blender 预设必须把纬度修正后的真实地面尺寸注入提示词，不能只给 EPSG:3857 平面米数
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
