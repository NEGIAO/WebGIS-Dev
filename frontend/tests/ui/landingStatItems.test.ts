import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { createRenderer, nextTick } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { HERO_STATS } from '../../src/app/data/landingConfig';
import { useAppStore } from '../../src/domains/common/app/stores/useAppStore';
import { HERO_TIMBRE_OPTIONS } from '../../src/domains/common/music/data/timbres';
import {
    buildHeroTrackTimeline,
    ARE_YOU_LOST_MELODIC_SCORE,
    ARE_YOU_LOST_TOTAL_STEPS,
    findSectionKeyForStep,
    findStepForTimeMs,
    HERO_MELODY_TRACKS,
    LAWRENCE_MELODIC_SCORE,
    MISS_YOU_MELODIC_SCORE,
    type HeroTrackSectionMarker,
} from '../../src/domains/common/music/data/trackCatalog';
import {
    LAWRENCE_PREVIEW_SCORE,
    LAWRENCE_PREVIEW_STEP_MS,
    LAWRENCE_PREVIEW_TOTAL_STEPS,
    useHeroStatSequencer,
} from '../../src/app/composables/useHeroStatSequencer';
import { createHeroStatSequencerRuntime } from '../../src/domains/common/music/services/musicSequencerRuntime';
import {
    computeFlightControlPoints,
    evalCubicBezier,
    runCometFlightTrail,
} from '../../src/domains/common/music/services/musicDockTrailRenderer';
import {
    globalMusicState,
    resetGlobalMusicBridge,
    setTopBarMounted,
} from '../../src/domains/common/music/services/globalMusicBridge';
import {
    attachGlobalHeroTarget,
    closeGlobalMusic,
    detachGlobalHeroTarget,
    getGlobalMusicEngine,
    resetGlobalMusicEngineForTest,
    setGlobalTimbreMode,
    toggleGlobalSound,
} from '../../src/domains/common/music/composables/useGlobalMusicEngine';
import { useMusicDockController } from '../../src/domains/common/music/composables/useMusicDockController';
import GlobalMusicDockDef from '../../src/domains/common/music/components/GlobalMusicDock';
import MessageDef from '../../src/domains/common/shell/Message';

function createNodeOps() {
    return {
        insert(el: any, parent: any, anchor: any) {
            el.parentNode = parent;
            const idx = anchor ? parent.children.indexOf(anchor) : -1;
            if (idx >= 0) parent.children.splice(idx, 0, el);
            else parent.children.push(el);
        },
        remove(el: any) {
            const p = el.parentNode;
            if (!p) return;
            const idx = p.children.indexOf(el);
            if (idx >= 0) p.children.splice(idx, 1);
            el.parentNode = null;
        },
        createElement(tag: string) {
            return { tag, props: {}, children: [], parentNode: null };
        },
        createText(text: string) {
            return { tag: '#text', text, parentNode: null };
        },
        createComment(text: string) {
            return { tag: '#comment', text, parentNode: null };
        },
        setText(node: any, text: string) {
            node.text = text;
        },
        setElementText(el: any, text: string) {
            el.children = [];
            el.text = text;
        },
        parentNode(node: any) {
            return node.parentNode;
        },
        nextSibling(node: any) {
            const p = node.parentNode;
            if (!p) return null;
            return p.children[p.children.indexOf(node) + 1] || null;
        },
        patchProp(el: any, key: string, _prev: any, next: any) {
            el.props[key] = next;
        },
    };
}

function findAll(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
    if (!node) return out;
    if (pred(node)) out.push(node);
    if (Array.isArray(node.children)) {
        for (const child of node.children) findAll(child, pred, out);
    }
    return out;
}

function hasClass(node: any, cls: string): boolean {
    const raw = typeof node?.props?.class === 'string' ? node.props.class : '';
    return raw.split(/\s+/).includes(cls);
}

