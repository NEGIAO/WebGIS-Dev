/**
 * TermsOfService.vue 实例逻辑（服务条款页面）
 */
import { defineComponent, onBeforeUnmount, onMounted } from 'vue';
import { ArrowLeft, FileText, Home } from '@lucide/vue';

export class Instance {
    private previousTitle = '';

    constructor() {
        onMounted(() => {
            this.previousTitle = document.title;
            document.title = "服务条款 - NEGIAO's WebGIS";
        });
        onBeforeUnmount(() => {
            if (this.previousTitle) document.title = this.previousTitle;
        });
    }
}

export default defineComponent({
    name: 'TermsOfService',
    components: { ArrowLeft, FileText, Home },
    setup() {
        return new Instance();
    },
});
