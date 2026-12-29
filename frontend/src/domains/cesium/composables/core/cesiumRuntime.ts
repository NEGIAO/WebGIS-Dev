/**
 * cesiumRuntime.js — Cesium 运行时加载
 *
 * cesium-shim.ts 的 CDN 注入已改为显式触发，本模块负责：
 * 1. 调用 ensureCesiumLoaded() 启动 CDN 注入并等待 cesiumReady（CDN 就位）
 * 2. 加载 widgets.css
 * 3. 写入 Ion token
 *
 * 仅 CesiumContainer 懒加载链路会触发本模块，非 Cesium 页面不受影响。
 */

import { ensureCesiumLoaded, CESIUM_BASE_URL, getActiveCesiumBaseUrl } from 'cesium';
import { installBillboardReuseFix } from './billboardReuseFix';
import { installPrimitiveBoundingSphereFix } from './primitiveBoundingSphereFix';

export { CESIUM_BASE_URL };

/**
 * 等待 Cesium CDN 就位，加载样式并写入 Ion token。
 * @param {{ ionToken?: string }} [options]
 * @returns {Promise<object>} window.Cesium
 */
export async function loadCesiumRuntime({ ionToken }: { ionToken?: string } = {}) {
    // 并行拉取主脚本与同源 widgets.css，避免 JS 执行完才开始下载 CSS 的串行瀑布
    const cssUrl = `${getActiveCesiumBaseUrl()}Widgets/widgets.css`;
    const stylePromise = loadStyleOnce(cssUrl, 'cesium-widgets-style');

    if (!window.Cesium) {
        // eslint-disable-next-line no-console
        console.info('[Cesium][runtime] 触发 cesium-shim CDN 加载并等待就绪...');
        await Promise.all([ensureCesiumLoaded(), stylePromise]);
    } else {
        await stylePromise;
    }

    // 若多源回退切换了实际 CDN 源，确保与最终成功源同源的 widgets.css 也已加载
    const resolvedCssUrl = `${getActiveCesiumBaseUrl()}Widgets/widgets.css`;
    if (resolvedCssUrl !== cssUrl) {
        const prev = document.getElementById('cesium-widgets-style');
        if (prev && prev.getAttribute('href') !== resolvedCssUrl) {
            prev.remove();
        }
        await loadStyleOnce(resolvedCssUrl, 'cesium-widgets-style');
    }

    const Cesium = window.Cesium;
    if (!Cesium) {
        throw new Error('[Cesium][runtime] cesiumReady 已 resolve 但 window.Cesium 仍为空');
    }

    installBillboardReuseFix(Cesium);
    installPrimitiveBoundingSphereFix(Cesium);
    applyCesiumIonToken(Cesium, ionToken);
    // eslint-disable-next-line no-console
    console.info('[Cesium][runtime] 就绪', {
        version: Cesium.VERSION || 'unknown',
        ionTokenApplied: !!ionToken,
    });
    return Cesium;
}

/**
 * 写入 Cesium Ion 访问令牌。
 * @param {object} Cesium
 * @param {string} [ionToken]
 */
export function applyCesiumIonToken(Cesium: any, ionToken: string | undefined) {
    if (ionToken && Cesium?.Ion) {
        Cesium.Ion.defaultAccessToken = ionToken;
    }
}

// ==========================================
// 内部工具
// ==========================================

function loadStyleOnce(url: string, id: string) {
    return new Promise<void>((resolve, reject) => {
        if (document.getElementById(id)) {
            resolve();
            return;
        }
        const link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        link.href = url;
        link.onload = () => resolve();
        link.onerror = () => {
            // 失败的 <link> 必须摘除：否则 getElementById 守卫会把后续
            // 重试全部短路成「已加载」，CSS 永远缺失
            link.remove();
            reject(new Error(`[Cesium][runtime] 样式加载失败: ${url}`));
        };
        document.head.appendChild(link);
    });
}
