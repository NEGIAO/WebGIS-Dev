/**
 * 自定义 XYZ / MVT 在线服务本地持久化辅助函数（从 remoteServices.ts 拆分）。
 */
import { registerQuerySource, unregisterQuerySource } from '@common/data-protocol/querySource';
import type { RemoteServicePayload, RemoteServiceRecord } from './remoteServices';
import { useSharedCustomBasemapUrl } from './useSharedCustomBasemapUrl';

export const CUSTOM_REMOTE_SERVICE_STORAGE_KEY = 'webgis_custom_remote_service_v1';

/** 注册期按请求 LAYERS 次序对齐 STYLES；无显式 LAYERS 时使用初始勾选/声明次序。 */
export function snapshotWmsSublayerStyles(record: {
    layersParam?: string;
    selectedLayerId?: string;
    selectedIds?: string[];
    sublayers?: Array<{ name: string }>;
    styles?: string;
}): Record<string, string> {
    const requested = String(record.layersParam || record.selectedLayerId || '')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
    const names = requested.length
        ? requested
        : record.selectedIds?.length
            ? record.selectedIds
            : (record.sublayers || []).map((item) => item.name);
    const styles = String(record.styles || '').split(',');
    return Object.fromEntries(names.map((name, index) => [name, styles[index] || '']));
}

/** 旧记录没有快照时按初始请求参数解析；未指定样式的子层使用 WMS 默认样式。 */
export function wmsStyleForSublayer(record: RemoteServiceRecord, name: string): string {
    const styles = record.wmsSublayerStyles || snapshotWmsSublayerStyles(record);
    return Object.hasOwn(styles, name) ? styles[name] || '' : '';
}

/** 同步在线服务的查询源注册 */
export function syncServiceQuerySource(record: RemoteServiceRecord): void {
    registerQuerySource({
        id: `rsvc:${record.id}`,
        nodeId: `rsvc:${record.id}`,
        kind: 'service',
        engine: 'common',
        name: record.title || record.url,
        queryable: !!record.queryable && (record.kind === 'wms' || record.kind === 'arcgis'),
        matcher: (ctx) => String(ctx.nodeId || '').startsWith(`rsvc:${record.id}`),
        resolve: () => null,
        capabilities: { identify: true, attributeTable: false },
    });
}

export function unregisterServiceQuerySource(id: string): void {
    unregisterQuerySource(`rsvc:${id}`);
}

/** 仅将用户已持久化的自定义 XYZ/MVT 图源元数据同步到本地存储。 */
export function persistCustomRemoteService(record: RemoteServiceRecord): void {
    if (typeof window === 'undefined' || !['xyz', 'vector-tile'].includes(record.kind)) return;
    const { customBasemapUrl } = useSharedCustomBasemapUrl();
    if (!customBasemapUrl.value || record.url !== customBasemapUrl.value.trim()) return;
    try {
        window.localStorage.setItem(
            CUSTOM_REMOTE_SERVICE_STORAGE_KEY,
            JSON.stringify({
                kind: record.kind,
                url: record.url,
                endpoint: record.endpoint,
                title: record.title,
                selectedLayerId: record.selectedLayerId,
                layerLabel: record.layerLabel,
                layersParam: record.layersParam,
                sublayers: record.sublayers,
                selectedIds: record.selectedIds,
                selectionTouched: record.selectionTouched,
                layerOrder: record.layerOrder,
                styleUrl: record.styleUrl,
                yScheme: record.yScheme,
                maxLevel: record.maxLevel,
                visible: record.visible,
                opacity: record.opacity,
                labelVisible: record.labelVisible,
                sublayerLabelVisibilities: record.sublayerLabelVisibilities,
                queryable: record.queryable,
            }),
        );
    } catch {
        // 存储不可用时保留当前会话中的注册表行为。
    }
}

/** 删除与已移除自定义服务对应的持久化 TOC 元数据。 */
export function clearPersistedCustomRemoteService(url: string): void {
    if (typeof window === 'undefined') return;
    try {
        const saved = JSON.parse(
            window.localStorage.getItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY) || 'null',
        );
        if (saved?.url === url) {
            window.localStorage.removeItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY);
        }
    } catch {
        // 损坏记录忽略
    }
}

