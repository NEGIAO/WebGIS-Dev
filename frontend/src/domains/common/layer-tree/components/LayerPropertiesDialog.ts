/**
 * 功能名称：图层属性详情弹窗（LayerPropertiesDialog）实例层
 * 日    期：2026/11/14（2026-12-30 收敛至 GlobalLoading 统一遮罩）
 * 说    明：通过 GlobalLoading 统一遮罩展示图层要素统计、几何类型、范围与坐标系，
 *          并在存在原始几何快照时支持就地重设源坐标系重新投影。
 */
import {
    computed,
    defineComponent,
    onBeforeUnmount,
    watch,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import {
    BASIC_CRS_PRESETS,
    listBeijing1954Presets,
    listCgcs2000Presets,
    listUtmPresets,
    listXian1980Presets,
} from '@common/data-import/crs/crsPresets';
import { getSourceSnapshot, hasSourceSnapshot } from '@common/data-import/crs/sourceSnapshot';
import { useLocale } from '@common/app/useLocale';
import {
    hideOverlay,
    showOverlay,
    type OverlayButton,
    type OverlayChip,
    type OverlayField,
    type OverlayFieldOption,
    type OverlayRow,
    type OverlayStat,
} from '@common/ui/loading';

type EmitsType = ('close' | 'reproject')[];

const propDefine = {
    visible: { type: Boolean, default: false },
    layer: { type: Object as PropType<any>, default: null },
} as const;

export type LayerPropertiesDialogProps = ExtractPropTypes<typeof propDefine>;

const SOURCE_TYPE_KEYS: Record<string, string> = {
    location: 'layer.properties.sourceLocation',
    draw: 'layer.properties.sourceDraw',
    upload: 'layer.properties.sourceUpload',
    search: 'layer.properties.sourceSearch',
    'district-boundary': 'layer.properties.sourceDistrict',
};

const GEOMETRY_LABELS: Record<string, string> = {
    Point: 'layer.properties.geomPoint',
    MultiPoint: 'layer.properties.geomPoint',
    LineString: 'layer.properties.geomLine',
    MultiLineString: 'layer.properties.geomLine',
    Polygon: 'layer.properties.geomPolygon',
    MultiPolygon: 'layer.properties.geomPolygon',
};

export default defineComponent({
    name: 'LayerPropertiesDialog',
    props: propDefine,
    emits: ['close', 'reproject'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: ReturnType<typeof useLocale>['t'];
    private overlayId = '';

    public sourceTypeLabel = computed(() => {
        const st = this.props.layer?.sourceType;
        const key = st ? SOURCE_TYPE_KEYS[st] : '';
        return key ? this.t(key) : st || this.t('layer.properties.unknown');
    });

    public geometryRaw = computed(() =>
        String(this.props.layer?.layerType || this.props.layer?.raw?.type || '').trim(),
    );

    public geometryLabel = computed(() => {
        const key = GEOMETRY_LABELS[this.geometryRaw.value];
        if (key) return this.t(key);
        return this.geometryRaw.value || this.t('layer.properties.unknown');
    });

    public nodeId = computed(() => String(this.props.layer?.id || '').trim());
    public snapshotKey = computed(() => {
        const raw = String(this.props.layer?.raw?.id || '').trim();
        if (raw) return raw;
        const id = this.nodeId.value;
        return id.startsWith('cesium:') ? id.slice('cesium:'.length) : id;
    });

    public canResetCrs = computed(
        () => !!(this.props.visible && this.snapshotKey.value && hasSourceSnapshot(this.snapshotKey.value)),
    );

    public crsLabel = computed(() => {
        const raw = this.props.layer?.raw || {};
        const item = this.props.layer?.standardTocItem || {};
        const meta = raw.metadata || item.metadata || {};
        return (
            raw.crs ||
            item.crs ||
            meta.sourceCrs ||
            getSourceSnapshot(this.snapshotKey.value)?.sourceCrs ||
            'EPSG:4326'
        );
    });

    public centerLongitude = computed(
        () => this.props.layer?.raw?.longitude ?? this.props.layer?.standardTocItem?.longitude ?? null,
    );
    public centerLatitude = computed(
        () => this.props.layer?.raw?.latitude ?? this.props.layer?.standardTocItem?.latitude ?? null,
    );
    public opacityPercent = computed(() => Math.round((this.props.layer?.opacity ?? 1) * 100));
    public extent = computed(() => {
        const meta = this.props.layer?.raw?.metadata || this.props.layer?.standardTocItem?.metadata;
        const ext = meta?.extent || this.props.layer?.raw?.extent;
        if (!Array.isArray(ext) || ext.length < 4) return null;
        return ext.map((v) => Number(v).toFixed(4)).join(', ');
    });

    constructor(
        private props: LayerPropertiesDialogProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        this.emit = this.ctx.emit;
        this.t = useLocale().t;
        this.init();
    }

    private buildCrsOptions(): OverlayFieldOption[] {
        return [
            { value: '', label: this.t('layer.crsPresetPlaceholder') },
            ...BASIC_CRS_PRESETS.map((preset: any) => ({
                value: preset.code,
                label: `${preset.label} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupBasic'),
            })),
            ...listCgcs2000Presets(3).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupCgcs2000'),
            })),
            ...listCgcs2000Presets(3, true).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupCgcs2000Zone'),
            })),
            ...listCgcs2000Presets(6).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupCgcs2000Six'),
            })),
            ...listXian1980Presets(3).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupXian80'),
            })),
            ...listBeijing1954Presets(3).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupBeijing54'),
            })),
            ...listUtmPresets({ zoneFrom: 43, zoneTo: 53 }).map((preset: any) => ({
                value: preset.code,
                label: `${preset.hint} · ${preset.code.slice(5)}`,
                group: this.t('layer.crsGroupUtm'),
            })),
        ];
    }

    private openOverlay() {
        const layer = this.props.layer;
        if (!layer) {
            const handle = showOverlay({
                id: 'layer-properties',
                title: this.t('layer.properties.title'),
                message: this.t('layer.properties.noData'),
                icon: 'info',
                tone: 'brand',
                size: 'sm',
                buttons: [{ id: 'close', label: this.t('layer.close'), variant: 'secondary' }],
                onClose: () => {
                    this.overlayId = '';
                    if (this.props.visible) this.emit('close');
                },
            });
            this.overlayId = handle.id;
            return;
        }

        const chips: OverlayChip[] = [
            { label: this.geometryLabel.value, icon: 'layers' },
            { label: this.sourceTypeLabel.value },
        ];
        if (layer.format) chips.push({ label: String(layer.format) });

        const stats: OverlayStat[] = [
            { label: this.t('layer.properties.featureCount'), value: String(layer.featureCount ?? '—') },
            {
                label: this.t('layer.properties.visibility'),
                value: layer.visible !== false ? this.t('layer.properties.visible') : this.t('layer.properties.hidden'),
                tone: layer.visible !== false ? 'on' : 'off',
            },
            {
                label: this.t('layer.opacity'),
                value: `${this.opacityPercent.value}%`,
                progress: this.opacityPercent.value,
            },
        ];

        const rows: OverlayRow[] = [
            { label: this.t('layer.properties.layerId'), value: String(layer.id ?? ''), mono: true },
            { label: this.t('layer.properties.geometryType'), value: this.geometryLabel.value },
            { label: this.t('layer.properties.crs'), value: String(this.crsLabel.value) },
        ];
        if (this.centerLongitude.value != null && this.centerLatitude.value != null) {
            rows.push({
                label: this.t('layer.properties.centerLon'),
                value: Number(this.centerLongitude.value).toFixed(6),
                mono: true,
            });
            rows.push({
                label: this.t('layer.properties.centerLat'),
                value: Number(this.centerLatitude.value).toFixed(6),
                mono: true,
            });
        }
        if (this.extent.value) {
            rows.push({ label: this.t('layer.properties.extent'), value: this.extent.value, mono: true });
        }

        const allowReset = this.canResetCrs.value;
        const fields: OverlayField[] | undefined = allowReset
            ? [
                {
                    key: 'crsDraft',
                    type: 'select',
                    label: this.t('layer.properties.crs'),
                    value: '',
                    options: this.buildCrsOptions(),
                },
                {
                    key: 'crsCustom',
                    type: 'text',
                    placeholder: this.t('layer.properties.crsCustomPlaceholder'),
                    value: '',
                },
            ]
            : undefined;

        const buttons: OverlayButton[] = allowReset
            ? [
                { id: 'close', label: this.t('layer.close'), variant: 'secondary' },
                {
                    id: 'reproject',
                    label: this.t('layer.properties.reproject'),
                    variant: 'primary',
                    icon: 'globe',
                    disabled: (values) => !(values.crsCustom?.trim() || values.crsDraft?.trim()),
                    onClick: (values) => {
                        const targetCrs = (values.crsCustom || '').trim() || (values.crsDraft || '').trim();
                        if (!targetCrs || !this.nodeId.value) return false;
                        this.overlayId = '';
                        this.emit('reproject', { layerId: this.nodeId.value, targetCrs });
                        this.emit('close');
                        return true;
                    },
                },
            ]
            : [{ id: 'close', label: this.t('layer.close'), variant: 'secondary' }];

        const handle = showOverlay({
            id: 'layer-properties',
            title: layer.name || this.t('layer.unnamedLayer'),
            subtitle: `${this.t('layer.properties.title')} · ${this.sourceTypeLabel.value}`,
            icon: 'layers',
            tone: 'brand',
            size: 'md',
            chips,
            stats,
            rows,
            sectionTitle: allowReset ? this.t('layer.properties.resetCrs') : undefined,
            sectionHint: allowReset ? this.t('layer.properties.resetCrsTip') : undefined,
            sectionWarning: allowReset ? this.t('layer.properties.resetCrsWarn') : undefined,
            fields,
            buttons,
            onClose: () => {
                this.overlayId = '';
                if (this.props.visible) this.emit('close');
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

    private init() {
        watch(
            () => [this.props.visible, this.props.layer?.id] as const,
            ([visible, layerId], prev) => {
                const prevVisible = prev?.[0] ?? false;
                const prevLayerId = prev?.[1];
                if (visible && this.props.layer) {
                    if (!prevVisible || layerId !== prevLayerId || !this.overlayId) {
                        this.openOverlay();
                    }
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
}
