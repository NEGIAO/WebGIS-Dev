import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.mock('vue', async () => {
	const actual = await vi.importActual<typeof import('vue')>('vue');
	return {
		...actual,
		onMounted: vi.fn(),
		onBeforeUnmount: vi.fn(),
	};
});

vi.mock('@common/app/useLocale', () => ({
	useLocale: () => ({ t: (key: string) => key }),
}));

vi.mock('@common/shell/useMessage', () => ({
	useMessage: () => ({
		success: vi.fn(),
		warning: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
	}),
}));

vi.mock('@common/user/services/auth', () => ({
	isAuthenticated: () => false,
}));

vi.mock('@/api/quotaGuard', () => ({
	ensureApiQuota: vi.fn().mockResolvedValue(true),
	fetchQuotaSnapshot: vi.fn().mockResolvedValue(null),
}));

import { Instance } from '../../src/domains/ol/search/components/LocationSearch';
import { globalAbortManager } from '../../src/domains/common/utils/abortManager';

function createInstance(fetcher = vi.fn(), overrides: Record<string, any> = {}) {
	const emit = vi.fn();
	const instance = new Instance(
		{
			fetcher,
			placeholder: '搜索地名',
			pageSize: 10,
			storageKey: '',
			defaultService: 'amap',
			services: [
				{ value: 'amap', label: '高德（推荐）', shortLabel: '高德', desc: '国内 POI 精准检索' },
				{ value: 'tianditu', label: '天地图', shortLabel: '天地图', desc: '国家地名与行政区' },
				{ value: 'nominatim', label: '国际（Nominatim）', shortLabel: '国际', desc: '全球 OSM 地名库' },
			],
			...overrides,
		} as any,
		{ emit } as any
	);
	const inputBlur = vi.fn();
	const inputFocus = vi.fn();
	const inputNode = { blur: inputBlur, focus: inputFocus };
	const outsideNode = { nodeName: 'DIV' };
	const insideNode = { nodeName: 'BUTTON' };
	instance.searchInputRef.value = inputNode as unknown as HTMLInputElement;
	instance.rootRef.value = {
		contains: (node: any) => node === inputNode || node === insideNode,
	} as unknown as HTMLElement;

	return { instance, emit, fetcher, inputBlur, inputFocus, outsideNode, insideNode };
}

