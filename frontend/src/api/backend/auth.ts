/** Lightweight authentication facade: HTTP dependencies load only on invocation. */
import { BACKEND_BASE_URL } from '@/config/publicRuntime';
export type { AuthRegisterPayload } from './authEndpoints';

type AuthEndpoints = typeof import('./authEndpoints');
let endpointsPromise: Promise<AuthEndpoints> | null = null;

/** Share concurrent loads and permit a retry if the module cannot be loaded. */
function loadEndpoints(): Promise<AuthEndpoints> {
    endpointsPromise ??= import('./authEndpoints').catch((error: unknown) => {
        endpointsPromise = null;
        throw error;
    });
    return endpointsPromise;
}

/** Preserve each endpoint signature while deferring the HTTP implementation. */
function lazyEndpoint<K extends keyof AuthEndpoints>(name: K): AuthEndpoints[K] {
    return ((...args: Parameters<AuthEndpoints[K]>) => loadEndpoints().then((api) =>
        (api[name] as (...values: Parameters<AuthEndpoints[K]>) => ReturnType<AuthEndpoints[K]>)(...args),
    )) as AuthEndpoints[K];
}

export const apiAuthCheckUsername = lazyEndpoint('apiAuthCheckUsername');
export const apiAuthRegister = lazyEndpoint('apiAuthRegister');
export const apiAuthLogin = lazyEndpoint('apiAuthLogin');
export const apiAuthMe = lazyEndpoint('apiAuthMe');
export const apiAuthLogout = lazyEndpoint('apiAuthLogout');
export const apiAuthChangePassword = lazyEndpoint('apiAuthChangePassword');
export const apiAuthChangeAvatar = lazyEndpoint('apiAuthChangeAvatar');
export const apiAuthSyncEmailAvatar = lazyEndpoint('apiAuthSyncEmailAvatar');
export const apiAuthChangeDisplayName = lazyEndpoint('apiAuthChangeDisplayName');
export const apiAuthBindEmail = lazyEndpoint('apiAuthBindEmail');
export const apiAuthGetPreferences = lazyEndpoint('apiAuthGetPreferences');
export const apiAuthUpdatePreferences = lazyEndpoint('apiAuthUpdatePreferences');
export const apiAuthSendCode = lazyEndpoint('apiAuthSendCode');
export const apiAuthVerifyCode = lazyEndpoint('apiAuthVerifyCode');
export const redirectToOAuthBindProvider = lazyEndpoint('redirectToOAuthBindProvider');
export const apiAuthExchangeOAuthLoginTicket = lazyEndpoint('apiAuthExchangeOAuthLoginTicket');
export const apiAuthCompleteOAuthBind = lazyEndpoint('apiAuthCompleteOAuthBind');
export const apiAuthListOAuthAccounts = lazyEndpoint('apiAuthListOAuthAccounts');
export const apiAuthUnlinkOAuthAccount = lazyEndpoint('apiAuthUnlinkOAuthAccount');
export const apiAuthResetPassword = lazyEndpoint('apiAuthResetPassword');
export const apiAuthGoogleOneTap = lazyEndpoint('apiAuthGoogleOneTap');
export const apiAuthGuestSession = lazyEndpoint('apiAuthGuestSession');

/** Navigate synchronously so OAuth does not depend on loading the HTTP client. */
export function redirectToOAuthProvider(provider: unknown): void {
    const safeProvider = provider === 'github' ? 'github' : provider === 'huggingface' ? 'huggingface' : 'google';
    window.location.href = `${BACKEND_BASE_URL}/api/auth/oauth/${safeProvider}/start`;
}
