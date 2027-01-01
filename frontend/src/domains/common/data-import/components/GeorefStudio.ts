/**
 * 功能名称：影像坐标往返面板（SidePanel 独立面板）
 * 说    明：四步聚焦向导——1 导出 ZIP/PNG 坐标包 → 2 AI 生图提示词 → 3 坐标重建（GeoTIFF 暂存 / 3D Tiles）
 *           → 4 可选影像矢量化（支持免重传复用步骤 3 暂存 GeoTIFF）。
 */
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, type ExtractPropTypes, type Ref, type SetupContext } from 'vue';
import {
    Archive, ArrowLeft, ArrowRight, Bot, Box, Check, CheckCircle2, ChevronDown, ChevronUp, Clipboard, Download,
    FileText, HardDrive, ImagePlus, KeyRound, Layers, Loader2, RefreshCw, Shapes, SlidersHorizontal, Sparkles, TriangleAlert, Upload, X, XCircle,
} from '@lucide/vue';
import ExtentPicker from '@common/components/ExtentPicker.vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import GeorefAiGenerateWorkbench from './GeorefAiGenerateWorkbench.vue';
import GeorefGridRestoreBox from './GeorefGridRestoreBox.vue';
import GeorefOneClickWorkbench from './GeorefOneClickWorkbench.vue';
import GeorefPipelineProgress from './GeorefPipelineProgress.vue';
import GeorefVectorizeWorkbench from './GeorefVectorizeWorkbench.vue';
import { loadRuntimeMapTokens } from '@common/services/runtimeMapTokens';
import { formatMetric, metadataToBlob } from '@common/data-import/utils/georefTransfer';
import type { GeorefAspectRatioId } from '@common/data-import/utils/georefAspectRatio';
import {
    CROPLAND_PARCEL_SAMPLE_COLORS, DEFAULT_GEOREF_PROMPT_PRESET_ID, GEOREF_PROMPT_PRESETS,
    LAND_COVER_FIXED_PALETTE, resolveGeorefPromptPreset, type GeorefPromptPresetId,
} from '@common/data-import/utils/georefPromptPresets';
import { GEOREF_GRID_PRESETS, getGridPresetId } from '@common/data-import/utils/georefGridUtils';
import { copyToClipboard } from '@common/utils/clipboard';
import { useMessage } from '@common/shell/useMessage';
import { useChatStore } from '@common/chat/stores/useChatStore';
import { useLocale } from '@common/app/useLocale';
import {
    GEOREF_LOCAL_TIF_TIER_DEFS, GEOREF_QUALITY_TIER_DEFS, GEOREF_RATIO_PREVIEW_BOXES,
    buildGeorefAutoParamSummary, buildGeorefAutoSteps, buildGeorefContextPills, buildGeorefPromptText, type GeorefRestoreMode,
} from '../utils/georefPromptBuilder';
import { bindBasemapSyncHost, pushBasemapToMapHost, useGeorefBasemapSync } from '../composables/useGeorefBasemapSync';
import { useGeorefDropzone } from '../composables/useGeorefDropzone';
import { isGoogleImageryPreset, useGeorefExport, type GeorefExportController } from '../composables/useGeorefExport';
import { useGeorefGridRestore, type GeorefGridRestoreController } from '../composables/useGeorefGridRestore';
import { useGeorefRestore } from '../composables/useGeorefRestore';
import { useGeorefAiGenerate, type GeorefAiGenerateController } from '../composables/useGeorefAiGenerate';
import { useGeorefPipeline, type GeorefPipelineController } from '../composables/useGeorefPipeline';
import type { GeorefPipelineSnapshot } from '@/api/georef';
import { useGeorefTiffSource, type GeorefTiffSourceController } from '../composables/useGeorefTiffSource';
import { useGeorefVectorize, type GeorefVectorizeController, type StagedVectorizeSource } from '../composables/useGeorefVectorize';

type EmitsType = ['close', 'restore-ready'];
type WizardStep = 1 | 2 | 3 | 4;
type StudioMode = 'auto' | 'manual';
const propDefine = {
    /** 面板当前是否处于可见激活态（SidePanel 使用 v-show 保活，切走或切步时自动暂隐范围框） */
    active: { type: Boolean, default: true },
} as const;
export type GeorefStudioProps = ExtractPropTypes<typeof propDefine>;

const COPY_FEEDBACK_MS = 1800;

type DropzoneMembers = ReturnType<typeof useGeorefDropzone>;
type RestoreMembers = ReturnType<typeof useGeorefRestore>;
type BasemapSyncController = ReturnType<typeof useGeorefBasemapSync>;
type BasemapMembers = Omit<BasemapSyncController, 'dispose' | 'refreshLayerConfigs' | 'setupWatchers'>;
type ExportMembers = Omit<GeorefExportController, 'dispose' | 'scheduleEstimate' | 'refreshEstimate' | 'setExtractedExport'>;
type GeorefStudioExposed = Instance & DropzoneMembers & RestoreMembers & BasemapMembers & ExportMembers;

