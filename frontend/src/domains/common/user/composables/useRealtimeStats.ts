/**
 * useRealtimeStats — 实时在线统计 composable（模块级单例）
 *
 * 封装 EventSource 连接 /api/statistics/stream，监听 online_stats 事件，
 * 自动解析数据并通过回调推送；断线后自动重连（指数退避，最大 30s，永久重试）。
 *
 * 单例化：
 * 全局（HomeView）挂载时建立连接，连接存续 = 在线；账号面板等组件只注册
 * onStats 回调消费数据，不再控制连接。
 *
 * 在线判定（V3.5.25 重构，统计逻辑完全由后端承担）：
 * - 唯一主动信号 = SSE 长连接本身。后端以"连接是否存活"计数在线（引用计数，
 *   同身份多标签页不误杀），并以读路径 disconnect 探测及时感知半开连接，
 *   见 backend/api/realtime_stats.py。前端保留 30s 轻量对账拉取，防止 SSE
 *   事件丢失后界面数字长期停留在旧值；presence ping 每 25s 显式续期。
 * - SSE 不可达期间，后端以"普通鉴权 API 请求的搭车活跃记录"判定是否仍在
 *   线（浏览页面必然伴随 API 活动，前端无需为此发送任何额外请求）；
 *   心跳过期由后端扫描协程即时剔除并广播，下线显示不再有长静默期。
 * - /api/statistics/heartbeat 端点仅作向后兼容保留，前端不再调用。
 *
 * 后台标签页与回前台积压：
 * - SSE 连接常驻（后端 keep-alive 保活），后台页仍计入在线。
 * - 浏览器可能在后台暂存连续到达的 online_stats；回前台时通过 rAF 合并
 *   同一渲染帧内的更新，降低响应式更新集中触发造成的卡顿风险。
 * - 切回前台若 SSE 已断（代理杀连接），立即重置退避重连而非等待——该操作
 *   只是恢复连接，不产生数据请求。
 *
 * 鉴权说明（V3.5.19）：
 * EventSource 不支持自定义 header，且完整会话 token 不应出现在 URL。
 * 因此先经 /api/statistics/ticket（Authorization header 正常鉴权）
 * 换取 60s 有效的一次性 ticket，再以 ?ticket= 建立 SSE 连接。
 *
 * 使用方式：
 *   // 全局挂载点（HomeView）：
 *   const { reconnect, disconnect } = useRealtimeStats();
 *   onMounted(() => reconnect());
 *   onUnmounted(() => disconnect());
 *
 *   // 数据消费者（FloatingAccountPanel）：
 *   const { stats, connected } = useRealtimeStats({ onStats: (data) => {...} });
 */
import { onBeforeUnmount, ref } from 'vue';
import backendAPI, { BACKEND_BASE_URL } from '@/api/backend/client';
import {
    AUTH_CHANGED_EVENT,
    getBackendBearerToken,
    getOrCreateGuestDeviceId,
    getPresenceClientId,
} from '@common/user/services/auth';
import { getGuestToken } from '@common/user/services/guestTokenStore';
import { getUserActivityTracker } from './useUserActivity';

const SSE_ENDPOINT = '/api/statistics/stream';
const TICKET_ENDPOINT = '/api/statistics/ticket';
const PRESENCE_PING_ENDPOINT = '/api/statistics/presence/ping';
const PRESENCE_OFFLINE_ENDPOINT = '/api/statistics/presence/offline';
const PRESENCE_VERIFY_ENDPOINT = '/api/statistics/presence/verify';
import { apiGetPublicConfig } from '@/api/backend/runtime';
const REALTIME_ENDPOINT = '/api/statistics/realtime';
const INITIAL_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;
/** presence 客户端存活心跳间隔（SSE 连接期也持续发送，仅内存 tracker） */
const FALLBACK_PING_MS = 25000;
/** SSE 事件丢失时，30s 对账拉取一次实时统计，避免界面数字长期陈旧 */
const STATS_REFRESH_MS = 30000;
/** 后端每 30s 周期广播：若超过 65s 仍无事件到达（如休眠/半开断网），切回前台时强制重连 */
const SILENT_STALL_MS = 65000;
/** 默认前端空闲判定窗口（秒），启动后会从 /api/config/public 同步覆盖 */
const DEFAULT_IDLE_CHALLENGE_SECONDS = 300;
/** 前端活跃/URL 增量检查间隔（毫秒） */
const IDLE_CHECK_INTERVAL_MS = 5000;

