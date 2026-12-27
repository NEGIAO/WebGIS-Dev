/**
 * 全站琴音「完整演奏」按需分片预热。
 * 仅在用户意图（hover / focus / touchstart）后调用：只写入浏览器模块缓存，
 * 不创建 runtime、不初始化 AudioContext、不改变加载态、不触发任何动画或音频。
 */
let prefetchStarted = false;

export const prefetchFullPlaybackChunks = (): void => {
    if (prefetchStarted) return;
    prefetchStarted = true;
    const markFailed = () => {
        prefetchStarted = false;
    };
    void import('./musicSequencerRuntime').catch(markFailed);
    void import('./synth/pianoSynth').catch(markFailed);
    void import('../components/GlobalMusicDock.vue').catch(markFailed);
};
