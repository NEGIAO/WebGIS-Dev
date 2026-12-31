import { readUserPositionFromCache } from '@common/map-view/services/userPositionCache';
import { getGlobalUserLocationContext } from '@common/map-view/services/userLocationContext';

export function stableToolSignature(
	calls: Array<{ name?: string; arguments?: unknown }>,
	view = '',
): string {
	const canon = (value: any): string => {
		if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
		if (value && typeof value === 'object') {
			return `{${Object.keys(value)
				.sort()
				.map((key) => `${key}:${canon(value[key])}`)
				.join(',')}}`;
		}
		return JSON.stringify(value ?? null);
	};
	return `${view}::${calls.map((call) => `${call?.name ?? ''}${canon(call?.arguments ?? {})}`).join('|')}`;
}

export function forceDownloadModeForExport(calls: any[] | null, userMsg: string): any[] | null {
	if (!Array.isArray(calls) || calls.length === 0) return calls;
	const wantsFile = /(导出|下载|保存|存成|生成文件|\.geojson|geojson\s*文件)/i.test(userMsg);
	const wantsPlainText =
		/(看看|查看|显示|预览|文本|内容|坐标)/.test(userMsg) &&
		!/(下载|保存|文件|导出为|生成文件)/.test(userMsg);
	if (!wantsFile || wantsPlainText) return calls;

	return calls.map((call: any) =>
		call?.name === 'export_layer_geojson'
			? { ...call, arguments: { ...(call.arguments || {}), mode: 'download' } }
			: call,
	);
}

/** 生成简短的工具参数摘要（仅供折叠卡片展示） */
export function summarizeToolArgs(args: unknown): string {
	if (!args || typeof args !== 'object') return '';
	const obj = args as Record<string, unknown>;
	const keys = ['query', 'presetId', 'layerId', 'rasterId', 'jobId', 'taskPreset', 'maxEdge', 'fromStage', 'city', 'address', 'view', 'zoom', 'radiusMeters', 'mode', 'visible', 'opacity'];
	const parts: string[] = [];
	for (const key of keys) {
		const val = obj[key];
		if (val === undefined || val === null || val === '') continue;
		const text = typeof val === 'string' ? val.slice(0, 32) : String(val);
		parts.push(`${key}=${text}`);
		if (parts.length >= 3) break;
	}
	return parts.join(', ');
}

/** 格式化精简的地图上下文徽标文案 */
export function formatMapContextBadge(snapshot: any): string {
	if (!snapshot) return '';
	const viewLabel = snapshot.view === 'cesium' ? '3D' : '2D';
	const parts: string[] = [viewLabel];
	const center = snapshot.center;
	if (center && Number.isFinite(center.lng) && Number.isFinite(center.lat)) {
		const lngDir = center.lng >= 0 ? 'E' : 'W';
		const latDir = center.lat >= 0 ? 'N' : 'S';
		parts.push(`${Math.abs(center.lng).toFixed(2)}°${lngDir}, ${Math.abs(center.lat).toFixed(2)}°${latDir}`);
	}
	if (snapshot.view === 'cesium' && Number.isFinite(snapshot.cesium?.cameraHeight)) {
		const h = snapshot.cesium.cameraHeight;
		parts.push(h >= 1000 ? `${(h / 1000).toFixed(1)}km` : `${Math.round(h)}m`);
	} else if (Number.isFinite(snapshot.ol?.zoom)) {
		parts.push(`Z${Number(snapshot.ol.zoom).toFixed(1)}`);
	}
	return parts.join(' · ');
}

export function buildFirstMessageLocationText(unknownLabel: string, addressPendingLabel: string): string {
	const globalLocation = getGlobalUserLocationContext();
	if (globalLocation && Number.isFinite(globalLocation.lon) && Number.isFinite(globalLocation.lat)) {
		const encoded: any = (globalLocation as any).encodedLocation || {};
		const source = String(globalLocation.source || unknownLabel).trim();
		const province = String(encoded.province || unknownLabel).trim();
		const city = String(encoded.city || unknownLabel).trim();
		const district = String(encoded.district || unknownLabel).trim();
		const adcode = String(encoded.adcode || unknownLabel).trim();
		const address = String(encoded.formattedAddress || '').trim();

		return `用户位置上下文（首条消息附带）：来源=${source}，经度=${globalLocation.lon.toFixed(6)}，纬度=${globalLocation.lat.toFixed(6)}，省=${province}，市=${city}，区县=${district}，编码=${adcode}，地址=${address || addressPendingLabel}。`;
	}

	const baseLocation = readUserPositionFromCache();
	if (baseLocation) {
		return `用户位置上下文（首条消息附带）：经度=${baseLocation.lon.toFixed(6)}，纬度=${baseLocation.lat.toFixed(6)}。`;
	}

	return '';
}

/** RAF 合帧器：流式增量每帧最多写入一次 DOM 与滚动检查，避免高频吐字抖动 */
export function createRafStreamFlusher() {
	let rafId: number | null = null;
	let pendingFlush: (() => void) | null = null;

	const cancel = () => {
		if (rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(rafId);
		}
		rafId = null;
		pendingFlush = null;
	};

	const schedule = (flushFn: () => void) => {
		pendingFlush = flushFn;
		if (rafId !== null) return;
		if (typeof requestAnimationFrame !== 'function') {
			pendingFlush = null;
			flushFn();
			return;
		}
		rafId = requestAnimationFrame(() => {
			rafId = null;
			const fn = pendingFlush;
			pendingFlush = null;
			fn?.();
		});
	};

	const flushNow = () => {
		if (rafId !== null && typeof cancelAnimationFrame === 'function') {
			cancelAnimationFrame(rafId);
		}
		rafId = null;
		const fn = pendingFlush;
		pendingFlush = null;
		fn?.();
	};

	return { schedule, flushNow, cancel };
}

export function createTypewriterRevealer() {
	let timer: ReturnType<typeof setInterval> | null = null;

	const cancel = () => {
		if (timer) {
			clearInterval(timer);
			timer = null;
		}
	};

	const reveal = (options: {
		getTarget: () => any;
		fullText: string;
		isStale: () => boolean;
		onStep: () => void;
	}): Promise<void> => new Promise<void>((resolve) => {
		const text = String(options.fullText || '');
		if (text.length < 24) {
			const target = options.getTarget();
			if (target) target.content = text;
			resolve();
			return;
		}

		let pos = 0;
		const step = Math.max(2, Math.ceil(text.length / 90));

		cancel();
		timer = setInterval(() => {
			const target = options.getTarget();
			if (options.isStale() || !target) {
				cancel();
				if (target) target.content = text;
				resolve();
				return;
			}

			pos += step;
			target.content = text.slice(0, pos);
			options.onStep();

			if (pos >= text.length) {
				cancel();
				target.content = text;
				resolve();
			}
		}, 16);
	});

	return { reveal, cancel };
}
