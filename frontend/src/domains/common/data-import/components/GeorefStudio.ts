/**
 * 功能名称：影像坐标往返面板（SidePanel 独立面板）
 * 日    期：2026-12-11
 * 说    明：三段式向导——框选底图导出带坐标 PNG → 外部平台编辑 → 回注为 GeoTIFF/GeoJSON/3D Tiles。
 *          文件投放与校验委托 useGeorefDropzone，回注流程委托 useGeorefRestore，
 *          提示词与校验纯函数在 georefPromptBuilder.ts。
 */
import {
    computed, defineComponent, onBeforeUnmount, onMounted, reactive, ref, watch,
    type ComputedRef, type ExtractPropTypes, type Ref, type SetupContext,
} from 'vue';
import {
    ArrowRight, Box, CheckCircle2, Clipboard, Download, FileCode2, FileText,
    ImagePlus, Layers, Loader2, Shapes, TriangleAlert, Upload, X,
} from '@lucide/vue';
import ExtentPicker from '@common/components/ExtentPicker.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import GeorefVectorizeWorkbench from './GeorefVectorizeWorkbench.vue';
import { createLayerConfigs } from '@/constants';
import { loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import {
    listDownloadablePresets,
    type DownloadablePreset,
} from '@common/data-import/utils/basemapTemplate';
import {
    apiGeorefEstimate,
    apiGeorefExport,
    type GeorefEstimateResult,
    type GeorefMetadata,
} from '@/api/georef';
import {
    base64ToBlob,
    formatMetric,
    metadataToBlob,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    computeExpectedOutputSize,
    getAspectRatioValue,
    type GeorefAspectRatioId,
} from '@common/data-import/utils/georefAspectRatio';
import {
    DEFAULT_GEOREF_PROMPT_PRESET_ID,
    GEOREF_PROMPT_PRESETS,
    resolveGeorefPromptPreset,
    type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { copyToClipboard } from '@common/utils/clipboard';
import { getActiveMapEngineAdapter } from '@common/map-adapter';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { withImportMask } from '@common/data-import/yieldUi';
import { setLoadingProgressDetail } from '@common/ui/loading';
import { buildGeorefPromptText, type GeorefRestoreMode } from '../utils/georefPromptBuilder';
import { useGeorefDropzone } from '../composables/useGeorefDropzone';
import { useGeorefRestore, type LastRestoredRaster } from '../composables/useGeorefRestore';
import { useGeorefVectorize, type GeorefVectorizeController } from '../composables/useGeorefVectorize';

type EmitsType = ['close', 'restore-ready'];
const propDefine = {} as const;
export type GeorefStudioProps = ExtractPropTypes<typeof propDefine>;

const DEFAULT_BBOX = { minLon: 113.90, minLat: 34.80, maxLon: 113.93, maxLat: 34.82 };
/** 导出画质三档：默认保持 V3.7.28 的 1024px；上限 2048 避免超出视觉 API 合理输入尺寸 */
const EDGE_TIERS = [
    { value: 1024, labelKey: 'georef.qualityStandard' },
    { value: 1536, labelKey: 'georef.qualityHd' },
    { value: 2048, labelKey: 'georef.qualityUltra' },
];

export default defineComponent({
    name: 'GeorefStudio',
    components: {
        ArrowRight, Box, CheckCircle2, Clipboard, Download, ExtentPicker, FileCode2, FileText,
        GeorefVectorizeWorkbench, ImagePlus, Layers, Loader2, Shapes, ThemedSelect, TriangleAlert, Upload, X,
    },
    props: propDefine,
    emits: ['close', 'restore-ready'],
    setup(props, ctx) {
        return new Instance(props as GeorefStudioProps, ctx as SetupContext<EmitsType>);
    },
});

/** 面板实例：持有表单状态、导出/还原编排与提示文案。 */
export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: (key: string, params?: Record<string, any>) => string;
    private message: ReturnType<typeof useMessage>;

    // ── 导出表单 ──
    public bbox = reactive({ ...DEFAULT_BBOX });
    public hasExtent = ref(false);
    /** 默认锁定 1:1 标准画幅，避免自由框选出非标准比例导致多模态生图变形 */
    public aspectRatioId = ref<GeorefAspectRatioId>('1:1');
    public readonly aspectRatioPresets = GEOREF_ASPECT_RATIO_PRESETS;
    public selectedPreset = ref('');
    public customTemplate = ref('');
    public maxEdge = ref<number>(1024);
    public estimate = ref<GeorefEstimateResult | null>(null);
    public estimating = ref(false);
    public exporting = ref(false);
    public estimateError = ref('');
    public exported = ref<{
        pngBlob: Blob;
        metaBlob: Blob;
        meta: GeorefMetadata;
        imageFilename: string;
        metaFilename: string;
    } | null>(null);
    public outputName = ref('');
    public progressText = ref('');

    // ── 拖拽投放（useGeorefDropzone） ──
    public editedFile!: Ref<File | null>;
    public sidecarFile!: Ref<File | null>;
    public sidecarAutoFilled!: Ref<boolean>;
    public imageDragging!: Ref<boolean>;
    public sidecarDragging!: Ref<boolean>;
    public fileError!: Ref<string>;
    public imageInput!: Ref<HTMLInputElement | null>;
    public sidecarInput!: Ref<HTMLInputElement | null>;
    public formatFileSize!: (bytes: number) => string;
    public onDragOver!: (event: DragEvent, kind: 'image' | 'sidecar') => void;
    public onDragLeave!: (event: DragEvent, kind: 'image' | 'sidecar') => void;
    public onImageDrop!: (event: DragEvent) => void;
    public onSidecarDrop!: (event: DragEvent) => void;
    public openImagePicker!: () => void;
    public openSidecarPicker!: () => void;
    public onImageInput!: (event: Event) => void;
    public onSidecarInput!: (event: Event) => void;
    public removeImage!: () => void;
    public removeSidecar!: () => void;

    // ── 还原表单（useGeorefRestore） ──
    public restoreMode!: Ref<GeorefRestoreMode>;
    public coordSpace!: Ref<'pixel' | 'normalized_1' | 'normalized_1000'>;
    public scaleMode!: Ref<'metric_enu' | 'canvas_fit'>;
    public altitudeM!: Ref<number>;
    public headingDeg!: Ref<number>;
    public restoreSummary!: Ref<string>;
    public restoring!: Ref<boolean>;
    public aspectWarning!: Ref<boolean>;
    public downscaledWarning!: Ref<boolean>;
    public alphaPreserved!: Ref<boolean>;
    public lastRestoredRaster!: Ref<LastRestoredRaster | null>;
    public vectorize!: GeorefVectorizeController;
    public coordSpaceOptions!: ComputedRef<Array<{ value: string; label: string }>>;
    public scaleModeOptions!: ComputedRef<Array<{ value: string; label: string }>>;
    public restoreModes!: Array<{ value: GeorefRestoreMode; labelKey: string }>;
    public onCoordSpaceChange!: (value: string | number) => void;
    public onScaleModeChange!: (value: string | number) => void;
    public onRestoreModeChange!: (mode: GeorefRestoreMode) => void;
    public restoreBtnLabel!: ComputedRef<string>;
    public restoreTif!: () => Promise<void>;

    // ── 底图预设 ──
    public edgeOptions = computed(() =>
        EDGE_TIERS.map((tier) => ({ value: tier.value, label: this.t(tier.labelKey) })),
    );
    public layerConfigVersion = ref(0);
    private layerConfigMap = new Map<string, any>();
    private layerConfigBuilt = false;
    private tiandituTk = '';
    private ovitalTdtkey = '';
    private henuArcgisToken = '';
    private estimateTimer: ReturnType<typeof setTimeout> | null = null;
    private estimateSeq = 0;
    private isUnmounted = false;
    /** 当前订阅的底图变更解绑函数（引擎切换时需先解绑再重订） */
    private unbindBasemapSync: (() => void) | null = null;

    constructor(_props: GeorefStudioProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        this.message = useMessage();
        const { t } = useLocale();
        this.t = t;

        const dropzone = useGeorefDropzone({
            getRestoreMode: () => this.restoreMode.value,
            onImageAccepted: () => {
                this.aspectWarning.value = false;
                this.restoreSummary.value = '';
                this.lastRestoredRaster.value = null;
            },
            message: this.message,
            t: this.t,
        });
        this.editedFile = dropzone.editedFile;
        this.sidecarFile = dropzone.sidecarFile;
        this.sidecarAutoFilled = dropzone.sidecarAutoFilled;
        this.imageDragging = dropzone.imageDragging;
        this.sidecarDragging = dropzone.sidecarDragging;
        this.fileError = dropzone.fileError;
        this.imageInput = dropzone.imageInput;
        this.sidecarInput = dropzone.sidecarInput;
        this.formatFileSize = dropzone.formatFileSize;
        this.onDragOver = dropzone.onDragOver;
        this.onDragLeave = dropzone.onDragLeave;
        this.onImageDrop = dropzone.onImageDrop;
        this.onSidecarDrop = dropzone.onSidecarDrop;
        this.openImagePicker = dropzone.openImagePicker;
        this.openSidecarPicker = dropzone.openSidecarPicker;
        this.onImageInput = dropzone.onImageInput;
        this.onSidecarInput = dropzone.onSidecarInput;
        this.removeImage = dropzone.removeImage;
        this.removeSidecar = dropzone.removeSidecar;

        const restore = useGeorefRestore({
            editedFile: this.editedFile,
            sidecarFile: this.sidecarFile,
            fileError: this.fileError,
            imageInput: this.imageInput,
            progressText: this.progressText,
            outputBase: this.outputBase,
            isUnmounted: () => this.isUnmounted,
            onRestoreReady: (payload) => this.emit('restore-ready', payload),
            message: this.message,
            t: this.t,
        });
        this.restoreMode = restore.restoreMode;
        this.coordSpace = restore.coordSpace;
        this.scaleMode = restore.scaleMode;
        this.altitudeM = restore.altitudeM;
        this.headingDeg = restore.headingDeg;
        this.restoreSummary = restore.restoreSummary;
        this.restoring = restore.restoring;
        this.aspectWarning = restore.aspectWarning;
        this.downscaledWarning = restore.downscaledWarning;
        this.alphaPreserved = restore.alphaPreserved;
        this.lastRestoredRaster = restore.lastRestoredRaster;
        this.coordSpaceOptions = restore.coordSpaceOptions;
        this.scaleModeOptions = restore.scaleModeOptions;
        this.restoreModes = restore.restoreModes;
        this.onCoordSpaceChange = restore.onCoordSpaceChange;
        this.onScaleModeChange = restore.onScaleModeChange;
        this.onRestoreModeChange = restore.onRestoreModeChange;
        this.restoreBtnLabel = restore.restoreBtnLabel;
        this.restoreTif = restore.restoreTif;

        this.vectorize = useGeorefVectorize({
            outputBase: this.outputBase,
            isUnmounted: () => this.isUnmounted,
            onVectorReady: (payload) => this.emit('restore-ready', payload),
            message: this.message,
            t: this.t,
        });

        this.init();
    }

    // ── 派生 ──

    public tilePresets = computed<DownloadablePreset[]>(() => {
        void this.layerConfigVersion.value;
        return listDownloadablePresets(this.layerConfigMap);
    });

    public presetOptions = computed(() =>
        this.tilePresets.value.map((preset) => ({ value: preset.id, label: preset.label })),
    );

    public activePreset = computed(() =>
        this.tilePresets.value.find((preset) => preset.id === this.selectedPreset.value) || null,
    );

    public isCustomPreset = computed(() => this.activePreset.value?.isCustom === true);

    public tileTemplate = computed(() => {
        if (this.isCustomPreset.value) return this.customTemplate.value.trim();
        return this.activePreset.value?.template || '';
    });

    public extentLabel = computed(() => {
        const { minLon, minLat, maxLon, maxLat } = this.bbox;
        return `${formatMetric(minLon, 5)}, ${formatMetric(minLat, 5)} → ${formatMetric(maxLon, 5)}, ${formatMetric(maxLat, 5)}`;
    });

    public estimateText = computed(() => {
        const info = this.estimate.value;
        if (!info) return this.estimateError.value || '';
        return this.t('georef.estimate', {
            z: info.zoom,
            tiles: info.tile_count,
            w: info.out_w,
            h: info.out_h,
            res: formatMetric(info.resolution_m, 2),
            gw: formatMetric(info.ground_width_m, 0),
            gh: formatMetric(info.ground_height_m, 0),
        });
    });

    public activeAspectRatio = computed<number | null>(() => getAspectRatioValue(this.aspectRatioId.value));

    public isFreeAspectRatio = computed(() => this.aspectRatioId.value === 'free');

    public expectedSize = computed(() => {
        const info = this.estimate.value;
        if (info?.out_w && info?.out_h) {
            return { width: info.out_w, height: info.out_h };
        }
        return computeExpectedOutputSize(Number(this.maxEdge.value), this.activeAspectRatio.value);
    });

    public aspectRatioHint = computed(() => {
        const size = this.expectedSize.value;
        if (this.isFreeAspectRatio.value) {
            return this.t('georef.aspectRatioFreeWarn', { w: size.width, h: size.height });
        }
        return this.t('georef.aspectRatioPresetHint', {
            ratio: this.aspectRatioId.value,
            w: size.width,
            h: size.height,
        });
    });

    public selectAspectRatio = (id: GeorefAspectRatioId): void => {
        this.aspectRatioId.value = id;
    };

    public promptPresets = GEOREF_PROMPT_PRESETS;
    public activePromptPresetId = ref<GeorefPromptPresetId>(DEFAULT_GEOREF_PROMPT_PRESET_ID);
    public activePromptPreset = computed(() => resolveGeorefPromptPreset(this.activePromptPresetId.value));

    public promptText = computed(() => buildGeorefPromptText({
        estimate: this.estimate.value,
        expectedSize: this.expectedSize.value,
        aspectRatioId: this.aspectRatioId.value,
        bbox: this.bbox,
        taskKey: this.activePromptPreset.value.taskKey,
        t: this.t,
    }));

    public selectPromptPreset = async (id: GeorefPromptPresetId): Promise<void> => {
        this.activePromptPresetId.value = id;
        await copyToClipboard(this.promptText.value);
        this.message.success(this.t('georef.promptPresetCopied'));
    };

    /** 自定义输出名（已清洗）；留空时返回空串，由调用方回落后端/服务端生成名。 */
    public outputBase = computed(() => {
        const raw = String(this.outputName.value || '').trim();
        return raw ? safeFileName(raw) : '';
    });

    public sidecarAutoHint = computed(() => {
        const meta = this.exported.value?.meta;
        if (!meta) return '';
        const box = Array.isArray(meta.bbox_4326) && meta.bbox_4326.length === 4
            ? meta.bbox_4326.map((value) => formatMetric(value, 4)).join(', ')
            : '';
        return this.t('georef.sidecarAutoFilled', {
            w: meta.out_w,
            h: meta.out_h,
            box: box || '—',
        });
    });

    public canExport = computed(() =>
        this.hasExtent.value && Boolean(this.tileTemplate.value) && !this.exporting.value && !this.restoring.value,
    );
    public canRestore = computed(() =>
        this.restoreMode.value !== 'vectorize'
        && Boolean(this.editedFile.value)
        && (this.restoreMode.value === 'raster' || Boolean(this.sidecarFile.value))
        && !this.exporting.value && !this.restoring.value,
    );
    public isBusy = computed(() =>
        this.estimating.value
        || this.exporting.value
        || this.restoring.value
        || this.vectorize.vectorizing.value,
    );

    public restoreModeIcon = (mode: GeorefRestoreMode) => {
        if (mode === 'vectorize') return Shapes;
        if (mode === 'vector') return FileCode2;
        if (mode === 'model3d') return Box;
        return Layers;
    };

    /** 栅格回注完成后一键带入矢量化工作台（零重复拖拽）。 */
    public continueToVectorize = (): void => {
        const restored = this.lastRestoredRaster.value;
        if (!restored) return;
        this.vectorize.loadFromRestoredRaster(restored.file, restored.sidecarFile);
        this.onRestoreModeChange('vectorize');
    };

    // ── 生命周期与底图双向同步（保持原型方法以兼容 Object.create 测试契约） ──

    /** 对齐真实底图；回填与列表初始化只更新表单，不反向触发地图切换。 */
    private syncBasemapSelection(id = getActiveMapEngineAdapter()?.getBasemap() || ''): void {
        const nextId = String(id || '').trim();
        if (this.tilePresets.value.some((item) => item.id === nextId)) {
            this.selectedPreset.value = nextId;
        }
    }

    /** 订阅当前活跃引擎的 basemap-change，把「地图侧切换」回灌到面板下拉。 */
    private bindBasemapSync(): void {
        this.unbindBasemapSync?.();
        this.unbindBasemapSync = null;
        const adapter = getActiveMapEngineAdapter();
        if (!adapter) return;
        const handler = (payload: { id?: string } | undefined): void => {
            this.syncBasemapSelection(payload?.id);
        };
        adapter.on('basemap-change', handler);
        this.unbindBasemapSync = () => adapter.off('basemap-change', handler);
        this.syncBasemapSelection(adapter.getBasemap());
    }

    /** 正向同步：面板选择 → 地图切换（供实时预览）。 */
    private async pushBasemapToMap(id: string): Promise<void> {
        const nextId = String(id || '').trim();
        if (!nextId || nextId === 'custom') return;
        const adapter = getActiveMapEngineAdapter();
        if (!adapter) return;
        if (adapter.getBasemap() === nextId) return;
        try {
            if (!adapter.isReady()) throw new Error('Map engine is not ready');
            await adapter.setBasemap(nextId);
        } catch {
            this.message.warning(`${this.t('georef.basemap')}：${this.t('district.loadFailed')}`);
        } finally {
            if (getActiveMapEngineAdapter() === adapter) this.syncBasemapSelection(adapter.getBasemap());
        }
    }

    /** 仅用户选择向引擎下发；初始化、token 更新与反向事件不会调用此入口。 */
    public onPresetChange = async (value: string | number): Promise<void> => {
        this.selectedPreset.value = String(value);
        await this.pushBasemapToMap(String(value));
    };

    private init() {
        watch(
            this.tilePresets,
            (list) => {
                if (!this.layerConfigBuilt || !list.length) return;
                if (this.selectedPreset.value !== 'custom') this.syncBasemapSelection();
                if (list.some((item) => item.id === this.selectedPreset.value)) return;
                const mapId = getActiveMapEngineAdapter()?.getBasemap() || '';
                const preferred = list.find((item) => item.id === mapId) || list[0];
                this.selectedPreset.value = preferred.id;
            },
            { immediate: true },
        );

        watch(this.selectedPreset, (id) => {
            const preset = this.tilePresets.value.find((item) => item.id === id);
            if (preset?.template) this.customTemplate.value = preset.template;
            this.scheduleEstimate(0);
        });

        watch(() => getActiveMapEngineAdapter(), () => this.bindBasemapSync(), { immediate: true });

        watch(
            () => [
                this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat,
                this.maxEdge.value,
            ],
            () => this.scheduleEstimate(),
        );

        watch(
            this.sidecarFile,
            (file) => {
                if (this.sidecarAutoFilled.value) this.vectorize.syncAutoSidecar(file);
            },
        );

        watch(
            this.activePromptPresetId,
            (presetId) => this.vectorize.applyPromptPresetDefaults(presetId),
            { immediate: true },
        );

        onMounted(async () => {
            const tokens: any = await loadRuntimeMapTokens();
            if (this.isUnmounted) return;
            this.refreshLayerConfigs(tokens?.tiandituTk, tokens?.ovitalTdtkey, tokens?.henuArcgisToken);
            this.scheduleEstimate(0);
        });

        onBeforeUnmount(() => {
            this.isUnmounted = true;
            this.estimateSeq += 1;
            if (this.estimateTimer !== null) {
                clearTimeout(this.estimateTimer);
                this.estimateTimer = null;
            }
            this.unbindBasemapSync?.();
            this.unbindBasemapSync = null;
            this.vectorize.dispose();
        });
    }

    /** 运行时 token 变化后重建底图配置；首次挂载必须构建。 */
    private refreshLayerConfigs(tiandituTk: any, ovitalTdtkey: any, henuArcgisToken: any) {
        const nextTk = String(tiandituTk || '').trim();
        const nextKey = String(ovitalTdtkey || '').trim();
        const nextHenuToken = String(henuArcgisToken || '').trim();
        if (
            this.layerConfigBuilt
            && nextTk === this.tiandituTk
            && nextKey === this.ovitalTdtkey
            && nextHenuToken === this.henuArcgisToken
        ) return;
        if (nextTk) this.tiandituTk = nextTk;
        if (nextKey) this.ovitalTdtkey = nextKey;
        if (nextHenuToken) this.henuArcgisToken = nextHenuToken;
        this.layerConfigBuilt = true;
        this.layerConfigMap = new Map(createLayerConfigs(this.tiandituTk, this.ovitalTdtkey, '', this.henuArcgisToken)
            .map((item: any) => [item.id, item]));
        this.layerConfigVersion.value += 1;
    }

    private scheduleEstimate(delay = 350) {
        if (this.isUnmounted) return;
        if (this.estimateTimer !== null) clearTimeout(this.estimateTimer);
        this.estimateTimer = setTimeout(() => {
            this.estimateTimer = null;
            if (this.isUnmounted) return;
            void this.refreshEstimate();
        }, delay);
    }

    public refreshEstimate = async (): Promise<void> => {
        const seq = ++this.estimateSeq;
        if (!this.hasExtent.value) {
            this.estimate.value = null;
            this.estimateError.value = '';
            this.estimating.value = false;
            return;
        }
        this.estimating.value = true;
        this.estimateError.value = '';
        try {
            const bbox = [this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat];
            const result = await apiGeorefEstimate(
                bbox,
                Number(this.maxEdge.value),
                this.activePreset.value?.maxZoom,
            );
            if (seq !== this.estimateSeq) return;
            this.estimate.value = result?.status === 'success' ? result : null;
        } catch (error) {
            if (seq !== this.estimateSeq) return;
            this.estimate.value = null;
            this.estimateError.value = error instanceof Error ? error.message : this.t('georef.estimateFailed');
        } finally {
            if (seq === this.estimateSeq) {
                this.estimating.value = false;
            }
        }
    };

    // ── 范围与底图 ──

    public applyExtentFromPicker = (payload: { extent?: number[] }): void => {
        const extent = payload?.extent;
        if (!Array.isArray(extent) || extent.length < 4) return;
        const [minLon, minLat, maxLon, maxLat] = extent;
        if (![minLon, minLat, maxLon, maxLat].every((value) => Number.isFinite(value))) return;
        this.bbox.minLon = minLon;
        this.bbox.minLat = minLat;
        this.bbox.maxLon = maxLon;
        this.bbox.maxLat = maxLat;
        this.hasExtent.value = true;
        this.scheduleEstimate(0);
    };

    public clearExtent = (): void => {
        Object.assign(this.bbox, DEFAULT_BBOX);
        this.hasExtent.value = false;
        this.estimate.value = null;
        this.estimateError.value = '';
    };

    public onEdgeChange = (value: string | number): void => {
        const parsed = Number(value);
        this.maxEdge.value = parsed === 1024 || parsed === 1536 || parsed === 2048 ? parsed : 1024;
        this.scheduleEstimate(0);
    };

    // ── 导出 ──

    public exportPng = async (): Promise<void> => {
        if (!this.hasExtent.value) {
            this.message.error(this.t('georef.errNoExtent'));
            return;
        }
        const template = this.tileTemplate.value;
        if (!template) {
            this.message.error(this.t('georef.errNoTemplate'));
            return;
        }
        this.exporting.value = true;
        this.progressText.value = this.t('georef.exporting', {
            tiles: this.estimate.value?.tile_count ?? '?',
        });
        try {
            const maxZoom = this.activePreset.value?.maxZoom;
            const georefOwner = 'georef-export';
            const result = await withImportMask(this.progressText.value, () => apiGeorefExport({
                tile_url_template: template,
                bbox: [this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat],
                bbox_crs: 'EPSG:4326',
                max_edge: Number(this.maxEdge.value),
                ...(maxZoom !== undefined ? { max_zoom: maxZoom } : {}),
                basemap_name: this.activePreset.value?.label || '',
            }, (detail) => {
                if (this.isUnmounted) return;
                setLoadingProgressDetail({
                    loaded: detail.loaded,
                    total: detail.total,
                    unit: 'bytes',
                    label: '下载数据',
                }, georefOwner);
            }), {
                owner: georefOwner,
                progress: 0,
                progressDetail: { loaded: 0, unit: 'bytes', label: '下载数据' },
            });
            if (this.isUnmounted) return;
            if (
                typeof result.info?.planned_zoom === 'number'
                && result.info.zoom < result.info.planned_zoom
            ) {
                this.message.warning(
                    `所选底图在 z${result.info.planned_zoom} 无有效影像，已自动回退至 z${result.info.zoom} 导出`,
                );
            }
            const fallbackBase = safeFileName(result.image_filename.replace(/\.png$/i, ''));
            const base = this.outputBase.value || fallbackBase;
            this.exported.value = {
                pngBlob: base64ToBlob(result.image_base64, 'image/png'),
                metaBlob: metadataToBlob(result.metadata),
                meta: result.metadata,
                imageFilename: base,
                metaFilename: base,
            };
            if (!this.sidecarFile.value || this.sidecarAutoFilled.value) {
                this.sidecarFile.value = new File(
                    [this.exported.value.metaBlob],
                    `${base}.georef.json`,
                    { type: 'application/json' },
                );
                this.sidecarAutoFilled.value = true;
                this.vectorize.syncAutoSidecar(this.sidecarFile.value);
            }
            triggerBrowserDownload(this.exported.value.pngBlob, `${base}.png`);
            this.message.success(this.t('georef.exportSuccess'));
        } catch (error) {
            if (this.isUnmounted) return;
            this.message.error(error instanceof Error ? error.message : this.t('georef.exportFailed'));
        } finally {
            if (!this.isUnmounted) {
                this.exporting.value = false;
                this.progressText.value = '';
            }
        }
    };

    public downloadSidecar = (): void => {
        const exported = this.exported.value;
        if (!exported) return;
        triggerBrowserDownload(exported.metaBlob, `${exported.metaFilename}.georef.json`);
    };

    public copyPrompt = async (): Promise<void> => {
        await copyToClipboard(this.promptText.value);
        this.message.success(this.t('georef.promptCopied'));
    };

    public close = (): void => {
        this.emit('close');
    };
}
