/**
 * 功能名称：Cesium 3D 模型放置坐标输入弹窗（CesiumDataImportDialog）实例层
 * 日    期：2026/11/14（2026-12-30 收敛至 GlobalLoading 统一遮罩）
 * 说    明：为无内嵌地理坐标的 GLTF/GLB 模型提供首次导入放置坐标输入或已加载模型位置重调。
 */
import {
    defineComponent,
    onBeforeUnmount,
    watch,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import { useLocale } from '@common/app/useLocale';
import { hideOverlay, showOverlay, updateOverlay, type OverlayButton, type OverlayField } from '@common/ui/loading';

type EmitsType = ('confirm' | 'cancel')[];

const propDefine = {
    visible: { type: Boolean, default: false },
    fileName: { type: String, default: '' },
    initialCoords: { type: Object as PropType<any>, default: null },
    mode: { type: String, default: 'import' },
    busy: { type: Boolean, default: false },
    loadError: { type: String, default: '' },
} as const;

export type CesiumDataImportDialogProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'CesiumDataImportDialog',
    props: propDefine,
    emits: ['confirm', 'cancel'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t = useLocale().t;
    private overlayId = '';

    constructor(
        private props: CesiumDataImportDialogProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        this.emit = this.ctx.emit;
        this.init();
    }

    private buildFields(): OverlayField[] {
        const isReposition = this.props.mode === 'reposition';
        const init = isReposition && this.props.initialCoords ? this.props.initialCoords : null;
        return [
            {
                key: 'lng',
                type: 'number',
                label: this.t('panelUx.longitudeLabel'),
                min: -180,
                max: 180,
                step: 'any',
                placeholder: this.t('panelUx.exampleLon'),
                value: init?.lng != null ? String(init.lng) : '',
                required: true,
                disabled: this.props.busy,
                autofocus: true,
                validate: (val) => {
                    if (!String(val).trim()) return '请输入经度';
                    const n = parseFloat(val);
                    if (Number.isNaN(n) || n < -180 || n > 180) return '经度范围: -180 ~ 180';
                    return '';
                },
            },
            {
                key: 'lat',
                type: 'number',
                label: this.t('panelUx.latitudeLabel'),
                min: -90,
                max: 90,
                step: 'any',
                placeholder: this.t('panelUx.exampleLat'),
                value: init?.lat != null ? String(init.lat) : '',
                required: true,
                disabled: this.props.busy,
                validate: (val) => {
                    if (!String(val).trim()) return '请输入纬度';
                    const n = parseFloat(val);
                    if (Number.isNaN(n) || n < -90 || n > 90) return '纬度范围: -90 ~ 90';
                    return '';
                },
            },
            {
                key: 'height',
                type: 'number',
                label: this.t('panelUx.heightLabel'),
                min: 0,
                step: 'any',
                placeholder: this.t('panelUx.exampleHeight'),
                value: init?.height != null ? String(init.height) : '0',
                disabled: this.props.busy,
                validate: (val) => {
                    if (!String(val).trim()) return '';
                    const n = parseFloat(val);
                    if (Number.isNaN(n) || n < 0) return '高度必须 ≥ 0';
                    return '';
                },
            },
        ];
    }

    private buildButtons(): OverlayButton[] {
        const isReposition = this.props.mode === 'reposition';
        return [
            {
                id: 'cancel',
                label: this.t('panelUx.cancel'),
                variant: 'secondary',
                disabled: this.props.busy,
                onClick: () => {
                    this.overlayId = '';
                    this.emit('cancel');
                },
            },
            {
                id: 'confirm',
                label: this.props.busy
                    ? this.t('panelUx.loadingEllipsis')
                    : (isReposition ? this.t('panelUx.confirmReposition') : this.t('panelUx.confirmPlace')),
                variant: 'primary',
                icon: 'box',
                loading: this.props.busy,
                disabled: this.props.busy,
                closeOnClick: false,
                onClick: (values) => {
                    const lng = parseFloat(values.lng);
                    const lat = parseFloat(values.lat);
                    const height = parseFloat(values.height) || 0;
                    this.emit('confirm', { lng, lat, height });
                    return false;
                },
            },
        ];
    }

    private openOverlay() {
        const isReposition = this.props.mode === 'reposition';
        const handle = showOverlay({
            id: 'cesium-model-coord',
            title: isReposition ? this.t('panelUx.modelRepositionTitle') : this.t('panelUx.modelCoordTitle'),
            subtitle: this.props.fileName,
            message: isReposition ? this.t('panelUx.modelRepositionDesc') : this.t('panelUx.modelCoordDesc'),
            icon: 'box',
            tone: 'brand',
            size: 'sm',
            fields: this.buildFields(),
            error: this.props.loadError ? `${this.props.loadError}${this.t('panelUx.modelLoadErrorSuffix')}` : '',
            buttons: this.buildButtons(),
            closeOnOverlay: false,
            closeOnEsc: !this.props.busy,
            showClose: !this.props.busy,
            onClose: () => {
                this.overlayId = '';
                if (this.props.visible && !this.props.busy) {
                    this.emit('cancel');
                }
            },
        });
        this.overlayId = handle.id;
    }

    private syncOverlay() {
        if (!this.overlayId) return;
        updateOverlay(this.overlayId, {
            fields: this.buildFields(),
            error: this.props.loadError ? `${this.props.loadError}${this.t('panelUx.modelLoadErrorSuffix')}` : '',
            buttons: this.buildButtons(),
            closeOnEsc: !this.props.busy,
            showClose: !this.props.busy,
        });
    }

    private closeOverlay() {
        if (!this.overlayId) return;
        const id = this.overlayId;
        this.overlayId = '';
        hideOverlay(id, 'action');
    }

    private init() {
        watch(
            () => this.props.visible,
            (isVisible) => {
                if (isVisible) {
                    this.openOverlay();
                } else {
                    this.closeOverlay();
                }
            },
            { immediate: true },
        );

        watch(
            () => [this.props.busy, this.props.loadError],
            () => {
                if (this.props.visible && this.overlayId) {
                    this.syncOverlay();
                }
            },
        );

        watch(
            () => [this.props.mode, this.props.fileName, this.props.initialCoords?.lng, this.props.initialCoords?.lat, this.props.initialCoords?.height],
            () => {
                if (this.props.visible && !this.props.busy) {
                    this.openOverlay();
                }
            },
        );

        onBeforeUnmount(() => {
            this.closeOverlay();
        });
    }
}
