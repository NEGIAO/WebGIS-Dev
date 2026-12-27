/**
 * 功能名称：落地页（宣传主页）
 * 日    期：2026/11/13（范式化改造）
 * 说    明：首屏 Hero / 核心功能 / 技术栈 / 开源认可 / CTA / 页脚编排壳。
 *          静态配置见 ./data/landingConfig.ts，视口与动效观察见 ./composables/useLandingObservers.ts，
 *          各区块模板与样式拆分至 ./components/landing/Landing*.vue。
 */
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, type ExtractPropTypes, type SetupContext } from 'vue';
import { useRouter } from 'vue-router';
import { useLocale } from '@common/app/useLocale';
// 深导入：落地页是首屏路由，禁止经 '../stores' 聚合桶取 store
import { useUserPreferencesStore } from '@common/user/stores/useUserPreferencesStore';
import { useRingPatternStyle } from './composables/useRingPatternStyle';
import { useSpinBoost } from './composables/useSpinBoost';
import { useViewTransitionNavigation } from './composables/useViewTransitionNavigation';
import { armRegisterPrefetch, isRegisterRouteReady, prefetchRegisterRoute } from './composables/useRoutePrefetch';
import { fetchVisitorStats, formatUpdatedAt, formatVisitorNumber } from '@common/app/visitorStats';
import { ASSET_BASE_URL } from '../config/publicRuntime';
import {
	GITHUB_PAGE_URL,
	STAR_HISTORY_PAGE_URL,
	useLandingGithubAndVersion,
} from './composables/useLandingGithubAndVersion';
import {
	FEATURES,
	FEATURE_TAG_SEPARATOR,
	HERO_STATS,
	LANGUAGE_OPTIONS,
	NAV_ANCHORS,
	NAV_SCROLL_OFFSET,
	STATS_REPORT_URL,
	TECH_LAYERS,
	VISITOR_LABEL_KEYS,
} from './data/landingConfig';
import { useLandingObservers } from './composables/useLandingObservers';
import LandingNavbar from './components/landing/LandingNavbar.vue';
import LandingMobileMenu from './components/landing/LandingMobileMenu.vue';
import LandingHeroSection from './components/landing/LandingHeroSection.vue';
import LandingFeaturesSection from './components/landing/LandingFeaturesSection.vue';
import LandingTechSection from './components/landing/LandingTechSection.vue';
import LandingOssSection from './components/landing/LandingOssSection.vue';
import LandingCtaSection from './components/landing/LandingCtaSection.vue';
import LandingFooter from './components/landing/LandingFooter.vue';

