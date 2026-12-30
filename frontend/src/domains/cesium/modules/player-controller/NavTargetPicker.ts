/**
 * NavTargetPicker.vue 实例逻辑（设置导航目标选择 — 复用 GlobalLoading 统一遮罩）
 */
import { defineComponent, onBeforeUnmount, watch } from 'vue';
import { useLocale } from '@common/app/useLocale';
import { hideOverlay, showOverlay } from '@common/ui/loading';

export class Instance {
    public emit: any;
    public t: (key: string, params?: Record<string, any>) => string;
    private props: { visible: boolean };
    private overlayId = '';

    constructor(props: { visible: boolean }, emit: any) {
        this.props = props;
        this.emit = emit;
        this.t = useLocale().t;

        watch(
            () => this.props.visible,
            (visible) => {
                if (visible) {
                    this.openOverlay();
                } else {
                    this.closeOverlay();
                }
            },
            { immediate: true },
        );

        onBeforeUnmount(() => {
            this.closeOverlay();
        });
    }

    private openOverlay() {
        const handle = showOverlay({
            id: 'nav-target-picker',
            title: this.t('panelUx.navTargetTitle'),
            subtitle: this.t('panelUx.navTargetSub'),
            icon: 'navigation',
            tone: 'brand',
            size: 'sm',
            choices: [
                {
                    id: 'search',
                    label: this.t('panelUx.navSearchPlace'),
                    description: this.t('panelUx.navSearchPlaceDesc'),
                    icon: 'search',
                },
                {
                    id: 'data',
                    label: this.t('panelUx.navPickFeature'),
                    description: this.t('panelUx.navPickFeatureDesc'),
                    icon: 'folder',
                },
                {
                    id: 'pick',
                    label: this.t('panelUx.navPickMap'),
                    description: this.t('panelUx.navPickMapDesc'),
                    icon: 'pin',
                },
            ],
            onChoice: (choiceId) => {
                this.overlayId = '';
                this.emit('select', choiceId);
                this.emit('close');
            },
            onClose: () => {
                this.overlayId = '';
                if (this.props.visible) {
                    this.emit('close');
                }
            },
        });
        this.overlayId = handle.id;
    }

    private closeOverlay() {
        if (!this.overlayId) return;
        const id = this.overlayId;
        this.overlayId = '';
        hideOverlay(id, 'action');
    }
}

export default defineComponent({
    name: 'NavTargetPicker',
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
