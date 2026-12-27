/**
 * 功能名称：全站常驻琴音悬浮播放器
 * 日    期：2026/12/27
 */
import {
    defineComponent,
    ref,
    type ExtractPropTypes,
    type PropType,
    type SetupContext,
} from 'vue';
import {
    ChevronRight,
    Disc3,
    Pause,
    Play,
    SkipBack,
    SkipForward,
    SlidersHorizontal,
    X,
} from '@lucide/vue';
import type { GlobalMusicLaunchOrigin } from '../services/globalMusicBridge';
import type { HeroTimbreMode } from '../data/timbres';
import { useMusicDockController } from '../composables/useMusicDockController';

type EmitsType = ('toggle-play' | 'prev-track' | 'next-track' | 'select-timbre' | 'close')[];

const propDefine = {
    isPlaying: { type: Boolean, default: undefined },
    isLoading: { type: Boolean, default: undefined },
    trackId: { type: String, default: undefined },
    trackTitle: { type: String, default: undefined },
    timbreMode: { type: String as PropType<HeroTimbreMode>, default: undefined },
    progress: { type: Number, default: undefined },
    formattedCurrentTime: { type: String, default: undefined },
    formattedTotalTime: { type: String, default: undefined },
    currentSectionLabel: { type: String, default: undefined },
    launchOrigin: {
        type: Object as PropType<GlobalMusicLaunchOrigin | null>,
        default: undefined,
    },
    t: {
        type: Function as PropType<(key: string, params?: Record<string, any>) => string>,
        default: undefined,
    },
};

export type GlobalMusicDockProps = ExtractPropTypes<typeof propDefine>;

export default defineComponent({
    name: 'GlobalMusicDock',
    components: {
        ChevronRight,
        Disc3,
        Pause,
        Play,
        SkipBack,
        SkipForward,
        SlidersHorizontal,
        X,
    },
    props: propDefine,
    emits: ['toggle-play', 'prev-track', 'next-track', 'select-timbre', 'close'],
    setup(props, ctx) {
        return new Instance(props, ctx);
    },
});

export class Instance {
    public trailCanvasEl = ref<HTMLCanvasElement | null>(null);
    public discBtnEl = ref<HTMLButtonElement | null>(null);
    public dockRootEl = ref<HTMLElement | null>(null);

    public t!: ReturnType<typeof useMusicDockController>['t'];
    public HERO_TIMBRE_OPTIONS!: ReturnType<typeof useMusicDockController>['HERO_TIMBRE_OPTIONS'];
    public isCollapsed!: ReturnType<typeof useMusicDockController>['isCollapsed'];
    public isTimbreOpen!: ReturnType<typeof useMusicDockController>['isTimbreOpen'];
    public isTrailActive!: ReturnType<typeof useMusicDockController>['isTrailActive'];
    public isPlaying!: ReturnType<typeof useMusicDockController>['isPlaying'];
    public isLoading!: ReturnType<typeof useMusicDockController>['isLoading'];
    public trackId!: ReturnType<typeof useMusicDockController>['trackId'];
    public trackTitle!: ReturnType<typeof useMusicDockController>['trackTitle'];
    public timbreMode!: ReturnType<typeof useMusicDockController>['timbreMode'];
    public activeTimbreLabel!: ReturnType<typeof useMusicDockController>['activeTimbreLabel'];
    public formattedCurrentTime!: ReturnType<typeof useMusicDockController>['formattedCurrentTime'];
    public formattedTotalTime!: ReturnType<typeof useMusicDockController>['formattedTotalTime'];
    public currentSectionLabel!: ReturnType<typeof useMusicDockController>['currentSectionLabel'];
    public teleportTarget!: ReturnType<typeof useMusicDockController>['teleportTarget'];
    public discStyle!: ReturnType<typeof useMusicDockController>['discStyle'];
    public isBodyHidden!: ReturnType<typeof useMusicDockController>['isBodyHidden'];
    public controlTabIndex!: ReturnType<typeof useMusicDockController>['controlTabIndex'];
    public playButtonLabel!: ReturnType<typeof useMusicDockController>['playButtonLabel'];
    public discButtonLabel!: ReturnType<typeof useMusicDockController>['discButtonLabel'];
    public dockClasses!: ReturnType<typeof useMusicDockController>['dockClasses'];
    public toggleCollapse!: ReturnType<typeof useMusicDockController>['toggleCollapse'];
    public toggleTimbreMenu!: ReturnType<typeof useMusicDockController>['toggleTimbreMenu'];
    public onSelectTimbre!: ReturnType<typeof useMusicDockController>['onSelectTimbre'];
    public handleTogglePlay!: ReturnType<typeof useMusicDockController>['handleTogglePlay'];
    public handlePrevTrack!: ReturnType<typeof useMusicDockController>['handlePrevTrack'];
    public handleNextTrack!: ReturnType<typeof useMusicDockController>['handleNextTrack'];
    public handleClose!: ReturnType<typeof useMusicDockController>['handleClose'];

    constructor(props: GlobalMusicDockProps, ctx: SetupContext<EmitsType>) {
        const controller = useMusicDockController(
            props,
            ctx.emit as (e: string, ...args: any[]) => void,
            this.trailCanvasEl,
            this.discBtnEl,
            this.dockRootEl,
        );
        this.dockRootEl = controller.dockRootEl;
        this.t = controller.t;
        this.HERO_TIMBRE_OPTIONS = controller.HERO_TIMBRE_OPTIONS;
        this.isCollapsed = controller.isCollapsed;
        this.isTimbreOpen = controller.isTimbreOpen;
        this.isTrailActive = controller.isTrailActive;
        this.isPlaying = controller.isPlaying;
        this.isLoading = controller.isLoading;
        this.trackId = controller.trackId;
        this.trackTitle = controller.trackTitle;
        this.timbreMode = controller.timbreMode;
        this.activeTimbreLabel = controller.activeTimbreLabel;
        this.formattedCurrentTime = controller.formattedCurrentTime;
        this.formattedTotalTime = controller.formattedTotalTime;
        this.currentSectionLabel = controller.currentSectionLabel;
        this.teleportTarget = controller.teleportTarget;
        this.discStyle = controller.discStyle;
        this.isBodyHidden = controller.isBodyHidden;
        this.controlTabIndex = controller.controlTabIndex;
        this.playButtonLabel = controller.playButtonLabel;
        this.discButtonLabel = controller.discButtonLabel;
        this.dockClasses = controller.dockClasses;
        this.toggleCollapse = controller.toggleCollapse;
        this.toggleTimbreMenu = controller.toggleTimbreMenu;
        this.onSelectTimbre = controller.onSelectTimbre;
        this.handleTogglePlay = controller.handleTogglePlay;
        this.handlePrevTrack = controller.handlePrevTrack;
        this.handleNextTrack = controller.handleNextTrack;
        this.handleClose = controller.handleClose;
    }
}
