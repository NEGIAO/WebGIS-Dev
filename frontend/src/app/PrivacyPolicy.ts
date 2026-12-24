/**
 * PrivacyPolicy.vue 实例逻辑（隐私政策页面）
 */
import { defineComponent, onBeforeUnmount, onMounted } from 'vue';
import { ArrowLeft, Home, Shield } from '@lucide/vue';

export class Instance {
    private previousTitle = '';

    constructor() {
        onMounted(() => {
            this.previousTitle = document.title;
            document.title = "隐私政策 - NEGIAO's WebGIS";
        });
        onBeforeUnmount(() => {
            if (this.previousTitle) document.title = this.previousTitle;
        });
    }
}

export default defineComponent({
    name: 'PrivacyPolicy',
    components: { ArrowLeft, Home, Shield },
    setup() {
        return new Instance();
    },
});
