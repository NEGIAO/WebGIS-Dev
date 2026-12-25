import { bindImportActivityPipeline } from '../importActivityBridge';
import { normalizeImportError, redactImportResource } from './errors';
import type { ImportEngine } from './types';

export interface LayerHealthEvent { code?: string; message: string; resource?: string; severity?: 'warning' | 'error'; httpStatus?: number; recovered?: boolean }
export interface LayerHealthRegistration {
    ownerId: string; sceneId: string; engine: ImportEngine; sourceRevision?: string | number;
    displayName: string; dispose?: () => void;
}
export interface LayerHealthSnapshot extends Omit<LayerHealthRegistration, 'dispose'> {
    status: 'healthy' | 'degraded'; count: number; lastEvent?: LayerHealthEvent;
}
export interface LayerHealthHandle { report(event: LayerHealthEvent): void; dispose(): void }
type HealthEntry = { registration: LayerHealthRegistration; snapshot: LayerHealthSnapshot; notified: boolean; active: boolean };
const entries = new Map<string, HealthEntry>();
const subscribers = new Set<() => void>();
const healthKey = (sceneId: string, engine: ImportEngine, ownerId: string) => JSON.stringify([sceneId, engine, ownerId]);

function notify(): void { for (const listener of subscribers) { try { listener(); } catch (error) { console.warn('[LayerHealth] listener failed', error); } } }

/** Attach stream health to the existing layer owner; a replacement invalidates all previous callbacks. */
export function registerLayerHealth(registration: LayerHealthRegistration): LayerHealthHandle {
    const key = healthKey(registration.sceneId, registration.engine, registration.ownerId);
    const previous = entries.get(key);
    if (previous) { previous.active = false; try { previous.registration.dispose?.(); } catch (error) { console.warn('[LayerHealth] old listener disposal failed', error); } }
    const { dispose: _dispose, ...summary } = registration;
    summary.displayName = redactImportResource(summary.displayName);
    const entry: HealthEntry = { registration, snapshot: { ...summary, status: 'healthy', count: 0 }, notified: false, active: true };
    entries.set(key, entry); notify();
    return {
        report(event) { if (entries.get(key) === entry && entry.active) report(entry, event); },
        dispose() {
            if (entries.get(key) !== entry) return;
            entry.active = false; entries.delete(key);
            try { registration.dispose?.(); } catch (error) { console.warn('[LayerHealth] listener disposal failed', error); }
            notify();
        },
    };
}

/** Address a scene explicitly when owners may share IDs; ambiguous owner-only lookup is never broadcast. */
export function reportLayerHealth(ownerId: string, event: LayerHealthEvent, sceneId?: string, engine?: ImportEngine): boolean {
    const matches = [...entries.values()].filter((entry) => entry.active && entry.registration.ownerId === ownerId
        && (!sceneId || entry.registration.sceneId === sceneId) && (!engine || entry.registration.engine === engine));
    if (matches.length !== 1) return false;
    report(matches[0]!, event); return true;
}

function report(entry: HealthEntry, event: LayerHealthEvent): void {
    if (event.recovered) {
        entry.snapshot.status = 'healthy'; entry.snapshot.lastEvent = undefined; entry.snapshot.count = 0;
        // One notification per source revision, including repeated recovery/failure oscillation.
        notify(); return;
    }
    entry.snapshot.status = 'degraded'; entry.snapshot.count++;
    entry.snapshot.lastEvent = { ...event, message: redactImportResource(event.message), ...(event.resource ? { resource: redactImportResource(event.resource) } : {}) };
    notify();
    if (entry.notified) return;
    entry.notified = true;
    void import('@common/shell/useMessage').then(({ useMessage }) => {
        if (!entry.active || entries.get(healthKey(entry.registration.sceneId, entry.registration.engine, entry.registration.ownerId)) !== entry || entry.snapshot.status !== 'degraded') return;
        useMessage().warning(`${redactImportResource(entry.registration.displayName)}部分数据加载失败：${entry.snapshot.lastEvent?.message || '请检查数据源'}`, { duration: 6000 });
    }).catch((error) => console.warn('[LayerHealth] feedback failed', normalizeImportError(error)));
}

/** Read serializable health state without duplicating the existing registry records or SDK handles. */
export function listLayerHealth(): LayerHealthSnapshot[] { return [...entries.values()].map((entry) => ({ ...entry.snapshot, lastEvent: entry.snapshot.lastEvent ? { ...entry.snapshot.lastEvent } : undefined })); }

/** Observe health changes for TOC status projections; unsubscribe during host disposal. */
export function subscribeLayerHealth(listener: () => void): () => void { subscribers.add(listener); return () => { subscribers.delete(listener); }; }

bindImportActivityPipeline({
    listHealth: listLayerHealth,
    subscribeHealth: subscribeLayerHealth,
});
