/* eslint-disable vue/one-component-per-file -- 测试包含组件替身与挂载宿主。 */
import { createRenderer, defineComponent, nextTick, reactive, ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@common/app/useLocale', () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock('@common/shell/useMessage', () => ({ useMessage: () => ({}) }));
vi.mock('@common/weather/stores/useWeatherStore', () => ({ useWeatherStore: () => ({}) }));
vi.mock('@common/compass/stores/useCompassStore', () => ({ useCompassStore: () => ({ setPlacementMode: vi.fn() }) }));
vi.mock('@common/chat/stores/useChatStore', () => ({ useChatStore: () => ({ openChatSignal: 0 }) }));
vi.mock('@common/app/stores/useAppStore', () => ({ useAppStore: () => ({}) }));
vi.mock('pinia', () => ({ storeToRefs: () => ({ logMonitorVisible: ref(false) }) }));
vi.mock('@common/ui/UiMenu.vue', () => ({ default: defineComponent({ render: () => null }) }));
vi.mock('@common/ui/UiPopover.vue', () => ({ default: defineComponent({ render: () => null }) }));

import { Instance as TopBarInstance } from '../../src/domains/common/shell/TopBar';
import { useHomePanels } from '../../src/app/composables/useHomePanels';

function mountPanels(is3DMode = ref(false)) {
    let panels!: ReturnType<typeof useHomePanels>;
    const renderer = createRenderer<any, any>({
        createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
        setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {},
        parentNode: () => null, nextSibling: () => null,
    });
    const app = renderer.createApp(defineComponent({
        setup() {
            panels = useHomePanels({
                is3DMode,
                mapContainerRef: ref(null),
                replaceMapView: vi.fn().mockResolvedValue(undefined),
            });
            return () => null;
        },
    }));
    app.mount({});
    return { panels, is3DMode, unmount: () => app.unmount() };
}

describe('map view feature binding', () => {
    it('uses the real 3D state on direct entry and emits requests without a local toggle', () => {
        const props = reactive({ isWeatherBoardMode: false, is3DMode: true });
        const emit = vi.fn();
        const topbar = new TopBarInstance(props, { emit } as any);
        expect(topbar.is3DMode).toBe(true);
        topbar.handleToggle3D();
        expect(emit).toHaveBeenCalledWith('activate-feature', { key: '3d', label: 'topbar.view3d' });
        expect(emit).toHaveBeenCalledWith('toggle-3d');
        expect(topbar.is3DMode).toBe(true);
        props.is3DMode = false;
        expect(topbar.is3DMode).toBe(false);
        topbar.handleToggle3D();
        expect(emit).toHaveBeenLastCalledWith('toggle-3d');
        expect(emit).toHaveBeenCalledWith('activate-feature', { key: '3d', label: 'topbar.view2d' });
    });

    it('keeps the feature title in sync across switches from any entry and a failed request', async () => {
        const { panels, is3DMode, unmount } = mountPanels();
        try {
            panels.handleActivateFeature({ key: '3d', label: 'stale label' });
            await nextTick();
            expect(panels.activeFeature.value.label).toBe('topbar.view2d');
            // A failed request leaves the actual mode and its title unchanged.
            await nextTick();
            expect(panels.activeFeature.value.label).toBe('topbar.view2d');
            is3DMode.value = true;
            await nextTick();
            expect(panels.activeFeature.value.label).toBe('topbar.view3d');
            is3DMode.value = false;
            await nextTick();
            expect(panels.activeFeature.value.label).toBe('topbar.view2d');
            is3DMode.value = true;
            await nextTick();
            expect(panels.activeFeature.value.label).toBe('topbar.view3d');
        } finally {
            unmount();
        }
    });

    it('preserves another active feature while a view switch occurs', async () => {
        const { panels, is3DMode, unmount } = mountPanels();
        try {
            panels.handleActivateFeature({ key: 'buildings', label: 'buildings' });
            is3DMode.value = true;
            await nextTick();
            expect(panels.activeFeature.value).toEqual({ key: 'buildings', label: 'buildings' });
        } finally {
            unmount();
        }
    });
});
