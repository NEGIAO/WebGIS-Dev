import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiGeorefAiConfig = vi.hoisted(() => vi.fn());
const apiGeorefEstimate = vi.hoisted(() => vi.fn());
const apiGeorefPipelineStart = vi.hoisted(() => vi.fn());
const apiGeorefPipelineStatus = vi.hoisted(() => vi.fn());
const apiGeorefPipelineResume = vi.hoisted(() => vi.fn());
const apiGeorefDownloadStaged = vi.hoisted(() => vi.fn());
const apiGeorefDownloadStagedVector = vi.hoisted(() => vi.fn());
const apiGeorefDownloadStagedSourceImage = vi.hoisted(() => vi.fn());
const importIntoActiveScene = vi.hoisted(() => vi.fn());
const triggerBrowserDownload = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/georef', () => ({
    apiGeorefAiConfig,
    apiGeorefEstimate,
    apiGeorefPipelineStart,
    apiGeorefPipelineStatus,
    apiGeorefPipelineResume,
    apiGeorefDownloadStaged,
    apiGeorefDownloadStagedVector,
    apiGeorefDownloadStagedSourceImage,
}));

vi.mock('@common/services/runtimeMapTokens', () => ({
    loadRuntimeMapTokens: vi.fn().mockResolvedValue({ tiandituTk: 'tk' }),
}));

vi.mock('@common/data-import/importIntake', () => ({
    importIntoActiveScene,
}));

vi.mock('@common/utils/browserDownload', () => ({
    triggerBrowserDownload,
}));

vi.mock('@/api/quotaNotice', () => ({
    setCachedQuotaSnapshot: vi.fn(),
}));

import { selectToolsForMessage } from '../../src/domains/common/chat/constants/agentToolRouter';
import { buildSystemPromptWithTools } from '../../src/domains/common/chat/constants/agentToolsSchema';
import { GEOREF_SKILL_PROMPT } from '../../src/domains/common/chat/skills/georefSkill';
import { createGeorefSkillTools } from '../../src/domains/common/chat/skills/georefSkillExecutor';

function createMemoryStorage() {
    const map = new Map<string, string>();
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, String(v)); },
        removeItem: (k: string) => { map.delete(k); },
        clear: () => { map.clear(); },
    };
}

