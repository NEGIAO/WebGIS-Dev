/**
 * 功能名称：TOC 图层上传区与共享资源卡片组件（TOCUploadAndSharedSection）
 * 说    明：自 TOCPanel 拆出的高内聚子区块，负责本地文件/文件夹拖拽及点击上传、
 *           源坐标系预设与自定义 EPSG、导入进度展示以及服务端共享资源目录扫描/加载。
 */
import { computed, defineComponent, ref, type ExtractPropTypes, type PropType, type SetupContext } from 'vue';
import { AlertTriangle, FolderOpen, Info, Loader2, RefreshCw, Share2, Upload } from '@lucide/vue';
import { useMessage } from '@common/shell/useMessage';
import { useLocale } from '@common/app/useLocale';
import { useGisLoader } from '@common/data-import/useGisLoader';
import { useImportActivity } from '@common/data-import/useImportActivity';
import { useGisDropZone } from '@common/data-import/useGisDropZone';
import {
    BASIC_CRS_PRESETS,
    listBeijing1954Presets,
    listCgcs2000Presets,
    listUtmPresets,
    listXian1980Presets,
} from '@common/data-import/crs/crsPresets';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import AccordionCard from '@common/ui/AccordionCard.vue';
import SharedResourceTreeItem from '@common/layer-tree/components/SharedResourceTreeItem.vue';
import { useFileUpload, MAX_FILE_SIZE_MB } from '../composables/useFileUpload';
import { LARGE_FILE_WARN_BYTES } from '@common/data-import/largeFileConfirm';
import { useSharedResources } from '../composables/useSharedResources';

/** 大体积提醒阈值（MB）：≥ 该值弹出确认卡片；≥ MAX_FILE_SIZE_MB 标记为高危 */
const LARGE_FILE_WARN_MB = Math.round(LARGE_FILE_WARN_BYTES / (1024 * 1024));

type EmitsType = ['upload-data'];

const propDefine = {
	uploadProgress: { type: Object as PropType<any>, default: () => ({ phase: 'idle' }) },
} as const;

export type TOCUploadAndSharedSectionProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
	name: 'TOCUploadAndSharedSection',
	components: {
		AccordionCard,
		AlertTriangle,
		FolderOpen,
		Info,
		Loader2,
		RefreshCw,
		Share2,
		SharedResourceTreeItem,
		ThemedSelect,
		Upload,
	},
	props: propDefine,
	emits: ['upload-data'],
	setup(props, ctx) {
		return new Instance(props, ctx);
	},
});

export class Instance {
    public importActivity = useImportActivity();
	public readonly MAX_FILE_SIZE_MB = MAX_FILE_SIZE_MB;
	public readonly LARGE_FILE_WARN_MB = LARGE_FILE_WARN_MB;

	public emit!: SetupContext<EmitsType>['emit'];
	public t!: (key: string, params?: Record<string, any>) => string;
	public fileInputRef = ref<HTMLInputElement | null>(null);
	public folderInputRef = ref<HTMLInputElement | null>(null);

	/** 导入源坐标系：预设下拉 + 自定义 EPSG 输入（自定义优先，留空则用下拉） */
	public importCrsPreset = ref('');
	public importCrsCustom = ref('');
	public basicCrsPresets = BASIC_CRS_PRESETS;
	public cgcs2000CrsPresets = listCgcs2000Presets(3);
	public cgcs2000ZoneCrsPresets = listCgcs2000Presets(3, true);
	public cgcs2000SixCrsPresets = listCgcs2000Presets(6);
	public xian80CrsPresets = listXian1980Presets(3);
	public beijing54CrsPresets = listBeijing1954Presets(3);
	public utmCrsPresets = listUtmPresets({ zoneFrom: 43, zoneTo: 53 });

	public importCrsOverride = computed(() => String(this.importCrsCustom.value || '').trim() || this.importCrsPreset.value);

	/** 图层页签下「上传图层」与「共享资源」默认折叠，仅保留「图层目录」始终展开 */
	public isUploadOpen = ref(false);
	public isSharedOpen = ref(false);
	public sharedResourceCount = computed(() =>
		Array.isArray(this.sharedLoader.resources?.value) ? this.sharedLoader.resources.value.length : 0
	);

	public toggleUploadOpen = (): void => {
		this.isUploadOpen.value = !this.isUploadOpen.value;
	};

	public toggleSharedOpen = (): void => {
		this.onSharedOpenChange(!this.isSharedOpen.value);
	};

	/** 展开共享资源时若尚未扫描则自动触发加载，省去二次「加载资源」点击 */
	public onSharedOpenChange = (open: boolean): void => {
		this.isSharedOpen.value = open;
		if (
			open &&
			!this.lastScanAttempted.value &&
			!this.sharedLoader.isScanning.value &&
			!this.sharedLoader.hasResources.value
		) {
			void this.scanSharedResources();
		}
	};

