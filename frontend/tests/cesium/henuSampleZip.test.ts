import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCesiumDataOpsHandlers } from '../../src/domains/cesium/composables/dataImport/useCesiumDataOpsHandlers';

describe('河南大学金明校区 1:1 三维建模样例接入', () => {
	it('public/ShareData 下的 ZIP 压缩包实际存在', () => {
		const zipPath = fileURLToPath(
			new URL('../../public/ShareData/河南大学金明校区/HENU_三维建模GLB.zip', import.meta.url)
		);
		expect(existsSync(zipPath)).toBe(true);
	});

	it('handleImportTilesetSample({ type: "henuJinming" }) 分发到 loadSampleHenuJinmingTileset', async () => {
		const loadSampleHenuJinmingTileset = vi.fn().mockResolvedValue({ id: 'tileset_henu' });
		const handlers = createCesiumDataOpsHandlers({
			getCesium: () => ({}),
			dataImport: {
				loadSampleHenuJinmingTileset,
			},
			isComponentUnmounted: () => false,
		});

		const result = await handlers.handleImportTilesetSample({ type: 'henuJinming' });
		expect(loadSampleHenuJinmingTileset).toHaveBeenCalledTimes(1);
		expect(result).toEqual({ id: 'tileset_henu' });
	});

	it('CesiumToolPanel.vue 两处样例菜单与 useCesiumDataImport.ts 相对路径契约', () => {
		const panelSource = readFileSync(
			fileURLToPath(new URL('../../src/domains/cesium/components/CesiumToolPanel.vue', import.meta.url)),
			'utf8'
		);
		const importSource = readFileSync(
			fileURLToPath(new URL('../../src/domains/cesium/composables/dataImport/useCesiumDataImport.ts', import.meta.url)),
			'utf8'
		);

		const matches = panelSource.match(/import-tileset-sample',\s*\{\s*type:\s*'henuJinming'\s*\}/g) || [];
		expect(matches).toHaveLength(2);
		expect(panelSource).toContain("t('cesium.sampleHenuJinming')");
		expect(importSource).toContain("henuJinming: { path: 'ShareData/河南大学金明校区/HENU_三维建模GLB.zip'");
		expect(importSource).toContain('loadTilesetFromZip({ zipFile, ...baseCtx })');
	});
});
