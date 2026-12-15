/**
 * 体积云 + Bruneton 大气管线与 Vue 响应式参数的桥接。
 *
 * 生命周期：
 * - cloudsEnabled=false：不加载资源，保持 Cesium 原生天空/大气/光照
 * - cloudsEnabled=true：懒加载 createCloudAtmosphere + 可选 LensFlare；不接管、不关闭 Cesium 原生
 *   skyAtmosphere / skyBox / 太阳 / 光照 / Tellux 大气，只追加「地面云影 + 体积云」两个后处理 stage
 * - 再次关闭 / 组件卸载：destroy 管线，原生天空/大气状态从未被修改
 *
 * @module Cloud/setupCloudIntegration
 */

import { watch } from 'vue';
import { ASSET_BASE_URL } from '@/config/publicRuntime';
import { resolveWebgisCloudAssetPaths } from './assetConfig';
import { applyCloudPanelParams, applyLensFlareParams } from './cloudParamsApply';
import { acquireContinuous } from '@cesium-domain/composables/interaction/useCesiumRenderMode';
import { CloudRenderBudget } from './cloudRenderBudget';
import { showLoading, hideLoading, setLoadingProgressDetail } from '@common/ui/loading';
import { isAbortError } from './lib/assetFetch';

/** 按需渲染计数器 tag：体积云管线存活期间需要连续渲染（preRender BSM / 时域降噪） */
const RENDER_MODE_TAG = 'volumetric-cloud';

/** 全局 loading 遮罩归属标识：只有体积云自己的加载轮次能关闭它 */
const LOADING_OWNER = 'volumetric-cloud';

/** viewer → 管线存活映射：仅用于诊断/生命周期查询；管线不再接管原生天空状态 */
const activePipelineViewers = new WeakSet();

/**
 * 体积云管线是否在该 viewer 上存活。
 * 注意：管线不再关闭或接管原生 skyAtmosphere / skyBox / 背景色，外部模块无需再据此跳过原生天空配置。
 * @param {import('cesium').Viewer} viewer
 * @returns {boolean}
 */
export function isCloudPipelineActive(viewer: any) {
  return viewer ? activePipelineViewers.has(viewer) : false;
}

/**
 * @param {object} opts
 * @param {import('cesium').Viewer} opts.viewer
 * @param {import('vue').Ref<Record<string, unknown>>} opts.cloudParams
 * @param {import('vue').Ref<Record<string, unknown>>} [opts.atmosphereParams] - 保留参数兼容旧调用，当前不直接使用
 * @param {import('vue').Ref<Record<string, boolean>>} [opts.advancedEffectControls] - 兼容旧调用保留；体积云不再关闭 Tellux 大气
 * @param {boolean} [opts.enableGui=false]
 * @param {object} [opts.message] - Naive UI useMessage() 实例，用于显示加载/成功/失败提示
 * @returns {() => void} cleanup
 */
export interface CloudIntegrationOptions {
  viewer?: any;
  cloudParams?: any;
  atmosphereParams?: any;
  advancedEffectControls?: any;
  enableGui?: boolean;
  message?: any;
}