/** 从本地存储恢复与 customBasemapUrl 配对的 XYZ/MVT 元数据（刷新后默认隐藏）。 */
export function restorePersistedCustomRemoteService(callbacks: {
    register: (payload: RemoteServicePayload) => string;
    findByUrl: (url: string) => RemoteServiceRecord | undefined;
}): void {
    if (typeof window === 'undefined') return;
    try {
        const { customBasemapUrl, customMapStyleUrl } = useSharedCustomBasemapUrl();
        const customUrl = customBasemapUrl.value.trim();
        let saved: Partial<RemoteServiceRecord> | null = null;
        try {
            saved = JSON.parse(
                window.localStorage.getItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY) || 'null',
            );
        } catch {
            window.localStorage.removeItem(CUSTOM_REMOTE_SERVICE_STORAGE_KEY);
        }
        if (!customUrl) return;
        if (!saved || saved.url !== customUrl) {
            const isVectorTile = /\.(?:pbf|mvt)(?:\?|$)|\/(?:mvt|vector|pbf)\//i.test(customUrl);
            const isXyz =
                /\{z\}/i.test(customUrl) &&
                /\{x\}/i.test(customUrl) &&
                /\{(?:-)?y\}/i.test(customUrl);
            if (!isVectorTile && !isXyz) return;
            callbacks.register({
                kind: isVectorTile ? 'vector-tile' : 'xyz',
                url: customUrl,
                endpoint: customUrl,
                title: `${isVectorTile ? 'MVT' : 'XYZ'} · ${new URL(customUrl).host}`,
                selectedLayerId: '',
                layerLabel: '',
                layersParam: '',
                sublayers: [],
                styleUrl: isVectorTile ? customMapStyleUrl.value : '',
                yScheme: /\{-y\}/i.test(customUrl)
                    ? 'tms'
                    : /\{z\}[\s\S]*?\{y\}[\s\S]*?\{x\}/i.test(customUrl)
                        ? 'zyx'
                        : 'zxy',
                queryable: false,
                visible: false,
            });
            return;
        }
        if (!saved.kind || !['xyz', 'vector-tile'].includes(saved.kind)) return;
        callbacks.register({
            kind: saved.kind as 'xyz' | 'vector-tile',
            url: customUrl,
            endpoint: String(saved.endpoint || customUrl),
            title: String(saved.title || customUrl),
            selectedLayerId: String(saved.selectedLayerId || ''),
            layerLabel: String(saved.layerLabel || ''),
            layersParam: String(saved.layersParam || ''),
            sublayers: Array.isArray(saved.sublayers) ? saved.sublayers : [],
            selectedIds: Array.isArray(saved.selectedIds) ? saved.selectedIds : [],
            styleUrl: String(saved.styleUrl || ''),
            yScheme: saved.yScheme,
            maxLevel: Number.isFinite(saved.maxLevel) ? saved.maxLevel : undefined,
            queryable: saved.queryable === true,
            visible: false,
        });
        const restored = callbacks.findByUrl(customUrl);
        if (!restored) return;
        restored.selectionTouched = saved.selectionTouched === true;
        restored.selectedIds = Array.isArray(saved.selectedIds)
            ? [...saved.selectedIds]
            : restored.selectedIds;
        restored.layerOrder = Array.isArray(saved.layerOrder)
            ? saved.layerOrder
            : restored.layerOrder;
        restored.visible = false;
        restored.opacity = Number.isFinite(saved.opacity) ? Number(saved.opacity) : 1;
        restored.labelVisible = saved.labelVisible === true;
        restored.sublayerLabelVisibilities = Object.fromEntries(
            Object.entries(saved.sublayerLabelVisibilities || {}).filter(
                ([name, visible]) =>
                    typeof visible === 'boolean' &&
                    restored.sublayers.some((item) => item.name === name),
            ),
        ) as Record<string, boolean>;
        persistCustomRemoteService(restored);
    } catch {
        // 忽略无效存储，允许用户重新加载自定义图源。
    }
}
