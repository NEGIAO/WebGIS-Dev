/** Turnstile 单例脚本加载、一次性挑战与发码内嵌门禁生命周期；不缓存已使用的令牌。 */
export type TurnstileAction = 'send_code' | 'presence_verify';
export type TurnstileGateStatus = 'idle' | 'loading' | 'ready' | 'error' | 'off';
export interface TurnstileConfig { mode: 'off' | 'log' | 'enforce'; siteKey: string }
export interface TurnstileApi {
    render(container: HTMLElement, options: Record<string, any>): string | undefined;
    remove(id: string): void;
    ready?(callback: () => void): void;
}
declare global { interface Window { turnstile?: TurnstileApi } }
let scriptPromise: Promise<TurnstileApi> | null = null;

/** 官方脚本仅加载一次；超时/失败后清理事件并允许下一次显式重试。 */
export function loadTurnstileApi(): Promise<TurnstileApi> {
    if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.reject(new Error('auth.turnstileUnavailable'));
    if (window.turnstile?.render) return Promise.resolve(window.turnstile);
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
        const id = 'webgis-turnstile-api';
        const existing = document.getElementById(id) as HTMLScriptElement | null;
        const script = existing || document.createElement('script');
        const cleanup = () => { clearTimeout(timer); script.removeEventListener('load', loaded); script.removeEventListener('error', failed); };
        const failed = () => { cleanup(); script.remove(); reject(new Error('auth.turnstileUnavailable')); };
        const loaded = () => {
            const api = window.turnstile;
            if (!api?.render) { failed(); return; }
            const ready = () => { cleanup(); resolve(api); };
            if (api.ready) api.ready(ready); else ready();
        };
        const timer = setTimeout(failed, 10000);
        script.addEventListener('load', loaded, { once: true });
        script.addEventListener('error', failed, { once: true });
        if (!existing) {
            script.id = id;
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            document.head.appendChild(script);
        }
    }).catch((error) => { scriptPromise = null; throw error; });
    return scriptPromise;
}

interface ChallengeJob { api?: TurnstileApi; widgetId?: string; timer?: ReturnType<typeof setTimeout>; reject?: (error: Error) => void }

/** 每次敏感操作新建带 action 的挑战；并发拒绝、过期清空、卸载取消。 */
export function createTurnstileChallenge({ getConfig, getContainer, loadApi = loadTurnstileApi, onState, timeoutMs = 120000 }: {
    getConfig: () => Promise<TurnstileConfig>;
    getContainer: () => HTMLElement | null | Promise<HTMLElement | null>;
    loadApi?: () => Promise<TurnstileApi>;
    onState: (pending: boolean, notice: string) => void;
    timeoutMs?: number;
}) {
    let current: ChallengeJob | null = null;
    let disposed = false;
    const clean = (job: ChallengeJob) => {
        clearTimeout(job.timer);
        if (job.widgetId !== undefined) {
            try { job.api?.remove(job.widgetId); } catch { /* widget may already be removed */ }
            job.widgetId = undefined;
        }
    };
    const requestToken = async (action: TurnstileAction): Promise<string> => {
        if (disposed) throw new Error('auth.turnstileCancelled');
        if (current) throw new Error('auth.turnstileBusy');
        const job: ChallengeJob = {};
        current = job;
        let mode: TurnstileConfig['mode'] = 'off';
        let notice = '';
        onState(true, '');
        try {
            const config = await getConfig();
            mode = config.mode;
            if (disposed || current !== job) throw new Error('auth.turnstileCancelled');
            if (mode === 'off') return '';
            if (!['log', 'enforce'].includes(mode) || !config.siteKey) throw new Error('auth.turnstileUnavailable');
            job.api = await loadApi();
            const container = await getContainer();
            if (disposed || current !== job) throw new Error('auth.turnstileCancelled');
            if (!container) throw new Error('auth.turnstileUnavailable');
            return await new Promise<string>((resolve, reject) => {
                job.reject = reject;
                job.timer = setTimeout(() => reject(new Error('auth.turnstileExpired')), timeoutMs);
                job.widgetId = job.api!.render(container, {
                    sitekey: config.siteKey, action, theme: 'auto', size: 'flexible', 'response-field': false,
                    callback: (token: string) => {
                        if (disposed || current !== job) return;
                        if (typeof token === 'string' && token.trim()) resolve(token);
                        else reject(new Error('auth.turnstileUnavailable'));
                    },
                    'expired-callback': () => reject(new Error('auth.turnstileExpired')),
                    'timeout-callback': () => reject(new Error('auth.turnstileExpired')),
                    'error-callback': () => reject(new Error('auth.turnstileUnavailable')),
                });
                if (job.widgetId === undefined) reject(new Error('auth.turnstileUnavailable'));
            });
        } catch (error) {
            if (mode === 'log' && !disposed && current === job) { notice = 'auth.turnstileObserved'; return ''; }
            throw error;
        } finally {
            clean(job);
            if (current === job) current = null;
            if (!disposed) onState(false, notice);
        }
    };
    return { requestToken, dispose() { disposed = true; const job = current; current = null; if (job) { job.reject?.(new Error('auth.turnstileCancelled')); clean(job); } } };
}

