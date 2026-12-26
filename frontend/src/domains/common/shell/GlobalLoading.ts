/**
 * GlobalLoading.vue 实例逻辑（全局 HUD 加载蒙层）
 */
import { computed, defineComponent, nextTick, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { storeToRefs } from 'pinia';
// 深导入：GlobalLoading 随 App.vue 常驻首屏，禁止经 '@/stores' 聚合桶取 store
import { useAppStore, type LoadingProgressDetail } from '@common/app/stores/useAppStore';
import { useLocale } from '@common/app/useLocale';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { formatByteSize, formatLoadingProgressDetail } from '@common/data-import/progressFormat';
import type { CrsConfirmInfo } from '@common/data-import/crs/crsConfirm';
import type { LargeFileConfirmInfo } from '@common/data-import/largeFileConfirm';
import type { ImportInputRequest, ImportTaskSummary } from '@common/data-import/pipeline';
import { AlertTriangle, Check, Globe, Monitor, Server, Upload, X } from '@lucide/vue';

export class Instance {
    public loading: ComputedRef<boolean>;
    public legacyLoading: Ref<boolean>;
    public loadingText: Ref<string>;
    /** 当前遮罩进度（0..1），null 表示不显示进度条 */
    public loadingProgress: Ref<number | null>;
    /** 当前遮罩结构化进度明细（已加载/总量/标签） */
    public loadingProgressDetail: Ref<LoadingProgressDetail | null>;
    /** 遮罩进度摘要文案（`1.2 MB / 7.5 MB (15%)` 或 `15%`） */
    public progressDetailText: ComputedRef<string>;
    /** 当前遮罩是否提供取消按钮 */
    public loadingCancelable: Ref<boolean>;
    /** 当前是否显示通用遮罩统一取消按钮（无并发导入任务卡片且允许取消） */
    public canCancelGenericLoading: ComputedRef<boolean>;
    public progressPercent: ComputedRef<number>;
    public cancelLoading: () => void;
    public t: any;
    public dotFrame: Ref<number>;
    public resolvedLoadingText: ComputedRef<string>;
    public loadingHint: ComputedRef<string>;
    public importActivity = useImportActivity();
    public activeTaskEntries: ComputedRef<Array<{
        task: ImportTaskSummary;
        crsPrompt: (ImportInputRequest & { crsInfo: CrsConfirmInfo }) | null;
        largeFilePrompt: (ImportInputRequest & { fileInfo: LargeFileConfirmInfo }) | null;
    }>>;
    /** 等待用户决定的导入卡片数量（CRS 确认 / 大体积确认） */
    public pendingPromptCount: ComputedRef<number>;
    /** 遮罩根节点：出现待确认卡片时用于把焦点移到主按钮 */
    public maskRef = ref<HTMLElement | null>(null);
    private dotTimer: ReturnType<typeof setInterval> | null = null;
    private promptKeydownBound = false;

    constructor() {
        const appStore = useAppStore();
        const { loading, loadingText, loadingProgress, loadingProgressDetail, loadingCancelable } = storeToRefs(appStore);
        const { t } = useLocale();

        // Import tasks and startup loading have separate lifetimes: neither can close the other.
        this.loading = computed(() => loading.value || this.importActivity.activeImportTasks.value.length > 0);
        this.legacyLoading = loading;
        this.loadingText = loadingText;
        this.loadingProgress = loadingProgress;
        this.loadingProgressDetail = loadingProgressDetail;
        this.loadingCancelable = loadingCancelable;
        this.canCancelGenericLoading = computed(() =>
            this.legacyLoading.value
            && !this.importActivity.activeImportTasks.value.length
            && this.loadingCancelable.value,
        );
        this.progressPercent = computed(() => {
            const value = Number(this.loadingProgress.value);
            return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value * 100))) : 0;
        });
        this.progressDetailText = computed(() =>
            formatLoadingProgressDetail(this.loadingProgressDetail.value),
        );
        this.cancelLoading = () => appStore.cancelLoading();
        this.t = t;
        this.dotFrame = ref(0);

        this.resolvedLoadingText = computed(() => {
            if (this.importActivity.activeImportTasks.value.length) return this.t('common.importActive', { count: this.importActivity.activeImportTasks.value.length });
            const text = String(this.loadingText.value || '').trim();
            return text || this.t('common.loadingPleaseWait');
        });

        this.loadingHint = computed(() => {
            return this.t('common.loadingHard');
        });

        this.activeTaskEntries = computed(() =>
            this.importActivity.activeImportTasks.value.map((task) => ({
                task,
                crsPrompt: this.getOverlayCrsPrompt(task),
                largeFilePrompt: this.getOverlayLargeFilePrompt(task),
            })),
        );

        watch(
            this.legacyLoading,
            (visible) => {
                if (visible) {
                    this.startHintAnimation();
                } else {
                    this.stopHintAnimation();
                }
            },
            { immediate: true },
        );

        // 待确认卡片出现：把焦点移到第一个主按钮并挂 Esc = 跳过（遮罩 pointer-events:none，无焦点陷阱）
        this.pendingPromptCount = computed(() =>
            this.activeTaskEntries.value.filter((entry) => entry.crsPrompt || entry.largeFilePrompt).length,
        );
        watch(
            () => this.pendingPromptCount.value > 0 || this.canCancelGenericLoading.value,
            (active) => {
                if (active) {
                    this.bindPromptKeydown();
                } else {
                    this.unbindPromptKeydown();
                }
            },
            { immediate: true },
        );
        watch(
            this.pendingPromptCount,
            (count) => {
                if (count > 0) {
                    void nextTick(() => this.focusFirstPromptPrimary());
                }
            },
            { immediate: true },
        );

        onBeforeUnmount(() => {
            this.stopHintAnimation();
            this.unbindPromptKeydown();
        });
    }

    private focusFirstPromptPrimary = () => {
        const button = this.maskRef.value?.querySelector('.import-crs-btn.primary') as HTMLElement | null;
        button?.focus?.();
    };

    /** Esc 等同于「跳过 / 取消」当前待确认卡片，或取消当前可取消的通用加载遮罩 */
    private handlePromptKeydown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const entry = this.activeTaskEntries.value.find((item) => item.crsPrompt || item.largeFilePrompt);
        if (entry) {
            const prompt = entry.crsPrompt || entry.largeFilePrompt;
            if (!prompt) return;
            event.preventDefault();
            this.resolveCrsPrompt(entry.task.taskId, prompt, 'cancel');
            return;
        }
        if (this.canCancelGenericLoading.value) {
            event.preventDefault();
            this.cancelLoading();
        }
    };

    private bindPromptKeydown = () => {
        if (this.promptKeydownBound || typeof document === 'undefined') return;
        this.promptKeydownBound = true;
        document.addEventListener('keydown', this.handlePromptKeydown);
    };

    private unbindPromptKeydown = () => {
        if (!this.promptKeydownBound || typeof document === 'undefined') return;
        this.promptKeydownBound = false;
        document.removeEventListener('keydown', this.handlePromptKeydown);
    };

    public startHintAnimation = () => {
        if (this.dotTimer !== null) return;
        this.dotTimer = setInterval(() => {
            this.dotFrame.value = (this.dotFrame.value + 1) % 4;
        }, 360);
    };

    public stopHintAnimation = () => {
        if (this.dotTimer === null) return;
        clearInterval(this.dotTimer);
        this.dotTimer = null;
        this.dotFrame.value = 0;
    };

    public getOverlayCrsPrompt = (task: ImportTaskSummary): (ImportInputRequest & { crsInfo: CrsConfirmInfo }) | null => {
        const entry = task.pendingInputs.find((item) => item.display === 'overlay' && item.kind === 'crs-confirm');
        if (!entry?.meta) return null;
        return { ...entry, crsInfo: entry.meta as unknown as CrsConfirmInfo };
    };

    public getOverlayLargeFilePrompt = (task: ImportTaskSummary): (ImportInputRequest & { fileInfo: LargeFileConfirmInfo }) | null => {
        const entry = task.pendingInputs.find((item) => item.display === 'overlay' && item.kind === 'large-file-confirm');
        if (!entry?.meta) return null;
        return { ...entry, fileInfo: entry.meta as unknown as LargeFileConfirmInfo };
    };

    public formatLargeSize = (bytes: number): string => formatByteSize(bytes);

    public formatCrsScale = (info: CrsConfirmInfo): string => {
        const parts: string[] = [];
        if (info.featureCount && info.featureCount > 0) {
            parts.push(this.t('common.importCrsFeatures', { count: info.featureCount.toLocaleString() }));
        }
        const size = info.fileSizeBytes != null && info.fileSizeBytes > 0 ? formatByteSize(info.fileSizeBytes) : '';
        if (size) parts.push(size);
        return parts.join(' · ');
    };

    public resolveCrsPrompt = (
        taskId: string,
        prompt: ImportInputRequest,
        action: 'confirm' | 'cancel',
        mode?: 'frontend' | 'backend',
    ): void => {
        void this.importActivity
            .submitImportInput(taskId, {
                itemId: prompt.itemId,
                requestId: prompt.requestId,
                value: mode ? { action, mode } : { action },
            })
            .catch(() => undefined);
    };

    public rasterHintKey = (reason: 'mobile' | 'large-file' | 'desktop-small'): string => {
        if (reason === 'mobile') return 'common.importCrsHintRasterMobile';
        if (reason === 'large-file') return 'common.importCrsHintRasterLarge';
        return 'common.importCrsHintRasterDesktop';
    };
}

export default defineComponent({
    name: 'GlobalLoading',
    components: { AlertTriangle, Check, Globe, Monitor, Server, Upload, X },
    setup() {
        return new Instance();
    },
});
