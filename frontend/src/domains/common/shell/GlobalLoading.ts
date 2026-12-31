/**
 * GlobalLoading.vue 实例逻辑（全局统一 HUD 加载与交互遮罩模板）
 *
 * 定位：
 *   全站除轻量 Message 吐司外，所有加载状态、导入任务进度/确认、
 *   以及业务确认 / 输入 / 选择 / 详情 / 安全校验弹层均复用本组件。
 */
import {
    computed,
    defineComponent,
    nextTick,
    onBeforeUnmount,
    ref,
    watch,
    type Component,
    type ComputedRef,
    type Ref,
} from 'vue';
import { storeToRefs } from 'pinia';
// 深导入：GlobalLoading 随 App.vue 常驻首屏，禁止经 '@/stores' 聚合桶取 store
import { useAppStore, type LoadingProgressDetail } from '@common/app/stores/useAppStore';
import { useLocale } from '@common/app/useLocale';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { formatByteSize, formatLoadingProgressDetail } from '@common/data-import/progressFormat';
import type { CrsConfirmInfo } from '@common/data-import/crs/crsConfirm';
import type { LargeFileConfirmInfo } from '@common/data-import/largeFileConfirm';
import type { ImportInputRequest, ImportTaskSummary } from '@common/data-import/pipeline';
import { copyToClipboard } from '@common/utils/clipboard';
import { useFocusTrap } from '@common/composables/ui/useFocusTrap';
import { useScrollLock } from '@common/composables/ui/useScrollLock';
import {
    createOverlayActionContext,
    hideOverlay,
    OVERLAY_PORTAL_ID,
    overlayDialogState,
    overlayPortalReady,
    setOverlayFieldValue,
    validateOverlayFields,
    type OverlayButton,
    type OverlayDialogOptions,
    type OverlayField,
    type OverlayFieldOption,
    type OverlayIcon,
} from '@common/ui/overlayDialog';
import {
    AlertTriangle,
    Box,
    Check,
    ChevronRight,
    CircleCheck,
    CircleHelp,
    Copy,
    FolderOpen,
    Globe,
    Info,
    KeyRound,
    Layers,
    Link2,
    Loader2,
    MapPin,
    Monitor,
    Navigation,
    Search,
    Server,
    ShieldAlert,
    ShieldCheck,
    SlidersHorizontal,
    Upload,
    X,
} from '@lucide/vue';

const ICON_MAP: Record<OverlayIcon, Component> = {
    info: Info,
    confirm: CircleHelp,
    warning: AlertTriangle,
    danger: ShieldAlert,
    success: CircleCheck,
    globe: Globe,
    layers: Layers,
    box: Box,
    navigation: Navigation,
    shield: ShieldCheck,
    sliders: SlidersHorizontal,
    link: Link2,
    upload: Upload,
    key: KeyRound,
    search: Search,
    folder: FolderOpen,
    pin: MapPin,
};