export default defineComponent({
    name: 'GeorefStudio',
    components: {
        AccordionCard, Archive, ArrowLeft, ArrowRight, Bot, Box, Check, CheckCircle2, ChevronDown,
        ChevronUp, Clipboard, Download, ExtentPicker, FileText, GeorefAiGenerateWorkbench,
        GeorefGridRestoreBox, GeorefOneClickWorkbench, GeorefPipelineProgress, GeorefVectorizeWorkbench, HardDrive,
        ImagePlus, KeyRound, Layers, Loader2, RefreshCw, Shapes, SlidersHorizontal, Sparkles,
        ThemedSelect, TriangleAlert, Upload, X, XCircle,
    },
    props: propDefine,
    emits: ['close', 'restore-ready'],
    setup(props, ctx) {
        return new Instance(props as GeorefStudioProps, ctx as SetupContext<EmitsType>) as GeorefStudioExposed;
    },
});

/** 面板实例：编排四步聚焦向导、跨步上下文胶囊、复制反馈、预览图与吸底动作坞。 */
export class Instance {
    public emit!: SetupContext<EmitsType>['emit'];
    public t!: (key: string, params?: Record<string, any>) => string;
    private message: ReturnType<typeof useMessage>;

    public studioMode = ref<StudioMode>('auto');
    public activeStep = ref<WizardStep>(1);
    public autoParamsExpanded = ref(true);
    public bodyScrollRef = ref<HTMLElement | null>(null);
    public extentPickerRef = ref<{ hideOverlay?: () => void } | null>(null);
    public isExtentPickerActive = computed<boolean>(() =>
        Boolean(this.props.active) && (this.studioMode.value === 'auto' || this.activeStep.value === 1),
    );
    public promptExpanded = ref(false);
    public promptJustCopied = ref(false);
    public promptCopiedOnce = ref(false);
    public editedImagePreviewUrl = ref('');
    public customTemplate = ref('');

    private dropzone!: DropzoneMembers;
    private restoreState!: RestoreMembers;
    public exportState!: GeorefExportController;
    public gridRestore!: GeorefGridRestoreController;
    public aiGenerate!: GeorefAiGenerateController;
    public pipeline!: GeorefPipelineController;
    public tiffSource!: GeorefTiffSourceController;
    public vectorize!: GeorefVectorizeController;
    public manualRasterSubMode = ref<'single' | 'grid'>('single');
    public readonly gridPresets = GEOREF_GRID_PRESETS;
    public readonly landCoverPalette = LAND_COVER_FIXED_PALETTE;
    public readonly croplandSampleColors = CROPLAND_PARCEL_SAMPLE_COLORS;
    public readonly promptPresets = GEOREF_PROMPT_PRESETS;
    public activePromptPresetId = ref<GeorefPromptPresetId>(DEFAULT_GEOREF_PROMPT_PRESET_ID);

    public unbindBasemapSync: (() => void) | null = null;
    private basemapSync!: BasemapSyncController;
    private copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
    private dismissedStagedRasterId = '';
    private isUnmounted = false;

