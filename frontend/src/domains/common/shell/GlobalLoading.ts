/**
 * GlobalLoading.vue 实例逻辑（全局 HUD 加载蒙层）
 */
import { computed, defineComponent, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { storeToRefs } from 'pinia';
// 深导入：GlobalLoading 随 App.vue 常驻首屏，禁止经 '@/stores' 聚合桶取 store
import { useAppStore } from '@common/app/stores/useAppStore';
import { useLocale } from '@common/app/useLocale';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { Upload, X } from '@lucide/vue';

export class Instance {
    public loading: ComputedRef<boolean>;
    public legacyLoading: Ref<boolean>;
    public loadingText: Ref<string>;
    public t: any;
    public dotFrame: Ref<number>;
    public resolvedLoadingText: ComputedRef<string>;
    public loadingHint: ComputedRef<string>;
    public importActivity = useImportActivity();
    private dotTimer: ReturnType<typeof setInterval> | null = null;

    constructor() {
        const appStore = useAppStore();
        const { loading, loadingText } = storeToRefs(appStore);
        const { t } = useLocale();

        // Import tasks and startup loading have separate lifetimes: neither can close the other.
        this.loading = computed(() => loading.value || this.importActivity.activeImportTasks.value.length > 0);
        this.legacyLoading = loading;
        this.loadingText = loadingText;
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
