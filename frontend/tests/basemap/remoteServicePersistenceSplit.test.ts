import { describe, expect, it } from 'vitest';
import {
    snapshotWmsSublayerStyles,
    wmsStyleForSublayer,
} from '@common/basemap/remoteServicePersistence';

describe('R2-W3 remoteServicePersistence helpers', () => {
    it('snapshots WMS sublayer styles in request order and falls back safely', () => {
        const styles = snapshotWmsSublayerStyles({
            layersParam: 'roads,rivers,parks',
            styles: 'line_red,water_blue',
        });
        expect(styles).toEqual({
            roads: 'line_red',
            rivers: 'water_blue',
            parks: '',
        });

        expect(
            wmsStyleForSublayer(
                {
                    id: 's1',
                    kind: 'wms',
                    url: 'https://example.com/wms',
                    endpoint: 'https://example.com/wms',
                    title: 'WMS',
                    selectedLayerId: 'roads',
                    layerLabel: 'roads',
                    layersParam: 'roads,rivers',
                    sublayers: [],
                    selectedIds: [],
                    layerOrder: [],
                    styles: 'line_red,water_blue',
                    wmsSublayerStyles: styles,
                    queryable: true,
                    visible: true,
                    opacity: 1,
                    createdAt: 0,
                },
                'rivers',
            ),
        ).toBe('water_blue');
    });
});
