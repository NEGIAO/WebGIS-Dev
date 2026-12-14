import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Cesium from '../../node_modules/cesium/Source/Cesium.js';

afterEach(() => vi.unstubAllGlobals());

function createTerria() {
    return {
        scene: { camera: { heading: 0 }, postRender: new Cesium.Event() },
        afterWidgetChanged: new Cesium.Event(),
    };
}

describe('Cesium navigation render subscriptions', () => {
    it('removes the compass postRender callback when its view model is destroyed', async () => {
        vi.stubGlobal('window', { Cesium });
        const { default: NavigationViewModel } = await import('../../src/domains/cesium/vendors/cesium-navigation/viewModels/NavigationViewModel');
        const terria = createTerria();
        const viewModel = new NavigationViewModel({ terria, controls: [] });

        expect(terria.scene.postRender.numberOfListeners).toBe(1);
        terria.scene.camera.heading = 1;
        terria.scene.postRender.raiseEvent();
        expect(viewModel.heading).toBe(1);

        viewModel.destroy();
        expect(terria.scene.postRender.numberOfListeners).toBe(0);
        terria.scene.camera.heading = 2;
        terria.scene.postRender.raiseEvent();
        expect(viewModel.heading).toBe(1);
    });

    it('removes the scale legend postRender callback when its view model is destroyed', async () => {
        vi.stubGlobal('window', { Cesium });
        const { default: DistanceLegendViewModel } = await import('../../src/domains/cesium/vendors/cesium-navigation/viewModels/DistanceLegendViewModel');
        const terria = createTerria();
        const viewModel = new DistanceLegendViewModel({ terria });

        expect(terria.scene.postRender.numberOfListeners).toBe(1);
        viewModel.destroy();
        expect(terria.scene.postRender.numberOfListeners).toBe(0);
    });

    it('does not subscribe to postRender when the scale legend is disabled', async () => {
        vi.stubGlobal('window', { Cesium });
        const { default: DistanceLegendViewModel } = await import('../../src/domains/cesium/vendors/cesium-navigation/viewModels/DistanceLegendViewModel');
        const terria = createTerria();
        const viewModel = new DistanceLegendViewModel({ terria, enableDistanceLegend: false });

        expect(terria.scene.postRender.numberOfListeners).toBe(0);
        terria.afterWidgetChanged.raiseEvent();
        expect(terria.scene.postRender.numberOfListeners).toBe(0);
        viewModel.destroy();
        expect(terria.scene.postRender.numberOfListeners).toBe(0);
    });
});
