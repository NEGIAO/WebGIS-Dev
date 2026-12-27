import { reactive } from 'vue';

export interface GlobalMusicLaunchOrigin {
    seq: number;
    x: number;
    y: number;
}

export interface GlobalMusicBridgeState {
    active: boolean;
    isPlaying: boolean;
    isLoading: boolean;
    trackId: string;
    trackTitleKey: string;
    timbreMode: string;
    progress: number;
    formattedCurrentTime: string;
    formattedTotalTime: string;
    currentSectionKey: string | null;
    launchOrigin: GlobalMusicLaunchOrigin | null;
    topBarMounted: boolean;
}

export interface GlobalMusicActions {
    togglePlay: () => void;
    prevTrack: () => void;
    nextTrack: () => void;
    close: () => void;
    selectTimbre?: (mode: string) => void;
}

const createInitialState = (): GlobalMusicBridgeState => ({
    active: false,
    isPlaying: false,
    isLoading: false,
    trackId: 'areYouLost',
    trackTitleKey: 'landing.statTrackAreYouLost',
    timbreMode: 'auto',
    progress: 0,
    formattedCurrentTime: '00:00',
    formattedTotalTime: '00:00',
    currentSectionKey: null,
    launchOrigin: null,
    topBarMounted: false,
});

export const globalMusicState = reactive<GlobalMusicBridgeState>(createInitialState());

let registeredActions: GlobalMusicActions | null = null;
let launchSeq = 0;

export const registerGlobalMusicActions = (actions: GlobalMusicActions | null): void => {
    registeredActions = actions;
};

export const invokeGlobalMusicAction = (
    name: Exclude<keyof GlobalMusicActions, 'selectTimbre'>,
): void => {
    registeredActions?.[name]?.();
};

export const invokeGlobalMusicSelectTimbre = (mode: string): void => {
    registeredActions?.selectTimbre?.(mode);
};

export const setTopBarMounted = (mounted: boolean): void => {
    globalMusicState.topBarMounted = mounted;
};

export const setGlobalMusicLaunchOrigin = (point: { x: number; y: number } | null): void => {
    if (!point) {
        globalMusicState.launchOrigin = null;
        return;
    }
    launchSeq += 1;
    globalMusicState.launchOrigin = { seq: launchSeq, x: point.x, y: point.y };
};

export const resetGlobalMusicBridge = (): void => {
    Object.assign(globalMusicState, createInitialState());
    registeredActions = null;
    launchSeq = 0;
};