    constructor(private props: GeorefStudioProps, ctx: SetupContext<EmitsType>) {
        this.emit = ctx.emit;
        this.message = useMessage();
        const { t } = useLocale();
        this.t = t;

        this.dropzone = useGeorefDropzone({
            getRestoreMode: () => this.restoreState.restoreMode.value,
            onImageAccepted: () => {
                this.restoreState.aspectWarning.value = false;
                this.restoreState.downscaledWarning.value = false;
                this.restoreState.alphaPreserved.value = false;
                this.restoreState.restoreSummary.value = '';
                this.restoreState.lastRestoredRaster.value = null;
            },
            message: this.message,
            t: this.t,
        });
        Object.assign(this, this.dropzone);

        this.basemapSync = useGeorefBasemapSync({
            customTemplate: this.customTemplate,
            onPresetChanged: () => this.exportState?.scheduleEstimate(0),
            message: this.message,
            t: this.t,
        });
        Object.assign(this, {
            selectedPreset: this.basemapSync.selectedPreset,
            layerConfigVersion: this.basemapSync.layerConfigVersion,
            tilePresets: this.basemapSync.tilePresets,
            presetOptions: this.basemapSync.presetOptions,
            activePreset: this.basemapSync.activePreset,
            isCustomPreset: this.basemapSync.isCustomPreset,
            tileTemplate: this.basemapSync.tileTemplate,
            onPresetChange: this.basemapSync.onPresetChange,
        });

        this.exportState = useGeorefExport({
            tileTemplate: this.basemapSync.tileTemplate, activePreset: this.basemapSync.activePreset,
            isBusyExternal: computed(() => (this.restoreState?.restoring.value ?? false) || (this.pipeline?.running.value ?? false)) as unknown as Ref<boolean>,
            isUnmounted: () => this.isUnmounted,
            onAutoFillSidecar: (metaBlob, base) => this.autoFillSidecar(metaBlob, base),
            onGridExported: (zipFile, manifest) => { this.gridRestore.setAutoManifest(zipFile, manifest); this.manualRasterSubMode.value = 'grid'; },
            message: this.message, t: this.t,
        });
        const { dispose: _ed, scheduleEstimate: _se, refreshEstimate: _re, setExtractedExport: _ee, ...exportPublic } = this.exportState;
        void _ed; void _se; void _re; void _ee;
        Object.assign(this, exportPublic);
        this.restoreState = useGeorefRestore({
            editedFile: this.dropzone.editedFile, sidecarFile: this.dropzone.sidecarFile,
            fileError: this.dropzone.fileError, imageInput: this.dropzone.imageInput,
            progressText: this.exportState.progressText, outputBase: this.exportState.outputBase,
            isUnmounted: () => this.isUnmounted,
            onRestoreReady: (payload) => { this.hideExtentOverlay(); this.emit('restore-ready', payload); },
            message: this.message, t: this.t,
        });
        Object.assign(this, this.restoreState);
        this.aiGenerate = useGeorefAiGenerate({
            exported: this.exportState.exported, step2PromptText: this.promptText,
            sidecarFile: this.dropzone.sidecarFile, aspectRatioId: this.exportState.aspectRatioId,
            outputBase: this.exportState.outputBase,
            isBusyExternal: computed(() =>
                this.exportState.exporting.value
                || this.restoreState.restoring.value
                || (this.vectorize?.vectorizing.value ?? false)
                || (this.pipeline?.running.value ?? false),
            ),
            isUnmounted: () => this.isUnmounted,
            onStagedRestored: (staged, filename) => {
                const r = this.restoreState;
                r.aspectWarning.value = Boolean(staged.aspect_warning);
                r.downscaledWarning.value = Boolean(staged.downscaled);
                r.alphaPreserved.value = Boolean(staged.alpha_preserved);
                r.lastRestoredRaster.value = {
                    rasterId: staged.raster_id, filename, sizeBytes: staged.size_bytes,
                    width: staged.width, height: staged.height, bandCount: staged.band_count,
                    alphaPreserved: r.alphaPreserved.value, aspectWarning: r.aspectWarning.value,
                    downscaledWarning: r.downscaledWarning.value, cachedBlob: null, sidecarFile: this.dropzone.sidecarFile.value,
                };
                r.restoreSummary.value = this.t('georef.restoreStagedSummary', { w: staged.width, h: staged.height });
            },
            onRawGenerated: (file) => { this.dropzone.editedFile.value = file; },
            message: this.message, t: this.t,
        });
        this.gridRestore = useGeorefGridRestore({
            outputBase: this.exportState.outputBase, blendMode: this.exportState.blendMode,
            activePresetId: this.activePromptPresetId as Ref<string>, isUnmounted: () => this.isUnmounted,
            onStagedMerged: (raster, summary) => {
                this.restoreState.lastRestoredRaster.value = raster;
                this.restoreState.restoreSummary.value = summary;
                this.restoreState.aspectWarning.value = false;
                this.restoreState.downscaledWarning.value = false;
                this.restoreState.alphaPreserved.value = raster.alphaPreserved;
            },
            message: this.message, t: this.t,
        });
        this.tiffSource = useGeorefTiffSource({
            outputBase: this.exportState.outputBase, gridCols: this.exportState.gridCols,
            gridRows: this.exportState.gridRows, overlapRatio: this.exportState.overlapRatio,
            onGridExported: (zipFile, manifest) => { this.gridRestore.setAutoManifest(zipFile, manifest); this.manualRasterSubMode.value = 'grid'; },
            isUnmounted: () => this.isUnmounted, message: this.message, t: this.t,
            onExtracted: (payload) => { this.exportState.setExtractedExport(payload); this.autoFillSidecar(payload.metaBlob, payload.baseName); },
        });
        this.vectorize = useGeorefVectorize({
            outputBase: this.exportState.outputBase, isUnmounted: () => this.isUnmounted,
            onVectorReady: (payload) => { this.hideExtentOverlay(); this.emit('restore-ready', payload); },
            message: this.message, t: this.t,
        });
        this.pipeline = useGeorefPipeline({
            sourceMode: this.tiffSource.sourceMode, tileTemplate: this.basemapSync.tileTemplate,
            activePreset: this.basemapSync.activePreset, bbox: this.exportState.bbox,
            hasExtent: this.exportState.hasExtent, maxEdge: this.exportState.maxEdge,
            aspectRatioId: this.exportState.aspectRatioId, isZoomUnsupported: this.exportState.isZoomUnsupported,
            localTifFile: this.tiffSource.localTifFile, localTifMaxEdge: this.tiffSource.localTifMaxEdge,
            outputBase: this.exportState.outputBase, gridCols: this.exportState.gridCols,
            gridRows: this.exportState.gridRows, overlapRatio: this.exportState.overlapRatio,
            blendMode: this.exportState.blendMode as Ref<string>, activePromptPresetId: this.activePromptPresetId,
            aiGenerate: this.aiGenerate, vectorize: this.vectorize,
            isBusyExternal: computed(() => this.exportState.exporting.value || this.restoreState.restoring.value || this.vectorize.vectorizing.value),
            isUnmounted: () => this.isUnmounted,
            onPipelineCompleted: (snap) => this.syncPipelineCompleted(snap),
            onLoadToMap: (payload) => { this.hideExtentOverlay(); this.emit('restore-ready', payload); },
            message: this.message, t: this.t,
        });
        this.init();
    }