type EmitsType = [];
const propDefine = {} as const;
export type LandingViewProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
	name: 'LandingView',
	components: {
		LandingNavbar,
		LandingMobileMenu,
		LandingHeroSection,
		LandingFeaturesSection,
		LandingTechSection,
		LandingOssSection,
		LandingCtaSection,
		LandingFooter,
	},
	props: propDefine,
	emits: [],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
	public languageOptions = LANGUAGE_OPTIONS;
	public navAnchors = NAV_ANCHORS;
	public githubPageUrl = GITHUB_PAGE_URL;
	public starHistoryPageUrl = STAR_HISTORY_PAGE_URL;
	public navScrollOffset = NAV_SCROLL_OFFSET;
	public statsReportUrl = STATS_REPORT_URL;

	public logoUrl = '';
	public previewUrl = '';
	public georefPreviewUrl = '';
	public hfLogoUrl = '';
	public moteUrl = '';
	public brandBadgeStyle: Record<string, string> = {};

	public visitorSnapshot = ref<any>(null);
	public statDisplay = ref<number[]>(
		HERO_STATS.map((stat: any) => (stat.num != null ? stat.num : 0)),
	);

	public heroSectionRef = ref<any>(null);
	public featuresSectionRef = ref<any>(null);
	public ctaSectionRef = ref<any>(null);
	public heroStatsEl = ref<HTMLElement | null>(null);
	public heroBgEl = ref<HTMLElement | null>(null);
	public ctaBgEl = ref<HTMLElement | null>(null);
	public featuresGridEl = ref<HTMLElement | null>(null);
	public landingEl = ref<HTMLElement | null>(null);

	public githubStars!: ReturnType<typeof useLandingGithubAndVersion>['githubStars'];
	public githubForks!: ReturnType<typeof useLandingGithubAndVersion>['githubForks'];
	public githubUpdatedAt!: ReturnType<typeof useLandingGithubAndVersion>['githubUpdatedAt'];
	public githubIsLive!: ReturnType<typeof useLandingGithubAndVersion>['githubIsLive'];
	public isNarrowViewport = ref(
		typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches
	);
	public chartUseFallback!: ReturnType<typeof useLandingGithubAndVersion>['chartUseFallback'];
	public chartDead!: ReturnType<typeof useLandingGithubAndVersion>['chartDead'];
	public appVersion!: ReturnType<typeof useLandingGithubAndVersion>['appVersion'];
	public heroVersion!: ReturnType<typeof useLandingGithubAndVersion>['heroVersion'];
	public formattedStars!: ReturnType<typeof useLandingGithubAndVersion>['formattedStars'];
	public formattedForks!: ReturnType<typeof useLandingGithubAndVersion>['formattedForks'];
	public starChartSrc!: ReturnType<typeof useLandingGithubAndVersion>['starChartSrc'];
	public githubUpdatedParts!: ReturnType<typeof useLandingGithubAndVersion>['githubUpdatedParts'];
	public ossOriginText!: ReturnType<typeof useLandingGithubAndVersion>['ossOriginText'];
	public formatCount!: ReturnType<typeof useLandingGithubAndVersion>['formatCount'];
	public onChartError!: ReturnType<typeof useLandingGithubAndVersion>['onChartError'];
	public fetchGithubStats!: ReturnType<typeof useLandingGithubAndVersion>['fetchGithubStats'];
	public parseVersionFromReadme!: ReturnType<typeof useLandingGithubAndVersion>['parseVersionFromReadme'];
	public fetchAppVersion!: ReturnType<typeof useLandingGithubAndVersion>['fetchAppVersion'];
	public applyLocalCaches!: ReturnType<typeof useLandingGithubAndVersion>['applyLocalCaches'];
	public fetchViaWorker!: ReturnType<typeof useLandingGithubAndVersion>['fetchViaWorker'];

	public activeAnchor = ref('');
	public navScrolled = ref(false);
	public menuOpen = ref(false);
	public expandedMobileMenuGroups = ref(new Set<string>());

	public heroSpin: any;
	public ctaSpin: any;
	public goRegister: any;

	public t!: (key: string, params?: Record<string, any>) => string;
	public language: any;

	private userPreferencesStore: ReturnType<typeof useUserPreferencesStore>;
	private router: ReturnType<typeof useRouter>;
	private observers: ReturnType<typeof useLandingObservers>;
	private cancelRegisterPrefetch: (() => void) | null = null;

	constructor(
		_props: LandingViewProps,
		_ctx: SetupContext<EmitsType>
	) {
		const { t, language } = useLocale();
		this.t = t;
		this.language = language;
		this.userPreferencesStore = useUserPreferencesStore();
		this.router = useRouter();

		const normalizedBase = ASSET_BASE_URL.endsWith('/') ? ASSET_BASE_URL : `${ASSET_BASE_URL}/`;
		this.logoUrl = `${normalizedBase}images/icon.webp`;
		this.previewUrl = `${normalizedBase}images/preview-540.webp`;
		this.georefPreviewUrl = `${normalizedBase}images/georef-ai-preview.webp`;
		this.hfLogoUrl = `${normalizedBase}images/hf-logo.svg`;
		this.moteUrl = `${normalizedBase}play/mote/index.html`;
		this.brandBadgeStyle = {
			'-webkit-mask-image': `url('${this.logoUrl}')`,
			'mask-image': `url('${this.logoUrl}')`,
		};

		useRingPatternStyle({
			styleId: 'landing-ring-pattern-style',
			scope: '.hero-bg__rings',
			ringClass: 'hero-bg__ring',
		});

		this.heroSpin = useSpinBoost(() => this.heroBgEl.value);
		this.ctaSpin = useSpinBoost(() => this.ctaBgEl.value);
		this.goRegister = useViewTransitionNavigation(this.router, { ready: isRegisterRouteReady });

		const gh = useLandingGithubAndVersion({ language: this.language, t: this.t });
		this.githubStars = gh.githubStars;
		this.githubForks = gh.githubForks;
		this.githubUpdatedAt = gh.githubUpdatedAt;
		this.githubIsLive = gh.githubIsLive;
		this.chartUseFallback = gh.chartUseFallback;
		this.chartDead = gh.chartDead;
		this.appVersion = gh.appVersion;
		this.heroVersion = gh.heroVersion;
		this.formattedStars = gh.formattedStars;
		this.formattedForks = gh.formattedForks;
		this.starChartSrc = gh.starChartSrc;
		this.githubUpdatedParts = gh.githubUpdatedParts;
		this.ossOriginText = gh.ossOriginText;
		this.formatCount = gh.formatCount;
		this.onChartError = gh.onChartError;
		this.fetchGithubStats = gh.fetchGithubStats;
		this.parseVersionFromReadme = gh.parseVersionFromReadme;
		this.fetchAppVersion = gh.fetchAppVersion;
		this.applyLocalCaches = gh.applyLocalCaches;
		this.fetchViaWorker = gh.fetchViaWorker;

		this.observers = useLandingObservers({
			heroStats: this.heroStats,
			statDisplay: this.statDisplay,
			heroStatsEl: this.heroStatsEl,
			featuresGridEl: this.featuresGridEl,
			activeAnchor: this.activeAnchor,
			isNarrowViewport: this.isNarrowViewport,
		});

		this.init();
	}

	public visitorStats = computed(() => {
		const metrics = this.visitorSnapshot.value?.metrics;
		if (!metrics) return [];
		return Object.keys(VISITOR_LABEL_KEYS)
			.filter((key) => Number.isFinite(metrics[key]))
			.map((key) => ({
				key,
				label: this.t(`landing.${VISITOR_LABEL_KEYS[key]}`),
				text: formatVisitorNumber(metrics[key]),
			}));
	});

	public visitorUpdatedAt = computed(() => formatUpdatedAt(this.visitorSnapshot.value?.updatedAt));

	public features = computed(() =>
		FEATURES.map((feature, index) => ({
			...feature,
			no: String(index + 1).padStart(2, '0'),
			title: this.t(`landing.${feature.key}Title`),
			desc: this.t(`landing.${feature.key}Desc`),
			tags: feature.tagsKey
				? this
						.t(feature.tagsKey)
						.split(FEATURE_TAG_SEPARATOR)
						.map((tag) => tag.trim())
						.filter(Boolean)
				: [],
			tryUrl: feature.tryQuery ? `#/home?${feature.tryQuery}` : '',
			tryLabel: feature.tryQuery ? this.t('landing.featureTryPanel') : '',
			linkUrl: feature.linkPath ? `${GITHUB_PAGE_URL}/${feature.linkPath}` : '',
			linkLabel: feature.linkLabelKey ? this.t(feature.linkLabelKey) : '',
		}))
	);

	public TECH_STACK = computed(() => TECH_LAYERS.flatMap((layer) => layer.items));

	public techLayers = computed(() =>
		TECH_LAYERS.map((layer) => ({
			no: layer.no,
			en: layer.en,
			name: this.t(layer.nameKey),
			role: this.t(layer.roleKey),
			tags: this.t(layer.tagsKey),
			items: layer.items.map((item: any) => ({ ...item, duty: this.t(item.dutyKey) })),
		}))
	);

	public heroStats = computed(() => HERO_STATS.map((stat: any) => ({ ...stat, label: this.t(stat.labelKey) })));

	public MOBILE_MENU = computed(() => [
		{
			id: 'features',
			label: this.t('landing.navFeatures'),
			children: this.features.value.map((f: any) => ({ id: `feature-${f.no}`, label: f.title })),
		},
		{
			id: 'tech',
			label: this.t('landing.navTech'),
			children: this.techLayers.value.map((layer: any) => ({ id: `tech-layer-${layer.no}`, label: layer.name })),
		},
		{ id: 'oss', label: this.t('landing.navOss'), children: [] },
	]);

	private init() {
		onMounted(() => {
			this.heroBgEl.value = this.heroSectionRef.value?.heroBgEl ?? null;
			this.heroStatsEl.value = this.heroSectionRef.value?.heroStatsEl ?? null;
			this.featuresGridEl.value = this.featuresSectionRef.value?.featuresGridEl ?? null;
			this.ctaBgEl.value = this.ctaSectionRef.value?.ctaBgEl ?? null;

			this.applyLocalCaches();
			this.cancelRegisterPrefetch = armRegisterPrefetch();
			this.observers.observeAnchors();
			this.observers.observeStats();
			this.observers.observeFeatures();
			this.observers.observeReveal();
			this.observers.observeViewportQuery();
			window.addEventListener('keydown', this.onMenuKeydown);
			this.landingEl.value?.addEventListener('scroll', this.onLandingScroll, { passive: true });
			this.onLandingScroll();
			void fetchVisitorStats().then((snapshot) => {
				this.visitorSnapshot.value = snapshot;
			});
			void (async () => {
				if (await this.fetchViaWorker()) return;
				void this.fetchGithubStats();
				void this.fetchAppVersion();
			})();
		});

		onBeforeUnmount(() => {
			if (this.cancelRegisterPrefetch) {
				this.cancelRegisterPrefetch();
				this.cancelRegisterPrefetch = null;
			}
			this.observers.disconnectAnchors();
			this.observers.disconnectStats();
			this.observers.disconnectFeatures();
			this.observers.disconnectReveal();
			window.removeEventListener('keydown', this.onMenuKeydown);
			this.landingEl.value?.removeEventListener('scroll', this.onLandingScroll);
			this.observers.disconnectViewportQuery();
			if (this.landingEl.value) this.landingEl.value.style.overflowY = '';
		});
	}

	public switchLanguage = (nextLanguage: string) => {
		if (!nextLanguage || nextLanguage === this.language.value) return;
		void this.userPreferencesStore.setLanguagePreference(nextLanguage);
	};

	public warmRegisterOnIntent = () => {
		prefetchRegisterRoute({ withSession: true });
	};

	public onRegisterClick = (event: MouseEvent) => {
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
		event.preventDefault();
		void this.goRegister('/register', event.currentTarget);
	};

	public scrollToSection = (id: string) => {
		const target = document.getElementById(id);
		if (!target) return;
		target.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	public onLandingScroll = () => {
		const el = this.landingEl.value;
		this.navScrolled.value = !!el && el.scrollTop > 6;
	};

	public toggleMenu = () => {
		this.menuOpen.value = !this.menuOpen.value;
		if (this.menuOpen.value) this.expandedMobileMenuGroups.value = new Set();
		this.syncMenuScrollLock();
	};

	public closeMenu = () => {
		if (!this.menuOpen.value) return;
		this.menuOpen.value = false;
		this.expandedMobileMenuGroups.value = new Set();
		this.syncMenuScrollLock();
	};

	public toggleMobileMenuGroup = (groupId: string) => {
		const expandedGroups = new Set(this.expandedMobileMenuGroups.value);
		if (expandedGroups.has(groupId)) expandedGroups.delete(groupId);
		else expandedGroups.add(groupId);
		this.expandedMobileMenuGroups.value = expandedGroups;
	};

	public handleMobileMenuHead = (group: any) => {
		if (group.children.length > 0) {
			this.toggleMobileMenuGroup(group.id);
			return;
		}
		this.closeMenu();
		this.scrollToSection(group.id);
	};

	private syncMenuScrollLock() {
		const el = this.landingEl.value;
		if (!el) return;
		el.style.overflowY = this.menuOpen.value ? 'hidden' : '';
	}

	public onMenuKeydown = (e: KeyboardEvent) => {
		if (e.key === 'Escape' && this.menuOpen.value) {
			e.preventDefault();
			this.closeMenu();
		}
	};

	public cjkBreak = (text: string, twoLine = this.isNarrowViewport.value) => {
		if (!twoLine) return text;
		if (typeof text !== 'string' || !/^[\u4e00-\u9fa5]{3,}$/.test(text)) return text;
		return text.replace(/(.{2})(?=.)/g, '$1\n');
	};
}