	/** 拖文件到折叠态上传卡片上时自动展开投放区，确保拖拽零阻断（非文件拖拽不展开） */
	public handleCollapsedDragEnter = (event: DragEvent): void => {
		const transfer = event.dataTransfer;
		const hasFilePayload =
			Array.from(transfer?.types || []).includes('Files') ||
			Boolean(transfer?.files?.length) ||
			Array.from(transfer?.items || []).some((item) => item?.kind === 'file');
		if (!hasFilePayload) return;
		this.isUploadOpen.value = true;
		this.handleUploadDragEnter(event);
	};

	// ── 文件上传能力（显式赋值，零 Object.assign） ──
	public uploadProgressView: ReturnType<typeof useFileUpload>['uploadProgressView'];
	public shouldShowUploadProgress: ReturnType<typeof useFileUpload>['shouldShowUploadProgress'];
	public uploadProgressPercent: ReturnType<typeof useFileUpload>['uploadProgressPercent'];
	public uploadProgressLabel: ReturnType<typeof useFileUpload>['uploadProgressLabel'];
	public triggerFileUpload: ReturnType<typeof useFileUpload>['triggerFileUpload'];
	public triggerFolderUpload: ReturnType<typeof useFileUpload>['triggerFolderUpload'];
	public handleFileUpload: ReturnType<typeof useFileUpload>['handleFileUpload'];
	public handleDirectoryUpload: ReturnType<typeof useFileUpload>['handleDirectoryUpload'];

	// ── 共享资源能力（显式赋值，零 Object.assign） ──
	public sharedLoader: ReturnType<typeof useSharedResources>['sharedLoader'];
	public lastScanAttempted: ReturnType<typeof useSharedResources>['lastScanAttempted'];
	public scanSharedResources: ReturnType<typeof useSharedResources>['scanSharedResources'];
	public loadSharedResource: ReturnType<typeof useSharedResources>['loadSharedResource'];

	// ── 拖拽上传区（useGisDropZone） ──
	public isUploadDragging: ReturnType<typeof useGisDropZone>['isDragging'];
	public handleUploadDragEnter: ReturnType<typeof useGisDropZone>['handleDragEnter'];
	public handleUploadDragOver: ReturnType<typeof useGisDropZone>['handleDragOver'];
	public handleUploadDragLeave: ReturnType<typeof useGisDropZone>['handleDragLeave'];
	public handleUploadDrop: ReturnType<typeof useGisDropZone>['handleDrop'];

	private message: ReturnType<typeof useMessage>;
	private gisLoader: ReturnType<typeof useGisLoader>;

	constructor(
		private props: TOCUploadAndSharedSectionProps,
		private ctx: SetupContext<EmitsType>
	) {
		this.emit = this.ctx.emit;
		this.message = useMessage();
		const { t } = useLocale();
		this.t = t;
		this.gisLoader = useGisLoader();

		const fileUpload = useFileUpload({
			t,
			message: this.message,
			emit: this.ctx.emit,
			props: this.props,
			getGisLoader: () => this.gisLoader,
			getFileInputRef: () => this.fileInputRef.value,
			getFolderInputRef: () => this.folderInputRef.value,
			getOverrideCrs: () => this.importCrsOverride.value,
		});
		this.uploadProgressView = fileUpload.uploadProgressView;
		this.shouldShowUploadProgress = fileUpload.shouldShowUploadProgress;
		this.uploadProgressPercent = fileUpload.uploadProgressPercent;
		this.uploadProgressLabel = fileUpload.uploadProgressLabel;
		this.triggerFileUpload = fileUpload.triggerFileUpload;
		this.triggerFolderUpload = fileUpload.triggerFolderUpload;
		this.handleFileUpload = fileUpload.handleFileUpload;
		this.handleDirectoryUpload = fileUpload.handleDirectoryUpload;

		const sharedResources = useSharedResources({
			t,
			message: this.message,
			emit: this.ctx.emit,
			getGisLoader: () => this.gisLoader,
		});
		this.sharedLoader = sharedResources.sharedLoader;
		this.lastScanAttempted = sharedResources.lastScanAttempted;
		this.scanSharedResources = sharedResources.scanSharedResources;
		this.loadSharedResource = sharedResources.loadSharedResource;

		const dropZone = useGisDropZone({
			onUpload: (payload: any) => this.ctx.emit('upload-data', payload),
			getOverrideCrs: () => this.importCrsOverride.value,
		});
		this.isUploadDragging = dropZone.isDragging;
		this.handleUploadDragEnter = dropZone.handleDragEnter;
		this.handleUploadDragOver = dropZone.handleDragOver;
		this.handleUploadDragLeave = dropZone.handleDragLeave;
		this.handleUploadDrop = dropZone.handleDrop;
	}
}
