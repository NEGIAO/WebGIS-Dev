/** 多选表达编排：逐owner事务、明确混合值，只把用户修改字段写入所有选中目标。 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import { useMapEngineAdapter } from '@common/map-adapter';
import {
    findPresentationTarget, getPresentation, updatePresentation,
    type ApplyResult, type PresentationSnapshot, type TargetRef,
} from '@common/portrayal';
import type { usePresentationEditor } from './usePresentationEditor';
import type { useStyleEditor } from './useStyleEditor';

interface BatchEntry { id: string; target: TargetRef; snapshot: PresentationSnapshot }
export interface MixedPresentationField { path: string; group: 'symbol' | 'label'; key: string }

/** 只接受已注册的具体图层；树分组等无绑定 id 自然被 findTarget 拒绝。 */
function addressFor(id: string, activeEngine: string): TargetRef | null {
    return id.startsWith(CESIUM_NODE_PREFIX)
        ? findPresentationTarget(id.slice(CESIUM_NODE_PREFIX.length), 'cesium')
        : findPresentationTarget(id, id.startsWith('rsvc:') && activeEngine === 'cesium' ? 'cesium' : 'openlayers');
}

/** 为多选图层提供独立批量状态；成功与失败逐项公开，不假称跨引擎原子事务。 */
export function useBatchPresentationEditor(
    forms: ReturnType<typeof useStyleEditor>,
    primary: ReturnType<typeof usePresentationEditor>,
    selectedId: Ref<string>,
    selectedIds: Ref<string[]>,
) {
    const { activeEngineType } = useMapEngineAdapter();
    const enabled = ref(false);
    const entries = ref<BatchEntry[]>([]);
    const forcedFields = ref<string[]>([]);
    const outcomes = ref<Array<{ id: string; result: ApplyResult }>>([]);
    let generation = 0;
    let settingPrimary = false;

    /** 使用快照副本作为并发校验基线，外部更新不会悄悄替换用户编辑版本。 */
    function readEntries(): BatchEntry[] {
        return [...new Set(selectedIds.value)].flatMap((id) => {
            const target = addressFor(id, activeEngineType.value); const snapshot = target ? getPresentation(target) : null;
            return target && snapshot ? [{ id, target, snapshot }] : [];
        });
    }

    const availableCount = computed(() => { void primary.snapshot.value; return readEntries().length; });
    watch(enabled, (active) => {
        generation++; forcedFields.value = []; outcomes.value = [];
        if (!active) { entries.value = []; return; }
        const next = readEntries();
        if (next.length < 2) { enabled.value = false; return; }
        settingPrimary = true;
        selectedId.value = next[0].id;
        settingPrimary = false;
        primary.featureId.value = '';
        entries.value = next;
        void primary.cancel();
    }, { flush: 'sync' });
    watch(selectedIds, () => { generation++; enabled.value = false; }, { deep: true, flush: 'sync' });
    watch(selectedId, (id) => {
        if (!settingPrimary && enabled.value && entries.value.length && id !== entries.value[0].id) { generation++; enabled.value = false; }
    }, { flush: 'sync' });
    onBeforeUnmount(() => { generation++; });

    const mixedFields = computed<MixedPresentationField[]>(() => {
        const first = entries.value[0]?.snapshot.resolved;
        if (!first) return [];
        return (['symbol', 'label'] as const).flatMap((group) => Object.keys(first[group]).flatMap((key) => {
            const value = JSON.stringify((first[group] as unknown as Record<string, unknown>)[key]);
            return entries.value.some((entry) => JSON.stringify((entry.snapshot.resolved[group] as unknown as Record<string, unknown>)[key]) !== value)
                ? [{ path: `${group}.${key}`, group, key }] : [];
        }));
    });

    /** 混合字段即使等于首层值也允许显式统一，避免0/false与“未修改”混淆。 */
    function forceField(path: string): void {
        forcedFields.value = forcedFields.value.includes(path) ? forcedFields.value.filter((entry) => entry !== path) : [...forcedFields.value, path];
    }

    /** 合并稀疏修改与用户明确勾选的混合字段，不填充其它图层默认值。 */
    function buildPatch(): Record<string, unknown> {
        const patch = primary.buildPatch();
        if (primary.sourcePolicy.value === primary.snapshot.value?.document.sourcePolicy) delete patch.sourcePolicy;
        const payload = forms.buildStylePayload() as unknown as Record<string, unknown>;
        for (const field of mixedFields.value.filter((entry) => forcedFields.value.includes(entry.path))) {
            if (field.group === 'symbol') patch[field.key] = payload[field.key];
            else patch.label = { ...(patch.label as Record<string, unknown> ?? {}), [field.key]: (payload.label as Record<string, unknown>)[field.key] };
        }
        return patch;
    }

    /** 顺序提交，每项校验原revision/注册代次；切选择后停止后续目标。 */
    async function apply(): Promise<void> {
        if (!enabled.value || primary.busy.value) return;
        const current = generation; const batch = entries.value.slice();
        let patch: Record<string, unknown>;
        try { patch = buildPatch(); }
        catch (error) { primary.error.value = error instanceof Error ? error.message : String(error); return; }
        if (!Object.keys(patch).length) return;
        await primary.cancel();
        if (current !== generation) return;
        primary.busy.value = true; outcomes.value = [];
        try {
            for (const entry of batch) {
                if (current !== generation) break;
                const changesSymbol = Object.keys(patch).some((key) => !['label', 'sourcePolicy'].includes(key));
                const candidate = changesSymbol && entry.snapshot.document.sourcePolicy === 'preserve' && patch.sourcePolicy === undefined
                    ? { ...patch, sourcePolicy: 'merge' } : patch;
                const result = await updatePresentation({ target: entry.target, patch: candidate,
                    expectedRevision: entry.snapshot.revision, expectedBindingEpoch: entry.snapshot.bindingEpoch });
                if (current === generation) outcomes.value.push({ id: entry.id, result });
            }
        } finally {
            primary.busy.value = false;
            if (current === generation) {
                // 下一轮以真实成功文档为基线；失败项仍显示各自原因，不能覆盖它们的新值。
                entries.value = readEntries(); forcedFields.value = []; primary.refresh(true);
            }
        }
    }

    return { enabled, availableCount, entries, mixedFields, forcedFields, outcomes, forceField, apply };
}
