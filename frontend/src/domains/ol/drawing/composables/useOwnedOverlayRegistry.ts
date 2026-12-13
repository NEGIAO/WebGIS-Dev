/**
 * 按 ownerId 托管 OpenLayers Overlay 生命周期的轻量注册表。
 * 目的：替代 `map.getOverlays().clear()` 误杀全图覆层，支持单个测量/业务图层按 owner 精确清理。
 */
import type Overlay from 'ol/Overlay';

const mapRegistries = new WeakMap<object, Map<string, Set<Overlay>>>();

function getRegistry(map: any): Map<string, Set<Overlay>> | null {
    if (!map || typeof map !== 'object') return null;
    let reg = mapRegistries.get(map);
    if (!reg) {
        reg = new Map();
        mapRegistries.set(map, reg);
    }
    return reg;
}

/** 登记并挂接 Overlay 到指定 owner；重复登记同一 Overlay 先从旧 owner 转移。 */
export function registerOwnedOverlay(map: any, ownerId: string, overlay: Overlay | null | undefined): void {
    if (!map || !ownerId || !overlay) return;
    const reg = getRegistry(map);
    if (!reg) return;
    for (const set of reg.values()) set.delete(overlay);
    let set = reg.get(ownerId);
    if (!set) {
        set = new Set();
        reg.set(ownerId, set);
    }
    set.add(overlay);
}

/** 仅清理指定 ownerId 名下的 Overlay，不影响地图其他业务或系统覆层。 */
export function disposeOwnedOverlays(map: any, ownerId: string): void {
    if (!map || !ownerId) return;
    const reg = getRegistry(map);
    const set = reg?.get(ownerId);
    if (!set) return;
    for (const overlay of set) {
        try {
            const el = overlay.getElement?.();
            map.removeOverlay?.(overlay);
            el?.remove?.();
        } catch {
            /* ignore */
        }
    }
    reg!.delete(ownerId);
}

/** 批量清理指定前缀（如 `measure:`）下的所有 Overlay。 */
export function disposeOwnedOverlaysByPrefix(map: any, prefix: string): void {
    if (!map || !prefix) return;
    const reg = getRegistry(map);
    if (!reg) return;
    for (const ownerId of Array.from(reg.keys())) {
        if (ownerId.startsWith(prefix)) disposeOwnedOverlays(map, ownerId);
    }
}
