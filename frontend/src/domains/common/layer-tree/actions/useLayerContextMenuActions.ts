import { showOverlay } from '@common/ui/loading';

function extractSourceUrl(source: any) {
    if (!source) return '';

    if (typeof source.getUrls === 'function') {
        const urls = source.getUrls();
        if (Array.isArray(urls)) {
            const first = urls.find((item) => typeof item === 'string' && item.trim());
            if (first) return String(first).trim();
        }
    }

    if (typeof source.getUrl === 'function') {
        const directUrl = source.getUrl();
        if (typeof directUrl === 'string' && directUrl.trim()) return directUrl.trim();
    }

    return '';
}

async function copyTextToClipboard(text: any) {
    const content = String(text || '').trim();
    if (!content) return false;

    try {
        if (navigator?.clipboard?.writeText) {
            await navigator.clipboard.writeText(content);
            return true;
        }
    } catch {
        // fallback to execCommand.
    }

    try {
        const textArea = document.createElement('textarea');
        textArea.value = content;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        document.body.appendChild(textArea);
        textArea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textArea);
        return !!ok;
    } catch {
        return false;
    }
}

/**
 * 图层右键菜单动作库
 * 职责：处理 URL 的提取、复制与查看，不关心 UI 菜单表现。
 */
export function useLayerContextMenuActions({
    layerInstances,
    getLayerConfigs,
    customMapUrlRef,
    message,
}: {
    layerInstances: any;
    getLayerConfigs: () => any[];
    customMapUrlRef: any;
    message: any;
}) {
    const resolveLayerSourceUrl = (layerId: any) => {
        const normalizedLayerId = String(layerId || '').trim();
        if (!normalizedLayerId) return '';

        if (normalizedLayerId === 'custom' && customMapUrlRef?.value) {
            return String(customMapUrlRef.value).trim();
        }

        const fromInstance = extractSourceUrl(layerInstances?.[normalizedLayerId]?.getSource?.());
        if (fromInstance) return fromInstance;

        const layerConfigs = typeof getLayerConfigs === 'function' ? getLayerConfigs() : [];
        const layerConfig = Array.isArray(layerConfigs)
            ? layerConfigs.find((cfg) => cfg.id === normalizedLayerId)
            : null;

        if (!layerConfig?.createSource) return '';

        try {
            const source = layerConfig.createSource();
            return extractSourceUrl(source);
        } catch {
            return '';
        }
    };

    const copyLayerUrl = async (layerId: any, layerName = '') => {
        const normalizedName = String(layerName || layerId || '图层').trim();
        const sourceUrl = resolveLayerSourceUrl(layerId);
        if (!sourceUrl) {
            message?.warning?.(`${normalizedName} 当前无法提取可复制的 URL`);
            return;
        }

        const copied = await copyTextToClipboard(sourceUrl);
        if (copied) {
            message?.success?.(`已复制 ${normalizedName} 图源 URL`);
        } else {
            message?.error?.(`复制 ${normalizedName} 图源 URL 失败`);
        }
    };

    const viewLayerUrl = (layerId: any, layerName = '') => {
        const normalizedName = String(layerName || layerId || '图层').trim();
        const sourceUrl = resolveLayerSourceUrl(layerId);
        if (!sourceUrl) {
            message?.warning?.(`${normalizedName} 当前无法提取 URL`);
            return;
        }

        showOverlay({
            title: `${normalizedName} 图源 URL`,
            icon: 'link',
            tone: 'brand',
            size: 'md',
            fields: [
                {
                    key: 'url',
                    type: 'readonly',
                    value: sourceUrl,
                    copyable: true,
                    autofocus: true,
                },
            ],
            buttons: [
                {
                    id: 'copy',
                    label: '复制 URL',
                    variant: 'primary',
                    icon: 'link',
                    closeOnClick: false,
                    onClick: async () => {
                        const copied = await copyTextToClipboard(sourceUrl);
                        if (copied) {
                            message?.success?.(`已复制 ${normalizedName} 图源 URL`);
                        } else {
                            message?.error?.(`复制 ${normalizedName} 图源 URL 失败`);
                        }
                    },
                },
                {
                    id: 'close',
                    label: '关闭',
                    variant: 'secondary',
                },
            ],
        });
    };

    const handleLayerContextAction = async (payload: any = {}) => {
        const action = String(payload.action || '').trim();
        const layerId = String(payload.layerId || '').trim();
        const layerName = String(payload.layerName || layerId || '图层').trim();
        if (!action || !layerId) return;

        if (action === 'copy-url') {
            await copyLayerUrl(layerId, layerName);
            return;
        }

        if (action === 'view-url') {
            viewLayerUrl(layerId, layerName);
        }
    };

    return {
        resolveLayerSourceUrl,
        handleLayerContextAction,
    };
}