export type PresenceChallengeSource = 'backend_idle' | 'frontend_idle';

// ─── 模块级单例状态（所有调用方共享同一连接）───
const stats = ref<any>(null);
const connected = ref(false);
/**
 * 疑似僵尸真人验证挑战（V3.7.39，2026-12-19 升级为前后端协同）：
 * - backend_idle：后端 API 空闲触发；若前端窗口内有真实操作/URL 变化则自动确认不弹窗。
 * - frontend_idle：前端长时间无操作/URL 变化主动触发（高优先级），必须由用户响应或关闭。
 */
const presenceVerification = ref<{
    challengeId: string;
    expiresAt: number;
    receivedAt: number;
    source: PresenceChallengeSource;
} | null>(null);
const _activity = getUserActivityTracker();
const _autoAckInFlight = new Set<string>();
let _idleChallengeSeconds = DEFAULT_IDLE_CHALLENGE_SECONDS;
let _presenceConfigLoaded = false;
let _idleCheckTimer: any = null;
let _idleReportedSeq = -1;
let _eventSource: any = null;
let _retryTimer: any = null;
let _retryMs = INITIAL_RETRY_MS;
let _dead = false;
let _connecting = false;
let _connectionGeneration = 0;
let _fallbackPingTimer: any = null;
let _statsRefreshTimer: any = null;
let _offlineBeaconBound = false;
let _offlineBeaconSent = false;
let _lastStatsEventAt = 0;
let _authWatchHandle: any = null;
let _authListenerBound = false;
let _authSyncInFlight = false;
let _lastAuthToken = typeof getBackendBearerToken === 'function' ? getBackendBearerToken() : '';
/** 已注册的 onStats 回调集合（多消费者共享同一连接） */
const _callbacks = new Set<(data: any) => void>();

// ─── 回前台消息积压合并（rAF 合并同一渲染帧内的连续更新）───
let _pendingData: any = null;
let _pendingAt = 0;
let _lastNotifyAt = 0;
let _notifyScheduled = false;
let _notifyHandle: any = null;
let _notifyUsesAnimationFrame = false;

function _flushNotify() {
    _notifyScheduled = false;
    _notifyHandle = null;
    if (_pendingData) {
        const d = _pendingData;
        const at = _pendingAt;
        _pendingData = null;
        _pendingAt = 0;
        if (at >= _lastNotifyAt) {
            _lastNotifyAt = at;
            _notify(d);
        }
    }
}

function _notify(data: any) {
    stats.value = data;
    _callbacks.forEach((cb) => {
        try {
            cb(data);
        } catch (_e) {
            /* 单个消费者异常不影响其他消费者 */
        }
    });
}

/** 合并多次同步到达的 online_stats 为下一帧一次更新（回前台积压防护） */
function _scheduleNotify(data: any, at: number = Date.now()) {
    // 旧连接事件 / 旧对账快照不得覆盖新快照（允许同毫秒更新）。
    if (at < _lastNotifyAt) return;
    if (_notifyScheduled && at < _pendingAt) return;
    _pendingData = data;
    _pendingAt = at;
    if (_notifyScheduled) return;
    _notifyScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
        _notifyUsesAnimationFrame = true;
        _notifyHandle = requestAnimationFrame(_flushNotify);
    } else {
        _notifyUsesAnimationFrame = false;
        _notifyHandle = setTimeout(_flushNotify, 0);
    }
}

async function _loadPresenceConfig() {
    if (_presenceConfigLoaded) return;
    _presenceConfigLoaded = true;
    try {
        const resp = await apiGetPublicConfig({ silent: true });
        const data = resp?.data ?? resp;
        const idleSec = Number(data?.presence?.idle_challenge_seconds);
        if (Number.isFinite(idleSec) && idleSec >= 60 && idleSec <= 3600) {
            _idleChallengeSeconds = Math.floor(idleSec);
        }
    } catch {
        // 拉取失败沿用默认 300s，并允许下次重连重试
        _presenceConfigLoaded = false;
    }
}

