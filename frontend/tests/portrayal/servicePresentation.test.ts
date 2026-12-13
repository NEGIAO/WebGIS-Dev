import { describe, expect, it } from 'vitest';
import { CARTOGRAPHIC_LABEL_TEMPLATES, createStyleDocument, PresentationService, resolvePresentation } from '../../src/domains/common/portrayal';
import type { PresentationPort, StyleDocument, TargetCapabilities, TargetRef } from '../../src/domains/common/portrayal';

const target: TargetRef = { sceneId: 'ol-main', engine: 'openlayers', layerId: 'roads' };
const capabilities: TargetCapabilities = {
    renderer: 'ol-canvas', symbol: { support: 'native' }, label: { support: 'native' }, linePlacement: { support: 'native' }, declutter: { support: 'native' }, fillPattern: { support: 'native' }, rules: { support: 'native' },
};

/** 创建真实配置写入的内存端口，测试事务不变量而非调用计数。 */
function setup(extra: Partial<PresentationPort> = {}) {
    const service = new PresentationService(); let rendered = createStyleDocument(); let alive = true;
    const port: PresentationPort = { target, capabilities, read: () => rendered, exists: () => alive, apply: (document) => { rendered = document; return true; }, ...extra };
    const unregister = service.register(port);
    return { service, port, unregister, rendered: () => rendered, remove: () => { alive = false; } };
}

