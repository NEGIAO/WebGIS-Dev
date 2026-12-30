/** TOC表达编辑编排：真实配置读回、稀疏补丁、预览事务与配置文件往返。 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { useMapEngineAdapter } from '@common/map-adapter/useMapEngineAdapter';
import {
    analyzeFieldValues,
    beginPreview, buildClassBreakDrafts, buildLegend, buildUniqueRuleDrafts, countRuleMatches,
    createStyleDocument, DEFAULT_OTHER_COLOR, deserializePresentation, findPresentationTarget,
    getPresentation, getPresentationFieldValues, mergePresentation, recolorRuleDrafts,
    resolvePresentation, serializePresentation,
    exportPresentationProject, importPresentationProject,
    createPresentationAnnotation,
    subscribePresentationChanges, updatePresentation,
    type ApplyResult, type BreakMethod, type ColorRampId, type Expression,
    type FieldAnalysis, type PreviewSession, type RendererSpec,
    type PresentationSnapshot, type SourcePolicy, type TargetRef, buildLabelVisibilityPatch,
} from '@common/portrayal';
import { triggerBrowserDownload } from '@common/utils/browserDownload';
import { CESIUM_NODE_PREFIX } from '@common/layer-tree/protocol';
import type { useStyleEditor } from './useStyleEditor';

export interface RuleForm {
    id: string;
    value: string;
    numeric: boolean;
    valueType?: 'string' | 'number' | 'boolean';
    min: number;
    max: number;
    color: string;
    title: string;
    operator: '==' | '!=' | '<' | '<=' | '>' | '>=';
}

/** 只把面板能无损编辑的字段比较映射为表单，复杂表达式保留原 AST。 */
function editableComparison(filter: Expression): { field: string; value: unknown; operator: RuleForm['operator'] } | null {
    if (!['==', '!=', '<', '<=', '>', '>='].includes(filter.op) || !('left' in filter) || !('right' in filter)
        || filter.left.op !== 'get' || filter.right.op !== 'literal') return null;
    return { field: filter.left.field, value: filter.right.value, operator: filter.op as RuleForm['operator'] };
}

/** 将有限规则转成可编辑行；复杂表达式保留原文，未编辑时不重写。 */
function toRuleRows(renderer: RendererSpec, color: string): RuleForm[] {
    const base = (): RuleForm => ({ id: '', value: '', numeric: false, min: 0, max: 100, color, title: '', operator: '==' });
    const valueTypeOf = (val: unknown): RuleForm['valueType'] =>
        typeof val === 'boolean' ? 'boolean' : typeof val === 'number' ? 'number' : 'string';
    if (renderer.type === 'unique') return renderer.values.map((rule, i) => ({ ...base(), id: String(i), value: String(rule.value ?? ''), numeric: typeof rule.value === 'number', valueType: valueTypeOf(rule.value), color: rule.symbol?.fillColor ?? color, title: rule.title ?? '' }));
    if (renderer.type === 'class-breaks') return renderer.breaks.map((rule, i) => ({ ...base(), id: String(i), min: rule.min, max: rule.max, color: rule.symbol?.fillColor ?? color, title: rule.title ?? '' }));
    if (renderer.type === 'rules') return renderer.rules.map((rule) => {
        const simple = editableComparison(rule.filter);
        return { ...base(), id: rule.id, value: simple ? String(simple.value ?? '') : '', numeric: typeof simple?.value === 'number', valueType: simple ? valueTypeOf(simple.value) : undefined, title: rule.title ?? '', color: rule.symbol?.fillColor ?? color, operator: simple?.operator ?? '==' };
    });
    return [];
}