async function _autoAckBackendChallenge(
    challengeId: string,
    idleSeconds: number,
    reason: string,
) {
    if (_autoAckInFlight.has(challengeId)) return;
    _autoAckInFlight.add(challengeId);
    try {
        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        await backendAPI.post(
            PRESENCE_VERIFY_ENDPOINT,
            {
                challenge_id: challengeId,
                mode: 'frontend_activity',
                client_id: clientId || undefined,
                client_idle_seconds: idleSeconds,
                client_activity_reason: reason,
            },
            { headers: _buildPresenceHeaders(), silent: true },
        );
    } catch {
        /* 网络波动静默忽略，后续 ping 会继续上报前端活跃状态 */
    } finally {
        _autoAckInFlight.delete(challengeId);
    }
}

function _setPresenceVerification(
    challengeId: string,
    expiresInSeconds: unknown,
    source: unknown = 'backend_idle',
) {
    const normalized = String(challengeId || '').trim();
    if (!normalized) return;
    const normalizedSource: PresenceChallengeSource = source === 'frontend_idle'
        ? 'frontend_idle'
        : 'backend_idle';
    const existing = presenceVerification.value;
    // 同一挑战经 SSE 与 ping 重复下发时保留首次计算的截止时间，但允许升级为 frontend_idle
    if (existing && existing.challengeId === normalized) {
        if (normalizedSource === 'frontend_idle' && existing.source !== 'frontend_idle') {
            presenceVerification.value = { ...existing, source: 'frontend_idle' };
        }
        return;
    }

    // 后端单独触发的挑战：若前端窗口内存在真实操作/URL 变化，直接静默替用户确认，不打扰用户
    if (normalizedSource !== 'frontend_idle' && !existing) {
        const snapshot = _activity.getSnapshot();
        if (snapshot.idleSeconds < _idleChallengeSeconds) {
            void _autoAckBackendChallenge(normalized, snapshot.idleSeconds, snapshot.reason);
            return;
        }
    }

    const parsed = Number(expiresInSeconds);
    const seconds = Number.isFinite(parsed) ? Math.max(1, parsed) : 30;
    const receivedAt = Date.now();
    presenceVerification.value = {
        challengeId: normalized,
        expiresAt: receivedAt + seconds * 1000,
        receivedAt,
        source: normalizedSource,
    };
}

function _clearPresenceVerification(challengeId?: string) {
    if (!presenceVerification.value) return;
    if (challengeId && presenceVerification.value.challengeId !== String(challengeId)) return;
    presenceVerification.value = null;
}

/** 提交真人验证结果（Turnstile 令牌）；成功后重置前端活跃计时，可选延迟清除弹窗状态以展示成功反馈。 */
async function submitPresenceVerification(
    challengeId: string,
    turnstileToken: string,
    options: { deferClear?: boolean } = {},
): Promise<boolean> {
    const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
    const resp = await backendAPI.post(
        PRESENCE_VERIFY_ENDPOINT,
        {
            challenge_id: challengeId,
            mode: 'turnstile',
            turnstile_token: turnstileToken,
            client_id: clientId || undefined,
        },
        { headers: _buildPresenceHeaders(), silent: true },
    );
    const payload = resp?.data ?? resp;
    if (payload && typeof payload === 'object' && payload.ok === false) return false;
    _activity.recordActivity('manual', true);
    _idleReportedSeq = -1;
    if (!options.deferClear) {
        _clearPresenceVerification(challengeId);
    }
    return true;
}

/** 用户主动点击弹窗关闭/“我仍在操作”确认仍在浏览，免 Turnstile 立即恢复。 */
async function dismissPresenceVerification(challengeId?: string): Promise<boolean> {
    const targetId = String(challengeId || presenceVerification.value?.challengeId || '').trim();
    _activity.recordActivity('modal_dismiss', true);
    _idleReportedSeq = -1;
    _clearPresenceVerification(targetId || undefined);
    if (!targetId) return true;
    try {
        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        const resp = await backendAPI.post(
            PRESENCE_VERIFY_ENDPOINT,
            {
                challenge_id: targetId,
                mode: 'user_dismiss',
                client_id: clientId || undefined,
            },
            { headers: _buildPresenceHeaders(), silent: true },
        );
        const payload = resp?.data ?? resp;
        if (payload && typeof payload === 'object' && payload.ok === false) return false;
        return true;
    } catch {
        // 401 SESSION_EXPIRED 由全局拦截器处理；网络瞬断不阻塞关闭交互
        return false;
    }
}

