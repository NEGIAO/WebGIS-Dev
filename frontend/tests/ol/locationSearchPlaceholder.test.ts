/**
 * 地名搜索框占位与默认服务源回归（V3.7.43 修复「搜索占位消失」）
 *
 * 背景：`placeholder` / `services` 既是 prop 名又被用作组件内 getter；Vue 模板解析只认
 * setupState 的 own 属性（原型 getter 不在查找范围），于是模板里的 `placeholder` 命中了
 * prop 本身（默认空串）→ 占位为空；`services` 同理命中空数组 prop。
 * 修复：改为 own computed 字段 `placeholderText` / `serviceList`，模板绑定新名字。
 */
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

function createInstance(overrides: Record<string, any> = {}) {
	const instance = new Instance(
		{
			fetcher: vi.fn(),
			placeholder: '',
			pageSize: 10,
			storageKey: '',
			defaultService: 'amap',
			services: [],
			...overrides,
		} as any,
		{ emit: vi.fn() } as any
	);
	return instance;
}

describe('LocationSearch 搜索占位与服务源列表', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('falls back to the i18n placeholder when the parent passes none (empty prop default)', () => {
		const instance = createInstance();
		expect(instance.placeholderText.value).toBe('search.searchPlaceholder');
		expect(instance.placeholderText.value).not.toBe('');
	});

	it('keeps an explicit placeholder prop when provided', () => {
		const instance = createInstance({ placeholder: '自定义占位' });
		expect(instance.placeholderText.value).toBe('自定义占位');
	});

	it('builds the localized default service list when no services prop is provided', () => {
		const instance = createInstance({ services: [] });
		const list = instance.serviceList.value;
		expect(list).toHaveLength(3);
		expect(list.map((item: any) => item.value)).toEqual(['amap', 'tianditu', 'nominatim']);
		expect(list[0].label).toBe('search.providersRecommended.amap');
		expect(list[0].shortLabel).toBe('search.providerShort.amap');
		expect(list[0].desc).toBe('search.providerDesc.amap');
	});

	it('prefers the external services prop when provided (LayerControlPanel passes serviceOptions)', () => {
		const external = [{ value: 'amap', label: '外部高德', shortLabel: '高德', desc: '外部说明' }];
		const instance = createInstance({ services: external });
		expect(instance.serviceList.value).toEqual(external);
		expect(instance.currentServiceOption.value.label).toBe('外部高德');
	});

	it('template binds the own-field names (placeholderText / serviceList), not the shadowed prop names', () => {
		const source = readFileSync(
			fileURLToPath(new URL('../../src/domains/ol/search/components/LocationSearch.vue', import.meta.url)),
			'utf8'
		);
		expect(source).toContain(':placeholder="placeholderText"');
		expect(source).not.toContain(':placeholder="placeholder"');
		expect(source).toContain('v-for="item in serviceList"');
		expect(source).not.toContain('v-for="item in services"');
	});
});