export interface GroupedFieldOptions {
    ungrouped: OverlayFieldOption[];
    groups: Array<{ label: string; items: OverlayFieldOption[] }>;
}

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
    /** 统一数据驱动弹层状态 */
    public overlayState = overlayDialogState;
    public overlayOpen: ComputedRef<boolean>;
    public overlayOptions: ComputedRef<OverlayDialogOptions | null>;
    public overlayPortalId = OVERLAY_PORTAL_ID;
    public overlayBusyButtonId = ref('');
    public copiedFieldKey = ref('');
    public visibleFields: ComputedRef<OverlayField[]>;
    public maskInteractive: ComputedRef<boolean>;
    public maskRef = ref<HTMLElement | null>(null);
    private dotTimer: ReturnType<typeof setInterval> | null = null;
    private keydownBound = false;
    public openSelectKey: Ref<string> = ref('');
    private copiedTimer: ReturnType<typeof setTimeout> | null = null;
    private lastFocusedEl: HTMLElement | null = null;

    constructor() {
        const appStore = useAppStore();
        const { loading, loadingText, loadingProgress, loadingProgressDetail, loadingCancelable } = storeToRefs(appStore);
        const { t } = useLocale();

        this.overlayOpen = computed(() => this.overlayState.open && !!this.overlayState.options);
        this.overlayOptions = computed(() => this.overlayState.options);

        // Import tasks, startup loading, and interactive overlay dialogs share the same mask.
        this.loading = computed(
            () => loading.value || this.importActivity.activeImportTasks.value.length > 0 || this.overlayOpen.value,
        );
        this.legacyLoading = loading;
        this.loadingText = loadingText;
        this.loadingProgress = loadingProgress;
        this.loadingProgressDetail = loadingProgressDetail;
        this.loadingCancelable = loadingCancelable;
        this.canCancelGenericLoading = computed(() =>
            !this.overlayOpen.value
            && this.legacyLoading.value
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

        this.loadingHint = computed(() => this.t('common.loadingHard'));

        this.activeTaskEntries = computed(() =>
            this.importActivity.activeImportTasks.value.map((task) => ({
                task,
                crsPrompt: this.getOverlayCrsPrompt(task),
                largeFilePrompt: this.getOverlayLargeFilePrompt(task),
            })),
        );

        this.pendingPromptCount = computed(() =>
            this.activeTaskEntries.value.filter((entry) => entry.crsPrompt || entry.largeFilePrompt).length,
        );

        this.visibleFields = computed(() => {
            const fields = this.overlayOptions.value?.fields;
            if (!Array.isArray(fields)) return [];
            return fields.filter((field) => !field.visibleWhen || field.visibleWhen(this.overlayState.values));
        });

        this.maskInteractive = computed(() => this.overlayOpen.value);
        useFocusTrap(this.maskRef, {
            active: this.overlayOpen,
            restoreFocus: true,
        });
        useScrollLock(this.overlayOpen);

        watch(
            () => this.legacyLoading.value && !this.overlayOpen.value,
            (visible) => {
                if (visible) {
                    this.startHintAnimation();
                } else {
                    this.stopHintAnimation();
                }
            },
            { immediate: true },
        );

        watch(
            () => this.overlayOpen.value || this.pendingPromptCount.value > 0 || this.canCancelGenericLoading.value,
            (active) => {
                if (active) {
                    this.bindKeydown();
                } else {
                    this.unbindKeydown();
                }
            },
            { immediate: true },
        );

        watch(
            () => [this.overlayOpen.value, this.overlayState.id] as const,
            ([open]) => {
                this.openSelectKey.value = '';
                if (open) {
                    this.captureFocus();
                    this.syncPortalReady();
                    void nextTick(() => {
                        this.syncPortalReady();
                        this.focusOverlayInitial();
                    });
                } else {
                    overlayPortalReady.value = false;
                    this.overlayBusyButtonId.value = '';
                    this.restoreFocus();
                }
            },
            { immediate: true },
        );

        watch(
            () => this.overlayState.version,
            () => {
                if (!this.overlayOpen.value) return;
                void nextTick(() => this.syncPortalReady());
            },
        );

        watch(
            this.pendingPromptCount,
            (count) => {
                if (count > 0 && !this.overlayOpen.value) {
                    void nextTick(() => this.focusFirstPromptPrimary());
                }
            },
            { immediate: true },
        );

        onBeforeUnmount(() => {
            this.stopHintAnimation();
            this.unbindKeydown();
            if (this.copiedTimer !== null) {
                clearTimeout(this.copiedTimer);
                this.copiedTimer = null;
            }
            overlayPortalReady.value = false;
        });
    }

    private syncPortalReady = () => {
        if (!this.overlayOpen.value || !this.overlayOptions.value?.portalTarget) {
            overlayPortalReady.value = false;
            return;
        }
        overlayPortalReady.value = typeof document !== 'undefined' && !!document.getElementById(this.overlayPortalId);
    };

    private captureFocus = () => {
        if (typeof document === 'undefined') return;
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) {
            this.lastFocusedEl = active;
        }
    };

    private restoreFocus = () => {
        const el = this.lastFocusedEl;
        this.lastFocusedEl = null;
        if (el && el.isConnected) {
            try {
                el.focus();
            } catch {
                // ignore focus errors on detached elements
            }
        }
    };

    private focusFirstPromptPrimary = () => {
        const button = this.maskRef.value?.querySelector('.import-crs-btn.primary') as HTMLElement | null;
        button?.focus?.();
    };

    private focusOverlayInitial = () => {
        const root = this.maskRef.value;
        if (!root) return;
        const target =
            (root.querySelector('[data-overlay-autofocus="true"]') as HTMLElement | null)
            || (root.querySelector('.hud-overlay-card input:not([readonly]), .hud-overlay-card textarea') as HTMLElement | null)
            || (root.querySelector('.hud-overlay-actions .import-crs-btn') as HTMLElement | null)
            || (root.querySelector('.hud-overlay-card') as HTMLElement | null);
        target?.focus?.();
    };

    private handleKeydown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        if (this.openSelectKey.value) {
            event.preventDefault();
            this.openSelectKey.value = '';
            return;
        }
        if (this.overlayOpen.value) {
            if (this.overlayOptions.value?.closeOnEsc === false) return;
            event.preventDefault();
            hideOverlay(this.overlayState.id, 'esc');
            return;
        }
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

    private bindKeydown = () => {
        if (this.keydownBound || typeof document === 'undefined') return;
        this.keydownBound = true;
        document.addEventListener('keydown', this.handleKeydown);
    };

    private unbindKeydown = () => {
        if (!this.keydownBound || typeof document === 'undefined') return;
        this.keydownBound = false;
        document.removeEventListener('keydown', this.handleKeydown);
    };

    public resolveIcon = (name?: OverlayIcon): Component => {
        if (!name) return Info;
        return ICON_MAP[name] || Info;
    };

    public groupFieldOptions = (options: OverlayFieldOption[] = []): GroupedFieldOptions => {
        const ungrouped: OverlayFieldOption[] = [];
        const groupMap = new Map<string, OverlayFieldOption[]>();
        for (const opt of options) {
            if (opt.group) {
                let list = groupMap.get(opt.group);
                if (!list) {
                    list = [];
                    groupMap.set(opt.group, list);
                }
                list.push(opt);
            } else {
                ungrouped.push(opt);
            }
        }
        return {
            ungrouped,
            groups: Array.from(groupMap.entries()).map(([label, items]) => ({ label, items })),
        };
    };

    public isButtonDisabled = (btn: OverlayButton): boolean => {
        if (this.overlayBusyButtonId.value && this.overlayBusyButtonId.value === (btn.id || btn.label)) {
            return true;
        }
        if (typeof btn.disabled === 'function') {
            return Boolean(btn.disabled(this.overlayState.values));
        }
        return Boolean(btn.disabled);
    };

    public onOverlayBackdropPointerDown = () => {
        if (!this.overlayOpen.value) return;
        if (this.overlayOptions.value?.closeOnOverlay === false) return;
        hideOverlay(this.overlayState.id, 'overlay');
    };

    public closeOverlay = () => {
        if (!this.overlayOpen.value) return;
        hideOverlay(this.overlayState.id, 'close');
    };

    public onFieldInput = (key: string, value: string) => {
        setOverlayFieldValue(key, value);
    };

    public onFieldEventInput = (key: string, event: Event) => {
        const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
        if (!target) return;
        setOverlayFieldValue(key, target.value);
    };

    public toggleSelectField = (key: string, disabled?: boolean) => {
        if (disabled) return;
        this.openSelectKey.value = this.openSelectKey.value === key ? '' : key;
    };

    public pickSelectOption = (key: string, value: string) => {
        setOverlayFieldValue(key, value);
        this.openSelectKey.value = '';
    };

    public getSelectedOptionLabel = (field: OverlayField): string => {
        const cur = String(this.overlayState.values[field.key] ?? '');
        const hit = (field.options || []).find((opt) => String(opt.value) === cur);
        return hit?.label || field.placeholder || cur || '—';
    };

    public onReadonlyFocus = (event: FocusEvent) => {
        const target = event.target as HTMLInputElement | null;
        target?.select?.();
    };

    public onFieldEnter = () => {
        const buttons = this.overlayOptions.value?.buttons;
        if (!buttons?.length) return;
        const primary = buttons.find((b) => b.variant === 'primary' || b.variant === 'danger');
        if (primary && !this.isButtonDisabled(primary)) {
            void this.onOverlayButtonClick(primary);
        }
    };

    public copyFieldValue = async (key: string) => {
        const val = String(this.overlayState.values[key] ?? '');
        if (!val) return;
        try {
            await copyToClipboard(val);
        } catch {
            return;
        }
        this.copiedFieldKey.value = key;
        if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout(() => {
            this.copiedFieldKey.value = '';
            this.copiedTimer = null;
        }, 1600);
    };

    public onOverlayChoiceClick = async (choiceId: string) => {
        const opts = this.overlayOptions.value;
        if (!opts?.onChoice) {
            hideOverlay(this.overlayState.id, 'action');
            return;
        }
        const ctx = createOverlayActionContext(this.overlayState.id);
        try {
            const result = await opts.onChoice(choiceId, ctx);
            if (result !== false) {
                hideOverlay(ctx.id, 'action');
            }
        } catch (err) {
            console.error('[GlobalLoading] overlay choice threw:', err);
        }
    };

    public onOverlayButtonClick = async (btn: OverlayButton) => {
        if (this.isButtonDisabled(btn)) return;
        const isCancelling = btn.variant === 'secondary' || btn.variant === 'ghost' || btn.id === 'cancel';
        if (!isCancelling && !validateOverlayFields(this.overlayOptions.value)) {
            return;
        }
        const id = this.overlayState.id;
        const ctx = createOverlayActionContext(id);
        const shouldClose = btn.closeOnClick !== false;
        if (!btn.onClick) {
            if (shouldClose) hideOverlay(id, 'action');
            return;
        }
        const btnKey = btn.id || btn.label;
        try {
            const ret = btn.onClick({ ...this.overlayState.values }, ctx);
            if (ret && typeof (ret as Promise<unknown>).then === 'function') {
                this.overlayBusyButtonId.value = btnKey;
                const resolved = await ret;
                if (resolved !== false && shouldClose) {
                    hideOverlay(id, 'action');
                }
            } else if (ret !== false && shouldClose) {
                hideOverlay(id, 'action');
            }
        } catch (err) {
            console.error('[GlobalLoading] overlay action threw:', err);
        } finally {
            if (this.overlayBusyButtonId.value === btnKey) {
                this.overlayBusyButtonId.value = '';
            }
        }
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
    components: {
        AlertTriangle,
        Check,
        ChevronRight,
        Copy,
        Globe,
        Loader2,
        Monitor,
        Server,
        Upload,
        X,
    },
    setup() {
        return new Instance();
    },
});