async function _fetchTicket() {
    const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
    // 设备 ID 不在这里显式传递：backendAPI 请求拦截器已为每个请求附带
    // X-Guest-Device-Id 头，ticket 端点「头优先、查询参数兜底」，走查询参数
    // 反而会把浏览器稳定标识写进 URL 与访问日志。同浏览器去重的可靠性由
    // 后端在 ticket → conn 记录链路上保证（V3.7.28）。
    const resp = await backendAPI.get(TICKET_ENDPOINT, {
        params: clientId ? { client_id: clientId } : undefined,
    });
    const ticket = resp?.ticket ?? resp?.data?.ticket;
    return typeof ticket === 'string' && ticket ? ticket : '';
}

/**
 * SSE URL 仅能带一次性 ticket；EventSource 无法附带 Authorization / X-Guest-Device-Id。
 * 后端 ticket 已在换取时绑定 presence_id 与 client_id，连接侧只消费 ticket 载荷。
 */

function _buildUrl() {
    // 登录用户与游客（携带 X-Guest-Device-Id 的访客）都建立 SSE 推送通道；
    // 在线判定以后端连接存活与鉴权活跃为准。
    return `${String(BACKEND_BASE_URL || '').replace(/\/$/, '')}${SSE_ENDPOINT}`;
}

function _buildPresenceHeaders(
    extra: Record<string, any> = {},
    tokenOverride?: string,
) {
    const headers: Record<string, any> = { ...extra };
    const token =
        tokenOverride !== undefined
            ? tokenOverride
            : typeof getBackendBearerToken === 'function'
                ? getBackendBearerToken()
                : '';
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    } else {
        // 游客身份与登录同口径（V3.7.12）：presence ping 携带已验签 guest token，
        // 后端才能把游客按真实在线用户统计，不再依赖 /auth/me 搭车保活。
        try {
            const guestToken = getGuestToken();
            if (guestToken) {
                headers['X-Guest-Token'] = guestToken;
            }
        } catch {
            /* storage 不可用时忽略 */
        }
    }
    try {
        const deviceId = getOrCreateGuestDeviceId();
        if (deviceId) {
            headers['X-Guest-Device-Id'] = deviceId;
        }
        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        if (clientId) {
            headers['X-Presence-Client-Id'] = clientId;
        }
    } catch {
        /* storage 不可用时忽略 */
    }
    return headers;
}

async function _sendPresenceBeacon(
    path: string,
    {
        tokenOverride,
        force = false,
        preferBeacon = false,
    }: { tokenOverride?: string; force?: boolean; preferBeacon?: boolean } = {},
) {
    const isOfflinePath = path === PRESENCE_OFFLINE_ENDPOINT;
    if (isOfflinePath) {
        if (!force && (_dead || _offlineBeaconSent)) return;
        _offlineBeaconSent = true;
    }

    const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
    let deviceId = '';
    try {
        deviceId = getOrCreateGuestDeviceId();
    } catch {
        /* ignore */
    }

    const base = `${String(BACKEND_BASE_URL || '').replace(/\/$/, '')}${path}`;
    const url = clientId ? `${base}?client_id=${encodeURIComponent(clientId)}` : base;
    const token =
        tokenOverride !== undefined
            ? tokenOverride
            : typeof getBackendBearerToken === 'function'
                ? getBackendBearerToken()
                : '';
    // sendBeacon 无法附带自定义 Header；把 client_id 与 guest_device_id 同步放进 JSON body，
    // 确保游客关页 beacon 也能精确撤销对应标签页的在线信号。
    const body = JSON.stringify({
        client_id: clientId || undefined,
        guest_device_id: deviceId || undefined,
    });

    const trySendTextBeacon = () => {
        if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
            return false;
        }
        // 使用 CORS 简单类型 text/plain：前后端分离跨域部署在 pagehide/beforeunload 下
        // 不触发 OPTIONS 预检，避免被浏览器在卸载期中止；后端 _parse_presence_beacon 直接解析原始 body JSON。
        const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
        return navigator.sendBeacon(url, blob);
    };

    const headers = _buildPresenceHeaders({ 'Content-Type': 'application/json' }, tokenOverride);
    const fetchOptions: RequestInit = {
        method: 'POST',
        headers,
        credentials: 'include',
        body,
        keepalive: true,
    };
    try {
        if (preferBeacon && trySendTextBeacon()) {
            return;
        }
        if (token) {
            await fetch(url, fetchOptions);
            return;
        }
        if (trySendTextBeacon()) {
            return;
        }
        await fetch(url, fetchOptions);
    } catch {
        /* beacon 尽力而为 */
    }
}