    // ── 派生状态 ──

    public qualityTiers = computed(() => GEOREF_QUALITY_TIER_DEFS.map((i) => ({ value: i.value, label: this.t(i.labelKey) })));
    public localTifEdgeTiers = computed(() => GEOREF_LOCAL_TIF_TIER_DEFS.map((i) => ({ value: i.value, label: this.t(i.labelKey) })));
    public hasAutoProgressCard = computed(() =>
        this.pipeline.running.value || Boolean(this.pipeline.snapshot.value) || Boolean(this.pipeline.errorMessage.value),
    );
    public showAutoSetup = computed(() => !this.hasAutoProgressCard.value || this.autoParamsExpanded.value);
    public autoSteps = computed(() => buildGeorefAutoSteps({
        hasValidSource: this.pipeline.hasValidSource.value,
        hasValidEngine: this.pipeline.hasValidEngine.value,
        running: this.pipeline.running.value,
        completed: this.pipeline.snapshot.value?.state === 'completed',
        t: this.t,
    }));
    public autoParamSummary = computed(() => buildGeorefAutoParamSummary({
        sourceMode: this.tiffSource.sourceMode.value,
        basemapLabel: this.basemapSync.activePreset.value?.label || '',
        localTifName: this.tiffSource.localTifFile.value?.name || '',
        taskLabel: this.t(this.activePromptPreset.value.labelKey),
        engineLabel: this.pipeline.engineMode.value === 'custom' ? this.t('georef.aiChannelCustom') : this.t('georef.aiChannelPlatform'),
    }));
    public recommendedGooglePreset = computed(() => {
        const list = this.basemapSync.tilePresets.value;
        for (const id of ['imagery_gac_preset', 'imagery_google_preset', 'google_Backend_Proxy_preset']) {
            const match = list.find((preset) => preset.id === id);
            if (match) return match;
        }
        return list.find((preset) => isGoogleImageryPreset(preset)) ?? null;
    });
    public stepDone = computed(() => ({
        s1: Boolean(this.exportState.exported.value),
        s2: this.promptCopiedOnce.value,
        s3: Boolean(this.restoreState.lastRestoredRaster.value),
        s4: Boolean(this.vectorize.resultSummary.value?.featureCount),
    }));
    public steps = computed<Array<{ id: WizardStep; shortLabel: string; done: boolean }>>(() => [
        { id: 1, shortLabel: this.t('georef.step1Short'), done: this.stepDone.value.s1 },
        { id: 2, shortLabel: this.t('georef.step2Short'), done: this.stepDone.value.s2 },
        { id: 3, shortLabel: this.t('georef.step3Short'), done: this.stepDone.value.s3 },
        { id: 4, shortLabel: this.t('georef.step4Short'), done: this.stepDone.value.s4 },
    ]);
    public currentStepDone = computed(() => {
        const d = this.stepDone.value;
        const s = this.activeStep.value;
        return s === 1 ? d.s1 : s === 2 ? d.s2 : s === 3 ? d.s3 : d.s4;
    });
    public contextPills = computed(() => buildGeorefContextPills({
        exportedMeta: this.exportState.exported.value?.meta ?? null,
        aspectRatioId: this.exportState.aspectRatioId.value,
        sidecarReady: Boolean(this.dropzone.sidecarAutoFilled.value && this.dropzone.sidecarFile.value),
        hasStagedRaster: Boolean(this.restoreState.lastRestoredRaster.value),
        t: this.t,
    }));
    public hasContextPills = computed(() => this.contextPills.value.length > 0);
    public activePromptPreset = computed(() => resolveGeorefPromptPreset(this.activePromptPresetId.value));
    public availableStep3StagedRaster = computed<StagedVectorizeSource | null>(() => {
        const r = this.restoreState.lastRestoredRaster.value;
        return r ? { rasterId: r.rasterId, filename: r.filename, sizeBytes: r.sizeBytes, width: r.width, height: r.height } : null;
    });
    public activeGridPresetId = computed(() => getGridPresetId(this.exportState.gridCols.value, this.exportState.gridRows.value));
    public promptText = computed(() => buildGeorefPromptText({
        estimate: this.exportState.estimate.value, expectedSize: this.exportState.expectedSize.value,
        aspectRatioId: this.exportState.aspectRatioId.value, bbox: this.exportState.bbox,
        taskKey: this.activePromptPreset.value.taskKey, presetId: this.activePromptPresetId.value,
        gridCount: this.exportState.subCount.value, t: this.t,
    }));
    public sidecarAutoReadyTitle = computed(() => {
        const meta = this.exportState.exported.value?.meta;
        return meta ? this.t('georef.sidecarAutoReadyTitle', { w: meta.out_w, h: meta.out_h }) : this.t('georef.contextSidecarReady');
    });
    public sidecarAutoHint = computed(() => {
        const meta = this.exportState.exported.value?.meta;
        if (!meta) return '';
        const box = Array.isArray(meta.bbox_4326) && meta.bbox_4326.length === 4
            ? meta.bbox_4326.map((value) => formatMetric(value, 4)).join(', ') : '';
        return this.t('georef.sidecarAutoFilled', { w: meta.out_w, h: meta.out_h, box: box || '—' });
    });

