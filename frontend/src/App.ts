/**
 * App.vue 实例逻辑（应用根组件）
 */
import { defineAsyncComponent, defineComponent, ref, watch, type Ref } from 'vue';
import { RouterView } from 'vue-router';
import GlobalLoading from '@common/shell/GlobalLoading.vue';
import { confirmState } from '@common/ui/confirm';
import { useThemeStore } from '@common/app/stores/useThemeStore';

// UiConfirmHost 依赖 UiDialog / useFocusTrap / useDismissable，仅在首次调用 confirm() 时按需加载。
const UiConfirmHost = defineAsyncComponent(() => import('@common/ui/UiConfirmHost.vue'));

export class Instance {
    public themeStore: any;
    public confirmHostMounted: Ref<boolean>;

    constructor() {
        this.themeStore = useThemeStore();
        this.themeStore.init();
        this.confirmHostMounted = ref(confirmState.open);
        watch(
            () => confirmState.open,
            (open) => {
                if (open) this.confirmHostMounted.value = true;
            },
        );
    }
}

export default defineComponent({
    name: 'App',
    components: {
        RouterView,
        GlobalLoading,
        // 全局确认框宿主（ui/confirm.ts 的单例状态在这里渲染，全站只挂一次）
        UiConfirmHost,
    },
    setup() {
        return new Instance();
    },
});
