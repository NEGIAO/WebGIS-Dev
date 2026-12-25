import { describe, expect, it } from 'vitest';
import {
    isCesiumStyleSupportedType,
    isCesiumVectorType,
    OPACITY_SUPPORTED_TYPES,
} from '@cesium-domain/stores/cesiumLayerTypes';

describe('R2-W3 cesiumLayerTypes predicates', () => {
    it('classifies vector/style-supported and opacity-supported types accurately', () => {
        expect(isCesiumStyleSupportedType('geojson')).toBe(true);
        expect(isCesiumStyleSupportedType('3dtiles')).toBe(false);
        expect(isCesiumVectorType('kml')).toBe(true);
        expect(isCesiumVectorType('tif')).toBe(false);
        expect(OPACITY_SUPPORTED_TYPES.has('3dtiles')).toBe(true);
        expect(OPACITY_SUPPORTED_TYPES.has('imagery')).toBe(true);
    });
});