function _stopFallbackPing() {
    if (_fallbackPingTimer) {
        clearInterval(_fallbackPingTimer);
        _fallbackPingTimer = null;
    }
}

/** 单次显式在线续期：服务端只认该请求作为 liveness，并同步前端活跃度/空闲状态。返回本次请求是否成功送达。 */
async function _sendPresencePingOnce(options: { forceIdleTrigger?: boolean } = {}): Promise<boolean> {
    if (_dead) return false;
    const { forceIdleTrigger = false } = options;
    try {
        const clientId = typeof getPresenceClientId === 'function' ? getPresenceClientId() : '';
        let deviceId = '';
        try {
            deviceId = getOrCreateGuestDeviceId();
        } catch {
            /* ignore */
        }
        const activity = _activity.consumeForPing();
        const isClientIdle = forceIdleTrigger;
        const pingStartedAt = Date.now();
        const resp = await backendAPI.post(
            PRESENCE_PING_ENDPOINT,
            {
                client_id: clientId || undefined,
                guest_device_id: deviceId || undefined,
                client_has_activity: activity.client_has_activity,
                client_idle_seconds: activity.client_idle_seconds,
                client_activity_reason: activity.client_activity_reason,
                client_idle: isClientIdle || undefined,
            },
            { headers: _buildPresenceHeaders() },
        );
        const payload = resp?.data ?? resp;
        const verification = payload?.verification;
        if (verification && typeof verification === 'object' && verification.challenge_id) {
            _setPresenceVerification(
                verification.challenge_id,
                verification.expires_in,
                verification.source,
            );
        } else if (
            !forceIdleTrigger
            && presenceVerification.value
            && presenceVerification.value.receivedAt <= pingStartedAt
        ) {
            // 仅当 ping 在本地收到挑战之后才发起时，缺省 verification 才代表后端挑战已取消/结束；
            // 避免「挑战创建前发出的在途 ping 响应迟到」把刚弹出的验证弹窗误关。
            _clearPresenceVerification();
        }
        return true;
    } catch {
        /* 保活失败交给 SSE 重试 */
        return false;
    }
}

function _stopIdleWatch() {
    if (_idleCheckTimer) {
        clearInterval(_idleCheckTimer);
        _idleCheckTimer = null;
    }
}

function _checkFrontendIdle() {
    if (_dead) return;
    const snapshot = _activity.getSnapshot();
    if (snapshot.idleSeconds < _idleChallengeSeconds) {
        _idleReportedSeq = -1;
        return;
    }
    if (presenceVerification.value) return;
    // 每个空闲周期仅主动触发一次，避免挂机时重复发 ping；若本次请求失败则在下次检查重试
    if (_idleReportedSeq === snapshot.seq) return;
    const reportedSeq = snapshot.seq;
    _idleReportedSeq = reportedSeq;
    void _sendPresencePingOnce({ forceIdleTrigger: true }).then((ok) => {
        if (!ok && !_dead && _idleReportedSeq === reportedSeq) {
            _idleReportedSeq = -1;
        }
    });
}

function _startIdleWatch() {
    _stopIdleWatch();
    if (_dead) return;
    _idleCheckTimer = setInterval(_checkFrontendIdle, IDLE_CHECK_INTERVAL_MS);
}

