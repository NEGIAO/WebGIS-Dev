import type { ComputedRef, Ref } from 'vue';
import { NAV_ANCHORS, NAV_SCROLL_OFFSET } from '../data/landingConfig';

export interface LandingObserversDeps {
	heroStats: ComputedRef<any[]>;
	statDisplay: Ref<number[]>;
	heroStatsEl: Ref<HTMLElement | null>;
	featuresGridEl: Ref<HTMLElement | null>;
	activeAnchor: Ref<string>;
	isNarrowViewport: Ref<boolean>;
}

export function useLandingObservers(deps: LandingObserversDeps) {
	let statObserver: IntersectionObserver | null = null;
	let statRafId = 0;
	const extraRafIds = new Set<number>();
	let featureObserver: IntersectionObserver | null = null;
	let revealObserver: IntersectionObserver | null = null;
	let anchorObserver: IntersectionObserver | null = null;
	let viewportMediaQuery: MediaQueryList | null = null;

	const writeNumericText = (el: HTMLElement, text: string) => {
		const first = el.firstChild;
		if (first && first.nodeType === Node.TEXT_NODE) {
			first.nodeValue = text;
		} else {
			el.textContent = text;
		}
	};

	const rollNumberText = (el: HTMLElement, duration = 900) => {
		const raw = (el.textContent || '').trim();
		const target = Number.parseInt(raw, 10);
		if (!Number.isFinite(target) || target <= 0) return;
		const padLen = raw.length;
		const startTime = performance.now();
		const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
		writeNumericText(el, '0'.padStart(padLen, '0'));
		let currentId = 0;
		const tick = (now: number) => {
			extraRafIds.delete(currentId);
			const progress = Math.min(1, (now - startTime) / duration);
			const eased = easeOutCubic(progress);
			writeNumericText(el, String(Math.round(target * eased)).padStart(padLen, '0'));
			if (progress < 1) {
				currentId = requestAnimationFrame(tick);
				extraRafIds.add(currentId);
			}
		};
		currentId = requestAnimationFrame(tick);
		extraRafIds.add(currentId);
	};

	const cancelExtraRafs = () => {
		extraRafIds.forEach((id) => cancelAnimationFrame(id));
		extraRafIds.clear();
	};

	const rollStatsToFinal = () => {
		const targets = deps.heroStats.value.map((stat: any) => (stat.num != null ? stat.num : null));
		const duration = 1100;
		const startTime = performance.now();
		const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);
		const tick = (now: number) => {
			const progress = Math.min(1, (now - startTime) / duration);
			const eased = easeOutCubic(progress);
			const next = targets.map((target: number | null) => (target == null ? 0 : Math.round(target * eased)));
			const prev = deps.statDisplay.value;
			if (next.length !== prev.length || next.some((val, i) => val !== prev[i])) {
				deps.statDisplay.value = next;
			}
			if (progress < 1) statRafId = requestAnimationFrame(tick);
		};
		statRafId = requestAnimationFrame(tick);
	};

	const observeStats = () => {
		const prefersReduced =
			typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const canObserve = typeof IntersectionObserver === 'function';
		if (prefersReduced || !canObserve || !deps.heroStatsEl.value) return;
		deps.statDisplay.value = deps.heroStats.value.map(() => 0);
		statObserver = new IntersectionObserver(
			(entries, observer) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					rollStatsToFinal();
					observer.disconnect();
					statObserver = null;
				}
			},
			{ threshold: 0.4 }
		);
		statObserver.observe(deps.heroStatsEl.value);
	};

	const disconnectStats = () => {
		if (statObserver) {
			statObserver.disconnect();
			statObserver = null;
		}
		if (statRafId) {
			cancelAnimationFrame(statRafId);
			statRafId = 0;
		}
	};

	const observeFeatures = () => {
		const prefersReduced =
			typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const el = deps.featuresGridEl.value;
		if (prefersReduced || typeof IntersectionObserver !== 'function' || !el) return;
		el.classList.add('features-reveal');
		featureObserver = new IntersectionObserver(
			(entries, observer) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					const cards = el.querySelectorAll('.feature-card');
					cards.forEach((card: Element, i: number) => {
						const col = i % 3;
						const row = Math.floor(i / 3);
						(card as HTMLElement).style.transitionDelay = `${col * 0.06 + row * 0.08}s`;
					});
					el.classList.add('in-view');
					observer.disconnect();
					featureObserver = null;
				}
			},
			{ threshold: 0.12 }
		);
		featureObserver.observe(el);
	};

	const disconnectFeatures = () => {
		if (featureObserver) {
			featureObserver.disconnect();
			featureObserver = null;
		}
		cancelExtraRafs();
	};

	const observeReveal = () => {
		const prefersReduced =
			typeof window !== 'undefined' &&
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (prefersReduced || typeof IntersectionObserver !== 'function') return;
		const targets = document.querySelectorAll(
			'.section-head, .tech-badges, .feature-no, .tech-layer__no, .oss-support, .cta-card, .footer-quick, .footer-rule, .footer-meta'
		);
		if (!targets.length) return;
		const isCountTarget = (el: Element) =>
			el.classList.contains('feature-no') || el.classList.contains('tech-layer__no');
		targets.forEach((target) => {
			if (!isCountTarget(target)) {
				target.classList.add('reveal-pending');
			}
		});
		revealObserver = new IntersectionObserver(
			(entries, observer) => {
				entries.forEach((entry) => {
					if (entry.isIntersecting) {
						if (isCountTarget(entry.target)) {
							rollNumberText(entry.target as HTMLElement);
						} else {
							entry.target.classList.add('reveal-in');
						}
						observer.unobserve(entry.target);
					}
				});
			},
			{ threshold: 0.12 }
		);
		targets.forEach((target) => revealObserver?.observe(target));
	};

	const disconnectReveal = () => {
		if (revealObserver) {
			revealObserver.disconnect();
			revealObserver = null;
		}
		cancelExtraRafs();
	};

	const observeAnchors = () => {
		if (typeof IntersectionObserver !== 'function') return;
		const sections = NAV_ANCHORS.map((anchor) => document.getElementById(anchor.id)).filter(Boolean) as HTMLElement[];
		if (!sections.length) return;
		anchorObserver = new IntersectionObserver(
			(entries) => {
				const visible = entries
					.filter((entry) => entry.isIntersecting)
					.sort((a, b) => b.intersectionRatio - a.intersectionRatio);
				if (visible.length > 0) deps.activeAnchor.value = visible[0].target.id;
			},
			{ rootMargin: `-${NAV_SCROLL_OFFSET}px 0px -55% 0px` }
		);
		sections.forEach((section) => anchorObserver?.observe(section));
	};

	const disconnectAnchors = () => {
		anchorObserver?.disconnect();
		anchorObserver = null;
	};

	const onViewportQueryChange = (event: MediaQueryListEvent) => {
		deps.isNarrowViewport.value = event.matches;
	};

	const observeViewportQuery = () => {
		if (typeof window.matchMedia !== 'function') return;
		viewportMediaQuery = window.matchMedia('(max-width: 768px)');
		deps.isNarrowViewport.value = viewportMediaQuery.matches;
		viewportMediaQuery.addEventListener('change', onViewportQueryChange);
	};

	const disconnectViewportQuery = () => {
		if (viewportMediaQuery) {
			viewportMediaQuery.removeEventListener('change', onViewportQueryChange);
			viewportMediaQuery = null;
		}
	};

	return {
		observeStats,
		disconnectStats,
		observeFeatures,
		disconnectFeatures,
		observeReveal,
		disconnectReveal,
		observeAnchors,
		disconnectAnchors,
		observeViewportQuery,
		disconnectViewportQuery,
	};
}