export function setupCloudIntegration({
  viewer,
  cloudParams,
  atmosphereParams: _atmosphereParams,
  advancedEffectControls: _advancedEffectControls,
  enableGui = false,
  message: msg,
}: CloudIntegrationOptions = {}) {
  if (!viewer) {
    console.warn('[Cloud] setupCloudIntegration: viewer 为空');
    return () => {};
  }

  /** @type {import('./lib/ThreeGeospatialPipeline').ThreeGeospatialPipeline | null} */
  let pipeline: any = null;
  let releaseRenderMode: (() => void) | null = null;
  /** @type {import('./lib/AtmosphereFromThreeGeospatial/LensFlareBloomStage').LensFlareBloomStage | null} */
  let lensFlare: any = null;
  /** @type {Promise<void> | null} */
  let initPromise: any = null;
  let initGeneration = 0;
  let generation = 0;
  /** 已经/正在进行「就绪提示」的 generation，防止同一轮加载重复弹成功提示 */
  let loadNoticeGeneration = -1;
  let flarePromise: Promise<void> | null = null;
  let flareGeneration = 0;
  let disposed = false;
  /**
   * 体积云资源加载的全局 loading 遮罩控制器：
   * 复用全局遮罩（owner 隔离）+ 按字节实时进度 + 可取消（AbortController 中止全部请求）。
   */
  let loadingAbort: AbortController | null = null;
  let loadingActive = false;
  /** deep watch 帧级合并：同一帧内多次滑杆/对象变化只在下一 rAF 应用一次，降低主线程抖动 */
  let applyRafId = 0;
  /** @type {Record<string, unknown> | null} */
  let pendingApplyParams: any = null;
  const renderBudget = new CloudRenderBudget();
  let removeBudgetListener: (() => void) | null = null;
  let lastBudgetFrame = 0;

  const isCurrent = (expected: number) => !disposed && generation === expected
    && cloudParams?.value?.cloudsEnabled === true && !viewer?.isDestroyed?.();

  function destroyResource(resource: any, label: string) {
    try { resource?.destroy?.(); } catch (error) { console.warn(`[Cloud] ${label} destroy:`, error); }
  }

  /**
   * 开启全局 loading 遮罩（幂等）：显示体积云资源加载进度，并提供取消按钮。
   */
  function beginLoading() {
    if (loadingActive) return;
    loadingActive = true;
    loadingAbort = new AbortController();
    showLoading('体积云资源加载中（纹理与大气 LUT 约 28 MB）…', {
      owner: LOADING_OWNER,
      timeoutMs: 0,
      progress: 0,
      progressDetail: { loaded: 0, unit: 'bytes', label: '下载资源' },
      cancelable: true,
      onCancel: () => cancelLoading(),
    });
  }

  /**
   * 刷新全局 loading 遮罩进度（0..1 + 已下载/总字节）。
   * @param {{ fraction?: number, loadedBytes?: number, totalBytes?: number, file?: string }} progress
   */
  function updateLoadingProgress(progress: any) {
    if (!loadingActive) return;
    const loadedBytes = Number(progress?.loadedBytes);
    const totalBytes = Number(progress?.totalBytes);
    setLoadingProgressDetail({
      fraction: Number(progress?.fraction) || 0,
      ...(Number.isFinite(loadedBytes) ? { loaded: loadedBytes } : {}),
      ...(Number.isFinite(totalBytes) && totalBytes > 0 ? { total: totalBytes } : {}),
      unit: 'bytes',
      label: '下载资源',
      // 阶段切换（着色器编译等非网络阶段 file 为空）时清空旧文件名
      message: progress?.file ? `正在下载：${progress.file}` : '',
    }, LOADING_OWNER);
  }

  /** 关闭全局 loading 遮罩（幂等，owner 隔离，不会误关别的任务的遮罩）。 */
  function endLoading() {
    if (!loadingActive) return;
    loadingActive = false;
    loadingAbort = null;
    hideLoading(LOADING_OWNER);
  }

  /**
   * 用户在遮罩上点取消：中止全部资源请求、关闭遮罩，并回退体积云开关（由 watcher 回收半成品）。
   */
  function cancelLoading() {
    const controller = loadingAbort;
    loadingAbort = null;
    endLoading();
    try { controller?.abort(); } catch { /* ignore */ }
    if (cloudParams?.value?.cloudsEnabled === true) {
      cloudParams.value = { ...cloudParams.value, cloudsEnabled: false };
    }
    msg?.info?.('已取消体积云资源加载');
  }

  /**
   * 启用体积云管线（幂等）。
   * @returns {Promise<void>}
   */
  async function ensurePipeline() {
    if (!isCurrent(generation)) return;
    if (pipeline) return;
    if (initPromise) {
      const pendingGeneration = initGeneration;
      try { await initPromise; } catch (error) {
        // A canceled activation may fail while a later activation is waiting for its resources.
        if (pendingGeneration === generation) throw error;
      }
      if (isCurrent(generation) && !pipeline) await ensurePipeline();
      return;
    }

    const expected = generation;
    initGeneration = expected;
    initPromise = (async () => {
      let instance: any = null;
      let committed = false;
      try {
        // 确保全局 Cesium 可用（库内部依赖 window.Cesium / 全局 Cesium 符号）
        const globalCesium = (globalThis as { Cesium?: any }).Cesium;
        if (typeof window !== 'undefined' && !window.Cesium && globalCesium) {
          window.Cesium = globalCesium;
        }

        const { createCloudAtmosphere } = await import('./lib/createCloudAtmosphere');

        if (!isCurrent(expected)) return;
        // 仅记录管线存活（诊断/生命周期），不改写原生 skyAtmosphere/skyBox/backgroundColor/Tellux。
        activePipelineViewers.add(viewer);

        const assetPaths = resolveWebgisCloudAssetPaths(ASSET_BASE_URL);
        const initialCloudParams = cloudParams?.value ?? {};
        instance = await createCloudAtmosphere(viewer, {
          enableGui,
          initialCloudParams,
          ...assetPaths,
          signal: loadingAbort?.signal,
          onProgress: updateLoadingProgress,
        });

        if (!isCurrent(expected)) {
          destroyResource(instance, 'canceled pipeline');
          return;
        }

        pipeline = instance;
        committed = true;
        // 管线就绪 → 声明连续渲染（与 teardownPipeline 的 release 成对）
        releaseRenderMode = acquireContinuous(viewer, RENDER_MODE_TAG);
        renderBudget.configure(cloudParams?.value ?? {});
        // 首帧就按绘制缓冲尺寸算一次像素预算：2× DPR 屏上这一步可把云 pass 像素砍掉一半以上
        renderBudget.setViewport(
          viewer.scene?.context?.drawingBufferWidth,
          viewer.scene?.context?.drawingBufferHeight,
        );
        applyCloudPanelParams(pipeline, {
          ...(cloudParams?.value ?? {}),
          cloudResolutionScale: renderBudget.resolutionScale,
        });
        lastBudgetFrame = 0;
        removeBudgetListener = viewer.scene.postRender.addEventListener(() => {
          const now = performance.now();
          if (typeof document !== 'undefined' && document.hidden) {
            lastBudgetFrame = 0;
            renderBudget.resetSamples();
            return;
          }
          // 窗口尺寸 / DPR 变化会改变像素预算；分辨率随之变化时需要重建云 stage。
          const context = viewer.scene?.context;
          const scaleBefore = renderBudget.resolutionScale;
          renderBudget.setViewport(context?.drawingBufferWidth, context?.drawingBufferHeight);
          let scaleChanged = Math.abs(renderBudget.resolutionScale - scaleBefore) > 0.005;
          if (lastBudgetFrame) {
            const scale = renderBudget.sample(now - lastBudgetFrame);
            if (scale != null) scaleChanged = true;
          }
          if (scaleChanged) {
            // 不在 Cesium 正在执行后处理链时销毁 stage；沿用下一帧参数调度。
            scheduleApply(cloudParams?.value ?? {});
          }
          lastBudgetFrame = now;
        });
        await syncLensFlare();

        if (isCurrent(expected)) console.warn('[Cloud] cesium-clouds-atmosphere 管线就绪');
      } catch (err) {
        if (generation === expected) {
          // Cleanup must retain the activation generation so its watcher can report the failure.
          teardownPipeline(false);
        } else if (instance && !committed) {
          destroyResource(instance, 'failed canceled pipeline');
        }
        throw err;
      } finally {
        initPromise = null;
      }
    })();

    await initPromise;
  }

  /**
   * 按需创建/同步镜头光晕。默认流畅档不开启，避免无用全屏后处理 stage 常驻。
   * @returns {Promise<void>}
   */
  async function syncLensFlare() {
    const expected = generation;
    const owner = pipeline;
    const params = cloudParams?.value;
    if (!isCurrent(expected) || !owner || !params) return;
    if (params.lensFlareEnabled !== true) {
      applyLensFlareParams(lensFlare, params);
      return;
    }
    if (!lensFlare) {
      if (!flarePromise) {
        const expectedFlare = flareGeneration;
        const pending = (async () => {
          const { LensFlareBloomStage } = await import(
            './lib/AtmosphereFromThreeGeospatial/LensFlareBloomStage'
          );
          const latest = cloudParams?.value;
          if (!isCurrent(expected) || pipeline !== owner || expectedFlare !== flareGeneration
            || latest?.lensFlareEnabled !== true) return;
          const instance = new LensFlareBloomStage(viewer, {
            bloomIntensity: Number(latest.bloomIntensity) || 0.6,
            ghostIntensity: Number(latest.ghostIntensity) || 1.1,
            haloIntensity: Number(latest.haloIntensity) || 0.2,
          });
          try {
            instance.init();
            lensFlare = instance;
          } catch (error) {
            destroyResource(instance, 'failed lensFlare');
            throw error;
          }
        })();
        flarePromise = pending;
        try { await pending; } finally {
          if (flarePromise === pending) flarePromise = null;
        }
      } else {
        await flarePromise;
      }
    }
    if (isCurrent(expected) && pipeline === owner) applyLensFlareParams(lensFlare, cloudParams?.value ?? {});
  }

  /**
   * 将面板参数应用推迟到下一动画帧，合并同一帧内的多次 deep watch 触发。
   * @param {Record<string, unknown>} params
   */
  function scheduleApply(params: any) {
    pendingApplyParams = params;
    if (applyRafId) return;
    applyRafId = requestAnimationFrame(() => {
      applyRafId = 0;
      const p = pendingApplyParams;
      pendingApplyParams = null;
      if (!isCurrent(generation) || !pipeline || !p) return;
      renderBudget.configure(p);
      applyCloudPanelParams(pipeline, { ...p, cloudResolutionScale: renderBudget.resolutionScale });
      // A resolution switch rebuilds only Cloud and appends it after the stable Aerial stage.
      // Rebuild lens flare when present so the final order stays Atmosphere -> Aerial -> Cloud -> LensFlare.
      if (pipeline.consumeCloudStageRebuilt?.() && lensFlare) {
        flareGeneration++;
        try {
          lensFlare.destroy();
        } catch (e) {
          console.warn('[Cloud] lensFlare 重建前销毁失败：', e);
        }
        lensFlare = null;
      }
      // syncLensFlare 可能异步懒加载 stage，失败不应中断参数应用
      void syncLensFlare().catch((error) => {
        console.warn('[Cloud] lensFlare 参数应用失败:', error);
      });
    });
  }

  /**
   * 销毁管线并恢复原生天空。
   */
  function teardownPipeline(invalidate = true) {
    if (invalidate) generation++;
    flareGeneration++;
    // Old lazy imports may finish later, but their generation cannot create new stages.
    flarePromise = null;
    // 取消尚未执行的帧级参数合并，避免 teardown 后回调命中已销毁管线
    if (applyRafId) {
      cancelAnimationFrame(applyRafId);
      applyRafId = 0;
    }
    pendingApplyParams = null;
    removeBudgetListener?.(); removeBudgetListener = null;
    lastBudgetFrame = 0;
    renderBudget.resetSamples();
    // 中止进行中的资源加载并关闭全局 loading 遮罩
    if (loadingAbort) {
      try { loadingAbort.abort(); } catch { /* ignore */ }
      loadingAbort = null;
    }
    endLoading();

    try {
      lensFlare?.destroy?.();
    } catch (e) {
      console.warn('[Cloud] lensFlare destroy:', e);
    }
    lensFlare = null;

    try {
      pipeline?.destroy?.();
    } catch (e) {
      console.warn('[Cloud] pipeline destroy:', e);
    }
    pipeline = null;
    activePipelineViewers.delete(viewer);

    // 归还连续渲染计数；重复 teardown（watch 关闭 + cleanup）时第二次为安全 no-op
    releaseRenderMode?.(); releaseRenderMode = null;
    // 原生天空/大气/光照从未被本管线修改，无需恢复。
  }

  // 参数变更 → 同步到运行中的管线；总开关控制懒加载 / 销毁
  const stopWatch = watch(
    () => cloudParams?.value,
    async (params) => {
      if (disposed || !params) return;
      if (params.cloudsEnabled) {
        const expected = generation;
        // 首次开启：复用全局 loading 遮罩，实时显示资源加载进度并允许取消
        const needsLoad = !pipeline;
        // 同一轮加载被参数变化重复触发 deep watch 时只提示一次就绪；重新激活属于新 generation，仍会提示
        const announce = needsLoad && loadNoticeGeneration !== expected;
        if (announce) loadNoticeGeneration = expected;
        if (needsLoad) beginLoading();
        try {
          await ensurePipeline();
          if (!isCurrent(expected) || !pipeline) return;
          // 加载完成，关闭遮罩并提示
          endLoading();
          if (announce && msg) {
            msg.success('体积云已就绪');
            msg.info('提示：请将视角缩放至 1500m ~ 8000m 高度范围，以获得最佳体积云观赏效果', {
              duration: 6000,
            });
          }
          // 参数应用走帧级合并：滑杆连续拖动/对象整体替换时，同一帧多次 watch 只应用一次
          scheduleApply(cloudParams.value);
        } catch (error) {
          if (!isCurrent(expected)) return;
          // 失败时允许同 generation 的下一次重试重新提示就绪
          if (announce && loadNoticeGeneration === expected) loadNoticeGeneration = -1;
          // 出错了也要关闭遮罩，并向用户反馈
          endLoading();
          // 用户取消 / 关闭开关属于预期路径，不报失败
          if (isAbortError(error)) return;
          if (msg) {
            msg.error('体积云加载失败，请稍后重试');
          }
          // ensurePipeline 已打日志
        }
      } else {
        teardownPipeline();
      }
    },
    { deep: true, immediate: true },
  );

  /**
   * 清理：停止 watcher、销毁 GPU 资源、恢复天空。
   */
  return function cleanup() {
    disposed = true;
    try {
      stopWatch();
    } catch {
      /* ignore */
    }
    teardownPipeline();
  };
}