function _startFallbackPing() {
    _stopFallbackPing();
    if (_dead) return;
    // V3.7.11：SSE 连接期也必须显式心跳。服务端已将“写出成功”从存活判据中移除，
    // 若这里仍只在断线时发 ping，代理下半开 SSE 会一直被误判为在线。
    // 首包立即发送，避免“换取 ticket 成功但尚未到第一个 25s 周期”窗口内被判离线；
    // ticket/realtime 等只读端点现已不再反向标活。
    void _sendPresencePingOnce();
    _fallbackPingTimer = setInterval(() => {
        void _sendPresencePingOnce();
    }, FALLBACK_PING_MS);
}

function _stopStatsRefresh() {
    if (_statsRefreshTimer) {
        clearInterval(_statsRefreshTimer);
        _statsRefreshTimer = null;
    }
}

/** SSE 为主、30s 对账为辅：即使 online_stats 事件丢失，界面人数也能收敛到后端真值。 */
function _startStatsRefresh() {
    _stopStatsRefresh();
    if (_dead) return;
    _statsRefreshTimer = setInterval(async () => {
        if (_dead) return;
        const fetchedAt = Date.now();
        try {
            // backendAPI 自动附加 X-Presence-Client-Id；不会触发无 client_id 的匿名活跃误判。
            const resp = await backendAPI.get(REALTIME_ENDPOINT);
            if (_dead) return;
            const payload = resp?.data ?? resp;
            if (payload && typeof payload === 'object') _scheduleNotify(payload, fetchedAt);
        } catch {
            /* SSE 仍在重试；对账失败静默 */
        }
    }, STATS_REFRESH_MS);
}

function _closeActiveEventSourceOnUnload() {
    _connectionGeneration += 1;
    _connecting = false;
    connected.value = false;
    if (_eventSource) {
        _eventSource.close();
        _eventSource = null;
    }
    _stopFallbackPing();
}

function _bindOfflineBeacon() {
    if (_offlineBeaconBound || typeof window === 'undefined') return;
    const onBeforeUnload = () => {
        if (_dead) return;
        void _sendPresenceBeacon(PRESENCE_OFFLINE_ENDPOINT, { preferBeacon: true });
    };
    const onPageHide = () => {
        if (_dead) return;
        // 离开页面时同步主动关闭 SSE 并使用零预检 sendBeacon 上送离线信号，防止代理层长留半开连接
        _closeActiveEventSourceOnUnload();
        void _sendPresenceBeacon(PRESENCE_OFFLINE_ENDPOINT, { preferBeacon: true });
    };
    window.addEventListener('pagehide', onPageHide, { passive: true });
    window.addEventListener('beforeunload', onBeforeUnload, { passive: true });
    _offlineBeaconBound = true;
}

async function _syncAuthStateAndReconnectIfChanged() {
    if (_authSyncInFlight) return;
    const token = typeof getBackendBearerToken === 'function' ? getBackendBearerToken() : '';
    if (token === _lastAuthToken) return;
    const prevToken = _lastAuthToken;
    _lastAuthToken = token;
    _clearPresenceVerification();
    if (_dead) return;

    _authSyncInFlight = true;
    try {
        // 先等待旧身份 offline 上送完成，再重建新身份 SSE：消除同 client_id 下的并发竞态，
        // 避免滞后到达的旧 offline 误杀刚建连的新连接，或旧 session 心跳滞留。
        // V3.7.16：即使 prevToken 为空（登录前游客态），也必须上送旧身份 offline。
        // 否则游客 SSE 会跨登录存活，登录后再多出 1~2 个游客 presence。
        await _sendPresenceBeacon(PRESENCE_OFFLINE_ENDPOINT, {
            tokenOverride: prevToken || '',
            force: true,
        });
        if (_dead) return;
        reconnect();
        // 异步窗口内若再次切换了 token，由下一轮继续对齐
        const latestToken =
            typeof getBackendBearerToken === 'function' ? getBackendBearerToken() : '';
        if (latestToken !== _lastAuthToken && !_dead) {
            setTimeout(() => {
                void _syncAuthStateAndReconnectIfChanged();
            }, 0);
        }
    } finally {
        _authSyncInFlight = false;
    }
}

function _onAuthChangedEvent() {
    void _syncAuthStateAndReconnectIfChanged();
}

function _watchAuthChanges() {
    if (typeof window === 'undefined') return;
    if (!_authListenerBound) {
        window.addEventListener(AUTH_CHANGED_EVENT, _onAuthChangedEvent);
        _authListenerBound = true;
    }
    if (_authWatchHandle) return;
    _authWatchHandle = setInterval(_onAuthChangedEvent, 2000);
}

