/**
 * ExtentPicker.ts — 地图范围框选组件逻辑层
 *
 * 采用视图层（ExtentPicker.vue）与逻辑层（ExtentPicker.ts）分离范式。
 * 完全自包含的框选组件，内置 DragBox 交互、红色预览、蓝色覆盖层。
 * 通过 provide('olMap') 自动获取地图实例，无需传入 props。
 */
import {
    computed,
    defineComponent,
    inject,
    onUnmounted,
    ref,
    watch,
    type ExtractPropTypes,
    type PropType,
    type Ref,
    type SetupContext,
} from 'vue';
import type OlMap from 'ol/Map';
import type Geometry from 'ol/geom/Geometry';
import { fromExtent as polygonFromExtent } from 'ol/geom/Polygon';
import MultiLineString from 'ol/geom/MultiLineString';
import Point from 'ol/geom/Point';
import { fromLonLat, toLonLat } from 'ol/proj';
import DragBox, { type DragBoxEvent } from 'ol/interaction/DragBox';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import { Fill, Stroke, Style, Text } from 'ol/style';
import { BoxSelect, CircleCheck, Crosshair, Eraser, Eye, EyeOff, FolderTree, Loader2, Upload } from '@lucide/vue';
import { formatCoordinateValue } from '@common/map-view/coordinateFormatter';
import { useLocale } from '@common/app/useLocale';
import { useMessage } from '@common/shell/useMessage';
import {
    computeAnchoredAspectExtent,
    fitCenteredAspectExtent,
    type Extent3857,
} from '@common/data-import/utils/georefAspectRatio';
import {
    EXTENT_FILE_ACCEPT,
    ExtentFileError,
    insetExtent,
    readExtentFromFile,
    type ExtentSourceKind,
    type ExtentTocSource,
} from '@common/data-import/utils/extentFromFile';
import {
    computeExtentMetrics,
    formatExtentKm,
    trimExtentNumber,
} from '@common/data-import/utils/extentMetrics';
import {
    buildCornerBracketCoords,
    computeAdaptiveCornerLength,
    formatExtentFrameLabel,
    resolveExtentFramePalette,
    type ExtentFramePalette,
} from '@common/data-import/utils/extentFrameStyle';
import CesiumExtentPicker from './CesiumExtentPicker.vue';
import {
    hasExtentSourceReader,
    readRegisteredExtentSources,
} from '@common/data-import/utils/extentSourceRegistry';

interface CesiumPickerBridge {
    getViewer: () => any;
    getCesium: () => any;
}
import {
    buildExtentSourcesFromMap,
    lastExtentDiagnostics,
} from '@common/data-import/utils/extentFromLayers';

type ExtentChangePayload = {
    extent: [number, number, number, number];
    crs: 'EPSG:4326';
};

export type { ExtentSourceKind, ExtentTocSource };

type EmitsType = {
    'extent-change': [payload: ExtentChangePayload];
    'extent-clear': [];
    /** 范围来源变化，便于调用方做差异化提示（如「来自边界文件」） */
    'extent-source': [source: ExtentSourceKind];
    /** 地图覆盖层显隐状态变化（不影响已选 bbox 数值） */
    'update:overlay-visible': [visible: boolean];
};

const propDefine = {
    /** 框选完成后是否保留蓝色覆盖层（默认 true，所有场景都显示） */
    showOverlay: {
        type: Boolean,
        default: true,
    },
    /** 所属面板/步骤当前是否处于可见激活态；切为 false 时取消拾取并暂隐覆盖层（保留 bbox） */
    active: {
        type: Boolean,
        default: true,
    },
    /** 按钮禁用状态 */
    disabled: {
        type: Boolean,
        default: false,
    },
    /** 锁定 EPSG:3857 框选宽高比（width / height）；null 或非正数表示自由框选 */
    aspectRatio: {
        type: Number as PropType<number | null>,
        default: null,
    },
    /**
     * 「当前视图」在未锁定宽高比时采用的兜底比例（默认 1:1）。
     *
     * 取视图四至往往得到一个与目标产物比例无关的矩形，用户既看不出「将要处理哪里」，
     * 也容易在后续按比例导出时被二次裁剪。默认按 1:1 内接取范围并**总是绘制**覆盖层。
     *
     * 传 `null` 表示**保留视图自身比例、四边向内缩一圈（92%）**，适用于「所见即所下」
     * 的瓦片下载场景：既贴合用户看到的范围，又不让选区贴死视口边缘被侧栏/控件压住。
     */
    currentViewAspectRatio: {
        type: Number as PropType<number | null>,
        default: 1,
    },
    /** 是否显示「上传文件」入口（默认显示） */
    allowFile: {
        type: Boolean,
        default: true,
    },
    /** 是否显示「从 TOC 选择」入口（需同时传入 tocExtentSources 才有候选） */
    allowToc: {
        type: Boolean,
        default: true,
    },
    /** TOC 面图层候选，由能访问图层树的一侧注入；为空则不渲染该入口 */
    tocExtentSources: {
        type: Array as PropType<ExtentTocSource[]>,
        default: () => [],
    },
    /** 可选分幅预览网格列数（>1 时在选区覆盖层内绘制虚线切分线） */
    gridCols: { type: Number, default: 1 },
    /** 可选分幅预览网格行数（>1 时在选区覆盖层内绘制虚线切分线） */
    gridRows: { type: Number, default: 1 },
} as const;

