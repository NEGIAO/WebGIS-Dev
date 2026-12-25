import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { ref } from 'vue';
import { createServiceFeatureIdentify } from '@ol/layer/composables/useServiceFeatureIdentify';
import { shouldSkipIdentifyForCompass } from '@ol/layer/composables/compassIdentifyGuard';

vi.mock('ol/Observable', () => ({
    unByKey: vi.fn(),
}));

describe('R2-W3 useServiceFeatureIdentify', () => {
    it('does not skip identify when compass is disabled and disposes cleanly', () => {
        setActivePinia(createPinia());
        expect(shouldSkipIdentifyForCompass(null, { pixel: [10, 10] })).toBe(false);

        const off = vi.fn();
        const fakeMap = {
            on: vi.fn(() => ({ key: off })),
        };
        const mapRef = ref<any>(fakeMap);
        const identify = createServiceFeatureIdentify({
            mapInstanceRef: mapRef,
            onIdentifyResult: vi.fn(),
        });
        expect(fakeMap.on).toHaveBeenCalledWith('singleclick', expect.any(Function));
        identify.dispose();
    });
});