describe('LandingHeroSection six flagship stat-item cards & melodic sequencer', () => {
    const vuePath = resolve(__dirname, '../../src/app/components/landing/LandingHeroSection.vue');
    const progressPath = resolve(__dirname, '../../src/app/components/landing/HeroPlayProgress.vue');
    const sequencerPath = resolve(__dirname, '../../src/app/composables/useHeroStatSequencer.ts');
    const runtimePath = resolve(__dirname, '../../src/domains/common/music/services/musicSequencerRuntime.ts');
    const synthPath = resolve(__dirname, '../../src/domains/common/music/services/synth/pianoSynth.ts');
    const preloadPath = resolve(__dirname, '../../src/domains/common/music/services/musicPreload.ts');
    const enginePath = resolve(__dirname, '../../src/domains/common/music/composables/useGlobalMusicEngine.ts');
    const source = readFileSync(vuePath, 'utf-8');
    const progressSource = readFileSync(progressPath, 'utf-8');
    const sequencerSource = readFileSync(sequencerPath, 'utf-8');
    const runtimeSource = readFileSync(runtimePath, 'utf-8');
    const synthSource = readFileSync(synthPath, 'utf-8');
    const preloadSource = readFileSync(preloadPath, 'utf-8');
    const engineSource = readFileSync(enginePath, 'utf-8');
    const { descriptor } = parse(source);
    const { descriptor: progressDescriptor } = parse(progressSource);

    it('renders all six HERO_STATS entries as focusable buttons with distinct variant modifiers and velocity states', async () => {
        const compiled = compileTemplate({
            source: descriptor.template!.content,
            filename: 'LandingHeroSection.vue',
            id: 'landing-stat-items-test',
            compilerOptions: { hoistStatic: false },
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const onStatPointerMove = vi.fn();
        const onStatPointerLeave = vi.fn();
        const resetStatTilt = vi.fn();
        const onStatClick = vi.fn();
        const resumeAutoMelody = vi.fn();
        const switchTrack = vi.fn();
        const toggleSound = vi.fn();
        const onScrubStart = vi.fn();
        const onScrubPreview = vi.fn();
        const onScrubCommit = vi.fn();
        const onScrubCancel = vi.fn();
        const onSoundButtonClick = vi.fn(() => toggleSound());
        const prefetchFullPlaybackChunks = vi.fn();
        const currentTrack = vue.ref(HERO_MELODY_TRACKS[0]);
        const isManualMode = vue.ref(false);
        const hasActivatedAudio = vue.ref(false);
        const isPreviewFinished = vue.ref(false);
        const isLoadingFull = vue.ref(false);
        const isAudioActive = vue.ref(false);
        const progress = vue.ref(0.35);
        const totalDurationMs = vue.ref(260_000);
        const formattedCurrentTime = vue.ref('01:12');
        const formattedTotalTime = vue.ref('04:20');
        const currentSectionKey = vue.ref<string | null>('landing.statSectionTheme');
        const trackSections = vue.ref<readonly HeroTrackSectionMarker[]>(
            buildHeroTrackTimeline(HERO_MELODY_TRACKS[0]).sections,
        );
        const progressTickMarkers = vue.computed(() =>
            trackSections.value.filter((s) => s.ratio > 0.01),
        );
        const isScrubbing = vue.ref(false);

        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            components: {
                Disc3: { template: '<span />' },
                MapPinned: { template: '<span />' },
                Keyboard: { template: '<span />' },
                Music: { template: '<span />' },
                Play: { template: '<span />' },
                Rocket: { template: '<span />' },
                Star: { template: '<span />' },
                GitFork: { template: '<span />' },
                Volume2: { name: 'Volume2', template: '<span class="icon-volume-on" />' },
                VolumeX: { name: 'VolumeX', template: '<span class="icon-volume-off" />' },
                BrandIcon: { template: '<span />' },
                HeroPlayProgress: {
                    name: 'HeroPlayProgress',
                    props: [
                        'open',
                        'progress',
                        'formattedCurrentTime',
                        'formattedTotalTime',
                        'totalDurationMs',
                        'currentSectionKey',
                        'progressTickMarkers',
                        'isScrubbing',
                        't',
                    ],
                    template: '<div class="hero-play-progress-stub" :data-open="String(open)" />',
                },
            },
            setup() {
                return {
                    heroVersion: 'V3.7.58',
                    heroStats: HERO_STATS.map((stat) => ({ ...stat, label: stat.labelKey })),
                    statDisplay: [0, 400, 0, 8, 0, 0],
                    githubPageUrl: 'https://github.com/NEGIAO/WebGIS-Dev',
                    formattedStars: '123',
                    formattedForks: '45',
                    githubIsLive: true,
                    t: (key: string) => key,
                    STAT_VARIANTS: ['dual', 'basemaps', 'crs', 'analysis', 'fx', 'ai'],
                    STAT_KEY_BINDINGS: ['1', '2', '3', '4', '5', '6'],
                    currentTrack,
                    activeStatKey: vue.ref<string | null>('landing.statAnalysis'),
                    userPulseSeqs: vue.ref<Record<string, number>>({ 'landing.statAi': 1 }),
                    djBeatMap: vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({
                        'landing.statDualEngine': { seq: 2, velocity: 'accent' },
                        'landing.statCrs': { seq: 3, velocity: 'soft' },
                        'landing.statAnalysis': { seq: 4, velocity: 'mid' },
                    }),
                    hoveredStatKey: vue.ref<string | null>(null),
                    isManualMode,
                    hasActivatedAudio,
                    isPreviewFinished,
                    isLoadingFull,
                    isAudioActive,
                    progress,
                    totalDurationMs,
                    formattedCurrentTime,
                    formattedTotalTime,
                    currentSectionKey,
                    trackSections,
                    progressTickMarkers,
                    isScrubbing,
                    isHeroInView: vue.ref(true),
                    onStatPointerMove,
                    onStatPointerLeave,
                    resetStatTilt,
                    onStatClick,
                    resumeAutoMelody,
                    switchTrack,
                    timbreMode: vue.ref('auto'),
                    setTimbreMode: vi.fn(),
                    toggleSound,
                    onScrubStart,
                    onScrubPreview,
                    onScrubCommit,
                    onScrubCancel,
                    onSoundButtonClick,
                    prefetchFullPlaybackChunks,
                };
            },
            render,
        });
        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const buttons = findAll(
            root,
            (n) => n.tag === 'button' && hasClass(n, 'stat-item'),
        );
        expect(buttons).toHaveLength(6);

        const expectedVariants = ['dual', 'basemaps', 'crs', 'analysis', 'fx', 'ai'];
        const expectedNotes = ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"];
        const expectedTexts = ['2D/3D', '400+', 'CRS', '8', 'FX', 'AI'];
        buttons.forEach((btn, idx) => {
            expect(btn.props.type).toBe('button');
            expect(hasClass(btn, `stat-item--${expectedVariants[idx]}`)).toBe(true);
            const notePops = findAll(btn, (n) => hasClass(n, 'stat-note-pop'));
            expect(notePops).toHaveLength(1);
            expect(findAll(notePops[0], (n) => n.text === expectedNotes[idx])).toHaveLength(1);
            const keycaps = findAll(notePops[0], (n) => hasClass(n, 'stat-note-pop__key'));
            expect(keycaps).toHaveLength(1);
            expect(keycaps[0].text).toBe(String(idx + 1));
            expect(findAll(btn, (n) => hasClass(n, 'stat-face'))).toHaveLength(1);
            // 常驻脉冲环（零每拍 DOM 增删）
            expect(findAll(btn, (n) => hasClass(n, 'stat-pulse'))).toHaveLength(1);
            expect(findAll(btn, (n) => hasClass(n, 'stat-face__fx'))).toHaveLength(1);
            expect(findAll(btn, (n) => hasClass(n, 'stat-face__glow'))).toHaveLength(1);
            const valueNodes = findAll(btn, (n) => hasClass(n, 'stat-value'));
            expect(valueNodes).toHaveLength(1);
            expect(valueNodes[0].text).toBe(expectedTexts[idx]);
            expect(findAll(btn, (n) => hasClass(n, 'stat-label'))).toHaveLength(1);
        });

        expect(hasClass(buttons[3], 'is-active')).toBe(true);
        expect(buttons[3].props['aria-pressed']).toBe(true);
        expect(buttons[0].props['aria-pressed']).toBeUndefined();

        expect(hasClass(buttons[5], 'is-pulsing')).toBe(true);

        expect(hasClass(buttons[0], 'is-beat')).toBe(true);
        expect(hasClass(buttons[0], 'is-beat--alt')).toBe(true);
        expect(hasClass(buttons[0], 'is-beat--accent')).toBe(true);
        expect(hasClass(buttons[2], 'is-beat')).toBe(true);
        expect(hasClass(buttons[2], 'is-beat--alt')).toBe(false);
        expect(hasClass(buttons[2], 'is-beat--soft')).toBe(true);
        expect(hasClass(buttons[3], 'is-beat')).toBe(true);
        expect(hasClass(buttons[3], 'is-beat--accent')).toBe(false);
        expect(hasClass(buttons[3], 'is-beat--soft')).toBe(false);

        buttons[1].props.onClick?.();
        expect(onStatClick).toHaveBeenCalledWith('landing.statBasemaps');
        buttons[1].props.onPointermove?.({ pointerType: 'mouse' });
        expect(onStatPointerMove).toHaveBeenCalledTimes(1);
        buttons[1].props.onPointerleave?.({});
        expect(onStatPointerLeave).toHaveBeenCalledTimes(1);

        // 首次静音态：不挂载异步进度条组件，声音按钮显示「完整演奏」文案
        const autoHint = findAll(root, (n) => hasClass(n, 'hero-play-hint'));
        expect(autoHint).toHaveLength(1);
        expect(hasClass(autoHint[0], 'is-manual')).toBe(false);
        expect(hasClass(autoHint[0], 'is-audio-open')).toBe(false);
        expect(findAll(autoHint[0], (n) => hasClass(n, 'hero-play-progress-stub'))).toHaveLength(0);
        expect(findAll(root, (n) => hasClass(n, 'landing-music-dock-stub'))).toHaveLength(0);
        const hintLabel = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__label'))[0];
        expect(findAll(hintLabel, (n) => n.text === 'landing.statKeyHint')).toHaveLength(1);

        const soundBtns = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__btn--sound'));
        expect(soundBtns).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => n.text === 'landing.statPlayFull')).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => hasClass(n, 'icon-volume-off'))).toHaveLength(1);
        // 意图预热：hover / focus 才触发按需分片缓存预热，不自动加载
        soundBtns[0].props.onPointerenter?.();
        soundBtns[0].props.onFocus?.();
        expect(prefetchFullPlaybackChunks).toHaveBeenCalledTimes(2);
        soundBtns[0].props.onClick?.();
        expect(toggleSound).toHaveBeenCalledTimes(1);

        // 15s 预览演完且仍静音：提示文案切换为预览完成引导
        isPreviewFinished.value = true;
        await nextTick();
        expect(findAll(hintLabel, (n) => n.text === 'landing.statPreviewDoneHint')).toHaveLength(1);

        const trackBtns = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__btn--track'));
        expect(trackBtns).toHaveLength(1);
        trackBtns[0].props.onPointerenter?.();
        trackBtns[0].props.onFocus?.();
        expect(prefetchFullPlaybackChunks).toHaveBeenCalledTimes(4);
        trackBtns[0].props.onClick?.();
        expect(switchTrack).toHaveBeenCalledTimes(1);

        // 激活音频后挂载异步进度条并切为 Volume2 图标
        hasActivatedAudio.value = true;
        isAudioActive.value = true;
        isLoadingFull.value = true;
        await nextTick();
        expect(hasClass(autoHint[0], 'is-audio-open')).toBe(true);
        const stubs = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-progress-stub'));
        expect(stubs).toHaveLength(1);
        expect(stubs[0].props['data-open']).toBe('true');
        expect(findAll(root, (n) => hasClass(n, 'landing-music-dock-stub'))).toHaveLength(0);
        expect(findAll(soundBtns[0], (n) => hasClass(n, 'icon-volume-on'))).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => n.text === 'landing.statPlayFull')).toHaveLength(0);
        expect(soundBtns[0].props['aria-busy']).toBe(true);

        // 再次静音态：进度条已挂载但收起（open = false）
        isAudioActive.value = false;
        isLoadingFull.value = false;
        await nextTick();
        expect(stubs[0].props['data-open']).toBe('false');

        // 切歌到劳伦斯先生后音符气泡联动更新（默认曲目已切换为 Are You Lost）
        currentTrack.value = HERO_MELODY_TRACKS[1];
        await nextTick();
        const lawrenceNotes = ['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"];
        buttons.forEach((btn, idx) => {
            const notePops = findAll(btn, (n) => hasClass(n, 'stat-note-pop'));
            expect(findAll(notePops[0], (n) => n.text === lawrenceNotes[idx])).toHaveLength(1);
        });

        // 手动演奏模式提示条：高亮状态 + 切歌 + 声音开关 + 恢复自动旋律按钮
        isManualMode.value = true;
        isAudioActive.value = true;
        await nextTick();
        expect(hasClass(autoHint[0], 'is-manual')).toBe(true);
        expect(stubs[0].props['data-open']).toBe('true');
        const manualResumeBtns = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__btn--resume'));
        expect(manualResumeBtns).toHaveLength(1);
        manualResumeBtns[0].props.onClick?.();
        expect(resumeAutoMelody).toHaveBeenCalledTimes(1);

        app.unmount();
    });

    it('renders HeroPlayProgress as an accessible collapsible slider and emits scrub events', async () => {
        const compiled = compileTemplate({
            source: progressDescriptor.template!.content,
            filename: 'HeroPlayProgress.vue',
            id: 'hero-play-progress-test',
            compilerOptions: { hoistStatic: false },
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const open = vue.ref(true);
        const progress = vue.ref(0.35);
        const isScrubbing = vue.ref(false);
        const totalDurationMs = vue.ref(260_000);
        const onProgressPointerDown = vi.fn();
        const onProgressPointerMove = vi.fn();
        const onProgressPointerUp = vi.fn();
        const onProgressPointerCancel = vi.fn();
        const onProgressKeydown = vi.fn();
        const progressTickMarkers = buildHeroTrackTimeline(HERO_MELODY_TRACKS[0]).sections.filter((s) => s.ratio > 0.01);

        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                return {
                    open,
                    progress,
                    formattedCurrentTime: '01:12',
                    formattedTotalTime: '04:20',
                    totalDurationMs,
                    currentSectionKey: 'landing.statSectionTheme',
                    progressTickMarkers,
                    isScrubbing,
                    t: (key: string) => key,
                    onProgressPointerDown,
                    onProgressPointerMove,
                    onProgressPointerUp,
                    onProgressPointerCancel,
                    onProgressKeydown,
                };
            },
            render,
        });
        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const panel = findAll(root, (n) => hasClass(n, 'hero-play-progress'))[0];
        expect(hasClass(panel, 'is-open')).toBe(true);
        expect(panel.props['aria-hidden']).toBe(false);
        const slider = findAll(panel, (n) => n.props?.role === 'slider')[0];
        expect(slider.props['aria-valuenow']).toBe(35);
        expect(slider.props.tabindex).toBe(0);
        expect(findAll(panel, (n) => hasClass(n, 'hero-play-progress__tick'))).toHaveLength(2);
        expect(findAll(panel, (n) => hasClass(n, 'hero-play-progress__section'))[0].text).toBe('landing.statSectionTheme');

        slider.props.onPointerdown?.({ pointerId: 1 });
        expect(onProgressPointerDown).toHaveBeenCalledTimes(1);
        slider.props.onKeydown?.({ key: 'ArrowRight' });
        expect(onProgressKeydown).toHaveBeenCalledTimes(1);

        open.value = false;
        await nextTick();
        expect(hasClass(panel, 'is-open')).toBe(false);
        expect(panel.props['aria-hidden']).toBe(true);
        expect(slider.props.tabindex).toBe(-1);

        app.unmount();

        // 验证脚本正确发出 scrub-* 事件及 UI 约定门禁 + 移动端失焦与单行横向进度布局
        const pScript = progressDescriptor.scriptSetup?.content ?? '';
        const pStyle = progressDescriptor.styles.map((s) => s.content).join('\n');
        expect(pScript).toContain("emit('scrub-start')");
        expect(pScript).toContain("emit('scrub-preview'");
        expect(pScript).toContain("emit('scrub-commit'");
        expect(pScript).toContain("emit('scrub-cancel')");
        expect(progressDescriptor.template!.content).toContain('@lostpointercapture="onProgressPointerCancel"');
        // 移动端进度区与桌面端一致保持单行横向布局（时间 | 进度条 | 总时长 | 段落徽标），不再强制换行
        expect(pStyle).toContain('height: 40px');
        expect(pStyle).toContain('width: 100%');
        expect(pStyle).not.toContain('@media (max-width: 480px)');
        expect(pStyle).not.toContain('order: -1');
        expect(pStyle).not.toMatch(/\.hero-play-progress__inner\s*\{[^}]*flex-wrap\s*:\s*wrap/s);
        expect(pStyle).toMatch(/@media \(max-width: 768px\)\s*\{[\s\S]*?\.hero-play-progress__inner\s*\{[\s\S]*?gap:\s*6px/);
        expect(pStyle).not.toMatch(/transition\s*:\s*all\b/);
        expect(progressSource).not.toMatch(/<svg\b/);
        expect(progressSource).not.toMatch(/#[0-9a-fA-F]{6}\b/);
        expect(pStyle).not.toMatch(/z-index\s*:\s*\d+/);
    });

    it('defines valid scores for Are You Lost (default), Lawrence, and I Miss You tracks', () => {
        expect(HERO_MELODY_TRACKS).toHaveLength(3);
        expect(HERO_MELODY_TRACKS[0].id).toBe('areYouLost');
        expect(HERO_MELODY_TRACKS[0].score).toBe(ARE_YOU_LOST_MELODIC_SCORE);
        expect(HERO_MELODY_TRACKS[1].id).toBe('lawrence');
        expect(HERO_MELODY_TRACKS[1].score).toBe(LAWRENCE_MELODIC_SCORE);
        expect(HERO_MELODY_TRACKS[2].id).toBe('missYou');
        expect(HERO_MELODY_TRACKS[2].score).toBe(MISS_YOU_MELODIC_SCORE);
        expect(HERO_MELODY_TRACKS[2].timbre).toBe('balladPiano');

        for (const track of HERO_MELODY_TRACKS) {
            expect(track.notes).toHaveLength(6);
            expect(track.frequencies).toHaveLength(6);
            expect(track.score.length).toBeGreaterThanOrEqual(24);
            const velocities = new Set<string>();
            let hasSingle = false;
            let hasChord = false;
            const usedPads = new Set<number>();

            for (const event of track.score) {
                expect(event.step).toBeGreaterThanOrEqual(0);
                expect(event.step).toBeLessThan(Math.max(track.totalSteps, ARE_YOU_LOST_TOTAL_STEPS));
                const hasAudio = (event.voices?.length ?? 0) > 0 || (event.bassFreqs?.length ?? 0) > 0;
                if (hasAudio) {
                    expect(event.pads.length).toBeGreaterThanOrEqual(1);
                }
                if (event.pads.length === 0) {
                    expect(typeof event.stepMs === 'number').toBe(true);
                    continue;
                }
                if (event.pads.length === 1) hasSingle = true;
                if (event.pads.length >= 2) hasChord = true;
                expect(new Set(event.pads).size).toBe(event.pads.length);
                for (const pad of event.pads) {
                    expect(pad).toBeGreaterThanOrEqual(0);
                    expect(pad).toBeLessThan(6);
                    usedPads.add(pad);
                }
                if (event.voices) {
                    for (const voice of event.voices) {
                        expect(voice.freq).toBeGreaterThan(30);
                        expect(voice.freq).toBeLessThan(5000);
                        expect(voice.durationSec).toBeGreaterThan(0);
                    }
                }
                velocities.add(event.velocity);
            }

            expect(hasSingle).toBe(true);
            if (track.id === 'lawrence') {
                expect(track.score.some((e) => (e.voices?.length ?? 0) > 0)).toBe(true);
                expect(track.score.some((e) => e.voices?.some((v) => v.isBass))).toBe(true);
            } else {
                expect(hasChord).toBe(true);
            }
            expect(usedPads.size).toBe(6);
            expect(velocities.has('soft')).toBe(true);
            expect(velocities.has('mid')).toBe(true);
            expect(velocities.has('accent')).toBe(true);
        }
    });

    it('preserves full 5-page Db major / Bb minor Lawrence score and exact Are You Lost chords', () => {
        // 完整 5 页原版《Merry Christmas Mr. Lawrence》（12/8 前奏 + Andante + 桥段 + 强力高潮 + Meno Mosso 尾声）
        expect(LAWRENCE_MELODIC_SCORE.length).toBeGreaterThan(350);
        expect(HERO_MELODY_TRACKS[1].frequencies).toEqual([233.08, 277.18, 311.13, 349.23, 415.3, 554.37]);
        expect(HERO_MELODY_TRACKS[1].stepMs).toBe(326);
        expect(HERO_MELODY_TRACKS[1].swingMs).toBe(0);
        expect(HERO_MELODY_TRACKS[1].totalSteps).toBeGreaterThan(700);
        // 第 1 页 12/8 Lento 前奏（保留 V3.7.59 正确音高，真实 Lento 速度 ♩.≈63 BPM，含钟摆呼吸 rubato）与第 5 页尾声 (stepMs: 390/420)
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.step < 180 && (e.stepMs ?? 0) >= 300 && (e.stepMs ?? 0) <= 380)).toBe(true);
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.stepMs === 390)).toBe(true);
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.stepMs === 420)).toBe(true);

        // 密集段落音画 1:1 校验：第 1 页前奏 180 步（15 小节）与第 4 页 C1 推进 64 步（564..628）零空拍
        const lawrenceByStep = new Map(LAWRENCE_MELODIC_SCORE.map((e) => [e.step, e]));
        for (let s = 0; s < 180; s++) {
            expect(lawrenceByStep.get(s)?.pads.length ?? 0).toBeGreaterThanOrEqual(1);
        }
        for (let s = 564; s < 628; s++) {
            expect(lawrenceByStep.get(s)?.pads.length ?? 0).toBeGreaterThanOrEqual(1);
        }

        // 真实时长表与段落元数据校验
        const lawrenceTimeline = buildHeroTrackTimeline(HERO_MELODY_TRACKS[1]);
        expect(lawrenceTimeline.totalDurationMs).toBeGreaterThan(200_000);
        expect(lawrenceTimeline.sections.map((s) => s.labelKey)).toEqual([
            'landing.statSectionIntro',
            'landing.statSectionTheme',
            'landing.statSectionBridge',
            'landing.statSectionClimax',
            'landing.statSectionCoda',
        ]);
        for (let i = 1; i < lawrenceTimeline.stepOffsetsMs.length; i++) {
            expect(lawrenceTimeline.stepOffsetsMs[i]).toBeGreaterThan(lawrenceTimeline.stepOffsetsMs[i - 1]);
        }
        const midStep = findStepForTimeMs(lawrenceTimeline, lawrenceTimeline.totalDurationMs * 0.5);
        expect(midStep).toBeGreaterThan(0);
        expect(findSectionKeyForStep(lawrenceTimeline.sections, 0)).toBe('landing.statSectionIntro');
        expect(findSectionKeyForStep(lawrenceTimeline.sections, midStep)).toBeTruthy();

        const areYouLostTimeline = buildHeroTrackTimeline(HERO_MELODY_TRACKS[0]);
        expect(areYouLostTimeline.totalDurationMs).toBeGreaterThan(45_000);
        expect(areYouLostTimeline.sections.map((s) => s.labelKey)).toEqual([
            'landing.statSectionIntro',
            'landing.statSectionClimax',
            'landing.statSectionCoda',
        ]);
        expect(HERO_MELODY_TRACKS[0].timbre).toBe('piano');
        expect(HERO_MELODY_TRACKS[0].totalSteps).toBe(320);
        expect(HERO_MELODY_TRACKS[0].stepMs).toBe(158);
        expect(ARE_YOU_LOST_MELODIC_SCORE.length).toBeGreaterThan(100);
        // 核对像素复核 + 规格书关键音高：
        // M1 b1 (step 0): F5 (698.46) + Db3 (138.59); M2 b4 (step 28): Bb4 (466.16)
        // M14 b3 (step 216): Db4 (277.18) + Eb5 (622.25) + Ab5 (830.61) + Bb5 (932.33)
        // M20 b1 (step 304): Bb3 (233.08) + Ab2 (103.83); M19–M20 rit. 渐慢至 ~58 BPM (>250ms)
        expect(ARE_YOU_LOST_MELODIC_SCORE.find((e) => e.step === 0)?.voices?.some((v) => Math.abs(v.freq - 698.46) < 0.2)).toBe(true);
        expect(ARE_YOU_LOST_MELODIC_SCORE.find((e) => e.step === 0)?.voices?.some((v) => Math.abs(v.freq - 138.59) < 0.2)).toBe(true);
        expect(ARE_YOU_LOST_MELODIC_SCORE.find((e) => e.step === 28)?.voices?.some((v) => Math.abs(v.freq - 466.16) < 0.2)).toBe(true);
        const bar14b3 = ARE_YOU_LOST_MELODIC_SCORE.find((e) => e.step === 216);
        expect(bar14b3?.voices?.some((v) => Math.abs(v.freq - 138.59) < 0.2)).toBe(true); // Db3 深沉低音锚点
        expect(bar14b3?.voices?.some((v) => Math.abs(v.freq - 311.13) < 0.2)).toBe(true); // Eb4 内声部
        expect(bar14b3?.voices?.some((v) => Math.abs(v.freq - 415.30) < 0.2)).toBe(true); // Ab4 和声
        expect(bar14b3?.voices?.some((v) => Math.abs(v.freq - 466.16) < 0.2)).toBe(true); // Bb4 主旋律
        const bar20b1 = ARE_YOU_LOST_MELODIC_SCORE.find((e) => e.step === 304);
        expect(bar20b1?.voices?.some((v) => Math.abs(v.freq - 233.08) < 0.2)).toBe(true);
        expect(bar20b1?.voices?.some((v) => Math.abs(v.freq - 103.83) < 0.2)).toBe(true);
        expect(ARE_YOU_LOST_MELODIC_SCORE.some((e) => e.step === 319 && (e.stepMs ?? 0) >= 250)).toBe(true);

        // 第三首《我好想你》完整版：1=A，4/4，♩=76，含前奏/主歌/副歌/间奏/尾奏（约 4 分 55 秒）
        const missYouTimeline = buildHeroTrackTimeline(HERO_MELODY_TRACKS[2]);
        expect(missYouTimeline.totalDurationMs).toBeGreaterThan(240_000);
        expect(HERO_MELODY_TRACKS[2].totalSteps).toBeGreaterThan(1300);
        expect(HERO_MELODY_TRACKS[2].stepMs).toBe(197);
        expect(missYouTimeline.sections.map((s) => s.labelKey)).toEqual([
            'landing.statSectionIntro',
            'landing.statSectionTheme',
            'landing.statSectionClimax',
            'landing.statSectionBridge',
            'landing.statSectionClimax',
            'landing.statSectionCoda',
        ]);
        // M1 b1 (step 0): C#4 (277.18) + D2 (73.42) — 真实温暖音区 1=A3
        expect(MISS_YOU_MELODIC_SCORE.find((e) => e.step === 0)?.voices?.some((v) => Math.abs(v.freq - 277.18) < 0.2)).toBe(true);
        expect(MISS_YOU_MELODIC_SCORE.find((e) => e.step === 0)?.voices?.some((v) => Math.abs(v.freq - 73.42) < 0.2)).toBe(true);
        // M13 b1.5 (step 194): 「开」 C#4 (277.18)
        expect(MISS_YOU_MELODIC_SCORE.find((e) => e.step === 194)?.voices?.some((v) => Math.abs(v.freq - 277.18) < 0.2)).toBe(true);
        // Outro final chord lands on F#4 (369.99) with rit. slowing down
        const missYouLast = [...MISS_YOU_MELODIC_SCORE].reverse().find((e) => e.voices?.length);
        expect(missYouLast?.voices?.some((v) => Math.abs(v.freq - 369.99) < 0.2)).toBe(true);
        expect(missYouTimeline.stepDurationsMs[missYouTimeline.stepDurationsMs.length - 1]).toBeGreaterThan(250);
    });

    it('keeps per-item signature animations, velocity tiers, reduced-motion guard, lazy synth, and UI convention hygiene', () => {
        const script = descriptor.scriptSetup?.content ?? '';
        const style = descriptor.styles.map((s) => s.content).join('\n');

        expect(script).toContain('useHeroRingMeteors');
        expect(script).toContain('useHeroStatSequencer');
        expect(script).toContain("defineAsyncComponent(() => import('./HeroPlayProgress.vue'))");
        expect(script).toContain('IntersectionObserver');
        expect(script).toContain('isHeroInView');
        expect(script).toContain('--stat-tilt-x');
        expect(script).toContain('--stat-tilt-y');
        expect(script).toContain('--stat-glow-x');
        expect(script).toContain('--stat-glow-y');
        expect(script).toContain('prefers-reduced-motion: reduce');
        // 常驻脉冲环模板约束：禁止 v-if / :key 每拍重建 DOM
        expect(descriptor.template!.content).toMatch(/<span\s+class="stat-pulse"\s+aria-hidden="true"\s*><\/span>/);
        expect(descriptor.template!.content).not.toMatch(/v-if="[^"]*"[^>]*class="stat-pulse"/);
        // 轻壳仅持有默认静音状态与 15s 单次视觉预览，不自动加载完整运行时
        expect(sequencerSource).toContain("import('@common/music/services/musicSequencerRuntime')");
        expect(sequencerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*trackCatalog/m);
        expect(sequencerSource).not.toMatch(/import\s+['"][^'"]*pianoSynth['"]/);
        // 按需分片意图预热：仅 hover/focus 写模块缓存，不静态引入重型分片；开声时与 runtime 并行预热合成器
        expect(script).toContain('prefetchFullPlaybackChunks');
        expect(descriptor.template!.content).toMatch(/hero-play-hint__btn--sound[\s\S]*?@pointerenter="prefetchFullPlaybackChunks"/);
        expect(descriptor.template!.content).toMatch(/hero-play-hint__btn--track[\s\S]*?@focus="prefetchFullPlaybackChunks"/);
        expect(preloadSource).not.toMatch(/^\s*import\s+(?!type\b)/m);
        expect(preloadSource).toContain("import('./musicSequencerRuntime')");
        expect(preloadSource).toContain("import('./synth/pianoSynth')");
        expect(preloadSource).toContain("import('../components/GlobalMusicDock.vue')");
        expect(engineSource).toContain("import('../services/musicSequencerRuntime')");
        expect(engineSource).toContain("import('../services/synth/pianoSynth')");
        const onMountedBlock = sequencerSource.slice(sequencerSource.indexOf('onMounted('), sequencerSource.indexOf('onBeforeUnmount('));
        expect(onMountedBlock).not.toContain('ensureRuntime');
        expect(sequencerSource).toContain('STAT_KEY_BINDINGS');
        expect(sequencerSource).toContain('engine ? engine.soundEnabled : ref(false)');
        expect(sequencerSource).toContain('engine ? engine.autoSoundEnabled : ref(false)');
        expect(sequencerSource).toContain('isAudioActive');
        expect(sequencerSource).toContain('audioCtx.close()');
        // 运行时负责视口暂停、键盘演奏、曲谱调度与合成器懒加载
        expect(runtimeSource).toContain('handleOutsideStatPointerDown');
        expect(runtimeSource).toContain("document.removeEventListener('pointerdown', handleOutsideStatPointerDown)");
        expect(runtimeSource).toContain('onVisibilityChange');
        expect(runtimeSource).toContain('isInView');
        expect(runtimeSource).toContain('canRunSequencer');
        expect(runtimeSource).toContain('playNoteTone');
        expect(runtimeSource).toContain("import('./synth/pianoSynth')");
        expect(runtimeSource).toContain("ctx.state !== 'running'");
        expect(runtimeSource).toContain('switchTrack');
        expect(runtimeSource).toContain("window.addEventListener('keydown', onKeydown)");
        expect(runtimeSource).toContain("window.removeEventListener('keydown', onKeydown)");
        expect(runtimeSource).toContain('Escape');
        expect(runtimeSource).toContain('resumeAutoMelody');
        expect(runtimeSource).toContain('toggleSound');
        expect(runtimeSource).toContain('startAutoAudioWhenReady');
        expect(runtimeSource).toContain('onKeydown');
        expect(runtimeSource).toContain('event.isComposing');
        expect(runtimeSource).toContain('hasWrapped');
        // 验证 Lawrence 同一步左手低音先写、右手强音旋律后写时不会丢失力度与延音
        const bar4Step = LAWRENCE_MELODIC_SCORE.find((e) => e.voices && e.voices.length >= 2 && e.velocity === 'accent');
        expect(bar4Step).toBeDefined();
        expect(LAWRENCE_MELODIC_SCORE.some((e) => (e.holdMs ?? 0) >= 680 && e.velocity === 'accent')).toBe(true);
        // 合成器独立第三层异步分片（立体声卷积残响 + 非谐性泛音 + 声像展宽）
        expect(synthSource).toContain('createBiquadFilter');
        expect(synthSource).toContain('createDelay');
        expect(synthSource).toContain('createConvolver');
        expect(synthSource).toContain('createStereoPanner');
        expect(synthSource).toContain('inharmonicFreq');
        expect(synthSource).toContain('createDynamicsCompressor');
        expect(synthSource).toContain("ctx.state !== 'running'");
        expect(sequencerSource).toContain("id: 'areYouLost'");
        expect(sequencerSource).toContain("titleKey: 'landing.statTrackAreYouLost'");
        expect(runtimeSource).toContain('runLookaheadTick');
        expect(runtimeSource).toContain('LOOKAHEAD_WINDOW_SEC');

        // GPU 根因修复断言：纯合成器位移、无模糊光斑、无 brightness 滤镜、无动态 will-change
        expect(style).toContain('contain: layout style paint;');
        const gridDriftBlock = style.match(/@keyframes hero-grid-drift\s*\{(?:[^{}]|\{[^{}]*\})*\}/)?.[0] ?? '';
        expect(gridDriftBlock).toContain('translate3d(42px, 42px, 0)');
        expect(gridDriftBlock).not.toContain('background-position');
        expect(style).not.toContain('filter: blur(');
        const shimmerBlock = style.match(/@keyframes stat-ai-shimmer\s*\{(?:[^{}]|\{[^{}]*\})*\}/)?.[0] ?? '';
        expect(shimmerBlock).toContain('opacity:');
        expect(shimmerBlock).not.toContain('filter:');
        expect(style).not.toContain('will-change: transform');
        expect(style).not.toContain('drop-shadow(');
        expect(style).not.toContain('.hero-play-progress');

        expect(style).toContain('.stat-item--dual');
        expect(style).toContain('.stat-item--basemaps');
        expect(style).toContain('.stat-item--crs');
        expect(style).toContain('.stat-item--analysis');
        expect(style).toContain('.stat-item--fx');
        expect(style).toContain('.stat-item--ai');
        expect(style).toContain('@keyframes stat-ring-orbit');
        expect(style).toContain('@keyframes stat-dial-spin');
        expect(style).toContain('@keyframes stat-dual-flip');
        expect(style).toContain('@keyframes stat-layer-ripple');
        expect(style).toContain('@keyframes stat-crs-lock');
        expect(style).toContain('@keyframes stat-radar-sweep');
        expect(style).toContain('@keyframes stat-fx-drift');
        expect(style).toContain('@keyframes stat-ai-shimmer');
        expect(style).toContain('@keyframes stat-dj-tap');
        expect(style).toContain('@keyframes stat-dj-tap-alt');
        expect(style).toContain('@keyframes stat-dj-tap-soft');
        expect(style).toContain('@keyframes stat-dj-tap-soft-alt');
        expect(style).toContain('@keyframes stat-dj-tap-accent');
        expect(style).toContain('@keyframes stat-dj-tap-accent-alt');
        expect(style).toContain('@keyframes stat-click-pulse');
        expect(style).toContain('@keyframes stat-click-pulse-alt');
        expect(style).toContain('.stat-item.is-beat .stat-face');
        expect(style).toContain('.stat-item.is-beat--soft .stat-face');
        expect(style).toContain('.stat-item.is-beat--accent .stat-face');
        expect(style).toContain('.stat-note-pop');
        expect(style).toContain('.stat-item.is-pulsing .stat-note-pop');
        expect(style).toContain('.stat-item.is-beat .stat-note-pop');
        expect(sequencerSource).toContain('requestIdleCallback');
        expect(sequencerSource).toContain('progressTickMarkers');
        expect(descriptor.template!.content).toContain('progressTickMarkers');
        expect(descriptor.template!.content).not.toContain('.filter(');
        expect(synthSource).toContain('onended');
        expect(synthSource).toContain('disconnect()');
        expect(style).toContain('min-height: 40px');
        // 移动端 HUD 宽度放宽至 360px 上限，并允许长曲名收缩省略，避免撑破行或锁死 320px
        expect(style).toContain('width: min(360px, 100%)');
        expect(style).toContain('.hero-play-hint__btn--track span');
        expect(style).toContain('text-overflow: ellipsis');
        expect(style).not.toMatch(/@media\s*\(hover:\s*none\)[\s\S]*?\.hero-play-hint\s*,\s*\.stat-note-pop__key\s*\{\s*display:\s*none/m);
        expect(style).not.toMatch(/@media\s*\(max-width:\s*768px\)\s*\{\s*\.hero-play-hint\s*,\s*\.stat-note-pop__key\s*\{\s*display:\s*none/m);
        expect(style).not.toMatch(/transition\s*:\s*all\b/);
        expect(source).not.toMatch(/<svg\b/);
        expect(sequencerSource).not.toMatch(/<svg\b/);
        expect(runtimeSource).not.toMatch(/<svg\b/);
        expect(synthSource).not.toMatch(/<svg\b/);
    });

    it('runs the 15s visual theme preview once, pauses offscreen, handles muted taps locally, and only loads full runtime on demand', async () => {
        // 静态校验 15s 预览曲谱完整性
        expect(LAWRENCE_PREVIEW_STEP_MS).toBe(250);
        expect(LAWRENCE_PREVIEW_TOTAL_STEPS).toBe(60);
        expect(LAWRENCE_PREVIEW_STEP_MS * LAWRENCE_PREVIEW_TOTAL_STEPS).toBe(15_000);
        const padsUsed = new Set<number>();
        const velsUsed = new Set<number>();
        for (const [step, pads, vel] of LAWRENCE_PREVIEW_SCORE) {
            expect(step).toBeGreaterThanOrEqual(0);
            expect(step).toBeLessThan(LAWRENCE_PREVIEW_TOTAL_STEPS);
            expect(pads.length).toBeGreaterThanOrEqual(1);
            expect(new Set(pads).size).toBe(pads.length);
            for (const p of pads) {
                expect(p).toBeGreaterThanOrEqual(0);
                expect(p).toBeLessThan(6);
                padsUsed.add(p);
            }
            velsUsed.add(vel);
        }
        expect(padsUsed.size).toBe(6);
        expect(velsUsed.size).toBe(3);

        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const mockWindow = {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockDocument = {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', mockWindow);
        vi.stubGlobal('document', mockDocument);

        const isInView = vue.ref(true);
        let api!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                api = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => false,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView,
                });
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            expect(api.hasActivatedAudio.value).toBe(false);
            expect(api.isPreviewFinished.value).toBe(false);
            expect(api.isLoadingFull.value).toBe(false);

            // 启动延迟（fallback 320ms + startPreview 280ms）后进入 15s 主题预览
            vi.advanceTimersByTime(650);
            expect(Object.keys(api.djBeatMap.value).length).toBeGreaterThan(0);
            expect(api.hasActivatedAudio.value).toBe(false);
            expect(api.isLoadingFull.value).toBe(false);

            // 静音态点击卡片仅触发本地视觉脉冲，不触发完整分包下载
            api.onStatClick('landing.statDualEngine');
            expect(api.userPulseSeqs.value['landing.statDualEngine']).toBe(1);
            expect(api.hasActivatedAudio.value).toBe(false);
            expect(api.isLoadingFull.value).toBe(false);

            // 离屏暂停预览与清空节拍，回屏后继续
            isInView.value = false;
            await nextTick();
            expect(api.djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(1500);
            expect(api.djBeatMap.value).toEqual({});
            expect(api.isPreviewFinished.value).toBe(false);

            isInView.value = true;
            await nextTick();
            vi.advanceTimersByTime(20_000);
            expect(api.isPreviewFinished.value).toBe(true);
            expect(api.djBeatMap.value).toEqual({});

            // 演完 15s 后彻底静息：再推进时间无任何新节拍，也未加载完整包
            vi.advanceTimersByTime(5000);
            expect(api.djBeatMap.value).toEqual({});
            expect(api.hasActivatedAudio.value).toBe(false);

            // 用户主动开启声音 -> 激活音频、挂载进度条信号、触发完整运行时加载
            api.toggleSound();
            expect(api.hasActivatedAudio.value).toBe(true);
            expect(api.isAudioActive.value).toBe(true);
            expect(api.isLoadingFull.value).toBe(true);
        } finally {
            app.unmount();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('freezes offscreen when muted, keeps playing audio across LandingView when unmuted, and stops on unmount', async () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const mockWindow = {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockDocument = {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', mockWindow);
        vi.stubGlobal('document', mockDocument);

        const activeStatKey = vue.ref<string | null>(null);
        const userPulseSeqs = vue.ref<Record<string, number>>({});
        const djBeatMap = vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({});
        const currentTrack = vue.ref<{
            id: string;
            titleKey: string;
            notes: readonly [string, string, string, string, string, string];
        }>(HERO_MELODY_TRACKS[0]);
        const isManualMode = vue.ref(false);
        const soundEnabled = vue.ref(false);
        const autoSoundEnabled = vue.ref(false);
        const isAudioActive = vue.computed(() =>
            isManualMode.value ? soundEnabled.value : soundEnabled.value && autoSoundEnabled.value,
        );
        const progress = vue.ref(0);
        const currentTimeMs = vue.ref(0);
        const totalDurationMs = vue.ref(0);
        const currentSectionKey = vue.ref<string | null>(null);
        const trackSections = vue.ref<readonly HeroTrackSectionMarker[]>([]);
        const isScrubbing = vue.ref(false);
        const isInView = vue.ref(true);
        const ensureAudioContext = vi.fn(() => ({ state: 'running' }) as unknown as AudioContext);

        const runtime = createHeroStatSequencerRuntime({
            activeStatKey,
            userPulseSeqs,
            djBeatMap,
            currentTrack,
            isManualMode,
            soundEnabled,
            autoSoundEnabled,
            isAudioActive,
            progress,
            currentTimeMs,
            totalDurationMs,
            currentSectionKey,
            trackSections,
            isScrubbing,
            options: {
                getKeys: () => HERO_STATS.map((s) => s.labelKey),
                isReducedMotion: () => false,
                isTouchMode: () => false,
                hoveredStatKey: vue.ref<string | null>(null),
                isInView,
            },
            ensureAudioContext,
        });

        try {
            // 1. 默认静音：首拍在视口内产生视觉节拍；滚出视口立即冻结（无节拍、无音频）
            runtime.mount(100);
            expect(totalDurationMs.value).toBeGreaterThan(45_000);
            expect(trackSections.value).toHaveLength(3);
            vi.advanceTimersByTime(120);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);
            expect(ensureAudioContext).not.toHaveBeenCalled();

            isInView.value = false;
            await nextTick();
            expect(djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(2000);
            expect(djBeatMap.value).toEqual({});
            expect(ensureAudioContext).not.toHaveBeenCalled();

            // 滚回视口恢复视觉节拍（Are You Lost 为十六分网格，step 1 为延音空步，step 2 在 360+158ms 触发）
            isInView.value = true;
            await nextTick();
            vi.advanceTimersByTime(600);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);

            // 2. 用户开启声音后：即使滚出 Hero（仍在 LandingView 内），清空视觉节拍但音频持续演奏
            runtime.toggleSound();
            expect(isAudioActive.value).toBe(true);
            ensureAudioContext.mockClear();

            isInView.value = false;
            await nextTick();
            expect(djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(1500);
            expect(djBeatMap.value).toEqual({});
            expect(ensureAudioContext.mock.calls.length).toBeGreaterThanOrEqual(2);

            // 滚回视口不重启/不重复定时器，视觉节拍在跨过延音/休止步后无缝恢复
            isInView.value = true;
            await nextTick();
            vi.advanceTimersByTime(2200);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);

            // clearStatPulse(key) 仅清用户点击脉冲，不误删活跃的自动节拍 djBeatMap[key]
            const activeBeatKey = Object.keys(djBeatMap.value)[0];
            userPulseSeqs.value = { [activeBeatKey]: 99 };
            runtime.clearStatPulse(activeBeatKey);
            expect(userPulseSeqs.value[activeBeatKey]).toBeUndefined();
            expect(djBeatMap.value[activeBeatKey]).toBeDefined();

            // 2.5 拖拽预览不干扰播放推进；松手 seekToRatio 退出手动模式、清理旧脉冲并从目标段落续播
            isScrubbing.value = true;
            runtime.previewSeek(0.8);
            const previewMs = currentTimeMs.value;
            expect(progress.value).toBeCloseTo(0.8, 3);
            expect(currentSectionKey.value).toBe('landing.statSectionCoda');
            vi.advanceTimersByTime(700);
            expect(currentTimeMs.value).toBe(previewMs);

            isManualMode.value = true;
            isScrubbing.value = false;
            const callsBeforeSeek = ensureAudioContext.mock.calls.length;
            runtime.seekToRatio(0.5);
            expect(isManualMode.value).toBe(false);
            expect(progress.value).toBeGreaterThan(0.45);
            expect(progress.value).toBeLessThan(0.55);
            expect(djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(250);
            expect(ensureAudioContext.mock.calls.length).toBeGreaterThan(callsBeforeSeek);

            // 3. 离开 LandingView（卸载 dispose）：彻底停止演奏
            const callsBeforeDispose = ensureAudioContext.mock.calls.length;
            runtime.dispose();
            vi.advanceTimersByTime(2000);
            expect(ensureAudioContext.mock.calls.length).toBe(callsBeforeDispose);
            expect(djBeatMap.value).toEqual({});
        } finally {
            runtime.dispose();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('clamps negative hardware lookahead lead time to 0 instead of wrapping to 100%, and guards onKeydown edge cases', async () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        let intervalFn: (() => void) | null = null;
        const mockWindow = {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: (fn: () => void) => {
                intervalFn = fn;
                return 42;
            },
            clearInterval: () => {
                intervalFn = null;
            },
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockDocument = {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', mockWindow);
        vi.stubGlobal('document', mockDocument);

        const fakeCtx: any = { state: 'running', currentTime: 10.0, resume: vi.fn(async () => {}) };
        const isManualMode = vue.ref(false);
        const soundEnabled = vue.ref(true);
        const autoSoundEnabled = vue.ref(true);
        const isAudioActive = vue.computed(() => soundEnabled.value);
        const progress = vue.ref(0);
        const currentTimeMs = vue.ref(0);
        const totalDurationMs = vue.ref(0);
        const currentSectionKey = vue.ref<string | null>(null);
        const trackSections = vue.ref<readonly HeroTrackSectionMarker[]>([]);
        const isScrubbing = vue.ref(false);
        const userPulseSeqs = vue.ref<Record<string, number>>({});
        const djBeatMap = vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({});
        const isInView = vue.ref(true);

        const runtime = createHeroStatSequencerRuntime({
            activeStatKey: vue.ref<string | null>(null),
            userPulseSeqs,
            djBeatMap,
            currentTrack: vue.ref(HERO_MELODY_TRACKS[0]),
            isManualMode,
            soundEnabled,
            autoSoundEnabled,
            isAudioActive,
            progress,
            currentTimeMs,
            totalDurationMs,
            currentSectionKey,
            trackSections,
            isScrubbing,
            options: {
                getKeys: () => HERO_STATS.map((s) => s.labelKey),
                isReducedMotion: () => false,
                isTouchMode: () => false,
                hoveredStatKey: vue.ref<string | null>(null),
                isInView,
            },
            ensureAudioContext: () => fakeCtx,
        });

        try {
            // 1. 起播 delayMs=260ms 时等待异步 loadSynth() 与 ctx.resume() 完成后进入硬件时钟；leadMs=250ms > stepOffsetsMs[0]=0 不得回绕到 ~100%
            runtime.mount(260);
            vi.useRealTimers();
            for (let i = 0; i < 20 && intervalFn === null; i++) {
                await new Promise((r) => setTimeout(r, 15));
            }
            expect(progress.value).toBe(0);
            expect(currentTimeMs.value).toBe(0);
            expect(intervalFn).not.toBeNull();
            vi.useFakeTimers();

            // 2. onKeydown 忽略 ctrl/meta/alt、defaultPrevented、isComposing、离屏按键；正常 1 切手动；Escape 恢复自动
            const baseEvent = (overrides: Record<string, any> = {}) =>
                ({
                    key: '1',
                    defaultPrevented: false,
                    isComposing: false,
                    ctrlKey: false,
                    metaKey: false,
                    altKey: false,
                    repeat: false,
                    target: null,
                    ...overrides,
                }) as unknown as KeyboardEvent;

            runtime.onKeydown(baseEvent({ ctrlKey: true }));
            runtime.onKeydown(baseEvent({ isComposing: true }));
            runtime.onKeydown(baseEvent({ defaultPrevented: true }));
            expect(isManualMode.value).toBe(false);

            vi.stubGlobal('HTMLElement', class MockHTMLElement {});
            isInView.value = false;
            soundEnabled.value = false;
            autoSoundEnabled.value = false;
            runtime.onKeydown(baseEvent());
            expect(isManualMode.value).toBe(false);

            isInView.value = true;
            runtime.onKeydown(baseEvent());
            expect(isManualMode.value).toBe(true);
            expect(userPulseSeqs.value[HERO_STATS[0].labelKey]).toBe(1);

            runtime.onKeydown(baseEvent({ key: 'Escape' }));
            expect(isManualMode.value).toBe(false);
        } finally {
            runtime.dispose();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('pauses preview and autoplay on touch tap, and switches iOS audio session / silent anchor for speaker playback', async () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const origAudio = (globalThis as any).Audio;

        const mockWindow = {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockDocument = {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockAudioSession = { type: 'auto' };
        vi.stubGlobal('window', mockWindow);
        vi.stubGlobal('document', mockDocument);
        vi.stubGlobal('navigator', {
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)',
            platform: 'iPhone',
            maxTouchPoints: 5,
            audioSession: mockAudioSession,
        });

        // 1. 触控端在 15s 预览期间轻点卡片 -> 进入手动模式、清空节拍、不拉取完整分包；开声切换 playback，静音/卸载恢复 auto
        let api!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                api = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => true,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                });
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            vi.advanceTimersByTime(650);
            expect(Object.keys(api.djBeatMap.value).length).toBeGreaterThan(0);

            api.onStatClick(HERO_STATS[0].labelKey);
            expect(api.isManualMode.value).toBe(true);
            expect(api.djBeatMap.value).toEqual({});
            expect(api.activeStatKey.value).toBe(HERO_STATS[0].labelKey);
            expect(api.isLoadingFull.value).toBe(false);

            vi.advanceTimersByTime(1500);
            expect(api.djBeatMap.value).toEqual({});

            api.toggleSound();
            expect(mockAudioSession.type).toBe('playback');
            api.toggleSound();
            expect(mockAudioSession.type).toBe('auto');
            api.toggleSound();
            expect(mockAudioSession.type).toBe('playback');
            app.unmount();
            expect(mockAudioSession.type).toBe('auto');

            // 2. 旧版 iOS / 无 audioSession WKWebView -> 开声时播放非静音静音 WAV 锚点，卸载时暂停释放
            const playMock = vi.fn(() => Promise.resolve());
            const pauseMock = vi.fn();
            const removeAttributeMock = vi.fn();
            const loadMock = vi.fn();
            const createdAudios: any[] = [];
            vi.stubGlobal('navigator', {
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_6 like Mac OS X)',
                platform: 'iPhone',
                maxTouchPoints: 5,
            });
            vi.stubGlobal(
                'Audio',
                class MockAudio {
                    src: string;
                    loop = false;
                    muted = false;
                    volume = 1;
                    playsInline = false;
                    preload = '';
                    setAttribute = vi.fn();
                    play = playMock;
                    pause = pauseMock;
                    removeAttribute = removeAttributeMock;
                    load = loadMock;
                    constructor(src: string) {
                        this.src = src;
                        createdAudios.push(this);
                    }
                },
            );

            let fallbackApi!: ReturnType<typeof useHeroStatSequencer>;
            const fallbackApp = renderer.createApp({
                setup() {
                    fallbackApi = useHeroStatSequencer({
                        getKeys: () => HERO_STATS.map((s) => s.labelKey),
                        isReducedMotion: () => false,
                        isTouchMode: () => true,
                        hoveredStatKey: vue.ref<string | null>(null),
                        isInView: vue.ref(true),
                    });
                    return {};
                },
                render: () => null,
            });
            fallbackApp.mount(nodeOps.createElement('div'));
            fallbackApi.toggleSound();
            expect(createdAudios).toHaveLength(1);
            expect(createdAudios[0].src).toMatch(/^data:audio\/wav;base64,/);
            expect(createdAudios[0].loop).toBe(true);
            expect(createdAudios[0].playsInline).toBe(true);
            expect(createdAudios[0].muted).toBe(false);
            expect(playMock).toHaveBeenCalledTimes(1);

            fallbackApi.toggleSound();
            expect(pauseMock).toHaveBeenCalledTimes(1);
            fallbackApp.unmount();
            expect(removeAttributeMock).toHaveBeenCalledWith('src');
            expect(loadMock).toHaveBeenCalledTimes(1);

            // 3. 完整 runtime 触控点击 -> 立即暂停自动演奏并进入手动模式；恢复自动后重新起播
            const isManualMode = vue.ref(false);
            const soundEnabled = vue.ref(false);
            const autoSoundEnabled = vue.ref(false);
            const djBeatMap = vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({});
            const userPulseSeqs = vue.ref<Record<string, number>>({});
            const activeStatKey = vue.ref<string | null>(null);
            const runtime = createHeroStatSequencerRuntime({
                activeStatKey,
                userPulseSeqs,
                djBeatMap,
                currentTrack: vue.ref(HERO_MELODY_TRACKS[0]),
                isManualMode,
                soundEnabled,
                autoSoundEnabled,
                isAudioActive: vue.computed(() => soundEnabled.value),
                progress: vue.ref(0),
                currentTimeMs: vue.ref(0),
                totalDurationMs: vue.ref(0),
                currentSectionKey: vue.ref<string | null>(null),
                trackSections: vue.ref<readonly HeroTrackSectionMarker[]>([]),
                isScrubbing: vue.ref(false),
                options: {
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => true,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                },
                ensureAudioContext: () => ({ state: 'running' }) as unknown as AudioContext,
            });
            runtime.mount(100);
            vi.advanceTimersByTime(150);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);

            runtime.onStatClick(HERO_STATS[2].labelKey);
            expect(isManualMode.value).toBe(true);
            expect(djBeatMap.value).toEqual({});
            expect(userPulseSeqs.value[HERO_STATS[2].labelKey]).toBe(1);
            expect(activeStatKey.value).toBe(HERO_STATS[2].labelKey);

            vi.advanceTimersByTime(1500);
            expect(djBeatMap.value).toEqual({});

            runtime.resumeAutoMelody();
            expect(isManualMode.value).toBe(false);
            vi.advanceTimersByTime(320);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);
            runtime.dispose();
        } finally {
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
            if (origAudio !== undefined) (globalThis as any).Audio = origAudio;
        }
    });

    it('supports bidirectional switchTrack(delta) wrapping and ignores non-numeric click events', () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        vi.stubGlobal('window', {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        const currentTrack = vue.ref<{
            id: string;
            titleKey: string;
            notes: readonly [string, string, string, string, string, string];
        }>(HERO_MELODY_TRACKS[0]);
        const runtime = createHeroStatSequencerRuntime({
            activeStatKey: vue.ref<string | null>(null),
            userPulseSeqs: vue.ref<Record<string, number>>({}),
            djBeatMap: vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({}),
            currentTrack,
            isManualMode: vue.ref(true),
            soundEnabled: vue.ref(false),
            autoSoundEnabled: vue.ref(false),
            isAudioActive: vue.computed(() => false),
            progress: vue.ref(0),
            currentTimeMs: vue.ref(0),
            totalDurationMs: vue.ref(0),
            currentSectionKey: vue.ref<string | null>(null),
            trackSections: vue.ref<readonly HeroTrackSectionMarker[]>([]),
            isScrubbing: vue.ref(false),
            options: {
                getKeys: () => HERO_STATS.map((s) => s.labelKey),
                isReducedMotion: () => false,
                isTouchMode: () => false,
                hoveredStatKey: vue.ref<string | null>(null),
                isInView: vue.ref(true),
            },
            ensureAudioContext: () => null,
        });

        try {
            expect(currentTrack.value.id).toBe('areYouLost');
            runtime.switchTrack(-1);
            expect(currentTrack.value.id).toBe('missYou');
            runtime.switchTrack(-1);
            expect(currentTrack.value.id).toBe('lawrence');
            runtime.switchTrack(-1);
            expect(currentTrack.value.id).toBe('areYouLost');
            runtime.switchTrack(1);
            expect(currentTrack.value.id).toBe('lawrence');
            // 传入 MouseEvent 等非数字参数时必须安全回退为 +1
            runtime.switchTrack({ type: 'click' } as unknown as MouseEvent);
            expect(currentTrack.value.id).toBe('missYou');
            runtime.switchTrack(undefined);
            expect(currentTrack.value.id).toBe('areYouLost');
        } finally {
            runtime.dispose();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('renders GlobalMusicDock controls, paradigm split, dual Teleport, collapse/expand orb state, and UI hygiene invariants', async () => {
        const dockPath = resolve(__dirname, '../../src/domains/common/music/components/GlobalMusicDock.vue');
        const dockTsPath = resolve(__dirname, '../../src/domains/common/music/components/GlobalMusicDock.ts');
        const dockSource = readFileSync(dockPath, 'utf-8').replace(/\r\n/g, '\n');
        const dockTsSource = readFileSync(dockTsPath, 'utf-8');
        expect(dockSource).toContain('<script lang="ts" src="./GlobalMusicDock.ts"></script>');
        expect(dockTsSource).toContain('export class Instance');
        expect(dockSource.match(/<Teleport\b/g)).toHaveLength(2);
        const { descriptor: dockDescriptor } = parse(dockSource);
        const compiled = compileTemplate({
            source: dockDescriptor.template!.content
                .replace('<Transition name="dock-popover">', '<div>')
                .replace('</Transition>\n\n            <button', '</div>\n\n            <button'),
            filename: 'GlobalMusicDock.vue',
            id: 'global-music-dock-test',
            compilerOptions: { hoistStatic: false },
        });
        expect(compiled.errors).toEqual([]);
        const impLine = compiled.code.split('\n')[0];
        const bindings = [...impLine.matchAll(/(\w+) as (_?\w+)/g)].map((m) => [m[2], (vue as Record<string, any>)[m[1]]]);
        const render = new Function(
            ...bindings.map((b) => b[0]),
            compiled.code.slice(impLine.length + 1).replace('export function render', 'return function render'),
        )(...bindings.map((b) => b[1]));

        const isPlaying = vue.ref(true);
        const isCollapsed = vue.ref(false);
        const isTimbreOpen = vue.ref(false);
        const timbreMode = vue.ref<'auto' | 'musicBox' | 'organ' | 'guitar'>('auto');
        const emit = vi.fn();
        const toggleCollapse = () => {
            isCollapsed.value = !isCollapsed.value;
            if (isCollapsed.value) isTimbreOpen.value = false;
        };

        const nodeOps = createNodeOps();
        const origCreateElement = nodeOps.createElement;
        nodeOps.createElement = (tag: string) => ({
            ...origCreateElement(tag),
            classList: { add: () => {}, remove: () => {}, contains: () => false },
        });
        const teleportTarget = nodeOps.createElement('body');
        const renderer = createRenderer<any, any>({
            ...nodeOps,
            querySelector: () => teleportTarget,
        });
        const app = renderer.createApp({
            components: {
                ChevronRight: { template: '<span />' },
                Disc3: { template: '<span />' },
                Pause: { name: 'Pause', template: '<span class="icon-pause" />' },
                Play: { name: 'Play', template: '<span class="icon-play" />' },
                SkipBack: { template: '<span />' },
                SkipForward: { template: '<span />' },
                SlidersHorizontal: { template: '<span />' },
                X: { template: '<span />' },
            },
            setup() {
                return {
                    HERO_TIMBRE_OPTIONS,
                    teleportTarget: 'body',
                    isTrailActive: vue.ref(false),
                    isTimbreOpen,
                    timbreMode,
                    activeTimbreLabel: 'landing.timbreAuto',
                    toggleTimbreMenu: () => {
                        isTimbreOpen.value = !isTimbreOpen.value;
                    },
                    onSelectTimbre: (mode: string) => {
                        isTimbreOpen.value = false;
                        emit('select-timbre', mode);
                    },
                    handlePrevTrack: () => emit('prev-track'),
                    handleTogglePlay: () => emit('toggle-play'),
                    handleNextTrack: () => emit('next-track'),
                    handleClose: () => emit('close'),
                    isPlaying,
                    isLoading: vue.ref(false),
                    isCollapsed,
                    isBodyHidden: vue.computed(() => isCollapsed.value),
                    controlTabIndex: vue.computed(() => (isCollapsed.value ? -1 : 0)),
                    trackId: 'areYouLost',
                    trackTitle: 'Are You Lost',
                    formattedCurrentTime: '00:18',
                    formattedTotalTime: '00:52',
                    currentSectionLabel: '前奏',
                    discStyle: { '--dock-progress-deg': '124.6deg' },
                    playButtonLabel: vue.computed(() => (isPlaying.value ? 'landing.musicDockPause' : 'landing.musicDockPlay')),
                    discButtonLabel: vue.computed(() => (isCollapsed.value ? 'landing.musicDockExpand' : 'landing.musicDockCollapse')),
                    dockClasses: vue.computed(() => ({
                        'is-playing': isPlaying.value,
                        'is-collapsed': isCollapsed.value,
                    })),
                    toggleCollapse,
                    emit,
                    t: (key: string) => key,
                };
            },
            render,
        });
        const root = nodeOps.createElement('div');
        app.mount(root);
        await nextTick();

        const dock = findAll(teleportTarget, (n) => hasClass(n, 'music-dock'))[0];
        expect(dock.props.role).toBe('region');
        expect(hasClass(dock, 'is-playing')).toBe(true);
        expect(hasClass(dock, 'is-collapsed')).toBe(false);

        const playBtn = findAll(dock, (n) => hasClass(n, 'music-dock__btn--play'))[0];
        expect(playBtn.props['aria-pressed']).toBe(true);
        expect(playBtn.props['aria-label']).toBe('landing.musicDockPause');
        expect(findAll(playBtn, (n) => hasClass(n, 'icon-pause'))).toHaveLength(1);
        playBtn.props.onClick?.();
        expect(emit).toHaveBeenCalledWith('toggle-play');

        const ctrlBtns = findAll(dock, (n) => hasClass(n, 'music-dock__btn'));
        ctrlBtns[0].props.onClick?.();
        expect(emit).toHaveBeenCalledWith('prev-track');
        ctrlBtns[2].props.onClick?.();
        expect(emit).toHaveBeenCalledWith('next-track');
        const closeBtn = findAll(dock, (n) => hasClass(n, 'music-dock__btn--close'))[0];
        closeBtn.props.onClick?.();
        expect(emit).toHaveBeenCalledWith('close');

        isPlaying.value = false;
        await nextTick();
        expect(playBtn.props['aria-pressed']).toBe(false);
        expect(findAll(playBtn, (n) => hasClass(n, 'icon-play'))).toHaveLength(1);

        const discBtn = findAll(dock, (n) => hasClass(n, 'music-dock__disc'))[0];
        expect(discBtn.props['aria-expanded']).toBe(true);
        discBtn.props.onClick?.();
        await nextTick();
        expect(isCollapsed.value).toBe(true);
        expect(hasClass(dock, 'is-collapsed')).toBe(true);
        expect(discBtn.props['aria-expanded']).toBe(false);
        expect(findAll(discBtn, (n) => hasClass(n, 'music-dock__orb-dot'))).toHaveLength(1);
        discBtn.props.onClick?.();
        await nextTick();
        expect(isCollapsed.value).toBe(false);

        // 乐器音色切换按钮与 7 档直选弹窗
        const timbreBtn = findAll(dock, (n) => hasClass(n, 'music-dock__timbre'))[0];
        expect(timbreBtn.props['aria-expanded']).toBe(false);
        timbreBtn.props.onClick?.();
        await nextTick();
        expect(timbreBtn.props['aria-expanded']).toBe(true);
        const timbreOpts = findAll(dock, (n) => hasClass(n, 'music-dock__timbre-opt'));
        expect(timbreOpts).toHaveLength(11);
        timbreOpts[8].props.onClick?.();
        await nextTick();
        expect(emit).toHaveBeenCalledWith('select-timbre', 'musicBox');
        expect(isTimbreOpen.value).toBe(false);

        app.unmount();

        // UI 约定与架构护栏静态检查（范式化组件由 GlobalMusicDock.ts 承载逻辑）
        const dStyle = dockDescriptor.styles.map((s) => s.content).join('\n');
        expect(dockDescriptor.scriptSetup).toBeNull();
        expect(dockSource).not.toMatch(/<svg\b/);
        expect(dockSource).not.toMatch(/#[0-9a-fA-F]{6}\b/);
        expect(dStyle).not.toMatch(/transition\s*:\s*all\b/);
        expect(dStyle).not.toMatch(/z-index\s*:\s*\d+/);
        expect(dStyle).not.toContain('filter: blur(');
        expect(dStyle).not.toContain('will-change: transform');
        expect(dStyle).not.toContain('drop-shadow(');
        expect(dStyle).toContain('@media (pointer: coarse)');
        expect(dStyle).toContain('min-width: 40px');
        expect(dStyle).toContain('min-height: 40px');
        expect(dStyle).toContain('prefers-reduced-motion: reduce');
        expect(dStyle).toMatch(/\.music-dock__vinyl\s*\{[\s\S]*?animation:\s*dock-vinyl-spin\s+3\.4s\s+linear\s+infinite;[\s\S]*?animation-play-state:\s*paused;/);
        expect(dStyle).toMatch(/\.music-dock\.is-playing\s+\.music-dock__vinyl\s*\{\s*animation-play-state:\s*running;/);
    });

    it('computes smooth cubic Bezier flight arc and manages comet trail arrival/cancel lifecycle', () => {
        const origin = { x: 420, y: 310 };
        const target = { x: 1180, y: 740 };
        const pts = computeFlightControlPoints(origin, target);
        expect(evalCubicBezier(pts[0], pts[1], pts[2], pts[3], 0)).toEqual(origin);
        expect(evalCubicBezier(pts[0], pts[1], pts[2], pts[3], 1)).toEqual(target);
        const mid = evalCubicBezier(pts[0], pts[1], pts[2], pts[3], 0.5);
        const linearMidY = (origin.y + target.y) / 2;
        expect(mid.y).toBeLessThan(linearMidY);

        // 上行轨迹（Register / Landing 右下角 → 顶部 TopBar）：全程保持在视口内（y >= 20）
        const upPts = computeFlightControlPoints({ x: 1240, y: 760 }, { x: 640, y: 30 });
        expect(evalCubicBezier(upPts[0], upPts[1], upPts[2], upPts[3], 0)).toEqual({ x: 1240, y: 760 });
        expect(evalCubicBezier(upPts[0], upPts[1], upPts[2], upPts[3], 1)).toEqual({ x: 640, y: 30 });
        for (let i = 0; i <= 20; i++) {
            const p = evalCubicBezier(upPts[0], upPts[1], upPts[2], upPts[3], i / 20);
            expect(p.y).toBeGreaterThanOrEqual(20);
        }

        // 无 Canvas 时直接触发到达与完成回调
        const fallbackArrive = vi.fn();
        const fallbackComplete = vi.fn();
        const fallbackHandle = runCometFlightTrail(null, origin, target, {
            onArrive: fallbackArrive,
            onComplete: fallbackComplete,
        });
        expect(fallbackArrive).toHaveBeenCalledTimes(1);
        expect(fallbackComplete).toHaveBeenCalledTimes(1);
        fallbackHandle.cancel();

        // 有 Canvas 与 rAF 时驱动到终点并验证 cancel 安全清理
        const origWindow = globalThis.window;
        const origPerformance = globalThis.performance;
        const origRaf = globalThis.requestAnimationFrame;
        const origCaf = globalThis.cancelAnimationFrame;
        let nowMs = 0;
        let nextRafId = 1;
        const rafQueue = new Map<number, FrameRequestCallback>();
        vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2 });
        vi.stubGlobal('performance', { now: () => nowMs });
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });
        vi.stubGlobal('cancelAnimationFrame', (id: number) => {
            rafQueue.delete(id);
        });

        const fakeGrad = { addColorStop: vi.fn() };
        const fakeCtx = {
            setTransform: vi.fn(),
            clearRect: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            arc: vi.fn(),
            stroke: vi.fn(),
            fill: vi.fn(),
            save: vi.fn(),
            restore: vi.fn(),
            setLineDash: vi.fn(),
            createRadialGradient: vi.fn(() => fakeGrad),
            lineCap: '',
            lineJoin: '',
            lineWidth: 0,
            strokeStyle: '',
            fillStyle: '',
        };
        const fakeCanvas = {
            width: 0,
            height: 0,
            getContext: vi.fn(() => fakeCtx),
        } as unknown as HTMLCanvasElement;

        try {
            const onArrive = vi.fn();
            const onComplete = vi.fn();
            const handle = runCometFlightTrail(fakeCanvas, origin, target, {
                durationMs: 600,
                onArrive,
                onComplete,
            });
            expect(fakeCanvas.width).toBe(2560);
            expect(fakeCanvas.height).toBe(1600);

            const stepTo = (ms: number) => {
                nowMs = ms;
                const pending = [...rafQueue.entries()];
                rafQueue.clear();
                for (const [, cb] of pending) cb(ms);
            };
            stepTo(200);
            expect(onArrive).not.toHaveBeenCalled();
            expect(onComplete).not.toHaveBeenCalled();
            stepTo(420);
            expect(onArrive).toHaveBeenCalledTimes(1);
            expect(onComplete).not.toHaveBeenCalled();
            stepTo(610);
            expect(onComplete).toHaveBeenCalledTimes(1);
            expect(fakeCanvas.width).toBe(0);
            expect(fakeCanvas.height).toBe(0);
            handle.cancel();

            // 中途取消清理 rAF 与画布，不再触发 onComplete
            const cancelArrive = vi.fn();
            const cancelComplete = vi.fn();
            const cancelHandle = runCometFlightTrail(fakeCanvas, origin, target, {
                durationMs: 600,
                onArrive: cancelArrive,
                onComplete: cancelComplete,
            });
            expect(rafQueue.size).toBe(1);
            cancelHandle.cancel();
            expect(rafQueue.size).toBe(0);
            expect(fakeCanvas.width).toBe(0);
            expect(cancelComplete).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origPerformance !== undefined) (globalThis as any).performance = origPerformance;
            if (origRaf !== undefined) globalThis.requestAnimationFrame = origRaf;
            if (origCaf !== undefined) globalThis.cancelAnimationFrame = origCaf;
        }
    });

    it('auto-advances to the next track when finishing in audio mode and keeps playing in background tabs', async () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const mockDocListeners = new Map<string, () => void>();
        const mockWindow = {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        const mockDocument = {
            visibilityState: 'visible',
            addEventListener: (name: string, fn: () => void) => mockDocListeners.set(name, fn),
            removeEventListener: (name: string) => mockDocListeners.delete(name),
        };
        vi.stubGlobal('window', mockWindow);
        vi.stubGlobal('document', mockDocument);

        const currentTrack = vue.ref<{
            id: string;
            titleKey: string;
            notes: readonly [string, string, string, string, string, string];
        }>(HERO_MELODY_TRACKS[0]);
        const soundEnabled = vue.ref(false);
        const autoSoundEnabled = vue.ref(false);
        const isAudioActive = vue.computed(() => soundEnabled.value && autoSoundEnabled.value);
        const djBeatMap = vue.ref<Record<string, { seq: number; velocity: 'soft' | 'mid' | 'accent' }>>({});
        const progress = vue.ref(0);
        const currentTimeMs = vue.ref(0);
        const totalDurationMs = vue.ref(0);
        const currentSectionKey = vue.ref<string | null>(null);
        const trackSections = vue.ref<readonly HeroTrackSectionMarker[]>([]);
        const ensureAudioContext = vi.fn(() => ({ state: 'running' }) as unknown as AudioContext);

        const runtime = createHeroStatSequencerRuntime({
            activeStatKey: vue.ref<string | null>(null),
            userPulseSeqs: vue.ref<Record<string, number>>({}),
            djBeatMap,
            currentTrack,
            isManualMode: vue.ref(false),
            soundEnabled,
            autoSoundEnabled,
            isAudioActive,
            progress,
            currentTimeMs,
            totalDurationMs,
            currentSectionKey,
            trackSections,
            isScrubbing: vue.ref(false),
            options: {
                getKeys: () => HERO_STATS.map((s) => s.labelKey),
                isReducedMotion: () => false,
                isTouchMode: () => false,
                hoveredStatKey: vue.ref<string | null>(null),
                isInView: vue.ref(true),
            },
            ensureAudioContext,
        });

        try {
            runtime.mount(20);
            vi.advanceTimersByTime(40);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);

            // 1. 后台标签页：播放态清空视觉节拍但音频调度持续运行
            runtime.toggleSound();
            ensureAudioContext.mockClear();
            mockDocument.visibilityState = 'hidden';
            mockDocListeners.get('visibilitychange')?.();
            expect(djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(1200);
            expect(ensureAudioContext.mock.calls.length).toBeGreaterThanOrEqual(2);

            // 2. 静音态后台标签页：停止调度
            soundEnabled.value = false;
            autoSoundEnabled.value = false;
            mockDocListeners.get('visibilitychange')?.();
            const mutedCalls = ensureAudioContext.mock.calls.length;
            vi.advanceTimersByTime(1000);
            expect(ensureAudioContext.mock.calls.length).toBe(mutedCalls);

            // 3. 切回前台开启音频，跳至第一首末尾并推进时间 -> 自动切换到 lawrence 并重置进度
            mockDocument.visibilityState = 'visible';
            soundEnabled.value = true;
            autoSoundEnabled.value = true;
            mockDocListeners.get('visibilitychange')?.();
            runtime.seekToRatio(0.9999);
            expect(currentTrack.value.id).toBe('areYouLost');
            vi.advanceTimersByTime(800);
            expect(currentTrack.value.id).toBe('lawrence');
            expect(progress.value).toBeLessThan(0.05);
        } finally {
            runtime.dispose();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('persists playback across Hero detach/reattach, syncs timbre, docks in TopBar on wide view, and closes cleanly', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const mockMedia = {
            matches: true,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', {
            matchMedia: () => mockMedia,
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        const targetA = {
            getKeys: () => HERO_STATS.map((s) => s.labelKey),
            isReducedMotion: () => false,
            isTouchMode: () => false,
            hoveredStatKey: vue.ref<string | null>(null),
            isInView: vue.ref(true),
        };
        const targetB = {
            getKeys: () => HERO_STATS.map((s) => s.labelKey),
            isReducedMotion: () => false,
            isTouchMode: () => false,
            hoveredStatKey: vue.ref<string | null>(null),
            isInView: vue.ref(true),
        };

        let controller!: ReturnType<typeof useMusicDockController>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                controller = useMusicDockController({}, vi.fn());
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            const engine = getGlobalMusicEngine();
            attachGlobalHeroTarget(targetA);
            toggleGlobalSound();
            await nextTick();
            expect(globalMusicState.active).toBe(true);
            expect(globalMusicState.isPlaying).toBe(true);
            expect(controller.dockMode.value).toBe('landing-float');
            expect(controller.teleportTarget.value).toBe('body');

            setGlobalTimbreMode('musicBox');
            await nextTick();
            expect(globalMusicState.timbreMode).toBe('musicBox');
            expect(controller.timbreMode.value).toBe('musicBox');

            // 模拟进入地图页：Hero 卸载但播放持续；桌面宽屏停靠 #topbar-music-slot
            engine.djBeatMap.value = { 'landing.statDualEngine': { seq: 1, velocity: 'mid' } };
            detachGlobalHeroTarget(targetA);
            expect(engine.djBeatMap.value).toEqual({});
            expect(globalMusicState.active).toBe(true);
            expect(globalMusicState.isPlaying).toBe(true);

            setTopBarMounted(true);
            await nextTick();
            expect(controller.dockMode.value).toBe('topbar');
            expect(controller.teleportTarget.value).toBe('#topbar-music-slot');

            // 切回落地页重新挂载 Hero
            setTopBarMounted(false);
            attachGlobalHeroTarget(targetB);
            await nextTick();
            expect(controller.dockMode.value).toBe('landing-float');
            expect(engine.heroInView.value).toBe(true);

            // 关闭按钮彻底停止并卸载悬浮宿主
            closeGlobalMusic();
            await nextTick();
            expect(globalMusicState.active).toBe(false);
            expect(globalMusicState.isPlaying).toBe(false);
            expect(engine.hasActivatedAudio.value).toBe(false);
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('defers the dock-to-TopBar orbital glide while GlobalLoading is active and launches once loading finishes', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const origRaf = globalThis.requestAnimationFrame;
        const origCaf = globalThis.cancelAnimationFrame;
        const mockMedia = {
            matches: true,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', {
            innerWidth: 1280,
            innerHeight: 800,
            devicePixelRatio: 1,
            matchMedia: (query: string) =>
                query.includes('1120px')
                    ? mockMedia
                    : { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() },
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());

        const pinia = createPinia();
        setActivePinia(pinia);
        const appStore = useAppStore();
        appStore.loading = true;

        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let controller!: ReturnType<typeof useMusicDockController>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                controller = useMusicDockController({}, vi.fn());
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            await nextTick();
            let rect = { left: 1180, top: 720, width: 44, height: 44 };
            controller.discBtnEl.value = { getBoundingClientRect: () => rect } as unknown as HTMLButtonElement;

            // loading 期间切换到 TopBar：隐藏目标并暂缓发射轨迹
            setTopBarMounted(true);
            await nextTick();
            expect(controller.dockMode.value).toBe('topbar');
            expect(controller.isTrailActive.value).toBe(false);
            expect(controller.isBodyHidden.value).toBe(true);

            // GlobalLoading 退场后：从旧右下角坐标滑翔飞向顶栏新坐标
            rect = { left: 618, top: 12, width: 36, height: 36 };
            appStore.loading = false;
            await nextTick();
            await nextTick();
            expect(controller.isTrailActive.value).toBe(false);
            // 无 canvas 上下文时 fallback 会立即完成到达并展开胶囊
            expect(controller.isBodyHidden.value).toBe(false);
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            setActivePinia(undefined as any);
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
            if (origRaf !== undefined) globalThis.requestAnimationFrame = origRaf;
            if (origCaf !== undefined) globalThis.cancelAnimationFrame = origCaf;
        }
    });

    it('keeps GlobalMusicDock UI synced with engine state after Hero component unmounts', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const mockMedia = {
            matches: true,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };
        vi.stubGlobal('window', {
            matchMedia: (query: string) =>
                query.includes('1120px')
                    ? mockMedia
                    : { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() },
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let hero!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const heroApp = renderer.createApp({
            setup() {
                hero = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => false,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                    persistGlobal: true,
                });
                return {};
            },
            render: () => null,
        });

        const dockRef = vue.ref<any>(null);
        const DockNoRender = { ...GlobalMusicDockDef, render: () => null };
        const dockApp = renderer.createApp({
            render: () => vue.h(DockNoRender, { ref: dockRef }),
        });

        try {
            // 1. 在 LandingHero 组件 setup 中初始化全局单例引擎并开启播放
            heroApp.mount(nodeOps.createElement('div'));
            hero.toggleSound();
            const engine = getGlobalMusicEngine();
            await vi.waitFor(() => {
                expect(engine.runtime).not.toBeNull();
            });
            await nextTick();
            expect(globalMusicState.active).toBe(true);
            expect(globalMusicState.isPlaying).toBe(true);

            // 2. 卸载 Hero 组件（触发 Vue EffectScope 回收），验证全局引擎 computed/watch 未被销毁
            heroApp.unmount();
            await nextTick();

            // 3. 以无 props 方式挂载真实 GlobalMusicDock 定义（复现 App.vue 场景与 Boolean prop  coercion）
            dockApp.mount(nodeOps.createElement('div'));
            await nextTick();
            const dock = dockRef.value;
            expect(dock).toBeTruthy();
            expect(globalMusicState.isPlaying).toBe(true);
            expect(dock.isPlaying).toBe(true);

            // 4. 暂停 / 播放双向同步
            dock.handleTogglePlay();
            await nextTick();
            expect(globalMusicState.isPlaying).toBe(false);
            expect(dock.isPlaying).toBe(false);

            dock.handleTogglePlay();
            await nextTick();
            expect(globalMusicState.isPlaying).toBe(true);
            expect(dock.isPlaying).toBe(true);

            // 5. 切歌（下一首 / 上一首）双向同步曲目与总时长
            dock.handleNextTrack();
            await nextTick();
            expect(globalMusicState.trackId).toBe('lawrence');
            expect(dock.trackId).toBe('lawrence');
            expect(dock.formattedTotalTime).not.toBe('00:00');

            dock.handlePrevTrack();
            await nextTick();
            expect(globalMusicState.trackId).toBe('areYouLost');
            expect(dock.trackId).toBe('areYouLost');

            // 6. 音色切换同步
            dock.onSelectTimbre('musicBox');
            await nextTick();
            expect(globalMusicState.timbreMode).toBe('musicBox');
            expect(dock.timbreMode).toBe('musicBox');

            // 7. 播放时间与进度环角度同步
            engine.currentTimeMs.value = 25_000;
            engine.progress.value = 0.5;
            await nextTick();
            expect(globalMusicState.formattedCurrentTime).toBe('00:25');
            expect(dock.formattedCurrentTime).toBe('00:25');
            expect(dock.discStyle['--dock-progress-deg']).toBe('180.0deg');

            // 8. 关闭彻底停播并卸载宿主
            dock.handleClose();
            await nextTick();
            expect(globalMusicState.active).toBe(false);
            expect(globalMusicState.isPlaying).toBe(false);
        } finally {
            dockApp.unmount();
            heroApp.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('keeps mobile map dock clear of bottom-right vertical controls and preserves touch target order', () => {
        const dockPath = resolve(__dirname, '../../src/domains/common/music/components/GlobalMusicDock.vue');
        const dockSource = readFileSync(dockPath, 'utf-8');
        const { descriptor } = parse(dockSource, { filename: 'GlobalMusicDock.vue' });
        const style = descriptor.styles.map((s) => s.content).join('\n');

        const max640Idx = style.indexOf('@media (max-width: 640px)');
        const coarseIdx = style.indexOf('@media (pointer: coarse)');
        expect(max640Idx).toBeGreaterThan(-1);
        expect(coarseIdx).toBeGreaterThan(max640Idx);

        const max640Block = style.slice(max640Idx, coarseIdx);
        expect(max640Block).toContain('.music-dock--landing-float');
        expect(max640Block).not.toMatch(/\.music-dock:not\(\.music-dock--topbar\)\s*\{[^}]*bottom:\s*max\(10px/);
        expect(max640Block).not.toContain('.music-dock--map-float:not(.is-collapsed)');

        const coarseBlock = style.slice(coarseIdx);
        expect(coarseBlock).toContain('.music-dock.music-dock--map-float');
        expect(coarseBlock).toContain('bottom: max(180px, calc(env(safe-area-inset-bottom, 0px) + 178px))');
        expect(coarseBlock).toContain('min-height: 40px');
    });

    it('offsets Message below TopBar only when global music is active', async () => {
        resetGlobalMusicBridge();
        const messageRef = vue.ref<any>(null);
        const MessageNoRender = { ...MessageDef, render: () => null };
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            render: () => vue.h(MessageNoRender, { ref: messageRef }),
        });

        try {
            app.mount(nodeOps.createElement('div'));
            await nextTick();
            const msg = messageRef.value;
            expect(msg).toBeTruthy();
            expect(msg.isBelowTopBar).toBe(false);

            // TopBar 挂载但音乐未开启：保持原位（不下移）
            setTopBarMounted(true);
            await nextTick();
            expect(msg.isBelowTopBar).toBe(false);

            // 开启音乐：下移避让内嵌播放器
            globalMusicState.active = true;
            await nextTick();
            expect(msg.isBelowTopBar).toBe(true);

            // 关闭音乐：回到原位
            globalMusicState.active = false;
            await nextTick();
            expect(msg.isBelowTopBar).toBe(false);

            // 音乐开启但 TopBar 未挂载：保持原位
            globalMusicState.active = true;
            setTopBarMounted(false);
            await nextTick();
            expect(msg.isBelowTopBar).toBe(false);
        } finally {
            app.unmount();
            resetGlobalMusicBridge();
        }
    });

    it('does not double-trigger pad notes when the global runtime already owns the keydown listener', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const origHTMLElement = (globalThis as any).HTMLElement;
        const keydownHandlers: Array<(e: any) => void> = [];
        const docListeners = new Map<string, Array<(e: any) => void>>();
        vi.stubGlobal('HTMLElement', class HTMLElement {});
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
            addEventListener: (type: string, handler: (e: any) => void) => {
                if (type === 'keydown') keydownHandlers.push(handler);
            },
            removeEventListener: (type: string, handler: (e: any) => void) => {
                if (type !== 'keydown') return;
                const idx = keydownHandlers.indexOf(handler);
                if (idx >= 0) keydownHandlers.splice(idx, 1);
            },
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: (type: string, handler: (e: any) => void) => {
                const list = docListeners.get(type) ?? [];
                list.push(handler);
                docListeners.set(type, list);
            },
            removeEventListener: vi.fn(),
        });

        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let hero!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                hero = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => false,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                    persistGlobal: true,
                });
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            hero.toggleSound();
            const engine = getGlobalMusicEngine();
            await vi.waitFor(() => {
                expect(engine.runtime).not.toBeNull();
            });
            // hook onMounted 与 runtime.mount 各自注册了一个 window keydown 监听
            expect(keydownHandlers.length).toBeGreaterThanOrEqual(2);

            const event = {
                key: '1',
                defaultPrevented: false,
                isComposing: false,
                ctrlKey: false,
                metaKey: false,
                altKey: false,
                repeat: false,
                target: {},
            };
            // 按注册顺序依次派发：修复前早监听会在微任务里再调一次 rt.onKeydown，脉冲被触发两次
            for (const handler of [...keydownHandlers]) handler(event);
            await Promise.resolve();
            await nextTick();
            const key = HERO_STATS[0].labelKey;
            expect(hero.userPulseSeqs.value[key]).toBe(1);
            expect(hero.isManualMode.value).toBe(true);
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
            if (origHTMLElement !== undefined) (globalThis as any).HTMLElement = origHTMLElement;
        }
    });

    it('fully disposes the global runtime on close, resets track metadata on rebuild, and restores the 15s landing preview', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            setInterval: globalThis.setInterval.bind(globalThis),
            clearInterval: globalThis.clearInterval.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let hero!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                hero = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => false,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                    persistGlobal: true,
                });
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            hero.toggleSound();
            const engine = getGlobalMusicEngine();
            await vi.waitFor(() => {
                expect(engine.runtime).not.toBeNull();
            });
            expect(hero.hasActivatedAudio.value).toBe(true);
            expect(hero.isPreviewFinished.value).toBe(false);

            // 切到第二首后再关闭
            hero.switchTrack();
            await nextTick();
            expect(globalMusicState.trackId).toBe('lawrence');

            closeGlobalMusic();
            await nextTick();
            expect(engine.runtime).toBeNull();
            expect(engine.runtimePromise).toBeNull();
            expect(engine.isLoadingFull.value).toBe(false);
            expect(engine.hasActivatedAudio.value).toBe(false);
            expect(hero.isManualMode.value).toBe(false);
            expect(hero.progress.value).toBe(0);
            expect(globalMusicState.active).toBe(false);

            // 重新开启：新建 runtime 的 trackIndex 归零，曲目元数据必须同步回 areYouLost
            hero.toggleSound();
            await vi.waitFor(() => {
                expect(engine.runtime).not.toBeNull();
            });
            await nextTick();
            expect(globalMusicState.trackId).toBe('areYouLost');

            // 再次关闭后 15s 纯视觉预览自动恢复（watch hasActivatedAudio -> startPreview(280)）
            closeGlobalMusic();
            await nextTick();
            expect(engine.runtime).toBeNull();
            await vi.waitFor(
                () => {
                    expect(Object.keys(hero.djBeatMap.value).length).toBeGreaterThan(0);
                },
                { timeout: 1500 },
            );
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('dismisses the timbre menu on Escape and outside pointerdown without closing on inside clicks', async () => {
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const docListeners = new Map<string, Array<(e: any) => void>>();
        const addDocListener = (type: string, handler: (e: any) => void) => {
            const list = docListeners.get(type) ?? [];
            list.push(handler);
            docListeners.set(type, list);
        };
        const removeDocListener = (type: string, handler: (e: any) => void) => {
            const list = docListeners.get(type) ?? [];
            const idx = list.indexOf(handler);
            if (idx >= 0) list.splice(idx, 1);
            docListeners.set(type, list);
        };
        const dispatchDoc = (type: string, event: any) => {
            for (const handler of [...(docListeners.get(type) ?? [])]) handler(event);
        };
        vi.stubGlobal('window', {
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: addDocListener,
            removeEventListener: removeDocListener,
        });
        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let controller!: ReturnType<typeof useMusicDockController>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                controller = useMusicDockController({}, vi.fn());
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            await nextTick();
            const insideNode = {};
            controller.dockRootEl.value = {
                contains: (node: unknown) => node === insideNode,
            } as unknown as HTMLElement;

            controller.toggleTimbreMenu();
            await nextTick();
            expect(controller.isTimbreOpen.value).toBe(true);
            // 点击播放器内部不关闭
            dispatchDoc('pointerdown', { target: insideNode });
            expect(controller.isTimbreOpen.value).toBe(true);
            // 点击外部关闭并移除监听
            dispatchDoc('pointerdown', { target: {} });
            await nextTick();
            expect(controller.isTimbreOpen.value).toBe(false);
            expect(docListeners.get('pointerdown')?.length ?? 0).toBe(0);

            controller.toggleTimbreMenu();
            await nextTick();
            expect(controller.isTimbreOpen.value).toBe(true);
            const stopPropagation = vi.fn();
            dispatchDoc('keydown', { key: 'Escape', stopPropagation });
            await nextTick();
            expect(controller.isTimbreOpen.value).toBe(false);
            expect(stopPropagation).toHaveBeenCalledTimes(1);
            expect(docListeners.get('keydown')?.length ?? 0).toBe(0);
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('restarts the 15s preview from step 0 and reattaches visibility listeners after closing the full player', async () => {
        vi.useFakeTimers();
        const origWindow = globalThis.window;
        const origDocument = globalThis.document;
        const docListeners = new Map<string, Array<(e: any) => void>>();
        const addDocListener = (type: string, handler: (e: any) => void) => {
            const list = docListeners.get(type) ?? [];
            list.push(handler);
            docListeners.set(type, list);
        };
        const removeDocListener = (type: string, handler: (e: any) => void) => {
            const list = docListeners.get(type) ?? [];
            const idx = list.indexOf(handler);
            if (idx >= 0) list.splice(idx, 1);
            docListeners.set(type, list);
        };
        const dispatchDoc = (type: string) => {
            for (const handler of [...(docListeners.get(type) ?? [])]) handler({});
        };
        vi.stubGlobal('window', {
            setTimeout: globalThis.setTimeout.bind(globalThis),
            clearTimeout: globalThis.clearTimeout.bind(globalThis),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        vi.stubGlobal('document', {
            visibilityState: 'visible',
            addEventListener: addDocListener,
            removeEventListener: removeDocListener,
        });
        resetGlobalMusicEngineForTest();
        resetGlobalMusicBridge();

        let hero!: ReturnType<typeof useHeroStatSequencer>;
        const nodeOps = createNodeOps();
        const renderer = createRenderer<any, any>(nodeOps);
        const app = renderer.createApp({
            setup() {
                hero = useHeroStatSequencer({
                    getKeys: () => HERO_STATS.map((s) => s.labelKey),
                    isReducedMotion: () => false,
                    isTouchMode: () => false,
                    hoveredStatKey: vue.ref<string | null>(null),
                    isInView: vue.ref(true),
                    persistGlobal: true,
                });
                return {};
            },
            render: () => null,
        });

        try {
            app.mount(nodeOps.createElement('div'));
            // 完整演完 15s 预览（320ms 启动 + 280ms 首拍延迟 + 60 × 250ms）
            vi.advanceTimersByTime(320 + 280 + 15_500);
            expect(hero.isPreviewFinished.value).toBe(true);
            // 预览结束后 visibilitychange 监听已解绑，且不残留节拍
            expect(docListeners.get('visibilitychange')?.length ?? 0).toBe(0);
            expect(hero.djBeatMap.value).toEqual({});

            // 模拟用户开声后关闭全站播放器（无 runtime 的暂停态关闭路径）
            const engine = getGlobalMusicEngine();
            engine.hasActivatedAudio.value = true;
            await nextTick();
            closeGlobalMusic();
            await nextTick();
            expect(engine.isPreviewFinished.value).toBe(false);
            expect(engine.hasActivatedAudio.value).toBe(false);
            expect(docListeners.get('visibilitychange')?.length ?? 0).toBe(1);

            // 从第 0 步重新开始，而不是停在终态
            vi.advanceTimersByTime(300);
            expect(Object.keys(hero.djBeatMap.value).length).toBeGreaterThan(0);

            // 重新挂载的 visibilitychange 监听在切后台时暂停、回前台后继续
            (globalThis as any).document.visibilityState = 'hidden';
            dispatchDoc('visibilitychange');
            expect(hero.djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(1000);
            expect(hero.djBeatMap.value).toEqual({});
            (globalThis as any).document.visibilityState = 'visible';
            dispatchDoc('visibilitychange');
            vi.advanceTimersByTime(300);
            expect(Object.keys(hero.djBeatMap.value).length).toBeGreaterThan(0);
        } finally {
            app.unmount();
            resetGlobalMusicEngineForTest();
            resetGlobalMusicBridge();
            vi.useRealTimers();
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
            if (origDocument !== undefined) (globalThis as any).document = origDocument;
        }
    });

    it('clamps flight control points horizontally inside the viewport', () => {
        const origWindow = globalThis.window;
        vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });
        try {
            const up = computeFlightControlPoints({ x: 1240, y: 760 }, { x: 640, y: 30 });
            for (const pt of [up[1], up[2]]) {
                expect(pt.x).toBeGreaterThanOrEqual(12);
                expect(pt.x).toBeLessThanOrEqual(1268);
            }
            const down = computeFlightControlPoints({ x: 1250, y: 120 }, { x: 1260, y: 760 });
            for (const pt of [down[1], down[2]]) {
                expect(pt.x).toBeGreaterThanOrEqual(12);
                expect(pt.x).toBeLessThanOrEqual(1268);
            }
        } finally {
            vi.unstubAllGlobals();
            if (origWindow !== undefined) (globalThis as any).window = origWindow;
        }
    });
});