describe('表达服务事务', () => {
    it('前两个非胶囊标注模板经服务提交真实生效，不再被校验层拒绝', async () => {
        const { service, rendered } = setup();
        const withoutPlate = CARTOGRAPHIC_LABEL_TEMPLATES.filter((tpl) => !tpl.label.backgroundEnabled);
        for (const tpl of withoutPlate) {
            const patch = { ...tpl.label, borderColor: tpl.borderColor, borderWidth: tpl.borderWidth, paddingX: tpl.paddingX, paddingY: tpl.paddingY };
            const applied = await service.update({ target, patch: { label: patch } });
            expect(applied.status, tpl.id).toBe('applied');
            expect(resolvePresentation(rendered()).label.fontFamily, tpl.id).toBe(tpl.label.fontFamily);
            expect(resolvePresentation(rendered()).label.enabled, tpl.id).toBe(true);
        }
    });
    it('不存在的要素目标明确失败且不保存孤立覆盖', async () => {
        const { service } = setup({ hasFeature: (id) => id === 'exists' });
        const targetFeature = { ...target, featureId: 'missing' };
        expect(service.get(targetFeature)).toBeNull();
        expect((await service.update({ target: targetFeature, patch: { strokeWidth: 7 } })).code).toBe('FEATURE_NOT_FOUND');
        expect(service.get(target)?.document.featureOverrides).toEqual({});
    });
    it('引擎数据相关诊断返回调用方，不能静默藏掉地形描边限制', async () => {
        const { service } = setup({ getDiagnostics: () => [{ field: 'symbol.strokeWidth', code: 'TERRAIN_LIMIT', message: '需地形采样', support: 'emulated' }] });
        const applied = await service.update({ target, patch: { strokeWidth: 3 } });
        expect(applied.success).toBe(true);
        expect(applied.diagnostics.some((entry) => entry.code === 'TERRAIN_LIMIT')).toBe(true);
    });
    it('预览改回原值后提交不能累积旧draft，包括要素与标签', async () => {
        const { service, rendered } = setup();
        const preview = service.beginPreview({ ...target, featureId: 'a' });
        await preview.update({ strokeWidth: 9, label: { enabled: true } });
        await preview.update({});
        await preview.commit();
        expect(resolvePresentation(rendered(), { featureId: 'a' }).symbol.strokeWidth).toBe(2);
        expect(resolvePresentation(rendered(), { featureId: 'a' }).label.enabled).toBe(false);
    });
    it('规则/要素分支无法绕过目标能力校验，legacy单要素标签仅改该要素', async () => {
        const { service } = setup({ capabilities: { ...capabilities, linePlacement: { support: 'unsupported' } } });
        expect((await service.update({ target, patch: { renderer: { type: 'unique', field: 'n', values: [{ value: 1, label: { enabled: true, placement: 'line' } }] } } })).code).toBe('CAPABILITY_UNSUPPORTED');
        const feature = { ...target, featureId: 'a' };
        await service.update({ target: feature, patch: { labelVisible: true, labelField: 'n' } });
        expect(service.get(feature)?.resolved.label.enabled).toBe(true);
        expect(service.get(feature)?.resolved.label.field).toBe('n');
        expect(service.get(target)?.resolved.label.enabled).toBe(false);
        await service.update({ target: feature, patch: { reset: ['label'] } });
        expect(service.get(feature)?.resolved.label.enabled).toBe(false);
    });
    it('同revision并发请求仅首个提交，后者明确冲突', async () => {
        const { service, rendered } = setup();
        const [first, second] = await Promise.all([
            service.update({ target, patch: { strokeWidth: 4 }, expectedRevision: 0 }),
            service.update({ target, patch: { fillColor: '#ff0000' }, expectedRevision: 0 }),
        ]);
        expect(first.status).toBe('applied'); expect(second.code).toBe('REVISION_CONFLICT');
        expect(resolvePresentation(rendered()).symbol.strokeWidth).toBe(4);
        expect(service.get(target)?.revision).toBe(1);
    });

    it('prepare期间移除目标不执行写入，晚到操作不会复活资源', async () => {
        let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
        let wrote = false;
        const { service, remove } = setup({ prepare: () => waiting, apply: () => { wrote = true; } });
        const pending = service.update({ target, patch: { strokeWidth: 4 } });
        await Promise.resolve(); remove(); release();
        expect((await pending).code).toBe('TARGET_STALE'); expect(wrote).toBe(false);
    });

    it('同名目标重新注册后旧场景任务不覆盖新场景', async () => {
        let release!: () => void; const waiting = new Promise<void>((resolve) => { release = resolve; });
        const { service, port } = setup({ prepare: () => waiting });
        const pending = service.update({ target, patch: { strokeWidth: 4 } });
        await Promise.resolve();
        service.register({ ...port, prepare: undefined, read: () => createStyleDocument({ strokeWidth: 8 }) });
        release(); expect((await pending).code).toBe('TARGET_STALE');
        expect(service.get(target)?.resolved.symbol.strokeWidth).toBe(8);
    });

    it('文件读取后才提交的请求也必须绑定原owner代次', async () => {
        const { service, port } = setup();
        const snapshot = service.get(target)!;
        service.unregister(target);
        service.register({ ...port, read: () => createStyleDocument({ strokeWidth: 7 }) });
        const outcome = await service.update({ target, patch: { strokeWidth: 13 }, expectedRevision: snapshot.revision, expectedBindingEpoch: snapshot.bindingEpoch });
        expect(outcome.code).toBe('TARGET_STALE');
        expect(service.get(target)?.resolved.symbol.strokeWidth).toBe(7);
    });

    it('失败补偿保留旧committed文档，不能假称已应用', async () => {
        let fail = true; let rendered = createStyleDocument();
        const { service } = setup({ apply: (document) => { rendered = document; if (fail) { fail = false; throw new Error('broken'); } } });
        const failed = await service.update({ target, patch: { strokeWidth: 6 } });
        expect(failed.code).toBe('APPLY_FAILED');
        expect(service.get(target)?.revision).toBe(0);
        expect(resolvePresentation(rendered).symbol.strokeWidth).toBe(2);
    });

    it('预览不提交意图，取消恢复当前committed配置', async () => {
        const { service, rendered } = setup(); const preview = service.beginPreview(target);
        expect((await preview.update({ strokeWidth: 9 })).status).toBe('applied');
        expect(resolvePresentation(rendered()).symbol.strokeWidth).toBe(9);
        expect(service.get(target)?.resolved.symbol.strokeWidth).toBe(2);
        await preview.cancel(); expect(resolvePresentation(rendered()).symbol.strokeWidth).toBe(2);
        expect(service.get(target)?.revision).toBe(0);
    });

    it('新提交使旧预览失效，取消旧预览不能恢复旧快照', async () => {
        const { service, rendered } = setup(); const preview = service.beginPreview(target);
        await preview.update({ strokeWidth: 9 });
        await service.update({ target, patch: { strokeWidth: 5 } });
        expect((await preview.cancel()).code).toBe('PREVIEW_STALE');
        expect(resolvePresentation(rendered()).symbol.strokeWidth).toBe(5);
    });

    it('标签开关和样式按featureId路由同层，取消覆盖恢复继承', async () => {
        const { service } = setup(); const feature = { ...target, featureId: 'a' };
        await service.update({ target, patch: { label: { enabled: true } } });
        await service.update({ target: feature, patch: { strokeWidth: 8 } });
        await service.setLabelVisibility(feature, 'off');
        expect(service.get(feature)?.resolved.symbol.strokeWidth).toBe(8);
        expect(service.get(feature)?.resolved.label.enabled).toBe(false);
        expect(service.get(target)?.resolved.symbol.strokeWidth).toBe(2);
        await service.update({ target: feature, patch: { reset: ['symbol.strokeWidth'] } });
        await service.setLabelVisibility(feature, 'inherit');
        expect(service.get(feature)?.resolved.symbol.strokeWidth).toBe(2);
        expect(service.get(feature)?.resolved.label.enabled).toBe(true);
    });

    it('未就绪需显式排队，回放后区分desired与applied', async () => {
        let ready = false; const { service } = setup({ isReady: () => ready });
        expect((await service.update({ target, patch: { strokeWidth: 6 } })).code).toBe('ADAPTER_NOT_READY');
        expect((await service.update({ target, patch: { strokeWidth: 6 }, queueIfNotReady: true })).status).toBe('queued');
        expect(service.get(target)?.appliedRevision).toBe(0);
        ready = true; await service.replay(target);
        expect(service.get(target)?.appliedRevision).toBe(service.get(target)?.revision);
    });

    it('legacy refresh同步成功配置并使旧revision明确冲突', async () => {
        const { service } = setup();
        service.refresh(target, createStyleDocument({ strokeWidth: 7 }));
        expect(service.get(target)?.resolved.symbol.strokeWidth).toBe(7);
        expect((await service.update({ target, patch: {}, expectedRevision: 0 })).code).toBe('REVISION_CONFLICT');
    });

    it('不支持字段拒绝而模拟字段给诊断；无效输入不写入', async () => {
        const { service } = setup({ capabilities: { ...capabilities, linePlacement: { support: 'unsupported', reason: '三维文字不支持沿线排字' } } });
        expect((await service.update({ target, patch: { label: { enabled: true, placement: 'line' } } })).code).toBe('CAPABILITY_UNSUPPORTED');
        expect((await service.update({ target, patch: { strokeWidth: -2 } })).code).toBe('VALIDATION_FAILED');
        expect(service.get(target)?.revision).toBe(0);
    });

    it('订阅晚注册/改动/卸载，取消订阅后不再收到事件', async () => {
        const service = new PresentationService(); let changes = 0; let document: StyleDocument = createStyleDocument();
        const unsubscribe = service.subscribe(() => { changes++; });
        const unregister = service.register({ target, capabilities, exists: () => true, read: () => document, apply: (next) => { document = next; } });
        await service.update({ target, patch: { strokeWidth: 4 } });
        expect(changes).toBe(2); unsubscribe(); unregister(); expect(changes).toBe(2);
    });
});
