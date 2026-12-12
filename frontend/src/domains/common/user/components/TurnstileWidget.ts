/** 认证页挑战宿主：运行时公开配置为唯一来源，密钥永不进入前端。 */
import { defineComponent, nextTick, onBeforeUnmount, ref } from 'vue';
import backendAPI from '@/api/backend/client';
import { useLocale } from '@common/app/useLocale';
import { createTurnstileChallenge, type TurnstileAction, type TurnstileConfig } from '../composables/useTurnstile';

export default defineComponent({
    name: 'TurnstileWidget',
    setup(_, { expose }) {
        const { t } = useLocale();
        const host = ref<HTMLElement | null>(null);
        const pending = ref(false);
        const notice = ref('');
        let configPromise: Promise<TurnstileConfig> | null = null;
        const challenge = createTurnstileChallenge({
            getContainer: async () => { await nextTick(); return host.value; },
            getConfig: () => {
                if (!configPromise) configPromise = backendAPI.get('/api/config/public').then((response: any) => {
                    const data = response?.data ?? response;
                    const mode = data?.turnstile?.mode ?? 'off';
                    if (!['off', 'log', 'enforce'].includes(mode)) throw new Error('auth.turnstileUnavailable');
                    return { mode, siteKey: String(data?.turnstile?.site_key || '') };
                }).catch((error: unknown) => { configPromise = null; throw error; });
                return configPromise!;
            },
            onState: (active, message) => { pending.value = active; notice.value = message; },
        });
        const requestToken = async (action: TurnstileAction) => {
            try { return await challenge.requestToken(action); }
            catch (error: any) { throw new Error(t(String(error?.message || '').startsWith('auth.turnstile') ? error.message : 'auth.turnstileUnavailable'), { cause: error }); }
        };
        expose({ requestToken });
        onBeforeUnmount(() => challenge.dispose());
        return { t, host, pending, notice };
    },
});
