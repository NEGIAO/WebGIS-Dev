/* eslint-disable vue/no-reserved-component-names */
/**
 * NavTargetPicker.vue 实例逻辑（设置导航目标对话框）
 */
import { defineComponent, onBeforeUnmount, onMounted } from 'vue';
import { FolderOpen, MapPin, Search } from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';

export class Instance {
    public emit: any;
    public t: (key: string, params?: Record<string, any>) => string;
    private props: { visible: boolean };

    constructor(props: { visible: boolean }, emit: any) {
        this.props = props;
        this.emit = emit;
        this.t = useLocale().t;
        const onKeydown = (evt: KeyboardEvent) => {
            if (evt.key === 'Escape' && this.props.visible) {
                this.emit('close');
            }
        };
        onMounted(() => {
            if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown);
        });
        onBeforeUnmount(() => {
            if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
        });
    }

    public handleOption = (type: string) => {
        this.emit('select', type);
        this.emit('close');
    };
}

export default defineComponent({
    name: 'NavTargetPicker',
    components: {
        FolderOpen,
        MapPin,
        Search,
    },
    props: {
        visible: {
            type: Boolean,
            default: false,
        },
    },
    emits: ['close', 'select'],
    setup(props, { emit }) {
        return new Instance(props, emit);
    },
});