    public canRestore = computed(() =>
        Boolean(this.dropzone.editedFile.value)
        && (this.restoreState.restoreMode.value === 'raster' || Boolean(this.dropzone.sidecarFile.value))
        && !this.exportState.exporting.value
        && !this.restoreState.restoring.value
        && !(this.pipeline?.running.value ?? false),
    );

    public isAiChannelActive = computed(() =>
        this.restoreState.restoreMode.value === 'raster' && this.aiGenerate.channel.value !== 'manual',
    );
    public isGridMergeActive = computed(() =>
        this.restoreState.restoreMode.value === 'raster' && this.aiGenerate.channel.value === 'manual' && this.manualRasterSubMode.value === 'grid',
    );
    public isFooterBusy = computed(() => {
        if (this.activeStep.value === 1) return this.tiffSource.sourceMode.value === 'localTif' ? this.tiffSource.extractingLocalTif.value : this.exportState.exporting.value;
        if (this.activeStep.value === 3) return this.isAiChannelActive.value ? this.aiGenerate.generating.value : this.isGridMergeActive.value ? this.gridRestore.merging.value : this.restoreState.restoring.value;
        if (this.activeStep.value === 4) return this.vectorize.vectorizing.value;
        return false;
    });
    public canRunFooterPrimary = computed(() => {
        const step = this.activeStep.value;
        if (step === 1) return this.tiffSource.sourceMode.value === 'localTif' ? this.tiffSource.canExtract.value : this.exportState.canExport.value;
        if (step === 2) return true;
        if (step === 3) return this.isAiChannelActive.value ? this.aiGenerate.canGenerate.value : this.isGridMergeActive.value ? this.gridRestore.canMerge.value : this.canRestore.value;
        return this.vectorize.canVectorize.value && !this.exportState.exporting.value && !(this.pipeline?.running.value ?? false) && !(this.aiGenerate?.generating.value ?? false);
    });
    public footerPrimaryLabel = computed(() => {
        const step = this.activeStep.value;
        if (step === 1) {
            if (this.exportState.isTiled.value) return this.t('georef.exportGridZipBtn', { count: this.exportState.subCount.value });
            if (this.tiffSource.sourceMode.value === 'localTif') {
                const mode = this.tiffSource.localTifExportMode.value;
                return mode === 'jsonOnly' ? this.t('georef.extractJsonOnlyBtn') : mode === 'zip' ? this.t('georef.convertTifZipBtn') : this.t('georef.convertTifPngBtn');
            }
            return this.exportState.exportFormat.value === 'zip' ? this.t('georef.exportBtnZip') : this.t('georef.exportBtn');
        }
        if (step === 2) return this.promptJustCopied.value ? this.t('georef.promptCopiedState') : this.t('georef.copyPrompt');
        if (step === 3) return this.isAiChannelActive.value ? this.t('georef.aiGenerateAndRestoreBtn') : this.isGridMergeActive.value ? this.t('georef.gridMergeBtn') : this.restoreState.restoreBtnLabel.value;
        return this.t('georef.vectorizeBtn');
    });
    public footerStatusText = computed(() => {
        const step = this.activeStep.value;
        if (step === 1) {
            if (this.tiffSource.sourceMode.value === 'localTif') {
                return this.tiffSource.extractingLocalTif.value ? this.tiffSource.localTifProgressText.value : (this.tiffSource.summaryText.value || this.t('georef.quotaFree'));
            }
            if (this.exportState.exporting.value) return this.exportState.progressText.value;
            return this.exportState.hasExtent.value ? this.t('georef.quotaFree') : this.t('georef.extentHint');
        }
        if (step === 2) return this.t('georef.footStep2Ready', { preset: this.t(this.activePromptPreset.value.labelKey) });
        if (step === 3) {
            if (this.isAiChannelActive.value) return this.aiGenerate.statusText.value;
            if (this.restoreState.restoring.value) return this.exportState.progressText.value;
            if (this.restoreState.lastRestoredRaster.value) return this.t('georef.stagedReadyMeta');
            return this.canRestore.value ? this.t('georef.footStep3Ready') : this.t('georef.footStep3NeedFile');
        }
        if (this.vectorize.vectorizing.value) return this.vectorize.progressText.value;
        return this.vectorize.canVectorize.value ? this.t('georef.footStep4Ready') : this.t('georef.footStep4NeedSource');
    });

