/**
 * @file extentSourceRegistry.ts
 * @description 「从图层取范围」候选读取器的模块级注册表。
 *
 * 为什么需要它（两次失败后的结论）：
 *   `provide/inject` 依赖组件树。面板经 `SidePanel` 渲染、`ExtentPicker` 又嵌在面板内部，
 *   一旦中间层用了独立挂载（动态 `createApp` / 手动 `render`）或 inject key 未命中，
 *   组件侧只会拿到 `null`，然后**静默走空分支**——界面表现为「TOC 明明有图层，
 *   下拉却说没有」。这类失败没有任何报错，极难定位。
 *
 *   模块级注册表是 ESM 单例，不受组件树影响：app 层启动时注册一次，任何位置的
 *   组件都能读到。`inject` 仍保留作为首选，注册表作为可靠兜底。
 *
 * 职责边界：只存一个读取函数，不持有图层数据，避免状态过期。
 */
import type { ExtentTocSource } from './extentFromFile';

type ExtentSourceReader = () => ExtentTocSource[];

let reader: ExtentSourceReader | null = null;

/** app 层注册候选读取器（幂等，重复注册以最后一次为准） */
export function registerExtentSourceReader(fn: ExtentSourceReader | null): void {
    reader = typeof fn === 'function' ? fn : null;
}

/**
 * 读取当前候选图层。
 *
 * 读取器内部抛错时返回空数组而不是把异常抛给组件——选择器展开失败不该中断交互，
 * 但会留下 console.warn 便于定位。
 */
export function readRegisteredExtentSources(): ExtentTocSource[] {
    if (!reader) return [];
    try {
        const list = reader();
        return Array.isArray(list) ? list : [];
    } catch (error) {
        console.warn('[extent] 候选读取器执行失败', error);
        return [];
    }
}

/** 是否已注册（供选择器区分「未接线的空」与「接了线但确实没有图层」） */
export function hasExtentSourceReader(): boolean {
    return reader !== null;
}
