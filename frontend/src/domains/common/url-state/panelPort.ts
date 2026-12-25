/**
 * UI 面板 URL 恢复注册式端口（跨域解耦）。
 *
 * 允许 ol / cesium 域与懒加载面板按前缀认领待恢复 ID，保持 common 零引擎依赖。
 * 若认领派发时目标面板尚未挂载，会按前缀暂存并在其注册时立即补发。
 */

export type PanelPortHandler = (ids: string[]) => void;

const panelPorts = new Map<string, PanelPortHandler>();
const bufferedClaims = new Map<string, string[]>();

export function registerPanelPort(prefix: string, onClaim: PanelPortHandler): () => void {
    const key = String(prefix || '').trim();
    if (!key) return () => {};
    panelPorts.set(key, onClaim);
    const pending = bufferedClaims.get(key);
    if (pending?.length) {
        bufferedClaims.delete(key);
        onClaim([...pending]);
    }
    return () => {
        if (panelPorts.get(key) === onClaim) {
            panelPorts.delete(key);
        }
    };
}

export function unregisterPanelPort(prefix: string): void {
    panelPorts.delete(String(prefix || '').trim());
}

export function dispatchPanelPortClaim(prefix: string, ids: string[]): boolean {
    const key = String(prefix || '').trim();
    if (!key || ids.length === 0) return false;
    const handler = panelPorts.get(key);
    if (!handler) {
        bufferedClaims.set(key, [...ids]);
        return false;
    }
    handler([...ids]);
    return true;
}

export function clearPanelPortsForTest(): void {
    panelPorts.clear();
    bufferedClaims.clear();
}