    // ── 方法（全部箭头函数类字段，满足 Vue 模板绑定与 CheckVueParadigm） ──

    public restoreModeIcon = (mode: GeorefRestoreMode) => (mode === 'model3d' ? Box : Layers);
    public aspectRatioPreviewStyle = (id: GeorefAspectRatioId) => GEOREF_RATIO_PREVIEW_BOXES[id];

    public setStudioMode = (mode: StudioMode): void => {
        this.studioMode.value = mode;
        if (mode === 'manual' && this.activeStep.value === 4) {
            this.syncStep3StagedIntoStep4();
        }
        void nextTick(() => {
            this.bodyScrollRef.value?.scrollTo?.({ top: 0, behavior: 'smooth' });
        });
    };

    public selectOneClickPreset = (id: GeorefPromptPresetId): void => {
        this.activePromptPresetId.value = id;
    };

    public toggleAutoParams = (): void => {
        this.autoParamsExpanded.value = !this.autoParamsExpanded.value;
    };

    public jumpToAutoStep = (step: 1 | 2 | 3): void => {
        this.autoParamsExpanded.value = true;
        void nextTick(() => {
            if (typeof document === 'undefined') return;
            document.getElementById(`georef-auto-step-${step}`)?.scrollIntoView?.({
                behavior: 'smooth',
                block: 'nearest',
            });
        });
    };

    public togglePromptExpanded = (): void => {
        this.promptExpanded.value = !this.promptExpanded.value;
    };

    private markPromptCopied(): void {
        this.promptCopiedOnce.value = true;
        this.promptJustCopied.value = true;
        if (this.copyFeedbackTimer !== null) clearTimeout(this.copyFeedbackTimer);
        this.copyFeedbackTimer = setTimeout(() => {
            this.copyFeedbackTimer = null;
            this.promptJustCopied.value = false;
        }, COPY_FEEDBACK_MS);
    }

    public selectPromptPreset = async (id: GeorefPromptPresetId): Promise<void> => {
        this.activePromptPresetId.value = id;
        await copyToClipboard(this.promptText.value);
        this.markPromptCopied();
        this.message.success(this.t('georef.promptPresetCopied'));
    };

    public copyPrompt = async (): Promise<void> => {
        await copyToClipboard(this.promptText.value);
        this.markPromptCopied();
        this.message.success(this.t('georef.promptCopied'));
    };

    private syncStep3StagedIntoStep4(): void {
        const staged = this.availableStep3StagedRaster.value;
        if (!staged) return;
        const currentId = this.vectorize.stagedRaster.value?.rasterId;
        if (currentId === staged.rasterId) return;
        if (currentId && currentId !== staged.rasterId) {
            this.dismissedStagedRasterId = '';
            this.vectorize.loadFromStagedRaster(staged);
            return;
        }
        if (!this.vectorize.imageFile.value && this.dismissedStagedRasterId !== staged.rasterId) {
            this.vectorize.loadFromStagedRaster(staged);
        }
    }

    public reuseStep3StagedRaster = (): void => {
        const staged = this.availableStep3StagedRaster.value;
        if (!staged) return;
        this.dismissedStagedRasterId = '';
        this.vectorize.loadFromStagedRaster(staged);
    };

