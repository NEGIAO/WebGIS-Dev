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
    type GeorefEstimateResult,
    type GeorefMetadata,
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
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { copyToClipboard } from '@common/utils/clipboard';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { withImportMask } from '@common/data-import/yieldUi';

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
    private estimateTimer: ReturnType<typeof setTimeout> | null = null;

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
        return this.t('georef.prompt', {
            w,
            h,
            ratio: ratioLabel,
            ratioRule,
            res: formatMetric(info?.resolution_m ?? 1, 3),
            gw: formatMetric(info?.ground_width_m ?? 0, 0),
            gh: formatMetric(info?.ground_height_m ?? 0, 0),
        });
    });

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
        if (!meta) return this.t('georef.sidecarAutoFilled');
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
        Boolean(this.editedFile.value) && !this.exporting.value && !this.restoring.value,
    );
    public isBusy = computed(() => this.estimating.value || this.exporting.value || this.restoring.value);

    // ── 生命周期 ──

    private init() {
        watch(
            this.tilePresets,
            (list) => {
                if (!list.length) return;
                if (!list.some((item) => item.id === this.selectedPreset.value)) {
                    this.selectedPreset.value = list[0].id;
                }
            },
            { immediate: true },
        );

        watch(this.selectedPreset, (id) => {
            const preset = this.tilePresets.value.find((item) => item.id === id);
            if (preset?.template) this.customTemplate.value = preset.template;
            this.scheduleEstimate(0);
        });

        watch(
            () => [
                this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat,
                this.maxEdge.value,
            ],
            () => this.scheduleEstimate(),
        );

        onMounted(async () => {
            const tokens: any = await loadRuntimeMapTokens();
            this.refreshLayerConfigs(tokens?.tiandituTk, tokens?.ovitalTdtkey);
            this.scheduleEstimate(0);
        });

        onBeforeUnmount(() => {
            if (this.estimateTimer !== null) {
                clearTimeout(this.estimateTimer);
                this.estimateTimer = null;
            }
        });
    }

    /** 运行时 token 变化后重建底图配置；首次挂载必须构建（token 为空也有免 token 的底图可下载）。 */
    private refreshLayerConfigs(tiandituTk: any, ovitalTdtkey: any) {
        const nextTk = String(tiandituTk || '').trim();
        const nextKey = String(ovitalTdtkey || '').trim();
        // 此前「两个 token 都为空就直接 return」会让 layerConfigMap 永远为空，
        // 于是 OSM / 高德 / 星图等免 token 底图全部从预设列表消失，只剩「自定义 URL」。
        // 需要 token 的源改由 basemapTemplate 的空令牌检测排除，不靠这里一刀切。
        if (this.layerConfigBuilt && nextTk === this.tiandituTk && nextKey === this.ovitalTdtkey) return;
        if (nextTk) this.tiandituTk = nextTk;
        if (nextKey) this.ovitalTdtkey = nextKey;
        this.layerConfigBuilt = true;
        this.layerConfigMap = new Map(createLayerConfigs(this.tiandituTk, this.ovitalTdtkey)
            .map((item: any) => [item.id, item]));
        this.layerConfigVersion.value += 1;
    }

    /** 防抖预览：框选或长边变化后重新计算层级与分辨率。 */
    private scheduleEstimate(delay = 350) {
        if (this.estimateTimer !== null) clearTimeout(this.estimateTimer);
        this.estimateTimer = setTimeout(() => {
            this.estimateTimer = null;
            void this.refreshEstimate();
        }, delay);
    }

    /** 调用 estimate 端点；失败只显示提示，不阻断后续手动导出。 */
    public refreshEstimate = async (): Promise<void> => {
        if (!this.hasExtent.value) {
            this.estimate.value = null;
            this.estimateError.value = '';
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
            this.estimate.value = result?.status === 'success' ? result : null;
        } catch (error) {
            this.estimate.value = null;
            this.estimateError.value = error instanceof Error ? error.message : this.t('georef.estimateFailed');
        } finally {
            this.estimating.value = false;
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
            const result = await withImportMask(this.progressText.value, () => apiGeorefExport({
                tile_url_template: template,
                bbox: [this.bbox.minLon, this.bbox.minLat, this.bbox.maxLon, this.bbox.maxLat],
                bbox_crs: 'EPSG:4326',
                max_edge: Number(this.maxEdge.value),
                ...(maxZoom !== undefined ? { max_zoom: maxZoom } : {}),
                basemap_name: this.activePreset.value?.label || '',
            }));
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
            this.message.error(error instanceof Error ? error.message : this.t('georef.exportFailed'));
        } finally {
            this.exporting.value = false;
            this.progressText.value = '';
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
        const isSidecar = /\.json$/i.test(file.name) || /json/i.test(file.type);
        if (kind === 'image') {
            if (!isImage) {
                this.fileError.value = this.t('georef.errImageType');
                this.message.error(this.fileError.value);
                return;
            }
            if (file.size > MAX_IMAGE_BYTES) {
                this.fileError.value = this.t('georef.errImageSize');
                this.message.error(this.fileError.value);
                return;
            }
            this.editedFile.value = file;
            this.aspectWarning.value = false;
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
     * 重建 GeoTIFF：图片必传，sidecar 可选（PNG 内嵌元数据存在时可省略）。
     * 响应头 X-Georef-Aspect-Warning 表示模型可能改了构图。
     */
    public restoreTif = async (): Promise<void> => {
        const file = this.editedFile.value;
        if (!file) {
            this.message.error(this.t('georef.errNoImage'));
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
            const response = await withImportMask(this.progressText.value, () => apiGeorefRestore(formData));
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
            this.message.error(error instanceof Error ? error.message : this.t('georef.restoreFailed'));
        } finally {
            this.restoring.value = false;
            this.progressText.value = '';
        }
    };

    /** 关闭面板（回到信息页签）。 */
    public close = (): void => {
        this.emit('close');
    };
}
