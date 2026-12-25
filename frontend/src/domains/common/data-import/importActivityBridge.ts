/**
 * 导入活动轻量桥接层（零依赖，供 App/GlobalLoading 首屏消费）。
 *
 * 避免常驻根组件 GlobalLoading 通过 useImportActivity 静态引入完整的
 * data-import/pipeline/service.ts（调度器、错误归一化、资源域与反馈发布）。
 * 导入管线模块加载时调用 bindImportActivityPipeline() 注入真实状态与操作处理器。
 */
import { shallowRef } from 'vue';
import type { ImportTaskSummary, ImportUserInput } from './pipeline/types';
import type { LayerHealthSnapshot } from './pipeline/layerHealth';

export interface ImportActivityPipelineBindings {
    listTaskSummaries: () => ImportTaskSummary[];
    subscribeTasks: (listener: () => void) => () => void;
    cancelTask: (taskId: string) => void;
    submitInput: (taskId: string, input: ImportUserInput) => Promise<void>;
    listHealth: () => LayerHealthSnapshot[];
    subscribeHealth: (listener: () => void) => () => void;
}

const taskSummaries = shallowRef<ImportTaskSummary[]>([]);
const layerHealth = shallowRef<LayerHealthSnapshot[]>([]);

let activeBindings: Partial<ImportActivityPipelineBindings> = {};
let stopTaskSub: (() => void) | null = null;
let stopHealthSub: (() => void) | null = null;

function syncTasks(): void {
    taskSummaries.value = activeBindings.listTaskSummaries ? activeBindings.listTaskSummaries() : [];
}

function syncHealth(): void {
    layerHealth.value = activeBindings.listHealth ? activeBindings.listHealth() : [];
}

/** 由导入管线各子模块在加载期幂等注册状态读取、订阅与控制句柄。 */
export function bindImportActivityPipeline(bindings: Partial<ImportActivityPipelineBindings>): void {
    activeBindings = { ...activeBindings, ...bindings };

    if (bindings.subscribeTasks) {
        stopTaskSub?.();
        stopTaskSub = bindings.subscribeTasks(syncTasks);
        syncTasks();
    } else if (bindings.listTaskSummaries) {
        syncTasks();
    }

    if (bindings.subscribeHealth) {
        stopHealthSub?.();
        stopHealthSub = bindings.subscribeHealth(syncHealth);
        syncHealth();
    } else if (bindings.listHealth) {
        syncHealth();
    }
}

/** 仅用于单测隔离：解除桥接绑定并清空快照。 */
export function resetImportActivityBridgeForTest(): void {
    stopTaskSub?.();
    stopTaskSub = null;
    stopHealthSub?.();
    stopHealthSub = null;
    activeBindings = {};
    taskSummaries.value = [];
    layerHealth.value = [];
}

export function getBridgeTaskSummariesRef() {
    return taskSummaries;
}

export function getBridgeLayerHealthRef() {
    return layerHealth;
}

export function cancelBridgeImportTask(taskId: string): void {
    activeBindings.cancelTask?.(taskId);
}

export function submitBridgeImportInput(taskId: string, input: ImportUserInput): Promise<void> {
    if (!activeBindings.submitInput) {
        return Promise.reject(new Error('导入管线尚未就绪'));
    }
    return activeBindings.submitInput(taskId, input);
}
