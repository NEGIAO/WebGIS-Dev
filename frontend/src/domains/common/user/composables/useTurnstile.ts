/** Turnstile 单例脚本加载与一次性挑战生命周期；不保存已使用的令牌。 */
export type TurnstileAction = 'login' | 'register' | 'send_code';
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
