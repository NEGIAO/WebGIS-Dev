/**
 * Source placement snapshots for reversible terrain fitting.
 *
 * Entity and Property instances remain weakly owned by Cesium; the snapshot keeps their original
 * Property identity (including undefined/default state) and never serializes SDK objects to TOC.
 */
const placementFields: Record<string, readonly string[]> = {
    polyline: ['clampToGround'],
    point: ['heightReference', 'disableDepthTestDistance'],
    label: ['heightReference', 'disableDepthTestDistance'],
    billboard: ['heightReference', 'disableDepthTestDistance'],
    polygon: ['height', 'perPositionHeight', 'heightReference', 'extrudedHeightReference'],
    corridor: ['height', 'heightReference', 'extrudedHeightReference'],
    rectangle: ['height', 'heightReference', 'extrudedHeightReference'],
    ellipse: ['height', 'heightReference', 'extrudedHeightReference'],
    model: ['heightReference'],
};

interface PlacementPropertySnapshot {
    graphicsName: string;
    graphics: any;
    propertyName: string;
    property: unknown;
}

const snapshots = new WeakMap<object, Map<string, PlacementPropertySnapshot>>();

/** Read one placement property at its current time for inheritance decisions. */
export function readPlacementProperty(graphics: any, propertyName: string, time?: any): any {
    const value = graphics?.[propertyName];
    if (value && typeof value.getValue === 'function') {
        try { return value.getValue(time); } catch { return undefined; }
    }
    return value;
}

/** Set a static placement value only when it differs; retain dynamic Property definitions. */
export function writePlacementProperty(graphics: any, propertyName: string, value: unknown): boolean {
    if (!graphics) return false;
    const current = graphics[propertyName];
    if (current === value || current?.isConstant === false) return false;
    // SDK Graphics setters wrap primitives in ConstantProperty; comparing the wrapper to a primitive
    // always differs and needlessly raises definitionChanged on every terrain fit.
    if (value !== undefined && typeof current?.getValue === 'function') {
        try { if (current.getValue() === value) return false; } catch { /* Replace unreadable static values. */ }
    }
    graphics[propertyName] = value;
    return true;
}

/** Capture original placement properties once, before the first clamp mutation. */
export function captureSourcePlacement(entity: any): void {
    if (!entity || typeof entity !== 'object') return;
    let snapshot = snapshots.get(entity);
    if (!snapshot) {
        snapshot = new Map();
        snapshots.set(entity, snapshot);
    }

    for (const [graphicsName, properties] of Object.entries(placementFields)) {
        const graphics = entity[graphicsName];
        if (!graphics || typeof graphics !== 'object') continue;
        for (const propertyName of properties) {
            const key = `${graphicsName}.${propertyName}`;
            if (!snapshot.has(key)) snapshot.set(key, {
                graphicsName,
                graphics,
                propertyName,
                property: graphics[propertyName],
            });
        }
    }
}

/** Restore the original Property references and missing-property state; leave unstaged entities intact. */
export function restoreSourcePlacement(entity: any): boolean {
    const snapshot = entity && typeof entity === 'object' ? snapshots.get(entity) : undefined;
    if (!snapshot) return false;
    let changed = false;
    for (const entry of snapshot.values()) {
        // Portrayal edits can replace a Graphics object while retaining its entity ID. Restore only
        // placement fields onto the current object so symbol edits stay intact and terrain state resets.
        const graphics = entity[entry.graphicsName];
        if (!graphics) continue;
        if (graphics[entry.propertyName] === entry.property) continue;
        graphics[entry.propertyName] = entry.property;
        changed = true;
    }
    return changed;
}

/** Restore source placement for a whole layer, preserving Graphics and Property identity. */
export function restoreDataSourcePlacement(dataSource: any): number {
    const entities = dataSource?.entities?.values;
    if (!Array.isArray(entities)) return 0;
    let restored = 0;
    for (const entity of entities) if (restoreSourcePlacement(entity)) restored += 1;
    return restored;
}

/** Yield between bounded entity batches so terrain changes do not monopolize the main thread. */
export function yieldPlacementFrame(): Promise<void> {
    return new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
        else setTimeout(resolve, 0);
    });
}
