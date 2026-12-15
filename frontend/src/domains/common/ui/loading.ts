import { getActivePinia } from 'pinia';
import { useAppStore } from '@common/app/stores/useAppStore';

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
