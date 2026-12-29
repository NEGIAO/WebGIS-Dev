/** 认证页挑战宿主：运行时公开配置为唯一来源，密钥永不进入前端。 */
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue';
import { BACKEND_BASE_URL, stripTrailingSlash } from '@/config/publicRuntime';
import { useLocale } from '@common/app/useLocale';
import {
    createTurnstileChallenge,
    createTurnstileGate,
    loadTurnstileApi,
    type TurnstileAction,
    type TurnstileConfig,
    type TurnstileGateStatus,
} from '../composables/useTurnstile';

/** 公开配置轻量化拉取（原生 fetch，避免 /register 为读 Turnstile 开关静态拉入 axios） */
let cachedTurnstileConfig: TurnstileConfig | null = null;
let inflightTurnstileConfig: Promise<TurnstileConfig> | null = null;

const TURNSTILE_CONFIG_TIMEOUT_MS = 10_000;

function fetchTurnstilePublicConfig(): Promise<TurnstileConfig> {
    if (cachedTurnstileConfig) return Promise.resolve(cachedTurnstileConfig);
    if (inflightTurnstileConfig) return inflightTurnstileConfig;
    const url = `${stripTrailingSlash(BACKEND_BASE_URL)}/api/config/public`;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timerId = controller
        ? setTimeout(() => controller.abort(), TURNSTILE_CONFIG_TIMEOUT_MS)
        : null;
    inflightTurnstileConfig = fetch(url, {
        method: 'GET',
        credentials: 'omit',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
    })
        .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const body: any = await res.json();
            const data = body?.data ?? body;
            const mode = data?.turnstile?.mode ?? 'off';
            if (!['off', 'log', 'enforce'].includes(mode)) {
                throw new Error('auth.turnstileUnavailable');
            }
            const config: TurnstileConfig = {
                mode,
                siteKey: String(data?.turnstile?.site_key || ''),
            };
            cachedTurnstileConfig = config;
            return config;
        })
        .catch((err) => {
            cachedTurnstileConfig = null;
            throw err;
        })
        .finally(() => {
            if (timerId !== null) clearTimeout(timerId);
            inflightTurnstileConfig = null;
        });
    return inflightTurnstileConfig;
}

export default defineComponent({
    name: 'TurnstileWidget',
    props: {
        /** 自动门禁模式：挂载即内嵌渲染挑战并持续持有令牌，供发码按钮按 ready 门禁启用。 */
        auto: { type: Boolean, default: false },
        /** 挑战绑定的 action；发码固定 send_code，僵尸验证为 presence_verify。 */
        action: { type: String as PropType<TurnstileAction>, default: 'send_code' },
        /** 单次挑战等待超时（毫秒）。 */
        timeoutMs: { type: Number, default: 120000 },
    },
    emits: {
        'update:ready': (ready: boolean) => typeof ready === 'boolean',
    },
    setup(props, { expose, emit }) {
        const { t } = useLocale();
        const host = ref<HTMLElement | null>(null);
        const pending = ref(false);
        const notice = ref('');
        const gateStatus = ref<TurnstileGateStatus>('idle');
        const gateNotice = ref('');
        const isAuto = computed(() => props.auto);
        /** 公开配置复用模块级缓存；失败时允许重试。 */
        const getConfig = (): Promise<TurnstileConfig> => fetchTurnstilePublicConfig();
        const getContainer = async () => {
            await nextTick();
            return host.value;
        };

        const challenge = createTurnstileChallenge({
            getConfig,
            getContainer,
            onState: (active, message) => {
                pending.value = active;
                notice.value = message;
            },
            timeoutMs: props.timeoutMs,
        });
        const gate = createTurnstileGate({
            getConfig,
            getContainer,
            onState: (status, message) => {
                gateStatus.value = status;
                gateNotice.value = message;
                emit('update:ready', status === 'ready' || status === 'off');
            },
            timeoutMs: props.timeoutMs,
        });

        /** 懒触发一次性挑战（僵尸验证弹层）：每次调用创建新 widget 并返回单次令牌。 */
        const requestToken = async (action: TurnstileAction) => {
            try {
                return await challenge.requestToken(action);
            } catch (error: any) {
                throw new Error(
                    t(String(error?.message || '').startsWith('auth.turnstile') ? error.message : 'auth.turnstileUnavailable'),
                    { cause: error },
                );
            }
        };
        /** 消费发码门禁当前令牌；成功后门禁自动重建下一次挑战。 */
        const takeToken = (action: TurnstileAction): string | null => gate.takeToken(action);
        const reset = (action: TurnstileAction = props.action): void => gate.reset(action);
        const retryGate = (): void => gate.reset(props.action);
        const dismissNotice = (): void => {
            notice.value = '';
        };

        const visible = computed(() => (
            isAuto.value
                ? gateStatus.value !== 'idle' && gateStatus.value !== 'off'
                : pending.value || Boolean(notice.value)
        ));
        const busy = computed(() => (isAuto.value ? gateStatus.value === 'loading' : pending.value));
        const statusText = computed(() => {
            if (isAuto.value) {
                if (gateNotice.value) return gateNotice.value;
                if (gateStatus.value === 'loading') return 'auth.turnstileChecking';
                if (gateStatus.value === 'error') return 'auth.turnstileUnavailable';
                return '';
            }
            return notice.value || (pending.value ? 'auth.turnstileChecking' : '');
        });
        const statusRole = computed(() => (isAuto.value && gateStatus.value === 'error' ? 'alert' : 'status'));
        const showRetry = computed(() => isAuto.value && gateStatus.value === 'error');

        watch(() => props.action, (action) => {
            if (isAuto.value) gate.reset(action);
        });
        onMounted(() => {
            if (isAuto.value) {
                void gate.start(props.action);
                return;
            }
            // 懒触发场景（僵尸验证弹层）：仅当 Turnstile 非 off 时才预热官方脚本
            void getConfig()
                .then((cfg) => {
                    if (cfg.mode !== 'off') void loadTurnstileApi().catch(() => {});
                })
                .catch(() => {});
        });
        onBeforeUnmount(() => {
            challenge.dispose();
            gate.dispose();
            if (isAuto.value) emit('update:ready', false);
        });

        expose({ requestToken, takeToken, reset, getToken: () => gate.getToken() });
        return {
            t,
            host,
            pending,
            notice,
            isAuto,
            visible,
            busy,
            statusText,
            statusRole,
            showRetry,
            dismissNotice,
            retryGate,
        };
    },
});
