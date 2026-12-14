import { getActiveMapEngineAdapter } from '@common/map-adapter/useMapEngineAdapter';
import { executeImport, getActiveImportScene, type ImportContext, type ImportFeedback, type ImportResult } from './pipeline';
import type { GisDispatchInput } from './gisUploadPayload';

/** Public intake payloads retain source fetching inside the same task as parsing and registration. */
export interface ImportIntake extends GisDispatchInput {
    origin?: string;
    feedback?: ImportFeedback;
    signal?: AbortSignal;
    activity?: 'foreground' | 'background';
    load?: (signal: AbortSignal, context: ImportContext) => Promise<GisDispatchInput>;
}

/** Route a UI import to the mounted engine port; missing ports produce a visible failed result. */
export function importIntoActiveScene(payload: ImportIntake, engine?: 'ol' | 'cesium'): Promise<ImportResult> {
    const selectedEngine = engine || (getActiveMapEngineAdapter()?.engineType === 'cesium' ? 'cesium' : 'ol');
    const mountedScene = getActiveImportScene(selectedEngine);
    const sceneId = mountedScene || `unavailable-${selectedEngine}`;
    return executeImport({
        engine: selectedEngine,
        sceneId,
        displayName: payload.name || String(payload.resources?.[0]?.name || '数据'),
        source: payload.load ? { kind: 'deferred-upload', load: payload.load } : { kind: 'upload', payload },
        origin: payload.origin || 'upload',
        feedback: payload.feedback,
        signal: payload.signal,
        activity: payload.activity,
        idleTimeoutMs: 120000,
        isCurrent: mountedScene ? () => getActiveImportScene(selectedEngine) === sceneId : undefined,
    });
}