export type ExtentPickerProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'ExtentPicker',
    components: {
        BoxSelect,
        CesiumExtentPicker,
        CircleCheck,
        Crosshair,
        Eraser,
        Eye,
        EyeOff,
        FolderTree,
        Loader2,
        Upload,
    },
    props: propDefine,
    emits: ['extent-change', 'extent-clear', 'extent-source', 'update:overlay-visible'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public t: (key: string, params?: Record<string, any>) => string;
    private message: ReturnType<typeof useMessage>;

    // ========== 内部状态 ==========
    public picking = ref(false);
    public hasExtent = ref(false);
    /** 地图蓝色覆盖层是否可见（与 bbox 数值解耦：隐藏不清空范围） */
    public overlayVisible = ref(true);
    public extentLabel = ref('');
    /** 当前范围的来源，用于提示区区分「框选」与「来自文件/图层」 */
    public sourceKind = ref<ExtentSourceKind>('draw');
    /** 文件解析中（禁用入口，避免重复触发） */
    public fileBusy = ref(false);
    /** 拖拽悬停高亮 */
    public dragging = ref(false);
    /** 当前范围（4326，响应式）：供跨度/尺寸实时预览消费 */
    public extent4326 = ref<[number, number, number, number] | null>(null);
    private currentExtent: [number, number, number, number] | null = null;
    private currentExtent3857: Extent3857 | null = null;

    // ========== 范围度量（跨度 / 近似尺寸 / 比例缩略框） ==========

    public extentMetrics = computed(() => computeExtentMetrics(this.extent4326.value));

    /** 跨度文案：如「跨度 0.0163° × 0.0084°」 */
    public spanText = computed(() => {
        const { valid, dxDeg, dyDeg } = this.extentMetrics.value;
        if (!valid) return '';
        return this.t('extent.spanDegree', {
            dx: trimExtentNumber(dxDeg),
            dy: trimExtentNumber(dyDeg),
        });
    });

    /** 近似地面尺寸：如「约 1.49 km × 0.93 km」 */
    public sizeText = computed(() => {
        const { valid, widthKm, heightKm } = this.extentMetrics.value;
        if (!valid) return '';
        return this.t('extent.approxSize', {
            w: formatExtentKm(widthKm),
            h: formatExtentKm(heightKm),
        });
    });

    /** 缩略框尺寸：按真实宽高比缩放，让用户一眼看出是扁是方 */
    public previewStyle = computed(() => ({
        width: `${this.extentMetrics.value.previewWidthPx}px`,
        height: `${this.extentMetrics.value.previewHeightPx}px`,
    }));

    // ========== 注入地图实例 ==========
    private olMapRef: Ref<any> | null = inject<Ref<any> | null>('olMap', null);
    private activeMapEngineRef: Ref<string> | null = inject<Ref<string> | null>('activeMapEngine', null);
    private cesiumPickerBridge: CesiumPickerBridge | null = inject<CesiumPickerBridge | null>('cesiumPickerBridge', null);
    public cesiumPickerRef = ref<any>(null);
    /** 当前处于 3D Cesium 视图且宿主已提供三维桥时，自动委派给 CesiumExtentPicker */
    public useCesiumPicker = computed<boolean>(
        () => this.activeMapEngineRef?.value === 'cesium' && Boolean(this.cesiumPickerBridge),
    );
    public getCesiumViewer = () => this.cesiumPickerBridge?.getViewer?.() ?? null;
    public getCesiumNamespace = () => this.cesiumPickerBridge?.getCesium?.() ?? null;
    public activeEnabled = computed<boolean>(() => this.props.active);
    public disabledEnabled = computed<boolean>(() => this.props.disabled);
    public aspectRatioProp = computed<number | null>(() => this.props.aspectRatio);
    public currentViewAspectRatioProp = computed<number | null>(() => this.props.currentViewAspectRatio);
    public allowFileEnabled = computed<boolean>(() => this.props.allowFile);
    public allowTocEnabled = computed<boolean>(() => this.props.allowToc);
    public tocExtentSourcesProp = computed<ExtentTocSource[]>(() => this.props.tocExtentSources || []);

    /**
     * app 层注入的候选读取器。
     *
     * 面板位于 common 域，不能直接读 ol 域图层树；由 HomeView 侧的
     * `useHomeEngineSwitch` provide。**是函数而非列表**：展开时实时调用，
     * 才能反映当前图层增删改（列表缓存会在 setup 时序/图层变更时变陈旧）。
     */
    private tocSourceLoader = inject<(() => Promise<ExtentTocSource[]> | ExtentTocSource[]) | null>(
        'extentTocSources',
        null,
    );

    /** 展开时实时读取到的候选 */
    public tocCandidates = ref<ExtentTocSource[]>([]);
    /**
     * 是否已接线：自己枚举这条路径恒可用，故只要拿到地图就算接线。
     *
     * 必须是自有 computed 字段，不能是类原型 getter：class 实例作 setup 返回值时，
     * Vue 模板只解析自有属性，原型 getter 会被判为「未定义」并让空态永远显示「未接线」。
     */
    public tocWired = computed<boolean>(
        () => Boolean(this.tocSourceLoader) || hasExtentSourceReader() || Boolean(this.getMap()),
    );
    public tocLoading = ref(false);
    /** 空态诊断：把「为什么没有候选」直接显示在界面上，不依赖控制台 */
    public tocDiag = ref<{
        hasMap: boolean;
        mapLayers: number;
        managed: number;
        noExtent: number;
        noBbox: number;
    }>({
        hasMap: false,
        mapLayers: 0,
        managed: 0,
        noExtent: 0,
        noBbox: 0,
    });

    // ========== OL 交互实例（非响应式） ==========
    private dragBoxInteraction: DragBox | null = null;
    private detachPickEscape: (() => void) | null = null;
    private dragStartCoord: [number, number] | null = null;
    private constrainedDragExtent: Extent3857 | null = null;
    private previewLayer: VectorLayer<VectorSource> | null = null;
    private previewSource: VectorSource | null = null;
    private overlayLayer: VectorLayer<VectorSource> | null = null;
    private overlaySource: VectorSource | null = null;

    // ========== 样式缓存（按主题色板与几何快照失效，零逐帧 getComputedStyle，零硬编码 hex） ==========
    private cachedThemeAttr = '';
    private cachedPaletteKey = '';
    private cachedPalette: ExtentFramePalette | null = null;
    private cachedPreviewStyles: Style[] | null = null;
    private cachedOverlayBaseStyles: Style[] | null = null;
    private cachedOverlayFrameKey = '';
    private cachedOverlayFrameStyles: Style[] | null = null;

    constructor(
        private props: ExtentPickerProps,
        private ctx: SetupContext<EmitsType>,
    ) {
        const { t } = useLocale();
        this.t = t;
        this.message = useMessage();

        // 当外部切换锁定比例且当前已有选区时，原地保持面积重算选区并高亮显示
        watch(
            () => this.props.aspectRatio,
            (nextRatio) => {
                if (!this.hasExtent.value || !this.currentExtent3857) return;
                if (!nextRatio || !Number.isFinite(nextRatio) || nextRatio <= 0) return;
                const refit = fitCenteredAspectExtent(this.currentExtent3857, nextRatio, 'preserve-area');
                this.commitExtent3857(refit, this.props.showOverlay);
            },
        );

        // 面板切换/收起/向导切步时：取消未完成框选并暂隐覆盖层，保留 bbox 与用户显隐记忆
        watch(
            () => this.props.active,
            (nextActive) => {
                if (!nextActive && this.picking.value) this.cleanupInteraction();
                this.syncOverlayVisibility();
            },
        );

        watch(
            () => this.props.showOverlay,
            () => this.syncOverlayVisibility(),
        );

        watch(
            () => [this.props.gridCols, this.props.gridRows] as const,
            () => {
                this.cachedOverlayFrameKey = '';
                this.overlayLayer?.changed?.();
                this.getMap()?.render?.();
            },
        );

        // 从 OL 切到 Cesium 时清理隐藏画布上的旧选区交互与覆盖层，避免残留幽灵框
        watch(
            this.useCesiumPicker,
            (isCesium) => {
                if (isCesium) {
                    this.cleanupInteraction();
                    this.clearOverlayLayer();
                    this.hasExtent.value = false;
                    this.extentLabel.value = '';
                    this.extent4326.value = null;
                    this.currentExtent = null;
                    this.currentExtent3857 = null;
                    this.tocOpen.value = false;
                    this.dragging.value = false;
                    this.overlayVisible.value = true;
                }
            },
        );

        // ========== 生命周期清理 ==========
        onUnmounted(() => {
            this.cleanupInteraction();
            this.clearOverlayLayer();
            this.currentExtent = null;
            this.currentExtent3857 = null;
        });
    }

    public get disabled() {
        return this.props.disabled;
    }

    public showOverlayEnabled = computed<boolean>(() => this.props.showOverlay);

    public get allowFile() {
        return this.props.allowFile;
    }

    public get allowToc() {
        return this.props.allowToc;
    }

    /**
     * TOC 候选（模板直接消费）：prop 优先，否则用展开时实时读取到的结果。
     *
     * 必须是**自有 computed 字段**且**不能与 prop 同名**：class 实例作 setup 返回值时，
     * 模板按「setupState 自有属性 → props」解析标识符，原型 getter 不是自有属性，
     * 会回退到同名 prop（默认恒为空数组）——实时读到的候选永远进不了模板，
     * 表现为「TOC 明明有图层，下拉却永远为空」（与 tocWired 曾踩过的坑同源）。
     */
    public tocSourceItems = computed<ExtentTocSource[]>(() => {
        const fromProp = this.props.tocExtentSources || [];
        if (fromProp.length) return fromProp;
        return this.tocCandidates.value;
    });

    /** 文件选择框 accept，与解析分支保持一致 */
    public fileAccept = EXTENT_FILE_ACCEPT;

    /** TOC 下拉展开态 */
    public tocOpen = ref(false);

    public toggleTocMenu = async (): Promise<void> => {
        if (this.props.disabled) return;
        if (this.tocOpen.value) {
            this.tocOpen.value = false;
            return;
        }
        this.tocOpen.value = true;
        await this.reloadTocCandidates();
    };

    /** 展开时实时读取图层清单（避免缓存陈旧：用户可能刚导入/删除了图层） */
    private async reloadTocCandidates(): Promise<void> {
        const fromProp = this.props.tocExtentSources || [];
        if (fromProp.length) {
            this.tocCandidates.value = fromProp;
            return;
        }
        this.tocLoading.value = true;
        try {
            // 依次尝试：inject 读取器 → 模块级注册表 → **自己用 olMap 直接枚举**
            // 最后一条不依赖任何转发链路，是实际最可靠的路径
            if (this.tocSourceLoader) {
                const list = await this.tocSourceLoader();
                this.tocCandidates.value = Array.isArray(list) ? list : [];
            } else if (hasExtentSourceReader()) {
                this.tocCandidates.value = readRegisteredExtentSources();
            }
            if (!this.tocCandidates.value.length) {
                this.tocCandidates.value = buildExtentSourcesFromMap(this.getMap());
            }
        } catch (error) {
            console.warn('[extent] 读取图层清单失败', error);
            this.tocCandidates.value = [];
        } finally {
            this.tocLoading.value = false;
        }
        const map = this.getMap();
        const allLayers = map?.getLayers?.().getArray?.() || [];
        this.tocDiag.value = {
            hasMap: Boolean(map),
            mapLayers: allLayers.length,
            managed: lastExtentDiagnostics.managed
                || allLayers.filter((layer: any) => layer?.get?.('managedLayerId')).length,
            noExtent: lastExtentDiagnostics.managedWithoutExtent,
            noBbox: lastExtentDiagnostics.managedWithoutBbox,
        };
        if (!this.tocCandidates.value.length) {
            console.warn('[extent] 候选为空', this.tocDiag.value);
        }
    }

    /** 选中即应用并收起 */
    public pickTocSource = (id: string): void => {
        this.tocOpen.value = false;
        this.applyTocSource(id);
    };

    /** 列表里展示范围概要，让用户能确认选的是不是想要的那块 */
    public formatTocBbox = (bbox: [number, number, number, number]): string => {
        if (!Array.isArray(bbox) || bbox.length < 4) return '';
        return `${bbox[0].toFixed(3)}, ${bbox[1].toFixed(3)} → ${bbox[2].toFixed(3)}, ${bbox[3].toFixed(3)}`;
    };

    /**
     * 获取 OpenLayers Map 实例
     *
     * Provide/Inject 链路：
     * - HomeView: provide('olMap', computed(() => mapContainerRef.value?.mapInstance))
     * - MapContainer: mapInstance = shallowRef(null)
     *
     * 因此需要解包两层：
     * 1. olMapRef.value → computed 的值（shallowRef）
     * 2. val.value → Map 实例
     */
    private getMap(): OlMap | null {
        const val = this.olMapRef?.value;
        // val 可能是 shallowRef（需要 .value）或直接是 Map 实例
        return (val?.value ?? val ?? null) as OlMap | null;
    }

    private getPalette(): ExtentFramePalette {
        const root = typeof document !== 'undefined' ? document.documentElement : null;
        const themeAttr = root ? `${root.dataset?.theme || ''}|${root.className || ''}` : '';
        if (this.cachedPalette && this.cachedThemeAttr === themeAttr) {
            return this.cachedPalette;
        }
        const next = resolveExtentFramePalette();
        this.cachedThemeAttr = themeAttr;
        if (this.cachedPaletteKey !== next.key) {
            this.cachedPaletteKey = next.key;
            this.cachedPalette = next;
            this.cachedPreviewStyles = null;
            this.cachedOverlayBaseStyles = null;
            this.cachedOverlayFrameKey = '';
            this.cachedOverlayFrameStyles = null;
        }
        return this.cachedPalette ?? next;
    }

    /** 拖拽预览态：白光晕外衬 + 珊瑚红虚线主框 + 极轻内部填色 */
    private getPreviewStyle = (): Style[] => {
        const p = this.getPalette();
        if (!this.cachedPreviewStyles) {
            this.cachedPreviewStyles = [
                new Style({
                    fill: new Fill({ color: p.previewFill }),
                    stroke: new Stroke({ color: p.previewHalo, width: 4.5, lineJoin: 'round' }),
                }),
                new Style({
                    stroke: new Stroke({ color: p.previewStroke, width: 2.2, lineDash: [8, 5], lineJoin: 'round' }),
                }),
            ];
        }
        return this.cachedPreviewStyles;
    };

    /** 已确认取景框：双层反差边框 + 自适应四角 L 角标 + 中心准星 + 顶部尺寸标牌 */
    private getOverlayStyle = (feature: any, resolution: number): Style[] => {
        const p = this.getPalette();
        if (!this.cachedOverlayBaseStyles) {
            this.cachedOverlayBaseStyles = [
                new Style({
                    fill: new Fill({ color: p.overlayFill }),
                    stroke: new Stroke({ color: p.overlayHalo, width: 4.5, lineJoin: 'round' }),
                }),
                new Style({
                    stroke: new Stroke({ color: p.overlayStroke, width: 1.8, lineDash: [8, 5], lineJoin: 'round' }),
                }),
            ];
        }
        const geom = feature?.getGeometry?.();
        const ext = geom?.getExtent?.();
        if (!ext || ext.length < 4 || !Number.isFinite(resolution) || resolution <= 0) {
            return this.cachedOverlayBaseStyles;
        }
        const [minX, minY, maxX, maxY] = ext;
        const labelRaw = String(feature.get?.('frameLabel') || '');
        const gCols = Math.max(1, Math.floor(Number(this.props.gridCols) || 1));
        const gRows = Math.max(1, Math.floor(Number(this.props.gridRows) || 1));
        const frameKey = `${p.key}|${resolution}|${minX},${minY},${maxX},${maxY}|${labelRaw}|${gCols}x${gRows}`;
        if (this.cachedOverlayFrameStyles && this.cachedOverlayFrameKey === frameKey) {
            return this.cachedOverlayFrameStyles;
        }
        const w = maxX - minX;
        const h = maxY - minY;
        const pxW = w / resolution;
        const pxH = h / resolution;
        const styles = [...this.cachedOverlayBaseStyles];

        if (gCols > 1 || gRows > 1) {
            const gridLines: number[][][] = [];
            for (let c = 1; c < gCols; c += 1) {
                const gx = minX + (w * c) / gCols;
                gridLines.push([[gx, minY], [gx, maxY]]);
            }
            for (let r = 1; r < gRows; r += 1) {
                const gy = minY + (h * r) / gRows;
                gridLines.push([[minX, gy], [maxX, gy]]);
            }
            const gridGeom = new MultiLineString(gridLines);
            styles.push(
                new Style({ geometry: gridGeom, stroke: new Stroke({ color: p.overlayHalo, width: 3.2, lineCap: 'butt' }) }),
                new Style({ geometry: gridGeom, stroke: new Stroke({ color: p.overlayStroke, width: 1.5, lineDash: [6, 4] }) }),
            );
        }

        const cornerLen = computeAdaptiveCornerLength(Math.min(w, h), resolution, 10, 22);
        if (cornerLen > 0) {
            const bracketGeom = new MultiLineString(
                buildCornerBracketCoords(minX, minY, maxX, maxY, cornerLen, cornerLen),
            );
            styles.push(
                new Style({
                    geometry: bracketGeom,
                    stroke: new Stroke({ color: p.overlayHalo, width: 5.8, lineCap: 'square', lineJoin: 'miter' }),
                }),
                new Style({
                    geometry: bracketGeom,
                    stroke: new Stroke({ color: p.cornerStroke, width: 3.2, lineCap: 'square', lineJoin: 'miter' }),
                }),
            );
        }

        if (pxW >= 64 && pxH >= 64) {
            const cx = (minX + maxX) / 2;
            const cy = (minY + maxY) / 2;
            const arm = Math.min(7 * resolution, Math.min(w, h) * 0.12);
            const crossGeom = new MultiLineString([
                [[cx - arm, cy], [cx + arm, cy]],
                [[cx, cy - arm], [cx, cy + arm]],
            ]);
            styles.push(
                new Style({
                    geometry: crossGeom,
                    stroke: new Stroke({ color: p.overlayHalo, width: 3.2, lineCap: 'round' }),
                }),
                new Style({
                    geometry: crossGeom,
                    stroke: new Stroke({ color: p.crosshairStroke, width: 1.5, lineCap: 'round' }),
                }),
            );
        }

        const labelText = pxW >= 96 ? labelRaw : '';
        if (labelText) {
            styles.push(
                new Style({
                    geometry: new Point([(minX + maxX) / 2, maxY]),
                    text: new Text({
                        text: labelText,
                        font: '600 11px system-ui, -apple-system, sans-serif',
                        textBaseline: 'bottom',
                        offsetY: -8,
                        padding: [3, 7, 2, 7],
                        fill: new Fill({ color: p.labelText }),
                        backgroundFill: new Fill({ color: p.labelBg }),
                        backgroundStroke: new Stroke({ color: p.labelBorder, width: 1 }),
                    }),
                }),
            );
        }

        this.cachedOverlayFrameKey = frameKey;
        this.cachedOverlayFrameStyles = styles;
        return styles;
    };

    // ========== 预览图层管理 ==========

    private ensurePreviewLayer(): void {
        const map = this.getMap();
        if (!map || this.previewLayer) return;
        this.previewSource = new VectorSource();
        this.previewLayer = new VectorLayer({
            source: this.previewSource,
            style: this.getPreviewStyle(),
            zIndex: 99999,
            properties: {
                isSystemOverlay: true,
                nonInteractive: true,
                name: '__extent_picker_preview__',
            },
        });
        map.addLayer(this.previewLayer);
    }

    private removePreviewLayer(): void {
        const map = this.getMap();
        if (this.previewLayer && map) {
            map.removeLayer(this.previewLayer);
            map.render?.();
        }
        this.previewLayer = null;
        this.previewSource = null;
    }

    private updatePreview(geometry: Geometry | null): void {
        if (!this.previewSource) return;
        this.previewSource.clear();
        if (geometry) this.previewSource.addFeature(new Feature({ geometry }));
        this.getMap()?.render?.();
    }

    // ========== 持久化覆盖层管理 ==========

    private showExtentOverlay(geometry: Geometry | null, frameLabel = ''): void {
        this.clearOverlayLayer();
        const map = this.getMap();
        if (!map || !geometry) return;
        this.overlaySource = new VectorSource();
        const feature = new Feature({ geometry });
        if (frameLabel) feature.set('frameLabel', frameLabel);
        this.overlaySource.addFeature(feature);
        this.overlayLayer = new VectorLayer({
            source: this.overlaySource,
            style: this.getOverlayStyle,
            zIndex: 9999,
            properties: {
                isSystemOverlay: true,
                nonInteractive: true,
                name: '__extent_picker_overlay__',
            },
        });
        map.addLayer(this.overlayLayer);
        map.render?.();
    }

    private clearOverlayLayer(): void {
        const map = this.getMap();
        if (this.overlayLayer && map) {
            map.removeLayer(this.overlayLayer);
            map.render?.();
        }
        this.overlayLayer = null;
        this.overlaySource = null;
    }

    private isOverlayLayerAttached(map: OlMap | null): boolean {
        if (!this.overlayLayer || !map) return false;
        const arr = map.getLayers?.().getArray?.();
        return !Array.isArray(arr) || arr.includes(this.overlayLayer);
    }

    private syncOverlayVisibility(): void {
        const map = this.getMap();
        const shouldShow = Boolean(
            this.props.showOverlay
            && this.props.active
            && this.overlayVisible.value
            && this.currentExtent3857,
        );
        if (!shouldShow) {
            this.overlayLayer?.setVisible(false);
            map?.render?.();
            return;
        }
        if (this.overlayLayer && this.isOverlayLayerAttached(map)) {
            this.overlayLayer.setVisible(true);
            map?.render?.();
            return;
        }
        this.showExtentOverlay(
            polygonFromExtent(this.currentExtent3857!),
            formatExtentFrameLabel(this.currentExtent),
        );
    }

    public forwardExtentChange = (payload: ExtentChangePayload): void => {
        this.ctx.emit('extent-change', payload);
    };
    public forwardExtentClear = (): void => {
        this.ctx.emit('extent-clear');
    };
    public forwardExtentSource = (source: ExtentSourceKind): void => {
        this.ctx.emit('extent-source', source);
    };
    public forwardOverlayVisible = (visible: boolean): void => {
        this.ctx.emit('update:overlay-visible', visible);
    };

    /** 仅切换地图覆盖层显隐，不修改或清空已选范围数值 */
    public setOverlayVisible = (visible: boolean): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.setOverlayVisible?.(visible);
            return;
        }
        const next = Boolean(visible);
        if (!next && this.picking.value) this.cleanupInteraction();
        const changed = this.overlayVisible.value !== next;
        this.overlayVisible.value = next;
        this.syncOverlayVisibility();
        if (changed) this.ctx.emit('update:overlay-visible', next);
    };

    public hideOverlay = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.hideOverlay?.();
            return;
        }
        this.setOverlayVisible(false);
    };

    public revealOverlay = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.revealOverlay?.();
            return;
        }
        this.setOverlayVisible(true);
    };

    public toggleOverlayVisible = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.toggleOverlayVisible?.();
            return;
        }
        if (!this.hasExtent.value) return;
        this.setOverlayVisible(!this.overlayVisible.value);
    };

    // ========== 框选交互 ==========

    private cleanupInteraction(): void {
        try { this.detachPickEscape?.(); } catch { /* 忽略 */ }
        this.detachPickEscape = null;
        const map = this.getMap();
        if (this.dragBoxInteraction && map) map.removeInteraction(this.dragBoxInteraction);
        this.dragBoxInteraction = null;
        this.dragStartCoord = null;
        this.constrainedDragExtent = null;
        this.removePreviewLayer();
        this.picking.value = false;
    }

    private getLockedAspectRatio(): number | null {
        const ratio = this.props.aspectRatio;
        return typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0 ? ratio : null;
    }

    /**
     * 「当前视图」实际采用的比例：已锁定则用锁定值，否则用 currentViewAspectRatio（默认 1:1）。
     * 返回 null 表示取视图四至。
     */
    private getCurrentViewAspectRatio(): number | null {
        const locked = this.getLockedAspectRatio();
        if (locked) return locked;
        const fallback = this.props.currentViewAspectRatio;
        return typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0 ? fallback : null;
    }

    private commitExtent3857(ext: Extent3857, showOverlay: boolean, sourceLabel = ''): void {
        this.currentExtent3857 = ext;
        const [minLon, minLat] = toLonLat([ext[0], ext[1]]);
        const [maxLon, maxLat] = toLonLat([ext[2], ext[3]]);
        this.currentExtent = [minLon, minLat, maxLon, maxLat];
        const frameLabel = formatExtentFrameLabel(this.currentExtent);

        const wasHidden = !this.overlayVisible.value;
        this.overlayVisible.value = true;
        if (showOverlay && this.props.active) {
            this.showExtentOverlay(polygonFromExtent(ext), frameLabel);
        } else {
            // 非激活或关闭覆盖层时不立即绘制，保留几何状态待激活/显式展开时重建
            this.clearOverlayLayer();
        }
        if (wasHidden) this.ctx.emit('update:overlay-visible', true);

        this.hasExtent.value = true;
        const box = `${formatCoordinateValue(minLon)},${formatCoordinateValue(minLat)} → ${formatCoordinateValue(maxLon)},${formatCoordinateValue(maxLat)}`;
        // 外部来源（文件/TOC）带上名字，用户能确认「这个范围是从哪来的」
        this.extentLabel.value = sourceLabel ? `${sourceLabel} · ${box}` : box;
        // 同步响应式副本，驱动跨度/尺寸预览（currentExtent 是非响应式内部记账）
        this.extent4326.value = [minLon, minLat, maxLon, maxLat];

        this.ctx.emit('extent-change', { extent: this.currentExtent, crs: 'EPSG:4326' });
    }

    /**
     * 用 4326 包围盒设置范围（文件 / TOC / 外部程序化调用共用入口）。
     *
     * 锁定宽高比时按 `preserve-area` 就地重算：导出必须是该比例才成立，
     * 而蓝色覆盖层展示的就是最终会被导出的矩形，用户所见即所得。
     */
    public applyExtent4326 = (bbox: [number, number, number, number], source: ExtentSourceKind, sourceLabel = ''): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.applyExtent4326?.(bbox, source, sourceLabel);
            return;
        }
        if (!bbox || bbox.length < 4 || !bbox.every(Number.isFinite)) return;
        const [minLon, minLat, maxLon, maxLat] = bbox;
        if (maxLon <= minLon || maxLat <= minLat) return;

        this.cleanupInteraction();
        this.clearOverlayLayer();

        const lowerLeft = fromLonLat([minLon, minLat]);
        const upperRight = fromLonLat([maxLon, maxLat]);
        const rawExt: Extent3857 = [lowerLeft[0], lowerLeft[1], upperRight[0], upperRight[1]];

        const ratio = this.getLockedAspectRatio();
        const resolvedExt = ratio
            ? fitCenteredAspectExtent(rawExt, ratio, 'preserve-area')
            : rawExt;

        this.sourceKind.value = source;
        this.ctx.emit('extent-source', source);
        this.commitExtent3857(resolvedExt, this.props.showOverlay, sourceLabel);
    };

    // ========== 文件来源 ==========

    /** 触发隐藏的文件选择框 */
    public openFilePicker = (): void => {
        if (this.props.disabled || this.fileBusy.value) return;
        this.fileInputRef.value?.click();
    };

    /** 文件选择框（模板 ref 绑定） */
    public fileInputRef = ref<HTMLInputElement | null>(null);

    public onFileInputChange = async (event: Event): Promise<void> => {
        const input = event.target as HTMLInputElement;
        const files = input.files ? Array.from(input.files) : [];
        // 允许重复选择同一文件：不清空则第二次选同一个文件不会触发 change
        input.value = '';
        if (!files.length) return;
        await this.consumeFiles(files);
    };

    // ========== 拖拽来源 ==========

    /** dragenter/dragleave 深度计数：穿过子元素会连续触发，用计数避免高亮闪烁 */
    private dragDepth = 0;

    private canAcceptDrop(event: DragEvent): boolean {
        if (this.props.disabled || this.fileBusy.value) return false;
        return Array.from(event.dataTransfer?.types || []).includes('Files');
    }

    public onDragEnter = (event: DragEvent): void => {
        if (!this.canAcceptDrop(event)) return;
        event.preventDefault();
        this.dragDepth += 1;
        this.dragging.value = true;
    };

    public onDragOver = (event: DragEvent): void => {
        if (!this.canAcceptDrop(event)) return;
        // 必须 preventDefault，否则浏览器不会把该元素当作合法放置目标
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };

    public onDragLeave = (): void => {
        this.dragDepth = Math.max(0, this.dragDepth - 1);
        if (!this.dragDepth) this.dragging.value = false;
    };

    public onDrop = async (event: DragEvent): Promise<void> => {
        this.dragDepth = 0;
        this.dragging.value = false;
        if (this.props.disabled || this.fileBusy.value) return;
        const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
        if (!files.length) return;
        // 阻止浏览器默认「用新页面打开文件」
        event.preventDefault();
        event.stopPropagation();
        await this.consumeFiles(files);
    };

    /** 解析文件并落到选区；失败按原因给出可操作提示 */
    private async consumeFiles(files: File[]): Promise<void> {
        this.fileBusy.value = true;
        try {
            const result = await readExtentFromFile(files);
            this.applyExtent4326(
                result.bbox,
                'file',
                `${result.sourceLabel}（${result.featureCount} 个要素）`,
            );
            this.message.success(
                this.t('extent.fileLoaded', {
                    name: result.sourceLabel,
                    count: result.featureCount,
                }),
            );
        } catch (error) {
            const detail = error instanceof ExtentFileError ? error.message : String((error as Error)?.message || error);
            this.message.error(this.t('extent.fileFailed', { detail }));
        } finally {
            this.fileBusy.value = false;
        }
    }

    // ========== TOC 来源 ==========

    /** 从 TOC 候选图层取范围 */
    public applyTocSource = (id: string | number | Array<string | number>): void => {
        const key = String(id || '');
        const source = this.tocSourceItems.value.find((item) => item.id === key);
        if (!source) return;
        this.applyExtent4326(source.bbox, 'toc', source.label);
    };

    /** 开始拖拽框选 */
    public startPick = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.startPick?.();
            return;
        }
        const map = this.getMap();
        if (!map) return;

        // 清除上一次的交互，暂隐已有覆盖层（取消或短点击时可无损恢复）
        this.cleanupInteraction();
        this.overlayLayer?.setVisible(false);
        map.render?.();

        this.picking.value = true;
        this.dragBoxInteraction = new DragBox({
            condition: () => true,
            // 统一隐藏 OL 原生 DOM 拖拽框，由矢量 previewLayer 作为唯一渲染来源消除双层填充与虚线重影
            className: 'ol-dragbox extent-picker-dragbox-hidden',
            // 单边横向/纵向拖拽也允许按拖拽距离成框，不被默认像素面积阈值拒绝
            boxEndCondition: (_mapBrowserEvent, startPixel, endPixel) =>
                Math.hypot(endPixel[0] - startPixel[0], endPixel[1] - startPixel[1]) >= 8,
        });
        map.addInteraction(this.dragBoxInteraction);

        if (typeof window !== 'undefined') {
            const onEscape = (event: KeyboardEvent) => {
                if (event.key === 'Escape' && this.picking.value) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.cleanupInteraction();
                    this.syncOverlayVisibility();
                }
            };
            window.addEventListener('keydown', onEscape, true);
            this.detachPickEscape = () => window.removeEventListener('keydown', onEscape, true);
        }

        this.dragBoxInteraction.on('boxstart', (evt: DragBoxEvent) => {
            this.dragStartCoord = [evt.coordinate[0], evt.coordinate[1]];
            this.constrainedDragExtent = null;
        });

        // 拖拽中：红色预览
        this.dragBoxInteraction.on('boxdrag', (evt: DragBoxEvent) => {
            const ratio = this.getLockedAspectRatio();
            if (ratio && this.dragStartCoord) {
                const constrained = computeAnchoredAspectExtent(
                    this.dragStartCoord,
                    [evt.coordinate[0], evt.coordinate[1]],
                    ratio,
                );
                this.constrainedDragExtent = constrained;
                this.ensurePreviewLayer();
                this.updatePreview(polygonFromExtent(constrained));
                return;
            }
            const geom = this.dragBoxInteraction?.getGeometry?.() ?? null;
            if (geom) {
                this.ensurePreviewLayer();
                this.updatePreview(geom);
            }
        });

        // 短点击（< 8px）或拖拽取消：退出拾取并恢复原范围框，避免 picking 永久卡死
        this.dragBoxInteraction.on('boxcancel', () => {
            this.cleanupInteraction();
            this.syncOverlayVisibility();
        });

        // 框选完成
        this.dragBoxInteraction.on('boxend', (evt: DragBoxEvent) => {
            const ratio = this.getLockedAspectRatio();
            let resolvedExt: Extent3857 | null = null;

            if (ratio && this.dragStartCoord) {
                const candidate = evt?.coordinate
                    ? computeAnchoredAspectExtent(
                        this.dragStartCoord,
                        [evt.coordinate[0], evt.coordinate[1]],
                        ratio,
                    )
                    : this.constrainedDragExtent;
                if (candidate && candidate[2] > candidate[0] && candidate[3] > candidate[1]) {
                    resolvedExt = candidate;
                }
            } else {
                const geom = this.dragBoxInteraction?.getGeometry?.() ?? null;
                const ext = geom?.getExtent?.();
                if (ext && ext.length >= 4 && ext[2] > ext[0] && ext[3] > ext[1]) {
                    resolvedExt = [ext[0], ext[1], ext[2], ext[3]];
                }
            }

            // 移除交互和预览
            this.cleanupInteraction();

            if (!resolvedExt) {
                this.syncOverlayVisibility();
                return;
            }
            this.sourceKind.value = 'draw';
            this.ctx.emit('extent-source', 'draw');
            this.commitExtent3857(resolvedExt, this.props.showOverlay);
        });
    };

    /** 获取当前地图可视范围 */
    public getMapViewExtent = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.getMapViewExtent?.();
            return;
        }
        const map = this.getMap();
        if (!map) {
            this.message.warning(this.t('extent.viewUnavailable'));
            return;
        }

        const size = map.getSize?.();
        if (!Array.isArray(size) || size.length < 2 || !(size[0] > 0) || !(size[1] > 0)) {
            this.message.warning(this.t('extent.viewUnavailable'));
            return;
        }
        const view = map.getView();
        const ext = view.calculateExtent(size);
        if (!Array.isArray(ext) || ext.length < 4 || !ext.every(Number.isFinite) || ext[2] <= ext[0] || ext[3] <= ext[1]) {
            this.message.warning(this.t('extent.viewUnavailable'));
            return;
        }

        this.cleanupInteraction();
        this.clearOverlayLayer();

        const rawExt: Extent3857 = [ext[0], ext[1], ext[2], ext[3]];
        const ratio = this.getCurrentViewAspectRatio();
        // 锁定/兜底比例 → 内接该比例；自由比例 → 保留视图自身比例但向内缩一圈。
        // 两者都不等于四至：选区贴边会被侧栏与控件压住，用户看不清边界。
        const resolvedExt = ratio
            ? fitCenteredAspectExtent(rawExt, ratio, 'inscribe', 0.92)
            : insetExtent(rawExt, 0.92) as Extent3857;

        // 一律绘制选区：用户必须看到「将要处理的范围」，否则只是改了个看不见的数字。
        // （旧实现仅在锁定比例时才绘制，导致自由比例下点「当前视图」毫无反馈。）
        this.sourceKind.value = 'view';
        this.ctx.emit('extent-source', 'view');
        this.commitExtent3857(resolvedExt, this.props.showOverlay);
    };

    /** 清除选区 */
    public clearExtent = (): void => {
        if (this.useCesiumPicker.value) {
            this.cesiumPickerRef.value?.clearExtent?.();
            return;
        }
        this.cleanupInteraction();
        this.clearOverlayLayer();
        const wasHidden = !this.overlayVisible.value;
        this.overlayVisible.value = true;
        this.hasExtent.value = false;
        this.extentLabel.value = '';
        this.sourceKind.value = 'draw';
        this.dragging.value = false;
        this.currentExtent = null;
        this.currentExtent3857 = null;
        this.extent4326.value = null;
        if (wasHidden) this.ctx.emit('update:overlay-visible', true);
        this.ctx.emit('extent-clear');
    };
}