describe('Georef Agent Skill routing, prompt disclosure & executor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.stubGlobal('localStorage', createMemoryStorage());
        vi.stubGlobal('sessionStorage', createMemoryStorage());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('routes georef tools on single-turn trigger, keeps multi-turn stickiness, and discloses SOP prompt progressively', () => {
        const plainTools = selectToolsForMessage('北京今天天气怎么样');
        const plainNames = new Set(plainTools.map((t: any) => t.function.name));
        expect(plainNames.has('run_georef_pipeline')).toBe(false);
        expect(buildSystemPromptWithTools(plainNames)).not.toContain('AI 影像地理重建与解译 Skill');

        const georefTools = selectToolsForMessage('帮我做耕地地块提取并矢量化');
        const georefNames = new Set(georefTools.map((t: any) => t.function.name));
        expect(georefNames.has('inspect_georef_pipeline')).toBe(true);
        expect(georefNames.has('run_georef_pipeline')).toBe(true);
        expect(georefNames.has('resume_georef_pipeline')).toBe(true);
        expect(buildSystemPromptWithTools(georefNames)).toContain(GEOREF_SKILL_PROMPT.trim().slice(0, 30));

        // 确认轮无关键词但历史包含 georef 上下文 → 保持粘性
        const stickyTools = selectToolsForMessage('好，按这个参数开始执行', [
            { role: 'user', content: '提取当前视野的建筑轮廓' },
            { role: 'assistant', content: '建议 1024px，请确认' },
        ]);
        const stickyNames = new Set(stickyTools.map((t: any) => t.function.name));
        expect(stickyNames.has('run_georef_pipeline')).toBe(true);

        // 导出 tif 触发 export_layer_tif
        const tifTools = selectToolsForMessage('把这个栅格图层导出为 tif');
        expect(tifTools.map((t: any) => t.function.name)).toContain('export_layer_tif');
    });

    it('runs inspect, full pipeline with progress & TOC import, resume, and rasterId tif export', async () => {
        apiGeorefAiConfig.mockResolvedValue({
            data: { is_configured: true, model: 'demo-img', protocol: 'auto', api_host: 'ai.example.com', quota_cost: 10 },
        });
        apiGeorefEstimate.mockResolvedValue({
            zoom: 16, tile_count: 4, out_w: 1024, out_h: 1024, resolution_m: 1.2,
            ground_width_m: 1200, ground_height_m: 1200, clipped: false,
        });

        const executor = createGeorefSkillTools({
            commandBus: { getActiveView: () => 'ol', execute: vi.fn() },
            getMapContext: () => ({ basemap: { id: 'google_Backend_Proxy_preset' } }),
            getViewportExtent: () => ({ minLon: 113.9, minLat: 34.8, maxLon: 113.91, maxLat: 34.81 }),
            t: (k: string) => k,
        });

        const inspect = await executor.inspectGeorefPipeline({ taskPreset: 'croplandParcel' });
        expect(inspect.success).toBe(true);
        expect(inspect.platformConfig.isConfigured).toBe(true);
        expect(inspect.bbox).toHaveLength(4);

        const jobId = 'a'.repeat(32);
        const rasterId = 'b'.repeat(32);
        apiGeorefPipelineStart.mockResolvedValueOnce({
            job_id: jobId, state: 'queued', current_stage: 'prepare', auto_vectorize: true,
            elapsed_ms: 0, stages: [], ref_preview_data_url: '', ai_preview_data_url: '',
            warning: '', error: '', error_code: '', quota: null, quota_cost: 10, result: null,
        });
        apiGeorefPipelineStatus.mockResolvedValueOnce({
            job_id: jobId, state: 'running', current_stage: 'generate', auto_vectorize: true,
            elapsed_ms: 1500, stages: [], ref_preview_data_url: '', ai_preview_data_url: '',
            warning: '', error: '', error_code: '', quota: null, quota_cost: 10, result: null,
        }).mockResolvedValueOnce({
            job_id: jobId, state: 'completed', current_stage: 'vectorize', auto_vectorize: true,
            elapsed_ms: 3500,
            stages: [
                { id: 'prepare', status: 'done', detail: '', elapsed_ms: 400 },
                { id: 'generate', status: 'done', detail: '', elapsed_ms: 2100 },
                { id: 'restore', status: 'done', detail: '', elapsed_ms: 500 },
                { id: 'vectorize', status: 'done', detail: '', elapsed_ms: 500 },
            ],
            ref_preview_data_url: '', ai_preview_data_url: '', warning: '', error: '', error_code: '',
            quota: { limit: 100, used: 10, remaining: 90 }, quota_cost: 10,
            result: {
                protocol_used: 'auto', text_note: '',
                metadata: { version: 1, crs: 'EPSG:3857', crs_wkt: '', x0: 0, y0: 0, width_m: 1, height_m: 1, out_w: 1024, out_h: 1024, bbox_4326: [113.9, 34.8, 113.91, 34.81], basemap_name: '', exported_at: '' },
                staged: {
                    status: 'success', raster_id: rasterId, filename: 'field.tif', size_bytes: 2048,
                    width: 1024, height: 1024, band_count: 3, alpha_preserved: false,
                    aspect_warning: false, downscaled: false, expires_in_sec: 2400,
                    has_source_image: true, has_vector: true,
                },
                vector: {
                    filename: 'field.geojson', size_bytes: 512, feature_count: 3, repaired_count: 0,
                    total_area_m2: 1200, mode: 'parcel_instances',
                    classes: [{ class: 'cropland', class_cn: '耕地', color: '#22c55e', count: 3, area_m2: 1200 }],
                },
            },
        });
        apiGeorefDownloadStaged.mockResolvedValue({ data: new Blob(['tif'], { type: 'image/tiff' }) });
        apiGeorefDownloadStagedVector.mockResolvedValue({
            data: new Blob([JSON.stringify({ type: 'FeatureCollection', features: [] })], { type: 'application/geo+json' }),
        });

        const progressMessages: string[] = [];
        const runPromise = executor.runGeorefPipeline(
            { taskPreset: 'croplandParcel', maxEdge: 1024 },
            { onProgress: (m) => progressMessages.push(m) },
        );
        await vi.advanceTimersByTimeAsync(1300);
        await vi.advanceTimersByTimeAsync(1300);
        const runResult = await runPromise;

        expect(runResult.success).toBe(true);
        expect(runResult.rasterId).toBe(rasterId);
        expect(importIntoActiveScene).toHaveBeenCalledTimes(2); // GeoTIFF + GeoJSON 都登记到 TOC
        expect(progressMessages.some((m) => m.includes('AI 生图'))).toBe(true);

        // resume_georef_pipeline
        apiGeorefPipelineResume.mockResolvedValueOnce({
            job_id: 'c'.repeat(32), state: 'queued', current_stage: 'vectorize', auto_vectorize: true,
            elapsed_ms: 0, stages: [], ref_preview_data_url: '', ai_preview_data_url: '',
            warning: '', error: '', error_code: '', quota: null, quota_cost: 0, result: null,
        });
        apiGeorefPipelineStatus.mockResolvedValueOnce({
            job_id: 'c'.repeat(32), state: 'completed', current_stage: 'vectorize', auto_vectorize: true,
            elapsed_ms: 500, stages: [], ref_preview_data_url: '', ai_preview_data_url: '',
            warning: '', error: '', error_code: '', quota: null, quota_cost: 0,
            result: {
                protocol_used: 'auto', text_note: '',
                metadata: { version: 1, crs: 'EPSG:3857', crs_wkt: '', x0: 0, y0: 0, width_m: 1, height_m: 1, out_w: 1024, out_h: 1024, bbox_4326: [113.9, 34.8, 113.91, 34.81], basemap_name: '', exported_at: '' },
                staged: {
                    status: 'success', raster_id: rasterId, filename: 'field.tif', size_bytes: 2048,
                    width: 1024, height: 1024, band_count: 3, alpha_preserved: false,
                    aspect_warning: false, downscaled: false, expires_in_sec: 2400,
                    has_source_image: true, has_vector: false,
                },
                vector: null,
            },
        });
        const resumePromise = executor.resumeGeorefPipeline({
            jobId,
            fromStage: 'generate',
            customPrompt: 'override prompt',
        });
        await vi.advanceTimersByTimeAsync(1300);
        const resumeResult = await resumePromise;
        expect(resumeResult.success).toBe(true);
        expect((apiGeorefPipelineResume.mock.calls[0][1] as FormData).get('prompt')).toBe('override prompt');

        // exportGeorefRasterById
        const exp = await executor.exportGeorefRasterById(rasterId);
        expect(exp.success).toBe(true);
        expect(exp.downloaded).toBe(true);
        expect(triggerBrowserDownload).toHaveBeenCalledTimes(1);
    });
});
