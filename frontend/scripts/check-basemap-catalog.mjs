/**
 * 底图目录编号兼容校验（阶段 1 门禁）。
 *
 * 校验 BASEMAP_PRESETS 的数量下界、唯一性与首部锚点，确保新增分类元数据时
 * URL 参数 l 的 1-based 编号契约不被破坏；追加新预设到末尾无需改本脚本。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const presetFile = resolve(process.cwd(), 'src/domains/common/basemap/definitions/basemapPresets.ts');
const source = readFileSync(presetFile, 'utf8');
const ids = [...source.matchAll(/\{\s*id: '([^']+)',\s*label: '[^']+',\s*stack:/g)].map((m) => m[1]);

const failures = [];
const expect = (condition, message) => {
    if (!condition) failures.push(message);
};

// 冻结基线（2026-12-17 收紧至当前 292，含 7 条 hidden 占位），只允许追加不允许回退；
// 末项 id 不再硬编码，否则每加一个新预设都要改门禁。
const MIN_PRESET_COUNT = 292;
expect(ids.length >= MIN_PRESET_COUNT, `预设数量不得回退到 ${MIN_PRESET_COUNT} 以下，实际 ${ids.length}`);
expect(new Set(ids).size === ids.length, '存在重复 preset id');
expect(ids[0] === 'local_tiles_preset', `首个预设应为 local_tiles_preset，实际 ${ids[0]}`);
expect(ids[1] === 'custom', `第二个预设应为 custom，实际 ${ids[1]}`);
expect(Boolean(ids.at(-1)), '末个预设 id 为空');

// V3.7.17：URL l 编号为 1-based 数组下标，删除/插入会整体漂移。
// 冻结跨区间锚点：旧分享链接必须持续指向同一预设；新增只能追加到末尾。
const URL_NUMBER_ANCHORS = {
    terrain_opentopomap_preset: 61,
    vector_amap_256_ltype_1_wgs_preset: 100,
    vector_google_combo_hybrid_gcj_preset: 121,
    imagery_usgs_preset: 176,
    imagery_nasa_viirs_night_preset: 181,
};
for (const [id, number] of Object.entries(URL_NUMBER_ANCHORS)) {
    expect(ids[number - 1] === id, `URL 编号 ${number} 应为 ${id}，实际 ${ids[number - 1] ?? '空'}`);
}

const amap = ids.filter((id) => id.startsWith('vector_amap_256_ltype_'));
const google = ids.filter((id) => id.startsWith('vector_google_combo_'));
expect(amap.length === 20, `AMAP 256 组合应为 20，实际 ${amap.length}`);
// V3.7.17：标准电子与 PB纯路网组合虽已停用，但作为 hidden URL 编号占位保留，
// 因此组合总数仍为 30（GCJ/WGS 各 15）；可见组合为 26，由 UI 过滤 hidden。
expect(google.length === 30, `Google 组合（含 hidden 占位）应为 30，实际 ${google.length}`);
expect(amap.filter((id) => /_gcj_preset$/.test(id)).length === 10, 'AMAP GCJ 组合应为 10');
expect(amap.filter((id) => /_wgs_preset$/.test(id)).length === 10, 'AMAP WGS 组合应为 10');
expect(google.filter((id) => /_gcj_preset$/.test(id)).length === 15, 'Google GCJ 组合（含 hidden）应为 15');
expect(google.filter((id) => /_wgs_preset$/.test(id)).length === 15, 'Google WGS 组合（含 hidden）应为 15');

// V3.7.27：精选底图显式清单校验——每个推荐 id 必须存在于预设表且无重复。
const recommendedFile = resolve(
    process.cwd(),
    'src/domains/common/basemap/definitions/category-recommended.ts',
);
const recommendedSource = readFileSync(recommendedFile, 'utf8');
const recommendedIds = [...recommendedSource.matchAll(/presetId:\s*'([^']+)'/g)].map((m) => m[1]);
expect(recommendedIds.length > 0, '精选底图清单为空');
expect(
    new Set(recommendedIds).size === recommendedIds.length,
    '精选底图清单存在重复 preset id',
);
for (const recommendedId of recommendedIds) {
    expect(ids.includes(recommendedId), `精选底图 ${recommendedId} 在 basemapPresets.ts 中不存在`);
}

// V3.7.49+ W1-A：校验纯数值边界常量 basemapUrlBounds.ts 与 basemapPresets.ts 严格一致，
// 确保入口瘦身拆离后不发生编号或默认底图漂移。
const boundsFile = resolve(process.cwd(), 'src/domains/common/basemap/basemapUrlBounds.ts');
const boundsSource = readFileSync(boundsFile, 'utf8');
const maxBoundMatch = boundsSource.match(/export const MAX_URL_LAYER_NUMBER\s*=\s*(\d+)/);
const defBoundMatch = boundsSource.match(/export const DEFAULT_BASEMAP_URL_LAYER_NUMBER\s*=\s*(\d+)/);
const defPresetMatch = source.match(/export const DEFAULT_BASEMAP_PRESET_ID\s*=\s*'([^']+)'/);
const expectedDefaultNum = defPresetMatch ? ids.indexOf(defPresetMatch[1]) + 1 : 0;
expect(
    maxBoundMatch && Number(maxBoundMatch[1]) === ids.length,
    `basemapUrlBounds.MAX_URL_LAYER_NUMBER (${maxBoundMatch?.[1]}) 与预设总数 (${ids.length}) 不一致`,
);
expect(
    defBoundMatch && expectedDefaultNum > 0 && Number(defBoundMatch[1]) === expectedDefaultNum,
    `basemapUrlBounds.DEFAULT_BASEMAP_URL_LAYER_NUMBER (${defBoundMatch?.[1]}) 与默认底图编号 (${expectedDefaultNum}) 不一致`,
);

if (failures.length) {
    console.error('[basemap-catalog] FAIL');
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
}

console.log(`[basemap-catalog] OK  ${ids.length} presets, ${amap.length} AMAP + ${google.length} Google combos, ${recommendedIds.length} recommended`);
