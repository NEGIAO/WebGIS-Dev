/**
 * 跨域异步面板注册表（依赖倒置）。
 * 功能：由应用组合根（`app/HomeView.ts`）注入各引擎域懒加载组件，使 `common` / `ol` 无需直接引用跨域模块。
 */
import type { Component } from 'vue';
import { defineResilientAsync, type ResilientAsyncOptions } from '@common/utils/defineResilientAsync';

export type DomainPanelKey =
	| 'map-downloader'
	| 'route-planner'
	| 'cesium-draw-measure'
	| 'ol-administrative-division'
	| 'ol-draw'
	| 'ol-measure'
	| 'ol-spatial-analysis';
export type DomainPanelLoader = () => Promise<any>;

const panelLoaders = new Map<DomainPanelKey, DomainPanelLoader>();

/**
 * 在应用组合根注册跨域面板异步 loader。
 * @param key 面板唯一标识
 * @param loader 动态 import 函数
 */
export function registerDomainPanelLoader(key: DomainPanelKey, loader: DomainPanelLoader): void {
	panelLoaders.set(key, loader);
}

/**
 * 按 key 创建带重试与骨架占位的异步面板组件；未注册时拒绝加载并给出明确提示。
 * @param key 面板唯一标识
 * @param options `defineResilientAsync` 占位与重试选项
 * @returns 可直接用于组件注册的异步 Vue 组件
 */
export function createRegisteredDomainPanel(key: DomainPanelKey, options: ResilientAsyncOptions): Component {
	return defineResilientAsync(() => {
		const loader = panelLoaders.get(key);
		if (!loader) {
			return Promise.reject(new Error(`[domainPanelRegistry] 未注册面板 loader: ${key}`));
		}
		return loader();
	}, options);
}
