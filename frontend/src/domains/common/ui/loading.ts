import { getActivePinia } from 'pinia';
import { useAppStore, type LoadingProgressDetail } from '@common/app/stores/useAppStore';

function resolveAppStore() {
    if (!getActivePinia()) return null;
    return useAppStore();
}

export function showLoading(text = '', options: any = {}) {
    const appStore = resolveAppStore();
    if (!appStore) return;
    appStore.showLoading(text, options);
}

export function hideLoading(owner?: string) {
    const appStore = resolveAppStore();
    if (!appStore) return;
    appStore.hideLoading(owner);
}

/**
 * 实时刷新全局 loading 遮罩的进度（0..1）。
 * 长任务（如体积云纹理加载）按字节流上报，遮罩上直接显示进度条与百分比。
 */
export function setLoadingProgress(value: number, owner?: string) {
    const appStore = resolveAppStore();
    if (!appStore) return;
    appStore.setLoadingProgress(value, owner);
}

/**
 * 刷新统一 loading 遮罩的结构化进度明细（已加载/总量/单位/标签/说明）。
 * 与 setLoadingProgress 配套，遮罩据此实时显示 `1.2 MiB / 7.5 MiB (15%)`。
 */
export function setLoadingProgressDetail(detail: LoadingProgressDetail, owner?: string) {
    const appStore = resolveAppStore();
    if (!appStore) return;
    appStore.setLoadingProgressDetail(detail, owner);
}

export type { LoadingProgressDetail };