describe('LocationSearch 默认高德、选中折叠与全局失焦收起', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('默认使用高德搜索源并正确生成短标签与距离格式化', () => {
		const { instance } = createInstance();
		expect(instance.service.value).toBe('amap');
		expect(instance.currentServiceShortLabel.value).toBe('高德');
		expect(instance.formatDistance({ distance: 350 })).toBe('350 m');
		expect(instance.formatDistance({ distance: 1460 })).toBe('1.5 km');
		expect(instance.formatDistance({})).toBe('');

		instance.handleServicePick('tianditu');
		expect(instance.service.value).toBe('tianditu');
		expect(instance.currentServiceShortLabel.value).toBe('天地图');
	});

	it('检索成功后展示结果；选中结果后折叠列表、保留关键词与结果缓存、并移出输入焦点', async () => {
		const sampleItems = [
			{ id: 'poi-1', name: '郑州站', address: '二七区' },
			{ id: 'poi-2', name: '郑州东站', address: '金水区' },
		];
		const fetcher = vi.fn().mockResolvedValue({ items: sampleItems, total: 2 });
		const { instance, emit, inputBlur } = createInstance(fetcher);

		instance.keywords.value = '郑州';
		await instance.runSearch(1);

		expect(instance.resultsExpanded.value).toBe(true);
		expect(instance.showResultsPanel.value).toBe(true);
		expect(instance.items.value).toHaveLength(2);

		instance.handleSelectResult(sampleItems[0], 0);

		expect(emit).toHaveBeenCalledWith('select-result', {
			...sampleItems[0],
			_service: 'amap',
		});
		expect(instance.resultsExpanded.value).toBe(false);
		expect(instance.showResultsPanel.value).toBe(false);
		expect(instance.keywords.value).toBe('郑州');
		expect(instance.items.value).toHaveLength(2);
		expect(instance.hasCachedResults.value).toBe(true);
		expect(instance.isResultSelected(sampleItems[0], 0)).toBe(true);
		expect(instance.isResultSelected(sampleItems[1], 1)).toBe(false);
		expect(inputBlur).toHaveBeenCalledTimes(1);
	});

	it('再次聚焦或点击搜索框时自动展开本地缓存结果且不重发请求', async () => {
		const sampleItems = [{ id: 'poi-1', name: '南京师范大学', address: '仙林' }];
		const fetcher = vi.fn().mockResolvedValue({ items: sampleItems, total: 1 });
		const { instance } = createInstance(fetcher);

		instance.keywords.value = '南师大';
		await instance.runSearch(1);
		expect(fetcher).toHaveBeenCalledTimes(1);

		instance.handleSelectResult(sampleItems[0], 0);
		expect(instance.showResultsPanel.value).toBe(false);

		instance.handleInputFocus();
		expect(instance.resultsExpanded.value).toBe(true);
		expect(instance.showResultsPanel.value).toBe(true);
		expect(fetcher).toHaveBeenCalledTimes(1);

		instance.handleSelectResult(sampleItems[0], 0);
		expect(instance.showResultsPanel.value).toBe(false);

		instance.handleInputClick();
		expect(instance.resultsExpanded.value).toBe(true);
		expect(instance.showResultsPanel.value).toBe(true);
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it('点击别处（pointerdown）、焦点移出（focusin）、点击折叠按钮与 Esc 均可收起浮层，内部点击不误收起', async () => {
		const sampleItems = [{ id: 'poi-1', name: '玄武湖', address: '南京' }];
		const fetcher = vi.fn().mockResolvedValue({ items: sampleItems, total: 1 });
		const { instance, inputBlur, insideNode, outsideNode } = createInstance(fetcher);

		instance.keywords.value = '玄武湖';
		await instance.runSearch(1);
		instance.toggleServiceMenu();
		expect(instance.showResultsPanel.value).toBe(true);
		expect(instance.showServiceMenu.value).toBe(true);

		// 内部点击不触发外部收起
		instance.handleOutsidePointerDown({ target: insideNode } as unknown as Event);
		expect(instance.showResultsPanel.value).toBe(true);
		expect(instance.showServiceMenu.value).toBe(true);

		// 点击别处（例如带 @click.stop 的底图触发器）立即收起结果与服务源菜单
		instance.handleOutsidePointerDown({ target: outsideNode } as unknown as Event);
		expect(instance.showResultsPanel.value).toBe(false);
		expect(instance.showServiceMenu.value).toBe(false);

		// 再次聚焦展开后，Tab 切换焦点到组件外也自动收起
		instance.handleInputFocus();
		expect(instance.showResultsPanel.value).toBe(true);
		instance.handleOutsideFocusIn({ target: outsideNode } as unknown as FocusEvent);
		expect(instance.showResultsPanel.value).toBe(false);

		// 展开后点击收起按钮或 Esc 快捷键收起并失焦
		instance.handleInputFocus();
		instance.collapseResultsPanel();
		expect(instance.showResultsPanel.value).toBe(false);
		expect(inputBlur).toHaveBeenCalledTimes(1);

		instance.handleInputFocus();
		instance.handleCollapseShortcut();
		expect(instance.showResultsPanel.value).toBe(false);
		expect(inputBlur).toHaveBeenCalledTimes(2);
	});

	it('提交按钮直接触发检索；服务源切换在有词时即时重查、无词时不发请求', async () => {
		const sampleItems = [{ id: 'poi-1', name: '夫子庙', address: '秦淮区' }];
		const fetcher = vi.fn().mockResolvedValue({ items: sampleItems, total: 1 });
		const { instance } = createInstance(fetcher);

		instance.handleServicePick('tianditu');
		expect(fetcher).not.toHaveBeenCalled();

		instance.keywords.value = '夫子庙';
		instance.handleSubmit();
		await Promise.resolve();
		await Promise.resolve();
		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(fetcher).toHaveBeenLastCalledWith(
			expect.objectContaining({ service: 'tianditu', keywords: '夫子庙', page: 1 })
		);
	});

	it('一键清空会中断在途请求并重置关键词、缓存结果与选中态', async () => {
		const sampleItems = [{ id: 'poi-1', name: '紫金山', address: '南京' }];
		const fetcher = vi.fn().mockResolvedValue({ items: sampleItems, total: 1 });
		const abortSpy = vi.spyOn(globalAbortManager, 'abort');
		const { instance, inputFocus } = createInstance(fetcher);

		instance.keywords.value = '紫金山';
		await instance.runSearch(1);
		instance.handleSelectResult(sampleItems[0], 0);

		instance.clearSearch();

		expect(abortSpy).toHaveBeenCalledWith('location-search', 'search-cleared');
		expect(instance.keywords.value).toBe('');
		expect(instance.items.value).toEqual([]);
		expect(instance.total.value).toBe(0);
		expect(instance.searched.value).toBe(false);
		expect(instance.resultsExpanded.value).toBe(false);
		expect(instance.hasCachedResults.value).toBe(false);
		expect(instance.isResultSelected(sampleItems[0], 0)).toBe(false);
		expect(inputFocus).toHaveBeenCalledTimes(1);
		abortSpy.mockRestore();
	});

	it('清空后迟到的检索响应不回填结果、不复位新检索状态', async () => {
		const lateItems = [{ id: 'poi-late', name: '迟到结果', address: '南京' }];
		let resolveFetch: ((value: any) => void) | null = null;
		const fetcher = vi.fn(
			() =>
				new Promise((resolve) => {
					resolveFetch = resolve;
				})
		);
		const { instance } = createInstance(fetcher as any);

		instance.keywords.value = '晚到';
		const pending = instance.runSearch(1);
		await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

		instance.clearSearch();
		resolveFetch?.({ items: lateItems, total: 1 });
		await pending;

		expect(instance.items.value).toEqual([]);
		expect(instance.total.value).toBe(0);
		expect(instance.loading.value).toBe(false);
		expect(instance.searched.value).toBe(false);
	});

	it('LocationSearch.vue 与 LayerControlPanel 契约：高德默认、统一卡片结构、服务源胶囊与捕获收起', () => {
		const vuePath = fileURLToPath(new URL('../../src/domains/ol/search/components/LocationSearch.vue', import.meta.url));
		const tsPath = fileURLToPath(new URL('../../src/domains/ol/search/components/LocationSearch.ts', import.meta.url));
		const panelVuePath = fileURLToPath(new URL('../../src/domains/ol/layer/components/LayerControlPanel.vue', import.meta.url));
		const panelTsPath = fileURLToPath(new URL('../../src/domains/ol/layer/components/LayerControlPanel.ts', import.meta.url));

		const vueSource = readFileSync(vuePath, 'utf8');
		const tsSource = readFileSync(tsPath, 'utf8');
		const panelVueSource = readFileSync(panelVuePath, 'utf8');
		const panelTsSource = readFileSync(panelTsPath, 'utf8');

		expect(vueSource).toContain('class="service-pill-btn"');
		expect(vueSource).toContain('class="search-results-card"');
		expect(vueSource).toContain('class="results-collapse-btn"');
		expect(vueSource).toContain('@focus="handleInputFocus"');
		expect(vueSource).toContain('@click="handleInputClick"');
		expect(vueSource).toContain('@keydown.esc="handleCollapseShortcut"');
		expect(vueSource).toContain('@click.stop="clearSearch"');
		expect(tsSource).toContain("defaultService: { type: String, default: 'amap' }");
		expect(tsSource).toContain("document.addEventListener('pointerdown', this.handleOutsidePointerDown, true)");
		expect(tsSource).toContain("document.addEventListener('focusin', this.handleOutsideFocusIn, true)");
		expect(panelVueSource).toContain(':default-service="defaultSearchService"');
		expect(panelTsSource).toContain("this.props.isDomestic ? 'amap' : 'nominatim'");
	});
});
