/**
 * App.vue 实例逻辑（应用根组件）
 */
import { computed, defineAsyncComponent, defineComponent, ref, watch, type ComputedRef, type Ref } from 'vue';
import { RouterView } from 'vue-router';
import GlobalLoading from '@common/shell/GlobalLoading.vue';
import { globalMusicState } from '@common/music/services/globalMusicBridge';
import { confirmState } from '@common/ui/confirm';
import { useThemeStore } from '@common/app/stores/useThemeStore';

// UiConfirmHost 依赖 UiDialog / useFocusTrap / useDismissable，仅在首次调用 confirm() 时按需加载。
const UiConfirmHost = defineAsyncComponent(() => import('@common/ui/UiConfirmHost.vue'));
// 全站常驻琴音悬浮播放器：仅在首屏首次触发「完整演奏」后按需加载，不拖慢首屏
const GlobalMusicDock = defineAsyncComponent(() => import('@common/music/components/GlobalMusicDock.vue'));

export class Instance {
    public themeStore: any;
    public confirmHostMounted: Ref<boolean>;
    public musicDockMounted: ComputedRef<boolean>;

    constructor() {
        this.themeStore = useThemeStore();
        this.themeStore.init();
        this.confirmHostMounted = ref(confirmState.open);
        this.musicDockMounted = computed(() => globalMusicState.active);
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
        GlobalMusicDock,
    },
    setup() {
        return new Instance();
    },
});