/** 切回前台 / 网络恢复：SSE 已断或疑似静默半开时立即恢复重连。 */
function _handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (_dead) return;
    // 回前台立即续期：后台标签页定时器会被浏览器节流到 ~60s，
    // 依赖 25s 周期心跳可能在弱网/深度节流下跨过服务端 150s 窗口。
    void _sendPresencePingOnce();
    if (!connected.value && !_eventSource && !_connecting) {
        _retryMs = INITIAL_RETRY_MS;
        if (_retryTimer) {
            clearTimeout(_retryTimer);
            _retryTimer = null;
        }
        void connect();
        return;
    }
    if (
        connected.value &&
        _lastStatsEventAt > 0 &&
        Date.now() - _lastStatsEventAt > SILENT_STALL_MS
    ) {
        reconnect();
    }
}

function _handleNetworkOnline() {
    if (_dead) return;
    void _sendPresencePingOnce();
    if (!connected.value && !_connecting) {
        reconnect();
        return;
    }
    // 网络恢复时 connected 可能为旧状态；静默超时同样强制重连。
    if (
        connected.value &&
        _lastStatsEventAt > 0 &&
        Date.now() - _lastStatsEventAt > SILENT_STALL_MS
    ) {
        reconnect();
    }
}

function _handlePageShow(event: PageTransitionEvent) {
    if (_dead || !event?.persisted) return;
    _offlineBeaconSent = false;
    reconnect();
}

let _visibilityListenerBound = false;

