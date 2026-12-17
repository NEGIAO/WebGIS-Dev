/**
 * useCesiumWind.js
 * 风场 Composable — 基于 cesium-wind-layer 的 2D 风场加载与控制
 *
 * 替换了旧的自研 Wind2D 管线，改用 cesium-wind-layer（WindLayer）：
 * - 数据源：frontend/public/json/wind_globe.json（GFS 全球风场 U/V 分量）
 * - 运行时参数面板通过 updateOptions() 动态更新
 * - 按需加载：用户点击「启用风场」才 fetch + 创建
 */
import { ref, shallowRef } from 'vue';
import Wind2D from './Wind2D';
import { acquireContinuous } from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import {
    createModuleLoadingSession,
    fetchArrayBufferWithProgress,
    isAbortError,
    throwIfAborted,
    type ModuleLoadingSession,
} from '@cesium-domain/utils/moduleResourceLoader';

/** 按需渲染计数器 tag：风场粒子 compute pass 逐帧执行，存活期间需要连续渲染 */
const RENDER_MODE_TAG = 'wind-field';

export interface CesiumWindMessage {
    error: (msg: string) => void;
    success: (msg: string) => void;
    info?: (msg: string) => void;
}

export interface UseCesiumWindOptions {
    getViewer?: () => any;
    getCesium?: () => any;
    message?: CesiumWindMessage;
}

export function useCesiumWind({ getViewer, getCesium: _getCesium, message }: UseCesiumWindOptions) {
    // shallowRef：WindLayer 为原生 WebGL 句柄，仅需引用追踪（整值赋换），无需深代理
    const wind2D = shallowRef<Wind2D | null>(null);
    let releaseRenderMode: (() => void) | null = null;
    let loadGeneration = 0;
    let activeSession: ModuleLoadingSession | null = null;
    const windParams = ref({
        windEnabled: false,
        // 性能:粒子数 = size²。600²=36 万粒子(库默认 100²=1 万)是帧率杀手;
        // 256²≈6.5 万在全球风场下视觉密度仍充足,段绘制顶点数降为 1/5.5。
        particlesTextureSize: 256,
        particleHeight: 1000,
        lineWidthVal: 10,
        lineLengthVal: 800,
        speedFactor: 1.0,
        dropRate: 0.003,
        dropRateBump: 0.001,
        dynamic: true,
    });

    /** 清除风场 */
    function clearWind2D() {
        loadGeneration += 1;
        activeSession?.abortSilent();
        activeSession = null;

        if (!wind2D.value) {
            windParams.value = { ...windParams.value, windEnabled: false };
            return;
        }

        try {
            wind2D.value.destroy();
        } catch (e) {
            console.warn('Wind2D destroy warning:', e);
        }
        wind2D.value = null;
        // 归还连续渲染计数（本函数入口已保证此前存在风场实例，与 acquire 恰好配对）
        releaseRenderMode?.();
        releaseRenderMode = null;
        windParams.value = { ...windParams.value, windEnabled: false };
    }

    /** 从 wind_globe.json 加载风场数据 */
    async function loadWindFromGlobe() {
        const viewer = getViewer?.();
        if (!viewer) {
            message?.error('Cesium 尚未初始化');
            return;
        }

        clearWind2D();
        const expectedGen = ++loadGeneration;
        const session = createModuleLoadingSession({
            owner: 'cesium-wind',
            title: '全球风场数据加载中…',
            label: '下载资源',
            cancelable: true,
            onCancel: () => {
                loadGeneration += 1;
                windParams.value = { ...windParams.value, windEnabled: false };
                message?.info?.('已取消风场数据加载');
            },
        });
        activeSession = session;
        session.start();

        try {
            const buffer = await fetchArrayBufferWithProgress('./json/wind_globe.json', {
                signal: session.signal,
                onFileProgress: session.reportFileProgress,
            });
            throwIfAborted(session.signal);
            if (expectedGen !== loadGeneration || viewer?.isDestroyed?.()) return;

            session.setStage('正在解析全球风场数据…', 0.92, '解析数据');
            const raw = JSON.parse(new TextDecoder().decode(buffer));
            const windData = normalizeWindData(raw);
            throwIfAborted(session.signal);
            if (expectedGen !== loadGeneration || viewer?.isDestroyed?.()) return;

            const wind = new Wind2D(viewer, windData, {
                particlesTextureSize: windParams.value.particlesTextureSize,
                particleHeight: windParams.value.particleHeight,
                lineWidth: { min: 1, max: windParams.value.lineWidthVal },
                lineLength: { min: 20, max: windParams.value.lineLengthVal },
                speedFactor: windParams.value.speedFactor,
                dropRate: windParams.value.dropRate,
                dropRateBump: windParams.value.dropRateBump,
                dynamic: windParams.value.dynamic,
                useViewerBounds: false,
            });

            wind2D.value = wind;
            // 风场实例就绪 → 声明连续渲染（与 clearWind2D 的 release 成对；后续失败走 clearWind2D 归还）
            releaseRenderMode = acquireContinuous(viewer, RENDER_MODE_TAG);
            wind.flyTo(3);

            windParams.value = { ...windParams.value, windEnabled: true };
            message?.success('风场加载成功');
        } catch (e) {
            if (isAbortError(e) || expectedGen !== loadGeneration) return;
            const errorMessage = e instanceof Error && e.message ? e.message : '未知错误';
            message?.error(`风场加载失败: ${errorMessage}`);
            clearWind2D();
        } finally {
            session.finish();
            if (activeSession === session) activeSession = null;
        }
    }

    /** 将当前 windParams 同步到运行时引擎 */
    function applyWindParams() {
        if (!wind2D.value) return;
        const p = windParams.value;
        wind2D.value.updateOptions({
            particlesTextureSize: p.particlesTextureSize,
            particleHeight: p.particleHeight,
            lineWidth: { min: 1, max: p.lineWidthVal },
            lineLength: { min: 20, max: p.lineLengthVal },
            speedFactor: p.speedFactor,
            dropRate: p.dropRate,
            dropRateBump: p.dropRateBump,
            dynamic: p.dynamic,
        });
    }

    /** 设置单个风场参数并同步到运行时 */
    function setWindParam(controlId: string, value: unknown) {
        if (!(controlId in windParams.value)) return false;
        windParams.value = { ...windParams.value, [controlId]: value };
        applyWindParams();
        return true;
    }

    return {
        wind2D,
        windParams,
        clearWind2D,
        loadWindFromGlobe,
        /** 向后兼容：外部仍通过 loadSimulatedWind 调用 */
        loadSimulatedWind: loadWindFromGlobe,
        setWindParam,
    };
}

/**
 * 将 wind_globe.json（GFS 格式）转为 WindLayer 所需的 WindData
 * @param {Array} raw - JSON array，[0]=U 分量，[1]=V 分量
 * @returns {import('./index.mjs').WindData}
 */
function normalizeWindData(raw: any) {
    return {
        u: {
            array: raw[0].data,
            min: raw[0].header.min,
            max: raw[0].header.max,
        },
        v: {
            array: raw[1].data,
            min: raw[1].header.min,
            max: raw[1].header.max,
        },
        bounds: {
            west: raw[0].header.extent[0],
            south: raw[0].header.extent[1],
            east: raw[0].header.extent[2],
            north: raw[0].header.extent[3],
        },
        width: raw[0].header.nx,
        height: raw[0].header.ny,
    };
}
