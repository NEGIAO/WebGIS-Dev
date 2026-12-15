/**
 * GlobalLoading.vue 实例逻辑（全局 HUD 加载蒙层）
 */
import { computed, defineComponent, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { storeToRefs } from 'pinia';
// 深导入：GlobalLoading 随 App.vue 常驻首屏，禁止经 '@/stores' 聚合桶取 store
import { useAppStore, type LoadingProgressDetail } from '@common/app/stores/useAppStore';
import { useLocale } from '@common/app/useLocale';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { formatLoadingProgressDetail } from '@common/data-import/progressFormat';
import { Upload, X } from '@lucide/vue';

export class Instance {
    public loading: ComputedRef<boolean>;
    public legacyLoading: Ref<boolean>;
    public loadingText: Ref<string>;
    /** 当前遮罩进度（0..1），null 表示不显示进度条 */
    public loadingProgress: Ref<number | null>;
    /** 当前遮罩结构化进度明细（已加载/总量/标签） */
    public loadingProgressDetail: Ref<LoadingProgressDetail | null>;
    /** 遮罩进度摘要文案（`1.2 MiB / 7.5 MiB (15%)` 或 `15%`） */
    public progressDetailText: ComputedRef<string>;
    /** 当前遮罩是否提供取消按钮 */
    public loadingCancelable: Ref<boolean>;
    public progressPercent: ComputedRef<number>;
    public cancelLoading: () => void;
    public t: any;
    public dotFrame: Ref<number>;
    public resolvedLoadingText: ComputedRef<string>;
    public loadingHint: ComputedRef<string>;
    public importActivity = useImportActivity();
    private dotTimer: ReturnType<typeof setInterval> | null = null;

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

        onBeforeUnmount(() => {
            this.stopHintAnimation();
        });
    }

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
}

export default defineComponent({
    name: 'GlobalLoading',
    components: { Upload, X },
    setup() {
        return new Instance();
    },
});