function _bindVisibilityListener() {
    if (_visibilityListenerBound || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', _handleVisibilityChange, { passive: true });
    if (typeof window !== 'undefined') {
        window.addEventListener('online', _handleNetworkOnline, { passive: true });
        window.addEventListener('pageshow', _handlePageShow as EventListener, { passive: true });
    }
    _visibilityListenerBound = true;
}

function _unbindVisibilityListener() {
    if (!_visibilityListenerBound || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', _handleVisibilityChange);
    if (typeof window !== 'undefined') {
        window.removeEventListener('online', _handleNetworkOnline);
        window.removeEventListener('pageshow', _handlePageShow as EventListener);
    }
    _visibilityListenerBound = false;
}

async function connect() {
    if (_dead || _connecting || _eventSource) return;
    const generation = ++_connectionGeneration;
    _connecting = true;
    _offlineBeaconSent = false;
    _lastAuthToken = typeof getBackendBearerToken === 'function' ? getBackendBearerToken() : '';
    _bindVisibilityListener();
    _bindOfflineBeacon();
    _watchAuthChanges();
    _activity.start();
    void _loadPresenceConfig();
    _startIdleWatch();
    _startStatsRefresh();

    const baseUrl = _buildUrl();
    if (!baseUrl) {
        // 防御：baseUrl 为空时必须复位 _connecting，否则后续 connect() 永久被拒
        _connecting = false;
        return;
    }

    // 先换取一次性 ticket，再建立 SSE 连接（失败则进入错误重试路径）
    let url;
    try {
        const ticket = await _fetchTicket();
        url = ticket ? `${baseUrl}?ticket=${encodeURIComponent(ticket)}` : '';
    } catch {
        url = '';
    }
    if (_dead || generation !== _connectionGeneration) {
        _connecting = false;
        return;
    }
    if (!url) {
        _connecting = false;
        _startFallbackPing();
        _scheduleRetry();
        return;
    }

    let es;
    try {
        es = new EventSource(url, { withCredentials: true });
    } catch {
        _connecting = false;
        _startFallbackPing();
        _scheduleRetry();
        return;
    }
    _eventSource = es;
    _connecting = false;

    es.onopen = () => {
        if (_dead || generation !== _connectionGeneration || _eventSource !== es) {
            es.close();
            return;
        }
        connected.value = true;
        _retryMs = INITIAL_RETRY_MS; // 连接成功后重置退避
        _lastStatsEventAt = Date.now();
        // SSE 已连接也要保持 presence ping：它是服务端刷新 SSE last_seen 的唯一依据。
        _startFallbackPing();
    };

    es.addEventListener('online_stats', (event) => {
        if (_dead || generation !== _connectionGeneration || _eventSource !== es) return;
        try {
            const data = JSON.parse(event.data);
            _lastStatsEventAt = Date.now();
            _scheduleNotify(data, _lastStatsEventAt); // rAF 合并 + 新旧时序判定
        } catch (_e) {
            // 解析失败静默跳过
        }
    });

    es.addEventListener('presence_verify', (event) => {
        if (_dead || generation !== _connectionGeneration || _eventSource !== es) return;
        try {
            const data = JSON.parse(event.data);
            if (data?.challenge_id) {
                _setPresenceVerification(data.challenge_id, data.expires_in, data.source);
            }
        } catch (_e) {
            // 解析失败静默跳过
        }
    });

    es.onerror = () => {
        if (generation !== _connectionGeneration || _eventSource !== es) return;
        connected.value = false;
        es.close();
        _eventSource = null;
        // 断线：指数退避重连；presence ping 持续发送，作为 tracker 的客户端存活证据
        // （仅内存 tracker，非 HF keep-alive）。
        _startFallbackPing();
        _scheduleRetry();
    };
}

function _scheduleRetry() {
    if (_dead) return;
    if (_retryTimer) return;
    _retryTimer = setTimeout(() => {
        _retryTimer = null;
        _retryMs = Math.min(_retryMs * 2, MAX_RETRY_MS);
        connect();
    }, _retryMs);
}

function _disconnect() {
    _connectionGeneration += 1;
    _connecting = false;
    connected.value = false;
    if (_eventSource) {
        _eventSource.close();
        _eventSource = null;
    }
    if (_retryTimer) {
        clearTimeout(_retryTimer);
        _retryTimer = null;
    }
    _stopStatsRefresh();
}

function disconnect(options: { sendOffline?: boolean } = {}) {
    const { sendOffline = true } = options || {};
    const shouldSend = sendOffline && !_dead;
    // 在 _dead 置 true 与清空会话令牌前发送离线通知，确保仍携带当前身份凭证
    if (shouldSend) {
        void _sendPresenceBeacon(PRESENCE_OFFLINE_ENDPOINT, { force: true });
    }
    _dead = true;
    _disconnect();
    _stopIdleWatch();
    _activity.stop();
    _idleReportedSeq = -1;
    _autoAckInFlight.clear();
    _clearPresenceVerification();
    _stopFallbackPing();
    _unbindVisibilityListener();
    if (_authListenerBound && typeof window !== 'undefined') {
        window.removeEventListener(AUTH_CHANGED_EVENT, _onAuthChangedEvent);
        _authListenerBound = false;
    }
    if (_authWatchHandle) {
        clearInterval(_authWatchHandle);
        _authWatchHandle = null;
    }
    if (_notifyScheduled && _notifyHandle !== null) {
        if (_notifyUsesAnimationFrame && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(_notifyHandle);
        } else {
            clearTimeout(_notifyHandle);
        }
    }
    _notifyScheduled = false;
    _notifyHandle = null;
    _pendingData = null;
}

function reconnect() {
    _dead = false;
    _offlineBeaconSent = false;
    _retryMs = INITIAL_RETRY_MS;
    _disconnect();
    void connect();
}

/**
 * 获取全局单例 SSE 统计连接。
 *
 * @param {Object} [options]
 * @param {(data: Object) => void} [options.onStats] 数据回调（多消费者共享同一连接）
 * @returns {{ stats: import('vue').Ref, connected: import('vue').Ref, presenceVerification: import('vue').Ref, submitPresenceVerification: Function, clearPresenceVerification: Function, reconnect: Function, disconnect: Function }}
 */
export function useRealtimeStats({ onStats }: { onStats?: (data: any) => void } = {}) {
    // 注册数据回调（组件卸载时自动注销）
    if (typeof onStats === 'function') {
        _callbacks.add(onStats);
        onBeforeUnmount(() => {
            _callbacks.delete(onStats);
        });
    }

    return {
        stats,
        connected,
        presenceVerification,
        submitPresenceVerification,
        dismissPresenceVerification,
        clearPresenceVerification: _clearPresenceVerification,
        reconnect,
        disconnect,
    };
}