/** 创建独立面板状态；目标地址从注册端口解析，避免切引擎后异步操作误投。 */
export function usePresentationEditor(editor: ReturnType<typeof useStyleEditor>, selectedId: Ref<string>) {
    const { activeEngineType } = useMapEngineAdapter();
    const snapshot = ref<PresentationSnapshot | null>(null);
    const target = ref<TargetRef | null>(null);
    const featureId = ref('');
    const sourcePolicy = ref<SourcePolicy>('merge');
    const rendererType = ref<RendererSpec['type']>('single');
    const rendererField = ref('');
    const rules = ref<RuleForm[]>([]);
    const selectedRampId = ref<ColorRampId>('pastel');
    const rampReversed = ref(false);
    const breakMethod = ref<BreakMethod>('quantile');
    const breakCount = ref(5);
    const defaultRuleColor = ref(DEFAULT_OTHER_COLOR);
    const hydratedDefaultRuleColor = ref(DEFAULT_OTHER_COLOR);
    const defaultRuleColorDirty = computed(() => defaultRuleColor.value !== hydratedDefaultRuleColor.value);
    const uniqueTruncated = ref(false);
    const fieldValuesCache = ref<unknown[]>([]);
    const fieldStats = ref<FieldAnalysis | null>(null);
    const busy = ref(false);
    const error = ref('');
    const result = ref<ApplyResult | null>(null);
    const previewing = ref(false);
    const tab = ref('symbol');
    const annotationText = ref('');
    const annotationLon = ref<number | null>(null);
    const annotationLat = ref<number | null>(null);
    let preview: PreviewSession | null = null;
    let generation = 0;
    interface RulesBaselineSnapshot {
        rendererType: RendererSpec['type'];
        rendererField: string;
        defaultColor: string;
        rules: RuleForm[];
    }
    let rulesBaseline: RulesBaselineSnapshot | null = null;
    let formRevision = -1;

    function cloneRuleRow(row: RuleForm): RuleForm {
        return {
            id: row.id,
            value: row.value,
            numeric: row.numeric,
            valueType: row.valueType,
            min: row.min,
            max: row.max,
            color: row.color,
            title: row.title,
            operator: row.operator,
        };
    }

    function isRuleRowEqual(a: RuleForm, b: RuleForm): boolean {
        return (
            a.id === b.id &&
            a.value === b.value &&
            a.numeric === b.numeric &&
            a.valueType === b.valueType &&
            Object.is(a.min, b.min) &&
            Object.is(a.max, b.max) &&
            a.color === b.color &&
            a.title === b.title &&
            a.operator === b.operator
        );
    }

    function hasRulesChanged(): boolean {
        if (!rulesBaseline) return true;
        const currentDefault = defaultRuleColorDirty.value ? defaultRuleColor.value : '';
        if (
            rulesBaseline.rendererType !== rendererType.value ||
            rulesBaseline.rendererField !== rendererField.value ||
            rulesBaseline.defaultColor !== currentDefault ||
            rulesBaseline.rules.length !== rules.value.length
        ) {
            return true;
        }
        const current = rules.value;
        const base = rulesBaseline.rules;
        for (let i = 0; i < current.length; i += 1) {
            if (!isRuleRowEqual(current[i], base[i])) return true;
        }
        return false;
    }

    /** 当前TOC身份转换到实际已注册场景；要素目标由同一owner接收。 */
    function readTarget(): TargetRef | null {
        const cesium = selectedId.value.startsWith(CESIUM_NODE_PREFIX);
        const id = cesium ? selectedId.value.slice(CESIUM_NODE_PREFIX.length) : selectedId.value;
        // 目标 id 一律来自 TOC 真实节点：cesium: 前缀走三维，其余均为二维图层，
        // 不再为已废弃的虚拟「draw」目标猜测当前引擎。
        const engine: TargetRef['engine'] = cesium || selectedId.value.startsWith('rsvc:') && activeEngineType.value === 'cesium'
            ? 'cesium' : 'openlayers';
        const address = findPresentationTarget(id, engine);
        return address ? { ...address, ...(featureId.value.trim() ? { featureId: featureId.value.trim() } : {}) } : null;
    }

    /** 读取当前字段的取值并更新统计缓存（不触发地图写入）。 */
    function loadFieldStats(field: string): unknown[] {
        if (!target.value || !field.trim()) {
            fieldValuesCache.value = [];
            fieldStats.value = null;
            return [];
        }
        const values = getPresentationFieldValues(target.value, field.trim());
        fieldValuesCache.value = values;
        fieldStats.value = values.length ? analyzeFieldValues(values) : null;
        return values;
    }

    /** 从快照回填所有表单；该路径绝不提交默认值到地图。 */
    function hydrate(next: PresentationSnapshot): void {
        snapshot.value = next;
        editor.hydrate(next.resolved);
        sourcePolicy.value = next.document.sourcePolicy;
        rendererType.value = next.document.renderer.type;
        rendererField.value = 'field' in next.document.renderer ? next.document.renderer.field : '';
        if (next.document.renderer.type === 'rules') {
            const first = next.document.renderer.rules[0]?.filter;
            if (first && 'left' in first && first.left.op === 'get') rendererField.value = first.left.field;
        }
        const defaultSym = 'defaultSymbol' in next.document.renderer ? next.document.renderer.defaultSymbol : undefined;
        const initialDefaultColor = defaultSym?.fillColor ?? DEFAULT_OTHER_COLOR;
        hydratedDefaultRuleColor.value = initialDefaultColor;
        defaultRuleColor.value = initialDefaultColor;
        uniqueTruncated.value = false;
        const rows = toRuleRows(next.document.renderer, next.resolved.symbol.fillColor);
        rules.value = rows;
        rulesBaseline = {
            rendererType: rendererType.value,
            rendererField: rendererField.value,
            defaultColor: defaultRuleColorDirty.value ? defaultRuleColor.value : '',
            rules: rows.map(cloneRuleRow),
        };
        formRevision = next.revision;
        if (rendererType.value === 'unique' || rendererType.value === 'class-breaks') {
            loadFieldStats(rendererField.value);
        } else {
            fieldValuesCache.value = [];
            fieldStats.value = null;
        }
    }

    /** 刷新注册状态；已有未应用编辑不因其它图层通知而被清空。 */
    function refresh(force = false): void {
        const nextTarget = readTarget();
        let changed = JSON.stringify(nextTarget) !== JSON.stringify(target.value);
        target.value = nextTarget;
        const next = nextTarget ? getPresentation(nextTarget) : null;
        if (next && snapshot.value && next.bindingEpoch !== snapshot.value.bindingEpoch) {
            generation++; changed = true;
            if (preview) void preview.cancel();
            preview = null; previewing.value = false;
        }
        if (!next) {
            if (snapshot.value) {
                generation++;
                if (preview) void preview.cancel();
                preview = null; previewing.value = false;
            }
            snapshot.value = null; formRevision = -1; return;
        }
        snapshot.value = next;
        if (force || changed || formRevision < 0 || (!busy.value && next.revision !== formRevision)) hydrate(next);
    }

    const unsubscribe = subscribePresentationChanges(() => refresh());
    watch([selectedId, activeEngineType], () => {
        generation++;
        if (preview) void preview.cancel();
        preview = null; previewing.value = false; featureId.value = ''; error.value = ''; result.value = null;
        refresh(true);
    }, { immediate: true, flush: 'sync' });
    watch(featureId, () => {
        generation++;
        if (preview) void preview.cancel();
        preview = null; previewing.value = false; refresh(true);
    }, { flush: 'sync' });
    onBeforeUnmount(() => { generation++; unsubscribe(); if (preview) void preview.cancel(); });

    /** 为新增分类项分配稳定行ID。 */
    function addRule(): void {
        const last = rules.value[rules.value.length - 1];
        rules.value.push({ id: `rule-${Date.now()}-${rules.value.length}`, value: '', numeric: false, min: last?.max ?? 0, max: (last?.max ?? 0) + 100, color: editor.styleForm.value.fillColor, title: '', operator: '==' });
    }

    /** 移除指定索引的分类/规则行。 */
    function removeRule(index: number): void {
        rules.value.splice(index, 1);
    }

    /** 清空全部规则行。 */
    function clearRules(): void {
        rules.value = [];
        defaultRuleColor.value = hydratedDefaultRuleColor.value;
        uniqueTruncated.value = false;
    }

    /** 按当前字段和模式自动生成分类规则（唯一值或数值分级）。 */
    function classifyCurrentField(): void {
        const type = rendererType.value;
        const field = rendererField.value.trim();
        if (!field || (type !== 'unique' && type !== 'class-breaks')) return;
        const values = loadFieldStats(field);
        error.value = '';
        if (!values.length) {
            rules.value = [];
            uniqueTruncated.value = false;
            return;
        }
        if (type === 'unique') {
            const draft = buildUniqueRuleDrafts(values, selectedRampId.value, { reverse: rampReversed.value });
            rules.value = draft.rows;
            uniqueTruncated.value = draft.truncated;
        } else {
            const draft = buildClassBreakDrafts(values, breakMethod.value, breakCount.value, selectedRampId.value, { reverse: rampReversed.value });
            rules.value = draft.rows;
            uniqueTruncated.value = false;
        }
    }

    /** 智能选择默认分类字段：数值分级优先数值字段，唯一值优先基数适中字段。 */
    function pickRecommendedField(type: 'unique' | 'class-breaks'): string {
        const available = fields.value;
        if (!available.length) return '';
        if (!target.value) return available[0];
        if (type === 'class-breaks') {
            for (const f of available) {
                const stats = analyzeFieldValues(getPresentationFieldValues(target.value, f));
                if (stats.isMostlyNumeric && stats.uniqueCount >= 2) return f;
            }
            return available[0];
        }
        let fallback = available[0];
        for (const f of available) {
            const stats = analyzeFieldValues(getPresentationFieldValues(target.value, f));
            if (stats.uniqueCount >= 2 && stats.uniqueCount <= 30) return f;
            if (stats.uniqueCount > 1 && fallback === available[0]) fallback = f;
        }
        return fallback;
    }

    /** 切换渲染模式并自动匹配推荐色带与初始分类。 */
    function setRendererType(type: RendererSpec['type']): void {
        if (rendererType.value === type) return;
        const prevType = rendererType.value;
        rendererType.value = type;
        error.value = '';
        uniqueTruncated.value = false;
        if (type === 'unique') {
            if (!['pastel', 'classic', 'vivid', 'earth'].includes(selectedRampId.value)) {
                selectedRampId.value = 'pastel';
            }
            if (!rendererField.value.trim()) rendererField.value = pickRecommendedField('unique');
            if (rendererField.value.trim() && (prevType === 'single' || prevType === 'class-breaks' || rules.value.length === 0)) {
                classifyCurrentField();
            } else {
                loadFieldStats(rendererField.value);
            }
        } else if (type === 'class-breaks') {
            if (['pastel', 'classic', 'vivid', 'earth'].includes(selectedRampId.value)) {
                selectedRampId.value = 'blues';
            }
            if (!rendererField.value.trim() || prevType === 'unique') {
                const currentStats = rendererField.value.trim() ? analyzeFieldValues(loadFieldStats(rendererField.value)) : null;
                if (!currentStats?.isMostlyNumeric) rendererField.value = pickRecommendedField('class-breaks');
            }
            if (rendererField.value.trim()) classifyCurrentField();
        } else if (type === 'rules') {
            fieldValuesCache.value = [];
            fieldStats.value = null;
            if (rules.value.length === 0) addRule();
        } else {
            fieldValuesCache.value = [];
            fieldStats.value = null;
        }
    }

    /** 切换分类字段并在唯一值/数值分级模式下立即重新统计分类。 */
    function selectRendererField(field: string): void {
        rendererField.value = field;
        error.value = '';
        if (rendererType.value === 'unique' || rendererType.value === 'class-breaks') {
            classifyCurrentField();
        } else {
            loadFieldStats(field);
        }
    }

    /** 对现有规则原地应用色带或反转色带，不丢失名称/范围修改。 */
    function applyColorRamp(rampId?: ColorRampId, reverse?: boolean): void {
        if (rampId) selectedRampId.value = rampId;
        if (typeof reverse === 'boolean') rampReversed.value = reverse;
        if (rules.value.length > 0) {
            rules.value = recolorRuleDrafts(rules.value, selectedRampId.value, rampReversed.value);
        }
    }

    function reverseRamp(): void {
        applyColorRamp(selectedRampId.value, !rampReversed.value);
    }

    function setBreakMethod(method: BreakMethod): void {
        breakMethod.value = method;
        if (rendererType.value === 'class-breaks' && rendererField.value.trim()) classifyCurrentField();
    }

    function setBreakCount(count: number): void {
        const clamped = Math.max(2, Math.min(12, Math.round(Number(count) || 5)));
        breakCount.value = clamped;
        if (rendererType.value === 'class-breaks' && rendererField.value.trim()) classifyCurrentField();
    }

    function setDefaultRuleColor(color: string): void {
        defaultRuleColor.value = color;
    }

    /** 实时统计每条规则与其它/无值的命中要素数。 */
    const ruleMatchSummary = computed(() => {
        const mode = rendererType.value;
        if ((mode !== 'unique' && mode !== 'class-breaks') || !fieldValuesCache.value.length) {
            return { counts: {} as Record<string, number>, unmatched: 0 };
        }
        return countRuleMatches(fieldValuesCache.value, mode, rules.value);
    });

    /** 编译面板规则；数值非法必须显示错误，不能提交NaN或静默改变字段类型。 */
    function buildRenderer(): RendererSpec {
        const type = rendererType.value;
        if (type === 'single') return { type };
        const field = rendererField.value.trim();
        const previous = snapshot.value?.document.renderer;
        const original = previous?.type === type ? previous : undefined;
        const baseline = original ? toRuleRows(original, snapshot.value!.resolved.symbol.fillColor) : [];
        const baselineIndexById = new Map<string, number>();
        for (let i = 0; i < baseline.length; i += 1) {
            if (!baselineIndexById.has(baseline[i].id)) baselineIndexById.set(baseline[i].id, i);
        }
        const originalField = rulesBaseline ? rulesBaseline.rendererField : '';
        if (!field && type !== 'rules') throw new Error('portrayal.fieldRequired');
        const literal = (row: RuleForm): string | number | boolean => {
            if (row.valueType === 'boolean') {
                if (row.value === 'true') return true;
                if (row.value === 'false') return false;
                return row.value;
            }
            if (!row.numeric && row.valueType !== 'number') return row.value;
            const value = Number(row.value);
            if (!row.value.trim() || !Number.isFinite(value)) throw new Error('portrayal.invalidNumber');
            return value;
        };
        const appearance = (row: RuleForm, index: number, prior: { symbol?: object; title?: string } | undefined) => ({
            ...prior, title: row.title || undefined,
            ...(!prior || row.color !== baseline[index]?.color ? { symbol: { ...prior?.symbol, fillColor: row.color, strokeColor: row.color } } : {}),
        });
        const defaults = defaultRuleColorDirty.value
            ? { defaultSymbol: { ...(original && 'defaultSymbol' in original ? original.defaultSymbol : undefined), fillColor: defaultRuleColor.value, strokeColor: defaultRuleColor.value } }
            : original && 'defaultSymbol' in original
                ? { defaultSymbol: original.defaultSymbol }
                : !original && (type === 'unique' || type === 'class-breaks')
                    ? { defaultSymbol: { fillColor: defaultRuleColor.value, strokeColor: defaultRuleColor.value } }
                    : {};
        if (type === 'unique') return { type, field, ...defaults, values: rules.value.map((row) => {
            const index = baselineIndexById.get(row.id) ?? -1;
            const prior = original?.type === 'unique' ? original.values[index] : undefined;
            const unchanged = prior && row.value === baseline[index]?.value && row.numeric === baseline[index]?.numeric;
            return { ...appearance(row, index, prior), value: unchanged ? prior.value : literal(row) };
        }) };
        if (type === 'class-breaks') return { type, field, ...defaults, breaks: rules.value.map((row) => {
            if (!Number.isFinite(row.min) || !Number.isFinite(row.max)) throw new Error('portrayal.invalidNumber');
            const index = baselineIndexById.get(row.id) ?? -1;
            const prior = original?.type === 'class-breaks' ? original.breaks[index] : undefined;
            return { ...appearance(row, index, prior), min: row.min, max: row.max };
        }) };
        return { type, ...defaults, rules: rules.value.map((row) => {
            const index = baselineIndexById.get(row.id) ?? -1;
            const prior = original?.type === 'rules' ? original.rules[index] : undefined;
            const initial = baseline[index];
            const comparison = prior ? editableComparison(prior.filter) : null;
            const unchanged = prior && row.value === initial?.value && row.numeric === initial?.numeric && row.operator === initial?.operator
                && (!comparison || field === originalField);
            if (prior && !comparison && !unchanged) throw new Error('复杂规则的筛选条件请通过样式 JSON 修改');
            if (!unchanged && !field) throw new Error('portrayal.fieldRequired');
            return { ...appearance(row, index, prior), id: row.id, filter: unchanged ? prior.filter
                : { op: row.operator, left: { op: 'get', field }, right: { op: 'literal', value: literal(row) } } as Expression };
        }) };
    }

    /** 只提交改动字段，标签/颜色与renderer未改时继续继承。 */
    function buildPatch(): Record<string, unknown> {
        const patch = editor.buildPatch() as Record<string, unknown>;
        const base = snapshot.value?.document;
        if (!featureId.value && sourcePolicy.value !== base?.sourcePolicy) patch.sourcePolicy = sourcePolicy.value;
        if (!featureId.value && hasRulesChanged()) {
            patch.renderer = buildRenderer();
            if (rendererType.value !== 'single') patch.reset = ['symbol.fillColor', 'symbol.strokeColor'];
        }
        // 单开标注开关时 buildPatch 只有 { label: { enabled } }：必须补齐模板的字体/底板/内边距/安全偏移，
        // 否则 KML/KMZ 来源 Text 的 offset 继续生效，表现为「应用成功但没有文字」。
        const labelPatch = patch.label as Record<string, unknown> | undefined;
        if (labelPatch && typeof labelPatch.enabled === 'boolean' && Object.keys(labelPatch).length < 5) {
            patch.label = { ...buildLabelVisibilityPatch(base, labelPatch.enabled), ...labelPatch };
        }
        const changesSymbol = Object.keys(patch).some((key) => !['label', 'sourcePolicy'].includes(key));
        if (!featureId.value && base?.sourcePolicy === 'preserve' && sourcePolicy.value === 'preserve' && changesSymbol) patch.sourcePolicy = 'merge';
        return patch;
    }

    /** 保存统一操作结果并使异步旧目标不能覆盖当前面板。 */
    function accept(applied: ApplyResult, current: number): void {
        if (current !== generation) return;
        result.value = applied;
        error.value = applied.status === 'rejected' ? applied.message || applied.code : '';
    }

    /** 预览显式触发，修改期间不写持久文档；再次预览刷新同一会话。 */
    async function previewStyle(): Promise<void> {
        if (!target.value || busy.value) return;
        busy.value = true; error.value = ''; const current = generation;
        try {
            const session = preview ??= beginPreview({ ...target.value });
            const applied = await session.update(buildPatch());
            accept(applied, current);
            if (current === generation) previewing.value = applied.success;
        } catch (caught) { if (current === generation) error.value = caught instanceof Error ? caught.message : String(caught); }
        finally { busy.value = false; }
    }

    /** 应用前以预览最新草稿或expectedRevision提交，防止并发覆盖。 */
    async function applyStyle(): Promise<void> {
        if (!target.value || busy.value) return;
        busy.value = true; error.value = ''; const current = generation; const address = { ...target.value };
        try {
            let applied: ApplyResult;
            const session = preview;
            if (session) {
                applied = await session.update(buildPatch());
                if (applied.success && current === generation) applied = await session.commit();
            } else applied = await updatePresentation({ target: address, patch: buildPatch(), expectedRevision: snapshot.value?.revision, expectedBindingEpoch: snapshot.value?.bindingEpoch });
            accept(applied, current);
            if (applied.success && current === generation) { preview = null; previewing.value = false; refresh(true); }
        } catch (caught) { if (current === generation) error.value = caught instanceof Error ? caught.message : String(caught); }
        finally { busy.value = false; }
    }

    /** 取消从当前已提交文档重算，不恢复过时引擎快照。 */
    async function cancel(): Promise<void> {
        if (busy.value) return;
        const current = generation; const session = preview;
        preview = null; previewing.value = false;
        busy.value = true;
        try { if (session) { const applied = await session.cancel(); accept(applied, current); } }
        finally { busy.value = false; if (current === generation) refresh(true); }
    }

    /** 恢复来源或预设是显式事务；要素范围仅删除该要素覆盖。 */
    async function reset(mode: 'source' | 'default'): Promise<void> {
        if (!target.value || busy.value) return;
        const current = generation; const address = { ...target.value }; delete address.featureId;
        const id = featureId.value; const revision = snapshot.value?.revision; const epoch = snapshot.value?.bindingEpoch;
        await cancel();
        if (current !== generation) return;
        busy.value = true;
        try {
            const patch = id
                ? { featureOverrides: { [id]: null } }
                : { reset: ['symbol', 'label', 'renderer'], sourcePolicy: mode === 'source' ? 'preserve' : 'replace' };
            const applied = await updatePresentation({ target: address, patch, expectedRevision: revision, expectedBindingEpoch: epoch });
            accept(applied, current); if (current === generation) refresh(true);
        } finally { busy.value = false; }
    }

    /** 导出当前已提交配置，供相同或另一个引擎的数据图层复用。 */
    function exportStyle(): void {
        const document = snapshot.value?.document;
        if (!document) return;
        triggerBrowserDownload(new Blob([serializePresentation(document)], { type: 'application/json' }), 'map-style.json');
    }

    /** 导入只应用到明确选中的已注册图层，保持数据与渲染生命周期。 */
    async function importStyle(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement; const file = input.files?.[0];
        if (!file || !target.value || busy.value) return;
        const current = generation; const address = { ...target.value }; delete address.featureId;
        const revision = snapshot.value?.revision; const epoch = snapshot.value?.bindingEpoch;
        await cancel();
        if (current !== generation) { input.value = ''; return; }
        busy.value = true; error.value = '';
        try {
            if (file.size > 16 * 1024 * 1024) throw new Error('portrayal.fileTooLarge');
            const document = deserializePresentation(await file.text());
            if (current !== generation) return;
            const applied = await updatePresentation({ target: address, patch: { presentation: document }, expectedRevision: revision, expectedBindingEpoch: epoch });
            accept(applied, current); if (current === generation) refresh(true);
        } catch (caught) { if (current === generation) error.value = caught instanceof Error ? caught.message : String(caught); }
        finally { input.value = ''; busy.value = false; }
    }

    /** 导出已注册图层的几何/测量及表达；实际数据由各引擎codec提供。 */
    function exportProject(): void {
        triggerBrowserDownload(new Blob([JSON.stringify(exportPresentationProject())], { type: 'application/json' }), 'map-presentation-project.json');
    }

    /** 恢复项目经过原有数据源注册链路；每个未恢复目标都展示明确结果。 */
    async function importProject(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement; const file = input.files?.[0];
        if (!file || busy.value) return;
        const current = generation;
        await cancel();
        if (current !== generation) { input.value = ''; return; }
        busy.value = true; error.value = '';
        try {
            if (file.size > 128 * 1024 * 1024) throw new Error('portrayal.projectTooLarge');
            const text = await file.text();
            if (current !== generation) return;
            const outcomes = await importPresentationProject(text, undefined, { isCurrent: () => current === generation });
            if (current !== generation) return;
            const failed = outcomes.filter((entry) => !entry.result.success);
            if (failed.length) error.value = failed.map((entry) => `${entry.target.layerId}: ${entry.result.message || entry.result.code}`).join('\n');
            result.value = outcomes.find((entry) => !entry.result.success)?.result ?? outcomes[0]?.result ?? null;
            refresh(true);
        } catch (caught) { if (current === generation) error.value = caught instanceof Error ? caught.message : String(caught); }
        finally { input.value = ''; busy.value = false; }
    }

    /** 在明确WGS84位置创建独立注记，跟随当前引擎的原有图层注册。 */
    async function addAnnotation(): Promise<void> {
        if (busy.value) return;
        if (annotationLon.value === null || annotationLat.value === null) { error.value = 'portrayal.annotationCoordinateRequired'; return; }
        busy.value = true; error.value = ''; const current = generation;
        try {
            const outcome = await createPresentationAnnotation({ engine: activeEngineType.value,
                position: [annotationLon.value, annotationLat.value], text: annotationText.value,
                document: mergePresentation(createStyleDocument(), { label: { ...editor.labelForm.value } }),
            });
            accept(outcome.result, current);
            if (outcome.result.success && current === generation) annotationText.value = '';
        } catch (caught) { if (current === generation) error.value = caught instanceof Error ? caught.message : String(caught); }
        finally { busy.value = false; }
    }

    const canApply = computed(() => Boolean(target.value && snapshot.value && !busy.value));
    const fields = computed(() => snapshot.value?.capabilities.fields ?? []);
    const capabilities = computed(() => snapshot.value?.capabilities ?? null);
    const mergedDraft = computed(() => {
        try { return mergePresentation(snapshot.value?.document ?? createStyleDocument(), buildPatch()); }
        catch { return null; }
    });
    const legend = computed(() => {
        if (rendererType.value !== 'single' || !mergedDraft.value) return [];
        try { return buildLegend(mergedDraft.value); }
        catch { return []; }
    });
    const previewSymbol = computed(() => {
        if (!mergedDraft.value) return snapshot.value?.resolved.symbol;
        try { return resolvePresentation(mergedDraft.value).symbol; }
        catch { return snapshot.value?.resolved.symbol; }
    });
    return { snapshot, target, featureId, sourcePolicy, rendererType, rendererField, rules, busy, error, result,
        selectedRampId, rampReversed, breakMethod, breakCount, defaultRuleColor, uniqueTruncated, fieldStats, ruleMatchSummary,
        previewing, tab, fields, capabilities, canApply, legend, previewSymbol,
        annotationText, annotationLon, annotationLat, addAnnotation,
        addRule, removeRule, clearRules, classifyCurrentField, setRendererType, selectRendererField,
        applyColorRamp, reverseRamp, setBreakMethod, setBreakCount, setDefaultRuleColor,
        buildPatch, applyStyle, previewStyle, cancel, reset, exportStyle, importStyle, exportProject, importProject, refresh };
}
