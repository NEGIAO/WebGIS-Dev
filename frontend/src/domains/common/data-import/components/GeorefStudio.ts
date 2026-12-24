/**
 * 功能名称：影像坐标往返面板（SidePanel 独立面板）
 * 日    期：2026-12-11
 * 说    明：三段式向导——框选底图导出带坐标 PNG → 外部平台编辑 → 回注为 GeoTIFF。
 *          逻辑实例层只做编排，算法在后端 /api/georef/*，字节处理在 georefTransfer.ts。
 */
import {
    computed,
    defineComponent,
    onBeforeUnmount,
    onMounted,
    reactive,
    ref,
    watch,
    type ExtractPropTypes,
    type SetupContext,
} from 'vue';
import { CheckCircle2, Clipboard, Download, FileText, ImagePlus, Loader2, TriangleAlert, Upload, X } from '@lucide/vue';
import ExtentPicker from '@common/components/ExtentPicker.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import { createLayerConfigs } from '@/constants';
import { loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import {
    listDownloadablePresets,
    type DownloadablePreset,
} from '@common/data-import/utils/basemapTemplate';
import {
    apiGeorefEstimate,
    apiGeorefExport,
    apiGeorefRestore,
    apiGeorefRestoreVector,
    apiGeorefRestoreModel3d,
    type GeorefEstimateResult,
    type GeorefMetadata,
    type GeorefRestoreProgress,
} from '@/api/georef';
import {
    base64ToBlob,
    filenameFromDisposition,
    formatMetric,
    metadataToBlob,
    readFileAsText,
    safeFileName,
} from '@common/data-import/utils/georefTransfer';
import {
    GEOREF_ASPECT_RATIO_PRESETS,
    computeExpectedOutputSize,
    formatActualAspectRatio,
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

/** 与后端 /api/georef/restore 的上传上限对齐 */
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_SIDECAR_BYTES = 1024 * 1024;

export default defineComponent({
    name: 'GeorefStudio',
    components: { CheckCircle2, Clipboard, Download, ExtentPicker, FileText, ImagePlus, Loader2, ThemedSelect, TriangleAlert, Upload, X },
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

    // ── 还原表单 ──
    public coordSpaceOptions = computed(() => [
        { value: 'pixel', label: this.t('georef.coordSpacePixel') },
        { value: 'normalized_1', label: this.t('georef.coordSpaceNormalized1') },
        { value: 'normalized_1000', label: this.t('georef.coordSpaceNormalized1000') },
    ]);
    public scaleModeOptions = computed(() => [
        { value: 'metric_enu', label: this.t('georef.scaleMetricEnu') },
        { value: 'canvas_fit', label: this.t('georef.scaleCanvasFit') },
    ]);
    public onCoordSpaceChange = (value: string | number): void => {
        this.coordSpace.value = (['pixel', 'normalized_1', 'normalized_1000'].includes(String(value))
            ? String(value)
            : 'pixel') as 'pixel' | 'normalized_1' | 'normalized_1000';
    };
    public onScaleModeChange = (value: string | number): void => {
        this.scaleMode.value = String(value) === 'canvas_fit' ? 'canvas_fit' : 'metric_enu';
    };

    /** 回注模式选项（模板 v-for） */
    public restoreModes = [
        { value: 'raster' as const, labelKey: 'georef.modeRaster' },
        { value: 'vector' as const, labelKey: 'georef.modeVector' },
        { value: 'model3d' as const, labelKey: 'georef.modeModel3d' },
    ];
    /** 切换回注模式：清空已选产物与上一次回注的栅格警告，避免把 PNG 提交给矢量端点或残留提示 */
    public onRestoreModeChange = (mode: 'raster' | 'vector' | 'model3d'): void => {
        if (this.restoreMode.value === mode) return;
        this.restoreMode.value = mode;
        this.editedFile.value = null;
        this.restoreSummary.value = '';
        this.fileError.value = '';
        this.aspectWarning.value = false;
        this.downscaledWarning.value = false;
        this.alphaPreserved.value = false;
        if (this.imageInput.value) this.imageInput.value.value = '';
    };

    /** 回注模式：栅格影像 / 2D 矢量 / 3D 模型 */
    public restoreMode = ref<'raster' | 'vector' | 'model3d'>('raster');
    /** 矢量回注坐标空间；3D 回注缩放模式与锚定参数 */
    public coordSpace = ref<'pixel' | 'normalized_1' | 'normalized_1000'>('pixel');
    public scaleMode = ref<'metric_enu' | 'canvas_fit'>('metric_enu');
    public altitudeM = ref(0);
    public headingDeg = ref(0);
    /** 回注摘要（要素数/修复数/地面尺寸/缩放） */
    public restoreSummary = ref('');
    public editedFile = ref<File | null>(null);
    public sidecarFile = ref<File | null>(null);
    /** 当前 sidecar 是否来自本会话的导出自动回填（区别于用户手动选择） */
    public sidecarAutoFilled = ref(false);
    public imageDragging = ref(false);
    public sidecarDragging = ref(false);
    public fileError = ref('');
    public outputName = ref('');
    public imageInput = ref<HTMLInputElement | null>(null);
    public sidecarInput = ref<HTMLInputElement | null>(null);
    public restoring = ref(false);
    public progressText = ref('');
    public aspectWarning = ref(false);
    public downscaledWarning = ref(false);
    /** 回注时是否识别并保留了 PNG 的透明背景（后端 X-Georef-Alpha-Preserved） */
    public alphaPreserved = ref(false);

    // ── 底图预设 ──
    /** 画质档位选项：标签走 i18n，实际像素数在 estimate 结果中展示 */
    public edgeOptions = computed(() =>
        EDGE_TIERS.map((tier) => ({ value: tier.value, label: this.t(tier.labelKey) })),
    );
    public layerConfigVersion = ref(0);
    private layerConfigMap = new Map<string, any>();
    /** 是否已构建过底图配置（区分「首次挂载」与「token 未变」两种跳过条件） */
    private layerConfigBuilt = false;
    private tiandituTk = '';
    private ovitalTdtkey = '';
    private henuArcgisToken = '';
    private estimateTimer: ReturnType<typeof setTimeout> | null = null;
    private isUnmounted = false;

    constructor(_props: GeorefStudioProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        this.message = useMessage();
        const { t } = useLocale();
        this.t = t;
        this.init();
    }

    // ── 派生 ──

    public tilePresets = computed<DownloadablePreset[]>(() => {
        // 读取版本号以在运行时 token 更新后强制重算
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

    /**
     * 估算行文案：有估算结果时给出层级/瓦片数/输出尺寸；无结果时只回显错误，
     * 无错误则返回空串交由模板隐藏整行——避免与「导出范围」下方的 extentHint 重复渲染同一句提示。
     */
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

    /** 提示词方向预设清单（模板直出，芯片行渲染用） */
    public promptPresets = GEOREF_PROMPT_PRESETS;
    /** 当前选中的提示词方向；只影响提示词第 6 条任务描述，1–5 条硬约束恒定不变 */
    public activePromptPresetId = ref<GeorefPromptPresetId>(DEFAULT_GEOREF_PROMPT_PRESET_ID);

    public activePromptPreset = computed(() => resolveGeorefPromptPreset(this.activePromptPresetId.value));

    public promptText = computed(() => {
        const info = this.estimate.value;
        const expected = this.expectedSize.value;
        const w = info?.out_w ?? expected.width;
        const h = info?.out_h ?? expected.height;
        const preset = GEOREF_ASPECT_RATIO_PRESETS.find((item) => item.id === this.aspectRatioId.value);
        const ratioLabel = preset?.ratio
            ? preset.badge
            : formatActualAspectRatio(w, h);
        const ratioRule = preset?.ratio
            ? this.t('georef.promptRatioStrict', { ratio: ratioLabel })
            : this.t('georef.promptRatioFree', { ratio: ratioLabel });
        // 两级插值：先把任务描述里的 {w}/{h}/{ratio} 等填掉，再整体注入第 6 条。
        // 未提供的占位符由 interpolate 原样保留，不会抛错也不会留下半成品。
        const centerLat = (this.bbox.minLat + this.bbox.maxLat) / 2;
        const latScale = Math.cos((centerLat * Math.PI) / 180);
        const taskParams = {
            w,
            h,
            ratio: ratioLabel,
            res: formatMetric(info?.resolution_m ?? 1, 3),
            gw: formatMetric(info?.ground_width_m ?? 0, 0),
            gh: formatMetric(info?.ground_height_m ?? 0, 0),
            tw: formatMetric((info?.ground_width_m ?? 0) * latScale, 2),
            th: formatMetric((info?.ground_height_m ?? 0) * latScale, 2),
        };
        const task = this.t(this.activePromptPreset.value.taskKey, taskParams);
        return this.t('georef.prompt', {
            ...taskParams,
            ratioRule,
            task,
        });
    });

    /**
     * 切换提示词方向并立即复制。
     * 用户点芯片的意图是「换一个方向马上拿去用」，因此切换与复制合并为一次动作；
     * 与 `copyPrompt` 一致，复制走 clipboard 工具（内部已含 execCommand 降级，不抛异常）。
     */
    public selectPromptPreset = async (id: GeorefPromptPresetId): Promise<void> => {
        this.activePromptPresetId.value = id;
        await copyToClipboard(this.promptText.value);
        this.message.success(this.t('georef.promptPresetCopied'));
    };

    /** 自定义输出名（已清洗）；留空时返回空串，由调用方回落后端/服务端生成名。 */
    public outputBase = computed(() => {
        const raw = String(this.outputName.value || '').trim();
        // 注意：不能直接 `safeFileName(raw)`——它对空输入会返回兜底值 'georef'，
        // 使「留空」永远被判为已填写，后端生成的可读文件名（含底图名与尺寸）
        // 会被无意义地覆盖成 georef.png / georef.tif。
        return raw ? safeFileName(raw) : '';
    });

    /**
     * 自动回填提示文案：带上本次导出的尺寸与地理范围。
     *
     * 只写「已自动带入」不够——用户若导出两次（换档位/改范围）后拿前一次的图回注，
     * 侧栏里的元数据已属于另一次导出，范围不一致会静默错位。把 {w}×{h} 与 bbox
     * 写在提示里，用户能一眼对照手里的图是否同一次导出。
     */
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
        Boolean(this.editedFile.value)
        && (this.restoreMode.value === 'raster' || Boolean(this.sidecarFile.value))
        && !this.exporting.value && !this.restoring.value,
    );
    /** 回注按钮文案：随模式切换（栅格→GeoTIFF，矢量→GeoJSON，模型→3D Tiles） */
    public restoreBtnLabel = computed(() => {
        if (this.restoreMode.value === 'vector') return this.t('georef.restoreBtnVector');
        if (this.restoreMode.value === 'model3d') return this.t('georef.restoreBtnModel3d');
        return this.t('georef.restoreBtn');
    });
    public isBusy = computed(() => this.estimating.value || this.exporting.value || this.restoring.value);

    // ── 生命周期 ──

    /** 当前订阅的底图变更解绑函数（引擎切换时需先解绑再重订） */
    private unbindBasemapSync: (() => void) | null = null;

    /** 对齐真实底图；回填与列表初始化只更新表单，不反向触发地图切换。 */
    private syncBasemapSelection(id = getActiveMapEngineAdapter()?.getBasemap() || ''): void {
        const nextId = String(id || '').trim();
        if (this.tilePresets.value.some((item) => item.id === nextId)) {
            this.selectedPreset.value = nextId;
        }
    }

    /**
     * 订阅当前活跃引擎的 basemap-change，把「地图侧切换」回灌到面板下拉。
     * 引擎切换（2D↔3D）会重新注册适配器，故由 watch(adapter) 触发重订。
     */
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

    /**
     * 正向同步：面板选择 → 地图切换（供实时预览）。
     * 只影响「看什么」，不改变导出模板——导出仍按 selectedPreset 解析瓦片模板。
     */
    private async pushBasemapToMap(id: string): Promise<void> {
        const nextId = String(id || '').trim();
        // 自定义 URL 没有预设 id 语义，无法映射为引擎底图，跳过
        if (!nextId || nextId === 'custom') return;
        const adapter = getActiveMapEngineAdapter();
        if (!adapter) return;
        // 与地图当前底图一致则无需下发（同时兜住回灌链路造成的重复切换）
        if (adapter.getBasemap() === nextId) return;
        try {
            if (!adapter.isReady()) throw new Error('Map engine is not ready');
            await adapter.setBasemap(nextId);
        } catch {
            // watcher/模板均不允许遗留未处理拒绝；失败后恢复实际底图选项。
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
                // 配置未构建时清单仅有 custom 占位，不能把它当作用户的真实选择。
                if (!this.layerConfigBuilt || !list.length) return;
                // custom 是用户独立填写的导出源，token 列表重建不能覆盖它。
                if (this.selectedPreset.value !== 'custom') this.syncBasemapSelection();
                if (list.some((item) => item.id === this.selectedPreset.value)) return;
                // 优先对齐地图当前底图（双向绑定的另一半），其次才退回首个可下载项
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

        // 底图双向绑定：适配器注册/切换后重建订阅
        watch(() => getActiveMapEngineAdapter(), () => this.bindBasemapSync(), { immediate: true });

        watch(
            () => [
                this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat,
                this.maxEdge.value,
            ],
            () => this.scheduleEstimate(),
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
        });
    }

    /** 运行时 token 变化后重建底图配置；首次挂载必须构建（token 为空也有免 token 的底图可下载）。 */
    private refreshLayerConfigs(tiandituTk: any, ovitalTdtkey: any, henuArcgisToken: any) {
        const nextTk = String(tiandituTk || '').trim();
        const nextKey = String(ovitalTdtkey || '').trim();
        const nextHenuToken = String(henuArcgisToken || '').trim();
        // 此前「两个 token 都为空就直接 return」会让 layerConfigMap 永远为空，
        // 于是 OSM / 高德 / 星图等免 token 底图全部从预设列表消失，只剩「自定义 URL」。
        // 需要 token 的源改由 basemapTemplate 的空令牌检测排除，不靠这里一刀切。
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

    /** 防抖预览：框选或长边变化后重新计算层级与分辨率。 */
    private scheduleEstimate(delay = 350) {
        if (this.isUnmounted) return;
        if (this.estimateTimer !== null) clearTimeout(this.estimateTimer);
        this.estimateTimer = setTimeout(() => {
            this.estimateTimer = null;
            if (this.isUnmounted) return;
            void this.refreshEstimate();
        }, delay);
    }

    private estimateSeq = 0;

    /** 调用 estimate 端点；失败只显示提示，不阻断后续手动导出。 */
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

    /** 接收 ExtentPicker 的 EPSG:4326 框选结果。 */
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

    /** 清除框选状态。 */
    public clearExtent = (): void => {
        Object.assign(this.bbox, DEFAULT_BBOX);
        this.hasExtent.value = false;
        this.estimate.value = null;
        this.estimateError.value = '';
    };

    /** ThemedSelect 长边切换。 */
    public onEdgeChange = (value: string | number): void => {
        const parsed = Number(value);
        this.maxEdge.value = parsed === 1024 || parsed === 1536 || parsed === 2048 ? parsed : 1024;
        this.scheduleEstimate(0);
    };

    // ── 导出 ──

    /** 导出 PNG：后端返回 base64，前端落 PNG；sidecar 需用户手动下载。 */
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
            // 全局遮罩 + 面板内联文案：后端拼瓦片/裁剪是单个长请求，
            // 没有流式进度可订阅，至少让用户明确看到正在处理及预计瓦片量。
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
            // 把本次导出的坐标元数据直接回填进第 3 步的「坐标文件」输入。
            // 外部平台重编码会清掉 PNG 内嵌 tEXt，而元数据本来就在内存里——
            // 让用户先下载再手动选回来等于凭空多两步，且极易漏做（漏了就只能
            // 靠用户补传 JSON，否则回注直接 400）。
            // 只在「空位」或「上次也是自动回填」时覆盖：用户手动选过的文件代表
            // 明确意图（可能就是要拿旧坐标回注新图），不能被一次导出悄悄替换。
            if (!this.sidecarFile.value || this.sidecarAutoFilled.value) {
                this.sidecarFile.value = new File(
                    [this.exported.value.metaBlob],
                    `${base}.georef.json`,
                    { type: 'application/json' },
                );
                this.sidecarAutoFilled.value = true;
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

    /** 下载 sidecar JSON：外部平台重编码会清除 PNG 内嵌元数据。 */
    public downloadSidecar = (): void => {
        const exported = this.exported.value;
        if (!exported) return;
        triggerBrowserDownload(exported.metaBlob, `${exported.metaFilename}.georef.json`);
    };

    /** 复制带几何约束的提示词，供外部生图平台使用。 */
    public copyPrompt = async (): Promise<void> => {
        await copyToClipboard(this.promptText.value);
        this.message.success(this.t('georef.promptCopied'));
    };

    // ── 还原 ──

    /** 统一文件校验：按用途限制类型与体积，成功才写入状态。 */
    private acceptFile(kind: 'image' | 'sidecar', file: File | undefined): void {
        this.fileError.value = '';
        if (!file) return;
        const isImage = /^image\/(png|jpeg|webp)$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name);
        // 排除坐标 sidecar（*.georef.json）：它属于第 2 个投放区，不能当矢量回注载荷提交
        const isVector = /\.(geojson|json)$/i.test(file.name) && !/\.georef\.json$/i.test(file.name);
        const isModel = /\.glb$/i.test(file.name);
        const isSidecar = /\.json$/i.test(file.name) || /json/i.test(file.type);
        if (kind === 'image') {
            const mode = this.restoreMode.value;
            const accepted = mode === 'raster' ? isImage : mode === 'vector' ? isVector : isModel;
            if (!accepted) {
                this.fileError.value = mode === 'raster'
                    ? this.t('georef.errImageType')
                    : mode === 'vector'
                        ? this.t('georef.errVectorType')
                        : this.t('georef.errModelType');
                this.message.error(this.fileError.value);
                return;
            }
            const limit = mode === 'model3d'
                ? 64 * 1024 * 1024
                : mode === 'vector'
                    ? 16 * 1024 * 1024
                    : MAX_IMAGE_BYTES;
            if (file.size > limit) {
                this.fileError.value = mode === 'raster'
                    ? this.t('georef.errImageSize')
                    : this.t('georef.errInputSize');
                this.message.error(this.fileError.value);
                return;
            }
            this.editedFile.value = file;
            this.aspectWarning.value = false;
            this.restoreSummary.value = '';
        } else {
            if (!isSidecar) {
                this.fileError.value = this.t('georef.errSidecarType');
                this.message.error(this.fileError.value);
                return;
            }
            if (file.size > MAX_SIDECAR_BYTES) {
                this.fileError.value = this.t('georef.errSidecarSize');
                this.message.error(this.fileError.value);
                return;
            }
            this.sidecarFile.value = file;
            // 用户手动选择即接管自动回填的元数据，提示文案随之消失
            this.sidecarAutoFilled.value = false;
        }
    }

    /** 人类可读文件大小（拖拽区展示）。 */
    public formatFileSize = (bytes: number): string => {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        if (bytes < 1024) return `${Math.round(bytes)} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    /** 拖拽悬停高亮；kind 区分图片与 sidecar 两个投放区。 */
    public onDragOver = (event: DragEvent, kind: 'image' | 'sidecar'): void => {
        event.preventDefault();
        if (kind === 'image') this.imageDragging.value = true;
        else this.sidecarDragging.value = true;
    };

    /** 离开投放区时取消高亮。 */
    public onDragLeave = (event: DragEvent, kind: 'image' | 'sidecar'): void => {
        event.preventDefault();
        if (kind === 'image') this.imageDragging.value = false;
        else this.sidecarDragging.value = false;
    };

    /** 投放图片：校验后写入面板状态。 */
    public onImageDrop = (event: DragEvent): void => {
        event.preventDefault();
        this.imageDragging.value = false;
        this.acceptFile('image', event.dataTransfer?.files?.[0]);
    };

    /** 投放坐标 sidecar：校验后写入面板状态。 */
    public onSidecarDrop = (event: DragEvent): void => {
        event.preventDefault();
        this.sidecarDragging.value = false;
        this.acceptFile('sidecar', event.dataTransfer?.files?.[0]);
    };

    /** 点击拖拽区时打开隐藏的原生选择器（触屏兜底）。 */
    public openImagePicker = (): void => {
        this.imageInput.value?.click();
    };

    /** 点击 sidecar 拖拽区时打开隐藏的原生选择器。 */
    public openSidecarPicker = (): void => {
        this.sidecarInput.value?.click();
    };

    /** 原生选择图片后的回调，与拖拽走同一套校验。 */
    public onImageInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        this.acceptFile('image', input.files?.[0]);
    };

    /** 原生选择 sidecar 后的回调，与拖拽走同一套校验。 */
    public onSidecarInput = (event: Event): void => {
        const input = event.target as HTMLInputElement;
        this.acceptFile('sidecar', input.files?.[0]);
    };

    /** 移除已选图片并重置隐藏 input，保证同一文件可再次选择。 */
    public removeImage = (): void => {
        this.editedFile.value = null;
        this.fileError.value = '';
        if (this.imageInput.value) this.imageInput.value.value = '';
    };

    /** 移除已选 sidecar 并重置隐藏 input。 */
    public removeSidecar = (): void => {
        this.sidecarFile.value = null;
        this.sidecarAutoFilled.value = false;
        this.fileError.value = '';
        if (this.sidecarInput.value) this.sidecarInput.value.value = '';
    };

    /**
     * 回注传输进度上报（栅格/矢量/模型共用）。
     * 上传阶段缺 total 时以本地文件大小兜底；下载阶段若拿不到 Content-Length，
     * 把进度条重置为 0 而不是沿用上传阶段的 100%。
     */
    private reportRestoreProgress = (owner: string, fileSize: number) => (detail: GeorefRestoreProgress): void => {
        if (this.isUnmounted) return;
        if (detail.phase === 'upload') {
            setLoadingProgressDetail({
                loaded: detail.loaded,
                total: detail.total ?? fileSize,
                unit: 'bytes',
                label: '上传数据',
            }, owner);
            return;
        }
        setLoadingProgressDetail({
            loaded: detail.loaded,
            total: detail.total,
            unit: 'bytes',
            label: '下载数据',
            ...(detail.total ? {} : { fraction: 0 }),
        }, owner);
    };

    /**
     * 回注入口：栅格走 restore（GeoTIFF），矢量/模型分发到 restoreNonRaster。
     * 图片必传，sidecar 栅格可选（PNG 内嵌元数据存在时可省略），矢量/模型必填。
     * 响应头 X-Georef-Aspect-Warning 表示模型可能改了构图。
     */
    public restoreTif = async (): Promise<void> => {
        const file = this.editedFile.value;
        if (!file) {
            this.message.error(this.t('georef.errNoImage'));
            return;
        }
        if (this.restoreMode.value !== 'raster') {
            await this.restoreNonRaster(file);
            return;
        }
        this.restoring.value = true;
        this.progressText.value = this.t('georef.restoreProcessing');
        this.aspectWarning.value = false;
        this.downscaledWarning.value = false;
        this.alphaPreserved.value = false;
        try {
            const formData = new FormData();
            formData.append('image', file, file.name);
            if (this.sidecarFile.value) {
                const text = await readFileAsText(this.sidecarFile.value);
                formData.append('metadata', new Blob([text], { type: 'application/json' }), this.sidecarFile.value.name);
            }
            const georefRestoreOwner = 'georef-restore';
            // 初始就以本地文件大小作为上传总量，遮罩一出现即显示「已传 / 总量 (百分比)」与进度条；
            // 上传事件缺少 total 的浏览器也沿用该值兜底，不会退化成无百分比。
            const response = await withImportMask(this.progressText.value, () => apiGeorefRestore(
                formData,
                this.reportRestoreProgress(georefRestoreOwner, file.size),
            ), {
                owner: georefRestoreOwner,
                progress: 0,
                progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
            });
            if (this.isUnmounted) return;
            const headers = response.headers as Record<string, any>;
            this.aspectWarning.value = headers['x-georef-aspect-warning'] === '1';
            this.downscaledWarning.value = headers['x-georef-downscaled-warning'] === '1';
            this.alphaPreserved.value = headers['x-georef-alpha-preserved'] === '1';
            const fallback = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_restored.tif`,
            );
            const filename = this.outputBase.value ? `${this.outputBase.value}.tif` : fallback;
            triggerBrowserDownload(response.data, filename);
            // 交给 app 层复用既有 addUserDataLayer 管线：自动缩放视野并登记 TOC，
            // 不在这里反向 import ol 域（common → ol 被门禁禁止）。
            this.emit('restore-ready', { blob: response.data, filename });
            this.message.success(this.t('georef.restoreSuccess'));
            // 降采样提示已在模板内联常驻（.field-hint.warning），不再额外弹 toast，避免同文案出现两次
        } catch (error) {
            if (this.isUnmounted) return;
            this.message.error(error instanceof Error ? error.message : this.t('georef.restoreFailed'));
        } finally {
            if (!this.isUnmounted) {
                this.restoring.value = false;
                this.progressText.value = '';
            }
        }
    };

    /** 2D 矢量 / 3D 模型回注：sidecar 必填，mode 决定端点与参数。 */
    private restoreNonRaster = async (file: File): Promise<void> => {
        const mode = this.restoreMode.value;
        const sidecar = this.sidecarFile.value;
        if (!sidecar) {
            this.message.error(this.t('georef.errSidecarRequired'));
            return;
        }
        this.restoring.value = true;
        this.progressText.value = this.t('georef.restoreProcessingNonRaster');
        this.restoreSummary.value = '';
        try {
            const formData = new FormData();
            const field = mode === 'vector' ? 'geojson' : 'model';
            formData.append(field, file, file.name);
            const metadataText = await readFileAsText(sidecar);
            formData.append('metadata', new Blob([metadataText], { type: 'application/json' }), sidecar.name);
            const owner = `georef-restore-${mode}`;
            const onProgress = this.reportRestoreProgress(owner, file.size);
            const request = mode === 'vector'
                ? apiGeorefRestoreVector(formData, { coord_space: this.coordSpace.value }, onProgress)
                : apiGeorefRestoreModel3d(formData, {
                    scale_mode: this.scaleMode.value,
                    altitude_m: Number(this.altitudeM.value) || 0,
                    heading_deg: Number(this.headingDeg.value) || 0,
                }, onProgress);
            const response = await withImportMask(this.progressText.value, () => request, {
                owner, progress: 0,
                progressDetail: { loaded: 0, total: file.size, unit: 'bytes', label: '上传数据' },
            });
            if (this.isUnmounted) return;
            const headers = response.headers as Record<string, any>;
            const fallbackExt = mode === 'vector' ? 'geojson' : 'zip';
            const fallback = filenameFromDisposition(
                headers['content-disposition'],
                `${safeFileName(file.name.replace(/\.[^.]+$/, ''))}_restored.${fallbackExt}`,
            );
            const base = this.outputBase.value ? `${this.outputBase.value}.${fallbackExt}` : fallback;
            triggerBrowserDownload(response.data, base);
            // 注意：不 emit restore-ready —— app 层 handleGeorefRestored 固定按 GeoTIFF 导入，
            // 矢量 GeoJSON / 3D Tiles ZIP 由用户按提示拖入地图（与栅格路径自动上图区分）。
            if (mode === 'vector') {
                this.restoreSummary.value = this.t('georef.vectorSummary', {
                    features: headers['x-georef-feature-count'] || '0',
                    repaired: headers['x-georef-repaired-features'] || '0',
                    out: headers['x-georef-out-of-bounds'] || '0',
                });
            } else {
                this.restoreSummary.value = this.t('georef.model3dSummary', {
                    mode: headers['x-georef-3d-scale-mode'] || this.scaleMode.value,
                    size: headers['x-georef-3d-ground-size'] || '—',
                    scale: headers['x-georef-3d-auto-scale'] || '1.0000',
                });
            }
            this.message.success(this.t(mode === 'vector' ? 'georef.vectorRestoreSuccess' : 'georef.model3dRestoreSuccess'));
        } catch (error) {
            if (this.isUnmounted) return;
            this.message.error(error instanceof Error ? error.message : this.t('georef.restoreFailed'));
        } finally {
            if (!this.isUnmounted) {
                this.restoring.value = false;
                this.progressText.value = '';
            }
        }
    };

    /** 关闭面板（回到信息页签）。 */
    public close = (): void => {
        this.emit('close');
    };
}
