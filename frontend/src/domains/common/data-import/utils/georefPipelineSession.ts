/**
 * 影像重建一键流水线的跨模块会话跟踪（GeorefStudio 与 Agent Skill 共用）。
 *
 * 安全不变量：仅在 sessionStorage 保存非敏感 task 元信息（jobId / 时间戳 / 预设 / 引擎模式），
 * **绝不保存** `apiToken` 或完整自定义 `apiUrl`。
 */
import { ref } from 'vue';
import type { GeorefPipelineSnapshot } from '@/api/georef';

const SESSION_JOB_KEY = 'webgis.georef.lastPipelineJob';
export const PIPELINE_SESSION_TTL_MS = 40 * 60 * 1000;

export interface SavedPipelineJobMeta {
    jobId: string;
    savedAt: number;
    taskPreset: string;
    outputBase: string;
    engineMode: 'platform' | 'custom';
}

/** 全局响应式最近一次流水线快照（供 GeorefStudio 与 Agent Skill 实时感知续跑状态） */
export const latestPipelineSnapshotRef = ref<GeorefPipelineSnapshot | null>(null);

export function saveActivePipelineJob(meta: Omit<SavedPipelineJobMeta, 'savedAt'> & { savedAt?: number }): void {
    const cleanId = String(meta.jobId || '').trim();
    if (!cleanId) return;
    const payload: SavedPipelineJobMeta = {
        jobId: cleanId,
        savedAt: meta.savedAt ?? Date.now(),
        taskPreset: String(meta.taskPreset || ''),
        outputBase: String(meta.outputBase || ''),
        engineMode: meta.engineMode === 'custom' ? 'custom' : 'platform',
    };
    try {
        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(SESSION_JOB_KEY, JSON.stringify(payload));
        }
    } catch {
        /* 隐私模式或存储受限时静默忽略 */
    }
}

export function readActivePipelineJob(): SavedPipelineJobMeta | null {
    try {
        if (typeof sessionStorage === 'undefined') return null;
        const raw = sessionStorage.getItem(SESSION_JOB_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<SavedPipelineJobMeta>;
        const jobId = String(parsed?.jobId || '').trim();
        const savedAt = Number(parsed?.savedAt || 0);
        if (!jobId || !Number.isFinite(savedAt) || Date.now() - savedAt > PIPELINE_SESSION_TTL_MS) {
            sessionStorage.removeItem(SESSION_JOB_KEY);
            return null;
        }
        return {
            jobId,
            savedAt,
            taskPreset: String(parsed?.taskPreset || ''),
            outputBase: String(parsed?.outputBase || ''),
            engineMode: parsed?.engineMode === 'custom' ? 'custom' : 'platform',
        };
    } catch {
        return null;
    }
}

export function clearActivePipelineJob(): void {
    try {
        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.removeItem(SESSION_JOB_KEY);
        }
    } catch {
        /* ignore */
    }
}