    public onDismissStagedRaster = (): void => {
        this.dismissedStagedRasterId = this.restoreState.lastRestoredRaster.value?.rasterId || '';
        if (this.vectorize.stagedRaster.value) {
            this.vectorize.clearStagedRaster();
        }
    };

    public jumpToStep = (step: WizardStep): void => {
        this.activeStep.value = step;
        if (step === 4) this.syncStep3StagedIntoStep4();
        void nextTick(() => {
            this.bodyScrollRef.value?.scrollTo?.({ top: 0, behavior: 'smooth' });
        });
    };

    public prevStep = (): void => {
        if (this.activeStep.value > 1) this.jumpToStep((this.activeStep.value - 1) as WizardStep);
    };

    public nextStep = (): void => {
        if (this.activeStep.value < 4) this.jumpToStep((this.activeStep.value + 1) as WizardStep);
    };

    public onStepKeydown = (event: KeyboardEvent): void => {
        const cur = this.activeStep.value;
        let next: WizardStep | null = null;
        if (event.key === 'ArrowRight') next = (cur === 4 ? 1 : cur + 1) as WizardStep;
        else if (event.key === 'ArrowLeft') next = (cur === 1 ? 4 : cur - 1) as WizardStep;
        else if (event.key === 'Home') next = 1;
        else if (event.key === 'End') next = 4;
        if (!next) return;
        event.preventDefault();
        this.jumpToStep(next);
        void nextTick(() => {
            if (typeof document !== 'undefined') document.getElementById(`georef-tab-${next}`)?.focus?.();
        });
    };

    public continueToVectorize = (): void => {
        if (!this.availableStep3StagedRaster.value) return;
        this.studioMode.value = 'manual';
        this.reuseStep3StagedRaster();
        this.jumpToStep(4);
    };

    public handleFooterPrimary = (): void => {
        const step = this.activeStep.value;
        if (step === 1) {
            if (this.tiffSource.sourceMode.value === 'localTif') void this.tiffSource.extractFromLocalTif();
            else void this.exportState.exportPng();
            return;
        }
        if (step === 2) { void this.copyPrompt(); return; }
        if (step === 3) {
            if (this.isAiChannelActive.value) void this.aiGenerate.generateAndRestore();
            else if (this.isGridMergeActive.value) void this.gridRestore.executeMerge();
            else void this.restoreState.restoreTif();
            return;
        }
        void this.vectorize.executeVectorize();
    };

    /** 重建或矢量化结果上屏后自动收起范围框（保留步骤 1 选区参数供复用） */
    public hideExtentOverlay = (): void => {
        this.extentPickerRef.value?.hideOverlay?.();
    };

    public openAiGuidedGeoref = (): void => {
        const b = this.exportState.bbox;
        const ext = this.exportState.hasExtent.value ? `${b.minLon.toFixed(4)},${b.minLat.toFixed(4)},${b.maxLon.toFixed(4)},${b.maxLat.toFixed(4)}` : '';
        const base = this.t('georef.aiGuidedPromptTemplate', { preset: this.t(this.activePromptPreset.value.labelKey), extent: ext || this.t('georef.aiGuidedExtentCurrent') });
        const prompt = this.pipeline.canResume.value ? `${base} ${this.t('georef.aiGuidedPromptResumeHint', { stage: this.pipeline.resumeFromStageLabel.value })}` : base;
        const cs = useChatStore();
        cs.requestPrompt(prompt);
        cs.requestOpenChat();
    };

    public close = (): void => {
        this.emit('close');
    };

    public switchToGoogleBasemap = async (): Promise<void> => {
        const target = this.recommendedGooglePreset.value;
        if (!target) return;
        await this.basemapSync.onPresetChange(target.id);
    };

    // ── 兼容 basemapPanelBinding.test.ts 的原型转发钩子 ──

    protected bindBasemapSync(): void {
        bindBasemapSyncHost(this as unknown as Parameters<typeof bindBasemapSyncHost>[0]);
    }

    protected async pushBasemapToMap(id: string): Promise<void> {
        await pushBasemapToMapHost(this as unknown as Parameters<typeof pushBasemapToMapHost>[0], id);
    }

