import { ref } from 'vue';

/** 展开骨架等待异步 LocationSearch 分片预加载的超时上限（ms），避免弱网永久停留在骨架态 */
const EXPAND_PRELOAD_TIMEOUT_MS = 1200;

export interface LayerPanelExpandDeps {
	preloadLocationSearch: () => Promise<void>;
	onCollapse: () => void;
}

export function useLayerPanelExpand(deps: LayerPanelExpandDeps) {
	// ── 面板折叠（V3.7.19）：收起后整面板缩为右上角胶囊，释放地图视野 ──
	// V3.7.24：移动端默认折叠。判据与样式媒体查询同源（窄屏或粗指针），
	// 用 matchMedia 在构造期取值，避免首帧展开后再折叠的闪烁。
	const isPanelCollapsed = ref(
		typeof window !== 'undefined' &&
			window.matchMedia?.('(max-width: 768px), (pointer: coarse)').matches === true
	);
	/** 展开过渡骨架态：移动端点击展开时先绘制轻量骨架并预加载 LocationSearch，双帧绘制且分片就绪后再挂载真实面板 */
	const isPanelExpanding = ref(false);
	let expandSeq = 0;
	let expandFrameId: number | null = null;
	let expandSecondFrameId: number | null = null;
	let expandTimerId: ReturnType<typeof setTimeout> | null = null;

	/** 折叠胶囊按下时提前预热 LocationSearch 分片，缩短点击后的骨架停留时长 */
	const prefetchLocationSearch = (): void => {
		void deps.preloadLocationSearch();
	};

	const cancelPendingExpand = (): void => {
		expandSeq += 1;
		if (expandFrameId !== null) {
			cancelAnimationFrame(expandFrameId);
			expandFrameId = null;
		}
		if (expandSecondFrameId !== null) {
			cancelAnimationFrame(expandSecondFrameId);
			expandSecondFrameId = null;
		}
		if (expandTimerId !== null) {
			clearTimeout(expandTimerId);
			expandTimerId = null;
		}
		isPanelExpanding.value = false;
	};

	/**
	 * 切换图层面板折叠状态。
	 * 收起时同步关闭底图下拉、图层管理器与右键菜单，避免弹层残留在地图上方。
	 * 展开时先切到骨架态，同步预加载 LocationSearch 分片，并等待「双帧 rAF 已绘制 + 分片就绪（超时兜底）」后再切回真实面板。
	 */
	const togglePanelCollapse = (): void => {
		if (isPanelCollapsed.value) {
			cancelPendingExpand();
			const seq = expandSeq;
			isPanelCollapsed.value = false;
			isPanelExpanding.value = true;

			let framesReady = false;
			let chunkReady = false;
			const finishIfReady = () => {
				if (seq !== expandSeq || !framesReady || !chunkReady) return;
				if (expandTimerId !== null) {
					clearTimeout(expandTimerId);
					expandTimerId = null;
				}
				isPanelExpanding.value = false;
			};

			// 分片预加载 + 超时兜底（防止弱网/离线永久卡在骨架态）
			expandTimerId = setTimeout(() => {
				expandTimerId = null;
				chunkReady = true;
				finishIfReady();
			}, EXPAND_PRELOAD_TIMEOUT_MS);

			void deps.preloadLocationSearch().finally(() => {
				if (seq !== expandSeq) return;
				chunkReady = true;
				finishIfReady();
			});

			// 连续两帧 rAF：确保骨架节点在首个合成帧真正提交上屏后再允许切换真实子树
			if (typeof requestAnimationFrame === 'function') {
				expandFrameId = requestAnimationFrame(() => {
					if (seq !== expandSeq) return;
					expandFrameId = null;
					expandSecondFrameId = requestAnimationFrame(() => {
						if (seq !== expandSeq) return;
						expandSecondFrameId = null;
						framesReady = true;
						finishIfReady();
					});
				});
			} else {
				framesReady = true;
				finishIfReady();
			}
			return;
		}

		cancelPendingExpand();
		isPanelCollapsed.value = true;
		deps.onCollapse();
	};

	return {
		isPanelCollapsed,
		isPanelExpanding,
		prefetchLocationSearch,
		cancelPendingExpand,
		togglePanelCollapse,
	};
}
