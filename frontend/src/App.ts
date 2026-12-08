/**
 * App.vue 实例逻辑（应用根组件）
 */
import { defineComponent } from 'vue';
import { RouterView } from 'vue-router';
import GlobalLoading from '@common/shell/GlobalLoading.vue';
import UiConfirmHost from '@common/ui/UiConfirmHost.vue';
import { useThemeStore } from '@common/app/stores/useThemeStore';

export class Instance {
    public themeStore: any;

    constructor() {
        this.themeStore = useThemeStore();
        this.themeStore.init();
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
