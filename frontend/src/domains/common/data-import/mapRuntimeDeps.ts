import 'ol/ol.css';
import Map from 'ol/Map';
import View from 'ol/View';
import { fromLonLat, toLonLat } from 'ol/proj';
import { defaults as defaultControls } from 'ol/control/defaults.js';
import ScaleLine from 'ol/control/ScaleLine';
import OverviewMap from 'ol/control/OverviewMap';
import { createEmpty, extend as extendExtent, isEmpty as isExtentEmpty } from 'ol/extent';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import XYZ from 'ol/source/XYZ';
import VectorSource from 'ol/source/Vector';
import DragBox from 'ol/interaction/DragBox';

let mapRuntimeDepsPromise: any = null;

const mapRuntimeDeps = {
    Map,
    View,
    fromLonLat,
    toLonLat,
    defaultControls,
    ScaleLine,
    OverviewMap,
    createEmpty,
    extendExtent,
    isExtentEmpty,
    TileLayer,
    VectorLayer,
    XYZ,
    VectorSource,
    DragBox,
};

/**
 * Resolve OpenLayers runtime dependencies from a lazily loaded module and cache the result.
 */
export function loadMapRuntimeDeps() {
    if (!mapRuntimeDepsPromise) {
        mapRuntimeDepsPromise = Promise.resolve(mapRuntimeDeps);
    }
    return mapRuntimeDepsPromise;
}