    private syncPipelineCompleted(snap: GeorefPipelineSnapshot): void {
        const res = snap.result;
        if (!res?.staged) return;
        const base = this.exportState.outputBase.value || res.staged.filename.replace(/\.[^.]+$/, '');
        if (res.metadata) this.autoFillSidecar(metadataToBlob(res.metadata), base);
        const r = this.restoreState;
        r.aspectWarning.value = Boolean(res.staged.aspect_warning);
        r.downscaledWarning.value = Boolean(res.staged.downscaled);
        r.alphaPreserved.value = Boolean(res.staged.alpha_preserved);
        r.lastRestoredRaster.value = {
            rasterId: res.staged.raster_id, sizeBytes: res.staged.size_bytes,
            filename: this.exportState.outputBase.value ? `${this.exportState.outputBase.value}.tif` : res.staged.filename,
            width: res.staged.width, height: res.staged.height, bandCount: res.staged.band_count,
            alphaPreserved: r.alphaPreserved.value, aspectWarning: r.aspectWarning.value,
            downscaledWarning: r.downscaledWarning.value, cachedBlob: null, sidecarFile: this.dropzone.sidecarFile.value,
        };
        this.aiGenerate.lastGeneration.value = {
            previewDataUrl: snap.ai_preview_data_url, width: res.staged.width, height: res.staged.height,
            sizeBytes: res.staged.size_bytes, mimeType: 'image/png', protocolUsed: res.protocol_used,
            textNote: res.text_note || '', restored: true, rasterId: res.staged.raster_id, rawBlob: null, filenameStem: base,
        };
    }

    private autoFillSidecar(metaBlob: Blob, base: string): void {
        if (!this.dropzone.sidecarFile.value || this.dropzone.sidecarAutoFilled.value) {
            this.dropzone.sidecarFile.value = new File([metaBlob], `${base}.georef.json`, { type: 'application/json' });
            this.dropzone.sidecarAutoFilled.value = true;
            this.vectorize.syncAutoSidecar(this.dropzone.sidecarFile.value);
        }
    }

    private revokePreviewUrl(): void {
        if (
            this.editedImagePreviewUrl.value
            && typeof URL !== 'undefined'
            && typeof URL.revokeObjectURL === 'function'
        ) {
            URL.revokeObjectURL(this.editedImagePreviewUrl.value);
        }
        this.editedImagePreviewUrl.value = '';
    }

    private init(): void {
        this.basemapSync.setupWatchers();

        watch(
            () => [
                this.exportState.bbox.minLon, this.exportState.bbox.minLat,
                this.exportState.bbox.maxLon, this.exportState.bbox.maxLat,
                this.exportState.maxEdge.value,
            ],
            () => this.exportState.scheduleEstimate(),
        );

        watch(this.dropzone.sidecarFile, (file) => {
            if (this.dropzone.sidecarAutoFilled.value) this.vectorize.syncAutoSidecar(file);
        });

        watch(
            () => [this.dropzone.editedFile.value, this.restoreState.restoreMode.value] as const,
            ([file, mode]) => {
                this.revokePreviewUrl();
                if (file && mode === 'raster' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    this.editedImagePreviewUrl.value = URL.createObjectURL(file);
                }
            },
        );

        watch(
            this.activePromptPresetId,
            (presetId) => this.vectorize.applyPromptPresetDefaults(presetId),
            { immediate: true },
        );

        watch(
            () => [this.pipeline.running.value, this.pipeline.snapshot.value?.state] as const,
            ([isRunning, state], [wasRunning]) => {
                if ((isRunning && !wasRunning) || state === 'completed') {
                    this.autoParamsExpanded.value = false;
                    void nextTick(() => this.bodyScrollRef.value?.scrollTo?.({ top: 0, behavior: 'smooth' }));
                } else if (state === 'failed' || state === 'cancelled') {
                    this.autoParamsExpanded.value = true;
                }
            },
        );

        watch(this.restoreState.lastRestoredRaster, (restored) => {
            if (!restored) return;
            if (this.dismissedStagedRasterId && this.dismissedStagedRasterId !== restored.rasterId) {
                this.dismissedStagedRasterId = '';
            }
            if (this.activeStep.value === 4) this.syncStep3StagedIntoStep4();
        });

        onMounted(async () => {
            void this.aiGenerate.loadPlatformConfig();
            void this.pipeline.recoverSavedJob();
            const tokens: any = await loadRuntimeMapTokens();
            if (this.isUnmounted) return;
            this.basemapSync.refreshLayerConfigs(tokens?.tiandituTk, tokens?.ovitalTdtkey, tokens?.henuArcgisToken);
            this.exportState.scheduleEstimate(0);
        });

        onBeforeUnmount(() => {
            this.isUnmounted = true;
            if (this.copyFeedbackTimer !== null) {
                clearTimeout(this.copyFeedbackTimer);
                this.copyFeedbackTimer = null;
            }
            this.revokePreviewUrl();
            this.pipeline.dispose();
            this.aiGenerate.dispose();
            this.exportState.dispose();
            this.basemapSync.dispose();
            this.vectorize.dispose();
        });
    }
}