interface GateJob { api?: TurnstileApi; widgetId?: string; timer?: ReturnType<typeof setTimeout> }

/**
 * 发码内嵌门禁：挂载后持续渲染 widget 并持有当前令牌，供发码按钮按 ready 状态启用。
 * 通过 takeToken() 消费令牌后自动重建下一次挑战；过期/错误/超时清空令牌并回调状态。
 */
export function createTurnstileGate({ getConfig, getContainer, loadApi = loadTurnstileApi, onState, timeoutMs = 120000 }: {
    getConfig: () => Promise<TurnstileConfig>;
    getContainer: () => HTMLElement | null | Promise<HTMLElement | null>;
    loadApi?: () => Promise<TurnstileApi>;
    onState: (status: TurnstileGateStatus, notice: string) => void;
    timeoutMs?: number;
}) {
    let current: GateJob | null = null;
    let disposed = false;
    let token = '';
    let status: TurnstileGateStatus = 'idle';
    let mode: TurnstileConfig['mode'] = 'off';

    const update = (nextStatus: TurnstileGateStatus, notice = '') => {
        status = nextStatus;
        onState(nextStatus, notice);
    };
    const clean = (job: GateJob) => {
        clearTimeout(job.timer);
        if (job.widgetId !== undefined) {
            try { job.api?.remove(job.widgetId); } catch { /* widget may already be removed */ }
            job.widgetId = undefined;
        }
    };
    const fail = (job: GateJob, notice: string) => {
        if (disposed || current !== job) return;
        clearTimeout(job.timer);
        token = '';
        if (mode === 'log') update('ready', 'auth.turnstileObserved');
        else update('error', notice);
    };
    const start = async (action: TurnstileAction): Promise<void> => {
        if (disposed) return;
        if (current) { clean(current); current = null; }
        token = '';
        const job: GateJob = {};
        current = job;
        update('loading', '');
        try {
            const config = await getConfig();
            if (disposed || current !== job) return;
            mode = config.mode;
            if (mode === 'off') { update('off', ''); return; }
            if (!['log', 'enforce'].includes(mode) || !config.siteKey) throw new Error('auth.turnstileUnavailable');
            job.api = await loadApi();
            if (disposed || current !== job) return;
            const container = await getContainer();
            if (disposed || current !== job) return;
            if (!container) throw new Error('auth.turnstileUnavailable');
            job.timer = setTimeout(() => fail(job, 'auth.turnstileExpired'), timeoutMs);
            const widgetId = job.api.render(container, {
                sitekey: config.siteKey,
                action,
                theme: 'auto',
                size: 'flexible',
                'response-field': false,
                callback: (value: string) => {
                    if (disposed || current !== job) return;
                    clearTimeout(job.timer);
                    if (typeof value === 'string' && value.trim()) {
                        token = value.trim();
                        update('ready', '');
                    } else {
                        fail(job, 'auth.turnstileUnavailable');
                    }
                },
                'expired-callback': () => fail(job, 'auth.turnstileExpired'),
                'timeout-callback': () => fail(job, 'auth.turnstileExpired'),
                'error-callback': () => fail(job, 'auth.turnstileUnavailable'),
            });
            job.widgetId = widgetId;
            if (widgetId === undefined) throw new Error('auth.turnstileUnavailable');
        } catch (error) {
            if (disposed || current !== job) return;
            clean(job);
            token = '';
            if (mode === 'log') update('ready', 'auth.turnstileObserved');
            else {
                const message = error instanceof Error && error.message.startsWith('auth.turnstile') ? error.message : 'auth.turnstileUnavailable';
                update('error', message);
            }
        }
    };
    const reset = (action: TurnstileAction): void => {
        if (disposed) return;
        token = '';
        void start(action);
    };
    const takeToken = (action: TurnstileAction): string | null => {
        if (disposed || (status !== 'ready' && status !== 'off')) return null;
        const value = token;
        token = '';
        // off/log 观察模式无需为下一次请求立即重建；enforce 或已有令牌消费后重建新挑战。
        if (status === 'ready' && mode !== 'off' && !(mode === 'log' && value === '')) void start(action);
        return value;
    };
    return {
        start,
        reset,
        takeToken,
        getToken: () => (status === 'ready' || status === 'off' ? token : null),
        dispose() {
            disposed = true;
            const job = current;
            current = null;
            token = '';
            if (job) clean(job);
        },
    };
}
