/**
 * App.vue 实例逻辑（应用根组件）
 */
import { computed, defineAsyncComponent, defineComponent, type ComputedRef } from 'vue';
import { RouterView } from 'vue-router';
import GlobalLoading from '@common/shell/GlobalLoading.vue';
import { globalMusicState } from '@common/music/services/globalMusicBridge';
import { useThemeStore } from '@common/app/stores/useThemeStore';

// 全站常驻琴音悬浮播放器：仅在首屏首次触发「完整演奏」后按需加载，不拖慢首屏
const GlobalMusicDock = defineAsyncComponent(() => import('@common/music/components/GlobalMusicDock.vue'));

export class Instance {
    public themeStore: any;
    public musicDockMounted: ComputedRef<boolean>;

    constructor() {
        this.themeStore = useThemeStore();
        this.themeStore.init();
        this.musicDockMounted = computed(() => globalMusicState.active);
    }
}

export default defineComponent({
    name: 'App',
    components: {
        RouterView,
        GlobalLoading,
        GlobalMusicDock,
    },
    setup() {
        return new Instance();
    },
});
