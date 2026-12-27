import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as vue from 'vue';
import { createRenderer, nextTick } from 'vue';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import { describe, expect, it, vi } from 'vitest';
import { HERO_STATS } from '../../src/app/data/landingConfig';
import {
    buildHeroTrackTimeline,
    CANON_MELODIC_SCORE,
    CANON_TOTAL_STEPS,
    findSectionKeyForStep,
    findStepForTimeMs,
    HERO_MELODY_TRACKS,
    LAWRENCE_MELODIC_SCORE,
    type HeroTrackSectionMarker,
} from '../../src/app/data/heroMelodyScores';
import {
    LAWRENCE_PREVIEW_SCORE,
    LAWRENCE_PREVIEW_STEP_MS,
    LAWRENCE_PREVIEW_TOTAL_STEPS,
    useHeroStatSequencer,
} from '../../src/app/composables/useHeroStatSequencer';
import { createHeroStatSequencerRuntime } from '../../src/app/composables/heroStatSequencerRuntime';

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
    const runtimePath = resolve(__dirname, '../../src/app/composables/heroStatSequencerRuntime.ts');
    const synthPath = resolve(__dirname, '../../src/app/composables/heroStatSynth.ts');
    const source = readFileSync(vuePath, 'utf-8');
    const progressSource = readFileSync(progressPath, 'utf-8');
    const sequencerSource = readFileSync(sequencerPath, 'utf-8');
    const runtimeSource = readFileSync(runtimePath, 'utf-8');
    const synthSource = readFileSync(synthPath, 'utf-8');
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
                    toggleSound,
                    onScrubStart,
                    onScrubPreview,
                    onScrubCommit,
                    onScrubCancel,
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
        const expectedNotes = ['La', 'Do', 'Re', 'Mi', 'Sol', "Do'"];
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
        const hintLabel = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__label'))[0];
        expect(findAll(hintLabel, (n) => n.text === 'landing.statKeyHint')).toHaveLength(1);

        const soundBtns = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__btn--sound'));
        expect(soundBtns).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => n.text === 'landing.statPlayFull')).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => hasClass(n, 'icon-volume-off'))).toHaveLength(1);
        soundBtns[0].props.onClick?.();
        expect(toggleSound).toHaveBeenCalledTimes(1);

        // 15s 预览演完且仍静音：提示文案切换为预览完成引导
        isPreviewFinished.value = true;
        await nextTick();
        expect(findAll(hintLabel, (n) => n.text === 'landing.statPreviewDoneHint')).toHaveLength(1);

        const trackBtns = findAll(autoHint[0], (n) => hasClass(n, 'hero-play-hint__btn--track'));
        expect(trackBtns).toHaveLength(1);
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
        expect(findAll(soundBtns[0], (n) => hasClass(n, 'icon-volume-on'))).toHaveLength(1);
        expect(findAll(soundBtns[0], (n) => n.text === 'landing.statPlayFull')).toHaveLength(0);
        expect(soundBtns[0].props['aria-busy']).toBe(true);

        // 再次静音态：进度条已挂载但收起（open = false）
        isAudioActive.value = false;
        isLoadingFull.value = false;
        await nextTick();
        expect(stubs[0].props['data-open']).toBe('false');

        // 切歌到卡农后音符气泡联动更新
        currentTrack.value = HERO_MELODY_TRACKS[1];
        await nextTick();
        const canonNotes = ['Do', 'Re', 'Mi', 'Sol', 'La', "Do'"];
        buttons.forEach((btn, idx) => {
            const notePops = findAll(btn, (n) => hasClass(n, 'stat-note-pop'));
            expect(findAll(notePops[0], (n) => n.text === canonNotes[idx])).toHaveLength(1);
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
        expect(findAll(panel, (n) => hasClass(n, 'hero-play-progress__tick'))).toHaveLength(4);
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

        // 验证脚本正确发出 scrub-* 事件及 UI 约定门禁 + 移动端失焦与窄屏换行
        const pScript = progressDescriptor.scriptSetup?.content ?? '';
        const pStyle = progressDescriptor.styles.map((s) => s.content).join('\n');
        expect(pScript).toContain("emit('scrub-start')");
        expect(pScript).toContain("emit('scrub-preview'");
        expect(pScript).toContain("emit('scrub-commit'");
        expect(pScript).toContain("emit('scrub-cancel')");
        expect(progressDescriptor.template!.content).toContain('@lostpointercapture="onProgressPointerCancel"');
        expect(pStyle).toContain('height: 40px');
        expect(pStyle).toContain('width: 100%');
        expect(pStyle).toContain('@media (max-width: 480px)');
        expect(pStyle).toContain('order: -1');
        expect(pStyle).not.toMatch(/transition\s*:\s*all\b/);
        expect(progressSource).not.toMatch(/<svg\b/);
        expect(progressSource).not.toMatch(/#[0-9a-fA-F]{6}\b/);
        expect(pStyle).not.toMatch(/z-index\s*:\s*\d+/);
    });

    it('defines valid 64-step 6-pad scores for both Lawrence (default) and Canon tracks', () => {
        expect(HERO_MELODY_TRACKS).toHaveLength(2);
        expect(HERO_MELODY_TRACKS[0].id).toBe('lawrence');
        expect(HERO_MELODY_TRACKS[0].score).toBe(LAWRENCE_MELODIC_SCORE);
        expect(HERO_MELODY_TRACKS[1].id).toBe('canon');
        expect(HERO_MELODY_TRACKS[1].score).toBe(CANON_MELODIC_SCORE);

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
                expect(event.step).toBeLessThan(Math.max(track.totalSteps, CANON_TOTAL_STEPS));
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

    it('preserves full 5-page Db major / Bb minor Lawrence score and exact Canon chords', () => {
        // 完整 5 页原版《Merry Christmas Mr. Lawrence》（12/8 前奏 + Andante + 桥段 + 强力高潮 + Meno Mosso 尾声）
        expect(LAWRENCE_MELODIC_SCORE.length).toBeGreaterThan(350);
        expect(HERO_MELODY_TRACKS[0].frequencies).toEqual([233.08, 277.18, 311.13, 349.23, 415.3, 554.37]);
        expect(HERO_MELODY_TRACKS[0].stepMs).toBe(326);
        expect(HERO_MELODY_TRACKS[0].swingMs).toBe(0);
        expect(HERO_MELODY_TRACKS[0].totalSteps).toBeGreaterThan(700);
        // 第 1 页 12/8 前奏 (stepMs: 218) 与第 5 页尾声 (stepMs: 390/420) 均完整涵盖
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.stepMs === 218)).toBe(true);
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.stepMs === 390)).toBe(true);
        expect(LAWRENCE_MELODIC_SCORE.some((e) => e.stepMs === 420)).toBe(true);

        // 密集段落音画 1:1 校验：第 1 页前奏 180 步与第 4 页 C1 推进 64 步零空拍
        const lawrenceByStep = new Map(LAWRENCE_MELODIC_SCORE.map((e) => [e.step, e]));
        for (let s = 0; s < 180; s++) {
            expect(lawrenceByStep.get(s)?.pads.length ?? 0).toBeGreaterThanOrEqual(1);
        }
        for (let s = 564; s < 628; s++) {
            expect(lawrenceByStep.get(s)?.pads.length ?? 0).toBeGreaterThanOrEqual(1);
        }

        // 真实时长表与段落元数据校验
        const lawrenceTimeline = buildHeroTrackTimeline(HERO_MELODY_TRACKS[0]);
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

        const canonTimeline = buildHeroTrackTimeline(HERO_MELODY_TRACKS[1]);
        expect(canonTimeline.totalDurationMs).toBeGreaterThan(10_000);
        expect(canonTimeline.sections.map((s) => s.labelKey)).toEqual([
            'landing.statSectionTheme',
            'landing.statSectionClimax',
        ]);

        expect(CANON_MELODIC_SCORE).toHaveLength(43);
        // 《卡农》高潮和弦与 strumMs/holdMs 完整保留
        expect(CANON_MELODIC_SCORE.find((e) => e.step === 48)).toEqual({
            step: 48,
            pads: [0, 2, 5],
            velocity: 'accent',
            strumMs: 18,
        });
        expect(CANON_MELODIC_SCORE.find((e) => e.step === 56)).toEqual({
            step: 56,
            pads: [0, 2, 3, 5],
            velocity: 'accent',
            strumMs: 16,
            holdMs: 640,
        });
        expect(CANON_MELODIC_SCORE.find((e) => e.step === 60)).toEqual({
            step: 60,
            pads: [0, 5],
            velocity: 'mid',
            holdMs: 620,
        });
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
        expect(sequencerSource).toContain("import('./heroStatSequencerRuntime')");
        expect(sequencerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*heroMelodyScores/m);
        expect(sequencerSource).not.toMatch(/import\s+['"]\.\/heroStatSynth['"]/);
        const onMountedBlock = sequencerSource.slice(sequencerSource.indexOf('onMounted('), sequencerSource.indexOf('onBeforeUnmount('));
        expect(onMountedBlock).not.toContain('ensureRuntime');
        expect(sequencerSource).toContain('STAT_KEY_BINDINGS');
        expect(sequencerSource).toContain('soundEnabled = ref(false)');
        expect(sequencerSource).toContain('autoSoundEnabled = ref(false)');
        expect(sequencerSource).toContain('isAudioActive');
        expect(sequencerSource).toContain('audioCtx.close()');
        // 运行时负责视口暂停、键盘演奏、曲谱调度与合成器懒加载
        expect(runtimeSource).toContain('handleOutsideStatPointerDown');
        expect(runtimeSource).toContain("document.removeEventListener('pointerdown', handleOutsideStatPointerDown)");
        expect(runtimeSource).toContain('onVisibilityChange');
        expect(runtimeSource).toContain('isInView');
        expect(runtimeSource).toContain('canRunSequencer');
        expect(runtimeSource).toContain('playNoteTone');
        expect(runtimeSource).toContain("import('./heroStatSynth')");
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
        // 合成器独立第三层异步分片
        expect(synthSource).toContain('createBiquadFilter');
        expect(synthSource).toContain('createDelay');
        expect(synthSource).toContain('createDynamicsCompressor');
        expect(synthSource).toContain("ctx.state !== 'running'");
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
            expect(totalDurationMs.value).toBeGreaterThan(200_000);
            expect(trackSections.value).toHaveLength(5);
            vi.advanceTimersByTime(120);
            expect(Object.keys(djBeatMap.value).length).toBeGreaterThan(0);
            expect(ensureAudioContext).not.toHaveBeenCalled();

            isInView.value = false;
            await nextTick();
            expect(djBeatMap.value).toEqual({});
            vi.advanceTimersByTime(2000);
            expect(djBeatMap.value).toEqual({});
            expect(ensureAudioContext).not.toHaveBeenCalled();

            // 滚回视口恢复视觉节拍
            isInView.value = true;
            await nextTick();
            vi.advanceTimersByTime(400);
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
            expect(currentSectionKey.value).toBe('landing.statSectionClimax');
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
});
