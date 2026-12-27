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
	/** 站内哈希直达查询串（配合 #/home?<tryQuery> 自动切换引擎并展开对应面板） */
	tryQuery?: string;
	linkPath?: string;
	linkLabelKey?: string;
}

export const FEATURE_TAG_SEPARATOR = /\s*·\s*/;

const PANEL_COORDS = 'lng=114.302000&lat=34.814600';
const OL_PANEL_BASE = `${PANEL_COORDS}&z=4.00&l=3`;
/** view=cesium 下 z 为相机离地高度（米），不可复用 OL 的 zoom 级别 */
const CESIUM_PANEL_BASE = `${PANEL_COORDS}&z=4000.00&l=3`;

export const FEATURES: readonly FeatureConfig[] = Object.freeze([
	{ key: 'feature1', icon: Globe, hero: true, previewKey: 'main' as const, tagsKey: 'landing.feature1Tags', tryQuery: `view=cesium&${CESIUM_PANEL_BASE}` },
	{ key: 'feature2', icon: Layers, tagsKey: 'landing.feature2Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.Uxg` },
	{ key: 'feature3', icon: FileUp, tagsKey: 'landing.feature3Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.Uxg` },
	{ key: 'feature4', icon: ChartArea, tagsKey: 'landing.feature4Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.iIDD` },
	{ key: 'feature5', icon: CloudSun, tagsKey: 'landing.feature5Tags', tryQuery: `view=cesium&${CESIUM_PANEL_BASE}&ui=1.tZKWbQ70` },
	{ key: 'feature6', icon: Route, tagsKey: 'landing.feature6Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.CUu` },
	{ key: 'feature7', icon: Bot, tagsKey: 'landing.feature7Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.1` },
	{ key: 'feature8', icon: ShieldCheck, tagsKey: 'landing.feature8Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.CPDfN` },
	{ key: 'feature9', icon: Wrench, tagsKey: 'landing.feature9Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.C0II` },
	{
		key: 'feature12',
		icon: Sparkles,
		hero: true,
		previewKey: 'georef' as const,
		tagsKey: 'landing.feature12Tags',
		tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.xG`,
		linkPath: 'blob/main/Docs/Guide/georef-ai-cropland-demo.md',
		linkLabelKey: 'landing.feature12DemoLink',
	},
	{ key: 'feature10', icon: Building2, tagsKey: 'landing.feature10Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.PQ` },
	{ key: 'feature11', icon: Crosshair, tagsKey: 'landing.feature11Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.Uxg` },
	{ key: 'feature13', icon: Compass, wide: true, tagsKey: 'landing.feature13Tags', tryQuery: `view=ol&${OL_PANEL_BASE}&ui=1.Uxg` },
]);

export const HERO_STATS = Object.freeze([
	{ value: '2D/3D', labelKey: 'landing.statDualEngine' },
	{ num: 400, suffix: '+', labelKey: 'landing.statBasemaps' },
	{ value: 'CRS', labelKey: 'landing.statCrs' },
	{ num: 8, suffix: '', labelKey: 'landing.statAnalysis' },
	{ value: 'FX', labelKey: 'landing.statFx' },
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
			{ icon: Cloud, label: 'Cloudflare', dutyKey: 'landing.techCloudflare' },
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
