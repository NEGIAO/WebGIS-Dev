import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ init: vi.fn(), destroy: vi.fn(), construct: vi.fn() }));
vi.mock('../../src/domains/cesium/modules/cloud/lib/ThreeGeospatialPipeline', () => ({
    ThreeGeospatialPipeline: class {
        init = state.init;
        destroy = state.destroy;
        constructor(viewer: unknown, options: unknown) { state.construct(viewer, options); }
    },
}));
import { createCloudAtmosphere } from '../../src/domains/cesium/modules/cloud/lib/createCloudAtmosphere';

beforeEach(() => { state.init.mockReset(); state.destroy.mockReset(); state.construct.mockClear(); });

describe('cloud factory cleanup', () => {
    it('releases partially initialized pipeline resources and preserves the original error', async () => {
        const failure = new Error('missing cloud volume texture');
        state.init.mockRejectedValue(failure);
        state.destroy.mockImplementation(() => { throw new Error('secondary cleanup failure'); });
        await expect(createCloudAtmosphere({}, { cloudsAssetsBase: '/cloud/' })).rejects.toBe(failure);
        expect(state.destroy).toHaveBeenCalledTimes(1);
    });

    it('leaves a successfully initialized pipeline alive for its caller', async () => {
        state.init.mockResolvedValue(undefined);
        const instance = await createCloudAtmosphere({}, { cloudsAssetsBase: '/cloud/' });
        expect(instance).toHaveProperty('destroy');
        expect(state.destroy).not.toHaveBeenCalled();
    });
});
