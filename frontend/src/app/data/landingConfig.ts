import type { Component } from 'vue';
import type { BrandIconName } from '@common/ui/BrandIcon';
import {
	Bot,
	Building2,
	ChartArea,
	Cloud,
	CloudSun,
	Compass,
	Crosshair,
	FileUp,
	Globe,
	Layers,
	Map,
	Route,
	ShieldCheck,
	Sparkles,
	Wrench,
	Zap,
} from '@lucide/vue';

export const LANGUAGE_OPTIONS = Object.freeze([
	{ value: 'zh-CN', label: '中文' },
	{ value: 'en-US', label: 'EN' },
]);

/** 访客指标顺序由字面量顺序决定，不依赖 JSON 键序 */
export const VISITOR_LABEL_KEYS: Record<string, string> = {
	activeRecent: 'visitorActiveRecent',
	todayUsers: 'visitorTodayUsers',
	todayPv: 'visitorTodayPv',
	yesterdayUsers: 'visitorYesterdayUsers',
	yesterdayPv: 'visitorYesterdayPv',
	monthPv: 'visitorMonthPv',
	totalPv: 'visitorTotalPv',
};

export interface FeatureConfig {
	key: string;
	icon: Component;
	hero?: boolean;
	previewKey?: 'main' | 'georef';
	wide?: boolean;
	tagsKey?: string;
	linkPath?: string;
	linkLabelKey?: string;
}

export const FEATURE_TAG_SEPARATOR = /\s*·\s*/;

export const FEATURES: readonly FeatureConfig[] = Object.freeze([
	{ key: 'feature1', icon: Globe, hero: true, previewKey: 'main' as const },
	{ key: 'feature2', icon: Layers },
	{ key: 'feature3', icon: FileUp },
	{ key: 'feature4', icon: ChartArea },
	{ key: 'feature5', icon: CloudSun },
	{ key: 'feature6', icon: Route },
	{ key: 'feature7', icon: Bot },
	{ key: 'feature8', icon: ShieldCheck },
	{ key: 'feature9', icon: Wrench },
	{
		key: 'feature12',
		icon: Sparkles,
		hero: true,
		previewKey: 'georef' as const,
		linkPath: 'blob/main/Docs/Guide/georef-ai-cropland-demo.md',
		linkLabelKey: 'landing.feature12DemoLink',
	},
	{ key: 'feature10', icon: Building2 },
	{ key: 'feature11', icon: Crosshair },
	{ key: 'feature13', icon: Compass, wide: true, tagsKey: 'landing.feature13Tags' },
]);

export const HERO_STATS = Object.freeze([
	{ value: '2D/3D', labelKey: 'landing.statDualEngine' },
	{ num: 400, suffix: '+', labelKey: 'landing.statBasemaps' },
	{ num: 8, suffix: '', labelKey: 'landing.statAnalysis' },
	{ value: 'AI', labelKey: 'landing.statAi' },
]);

export interface TechStackItem {
	brand?: BrandIconName;
	icon?: Component;
	label: string;
	dutyKey: string;
}

export interface TechLayerConfig {
	no: string;
	en: string;
	nameKey: string;
	roleKey: string;
	tagsKey: string;
	items: readonly TechStackItem[];
}

export const TECH_LAYERS: readonly TechLayerConfig[] = Object.freeze([
	{
		no: '01',
		en: 'Map Rendering',
		nameKey: 'landing.techLayerRender',
		roleKey: 'landing.techLayerRenderRole',
		tagsKey: 'landing.techLayerRenderTags',
		items: Object.freeze([
			{ brand: 'vue' as const, label: 'Vue 3.5', dutyKey: 'landing.techVue' },
			{ icon: Map, label: 'OpenLayers 10', dutyKey: 'landing.techOpenLayers' },
			{ icon: Globe, label: 'Cesium 1.146', dutyKey: 'landing.techCesium' },
		]),
	},
	{
		no: '02',
		en: 'Geospatial Service',
		nameKey: 'landing.techLayerService',
		roleKey: 'landing.techLayerServiceRole',
		tagsKey: 'landing.techLayerServiceTags',
		items: Object.freeze([
			{ icon: Zap, label: 'FastAPI', dutyKey: 'landing.techFastapi' },
			{ icon: Cloud, label: 'Hugging Face', dutyKey: 'landing.techHuggingFace' },
		]),
	},
	{
		no: '03',
		en: 'Build & Delivery',
		nameKey: 'landing.techLayerShip',
		roleKey: 'landing.techLayerShipRole',
		tagsKey: 'landing.techLayerShipTags',
		items: Object.freeze([
			{ brand: 'docker' as const, label: 'Docker', dutyKey: 'landing.techDocker' },
			{ brand: 'github' as const, label: 'GitHub Pages', dutyKey: 'landing.techGithubPages' },
		]),
	},
]);

export const NAV_ANCHORS = Object.freeze([
	{ id: 'features', labelKey: 'landing.navFeatures' },
	{ id: 'tech', labelKey: 'landing.navTech' },
	{ id: 'oss', labelKey: 'landing.navOss' },
]);

/** 与 CSS scroll-margin-top 派生值保持一致：导航栏定高 + 12px 呼吸位 */
export const NAV_SCROLL_OFFSET = 76;

/** 51.la 完整统计报表（公开只读分享页） */
export const STATS_REPORT_URL = 'https://v6.51.la/s/mgk5Bj40SftrO77';
