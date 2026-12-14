import { findPresentationTarget, getPresentation, updatePresentation } from '@common/portrayal';
import { asRecord, normalizeLabel, normalizeSymbol } from '@common/portrayal/documents';
import { DEFAULT_LABEL, DEFAULT_SYMBOL } from '@common/portrayal/presets';
import type { TargetRef } from '@common/portrayal';
import type { MapCommandResult } from './shared';

/** 受限 Agent 表达参数：只接受声明过的符号/标注字段，不暴露任意引擎调用。 */
export interface PresentationCommandParams {
    layerId?: unknown;
    featureId?: unknown;
    style?: unknown;
    label?: unknown;
    sourcePolicy?: unknown;
    expectedRevision?: unknown;
}

/** 验证非空稀疏属性；未知字段或 null 必须报错，不能静默成功。 */
function validateFields(input: unknown, allowed: object): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('style/label must be an object');
    const record = asRecord(input);
    if (!Object.keys(record).length) throw new Error('At least one style/label property is required');
    for (const [key, value] of Object.entries(record)) {
        if (!Object.hasOwn(allowed, key) || value === null || value === undefined) throw new Error(`Unsupported property: ${key}`);
    }
    return record;
}

/** 为当前引擎创建双指令；依赖注册端口和统一事务，错误与能力诊断原样回传。 */
export function createPresentationCommands(engine: TargetRef['engine']) {
    /** 按引擎、图层和可选要素定位，再校验补丁并提交到 portrayal。 */
    async function apply(kind: 'style' | 'label', params: PresentationCommandParams = {}): Promise<MapCommandResult> {
        try {
            const allowed = new Set(['layerId', 'featureId', 'expectedRevision', kind, ...(kind === 'style' ? ['sourcePolicy'] : [])]);
            for (const key of Object.keys(params)) if (!allowed.has(key)) throw new Error(`Unsupported argument: ${key}`);
            if (typeof params.layerId !== 'string' || !params.layerId.trim() || params.layerId.length > 512) throw new Error('layerId is required');
            const layerId = engine === 'cesium' ? params.layerId.trim().replace(/^cesium:/, '') : params.layerId.trim();
            if (params.featureId !== undefined && (typeof params.featureId !== 'string' || !params.featureId || params.featureId.length > 512)) throw new Error('featureId must be a nonempty string');
            if (params.expectedRevision !== undefined && (typeof params.expectedRevision !== 'number' || !Number.isSafeInteger(params.expectedRevision) || params.expectedRevision < 0)) throw new Error('expectedRevision must be a nonnegative integer');
            if (params.sourcePolicy !== undefined && !['preserve', 'merge', 'replace'].includes(String(params.sourcePolicy))) throw new Error('Invalid sourcePolicy');
            if (params.featureId && params.sourcePolicy !== undefined) throw new Error('sourcePolicy applies to a layer only');
            const fields = kind === 'style' ? normalizeSymbol(validateFields(params.style, DEFAULT_SYMBOL)) : normalizeLabel(validateFields(params.label, DEFAULT_LABEL));
            const owner = findPresentationTarget(layerId, engine);
            if (!owner) return { success: false, code: 'TARGET_NOT_FOUND', layerId, message: 'No unambiguous registered presentation target for this layer in the active engine' };
            const target = { ...owner, ...(params.featureId ? { featureId: params.featureId as string } : {}) };
            const snapshot = getPresentation(target);
            const patch = { [kind === 'style' ? 'symbol' : 'label']: fields,
                // Explicit layer edits must be able to override imported source appearance.
                ...(!params.featureId && kind === 'style' ? { sourcePolicy: params.sourcePolicy ?? 'merge' } : {}) };
            const result = await updatePresentation({ target, patch, expectedRevision: params.expectedRevision as number | undefined ?? snapshot?.revision });
            return { ...result, layerId, ...(params.featureId ? { featureId: params.featureId } : {}),
                message: result.message ?? (result.success ? (kind === 'style' ? '图层符号已更新' : '图层标注已更新') : result.code) };
        } catch (error) {
            return { success: false, code: 'INVALID_ARGUMENT', message: error instanceof Error ? error.message : String(error) };
        }
    }
    return {
        setLayerStyle: (params?: PresentationCommandParams) => apply('style', params),
        setLayerLabel: (params?: PresentationCommandParams) => apply('label', params),
    };
}
