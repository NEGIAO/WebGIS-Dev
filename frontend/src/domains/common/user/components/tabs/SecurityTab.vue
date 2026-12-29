<!--
  SecurityTab.vue
  Purpose: Displays the security tab of the floating account panel.
  Allows registered users to change their display name, manage third-party
  bindings and change their password.
  Guest and admin roles see appropriate warning messages instead.
  Parent passes the user object and submission state; all mutations bubble up
  via the 'change-display-name' / 'change-password' / 'bind-oauth' / 'unlink-oauth' emits.
-->
<template>
    <div class="uc-view security-view">
        <!-- 游客：支持修改昵称；无需密码与第三方绑定 -->
        <div
            v-if="user?.role === 'guest'"
            class="uc-cols uc-cols--even"
        >
            <div class="uc-col">
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            {{ t('security.displayNameTitle') }}
                        </h4>
                    </div>
                    <form
                        class="uc-stack"
                        @submit.prevent="handleDisplayNameSubmit"
                    >
                        <div class="uc-input-group">
                            <User :size="14" aria-hidden="true" />
                            <input
                                v-model="displayName"
                                class="uc-input"
                                type="text"
                                maxlength="40"
                                :placeholder="t('security.displayNamePlaceholder')"
                                :aria-label="t('security.displayNameTitle')"
                            />
                        </div>
                        <button
                            class="uc-btn uc-btn--primary uc-btn--block"
                            type="submit"
                            :disabled="isSubmitting"
                        >
                            <Loader2 v-if="isSubmitting" class="uc-spin" :size="14" aria-hidden="true" />
                            <CreditCard v-else :size="14" aria-hidden="true" />
                            {{
                                isSubmitting
                                    ? t('security.submitting')
                                    : t('security.saveDisplayName')
                            }}
                        </button>
                    </form>
                </section>
            </div>
            <div class="uc-col">
                <div class="uc-note uc-note--info">
                    <Info :size="16" aria-hidden="true" />
                    <p>{{ t('security.guestWarning') }}</p>
                </div>
            </div>
        </div>
        <div
            v-else-if="user?.role === 'admin'"
            class="uc-note uc-note--warn"
        >
            <UserCheck :size="16" aria-hidden="true" />
            <p>{{ t('security.adminWarning') }}</p>
        </div>
        <div
            v-else
            class="uc-cols uc-cols--even"
        >
            <div class="uc-col">
                <!-- 显示名 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            {{ t('security.displayNameTitle') }}
                        </h4>
                    </div>
                    <!-- form 包裹：回车即提交（V3.4.62 A5） -->
                    <form
                        class="uc-stack"
                        @submit.prevent="handleDisplayNameSubmit"
                    >
                        <div class="uc-input-group">
                            <User :size="14" aria-hidden="true" />
                            <input
                                v-model="displayName"
                                class="uc-input"
                                type="text"
                                maxlength="40"
                                :placeholder="t('security.displayNamePlaceholder')"
                                :aria-label="t('security.displayNameTitle')"
                            />
                        </div>
                        <button
                            class="uc-btn uc-btn--primary uc-btn--block"
                            type="submit"
                            :disabled="isSubmitting"
                        >
                            <Loader2 v-if="isSubmitting" class="uc-spin" :size="14" aria-hidden="true" />
                            <CreditCard v-else :size="14" aria-hidden="true" />
                            {{
                                isSubmitting
                                    ? t('security.submitting')
                                    : t('security.saveDisplayName')
                            }}
                        </button>
                    </form>
                </section>

                <!-- 第三方账号绑定 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            {{ t('security.oauthTitle') }}
                        </h4>
                    </div>
                    <p class="uc-card-desc">{{ t('security.oauthDesc') }}</p>
                    <div class="oauth-list">
                        <button
                            v-for="provider in ['google', 'github', 'huggingface']"
                            :key="provider"
                            type="button"
                            class="oauth-row"
                            :class="[provider, { 'is-confirm': pendingUnlink === provider }]"
                            :disabled="isSubmitting || oauthLoading"
                            :aria-label="
                                getBoundAccount(provider)
                                    ? t('security.unlinkProvider', {
                                          provider: PROVIDER_LABELS[provider],
                                      })
                                    : t('security.bindProvider', {
                                          provider: PROVIDER_LABELS[provider],
                                      })
                            "
                            @click="handleOAuthAction(provider)"
                        >
                            <span class="oauth-row__brand">
                                <BrandIcon
                                    v-if="provider !== 'huggingface'"
                                    :name="provider === 'google' ? 'google' : 'github'"
                                    :size="15"
                                />
                                <img
                                    v-else
                                    :src="hfLogoUrl"
                                    class="hf-logo"
                                    alt=""
                                />
                            </span>
                            <span class="oauth-row__copy">
                                <span
                                    v-if="pendingUnlink === provider"
                                    class="oauth-row__title"
                                >
                                    {{
                                        t('security.confirmUnlink', {
                                            provider: PROVIDER_LABELS[provider],
                                        })
                                    }}
                                </span>
                                <span
                                    v-else
                                    class="oauth-row__title"
                                >
                                    {{
                                        getBoundAccount(provider)
                                            ? t('security.unlinkProvider', {
                                                  provider: PROVIDER_LABELS[provider],
                                              })
                                            : t('security.bindProvider', {
                                                  provider: PROVIDER_LABELS[provider],
                                              })
                                    }}
                                </span>
                                <span
                                    v-if="getBoundAccount(provider) && pendingUnlink !== provider"
                                    class="oauth-row__desc"
                                >
                                    {{
                                        getBoundAccount(provider)?.email ||
                                        getBoundAccount(provider)?.display_name ||
                                        t('security.bound')
                                    }}
                                </span>
                            </span>
                        </button>
                    </div>
                </section>
            </div>

            <div class="uc-col">
                <!-- 修改密码 -->
                <section class="uc-card">
                    <div class="uc-card-head">
                        <h4 class="uc-card-title">
                            {{ t('security.passwordTitle') }}
                        </h4>
                    </div>
                    <!-- form 包裹：回车提交 + 隐藏用户名字段供密码管理器关联账号（V3.4.62 A5） -->
                    <form
                        class="uc-stack"
                        @submit.prevent="handlePasswordSubmit"
                    >
                        <input
                            class="visually-hidden-input"
                            type="text"
                            name="username"
                            autocomplete="username"
                            :value="user?.username || ''"
                            readonly
                            tabindex="-1"
                            aria-hidden="true"
                        />
                        <div class="uc-input-group">
                            <Lock :size="14" aria-hidden="true" />
                            <input
                                v-model="currentPassword"
                                class="uc-input"
                                :type="showPwd.current ? 'text' : 'password'"
                                autocomplete="current-password"
                                :placeholder="t('security.currentPassword')"
                            />
                            <button
                                type="button"
                                class="uc-input-group__action"
                                :title="
                                    showPwd.current
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                :aria-label="
                                    showPwd.current
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                @click="togglePwd('current')"
                            >
                                <EyeOff v-if="showPwd.current" :size="14" aria-hidden="true" />
                                <Eye v-else :size="14" aria-hidden="true" />
                            </button>
                        </div>
                        <div class="uc-input-group">
                            <Key :size="14" aria-hidden="true" />
                            <input
                                v-model="nextPassword"
                                class="uc-input"
                                :type="showPwd.next ? 'text' : 'password'"
                                autocomplete="new-password"
                                :placeholder="t('security.newPassword')"
                            />
                            <button
                                type="button"
                                class="uc-input-group__action"
                                :title="
                                    showPwd.next
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                :aria-label="
                                    showPwd.next
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                @click="togglePwd('next')"
                            >
                                <EyeOff v-if="showPwd.next" :size="14" aria-hidden="true" />
                                <Eye v-else :size="14" aria-hidden="true" />
                            </button>
                        </div>
                        <!-- 新密码强度提示（仅输入后显示） -->
                        <div
                            v-if="pwdStrength > 0"
                            class="pwd-strength"
                            :class="`level-${pwdStrength}`"
                            aria-live="polite"
                        >
                            <span class="strength-bars">
                                <span
                                    v-for="n in 3"
                                    :key="n"
                                    class="bar"
                                    :class="{ on: pwdStrength >= n }"
                                ></span>
                            </span>
                            <span class="strength-text">{{
                                t('security.strength', { level: pwdStrengthText })
                            }}</span>
                        </div>
                        <div class="uc-input-group">
                            <CheckCheck :size="14" aria-hidden="true" />
                            <input
                                v-model="confirmPassword"
                                class="uc-input"
                                :type="showPwd.confirm ? 'text' : 'password'"
                                autocomplete="new-password"
                                :placeholder="t('security.confirmPassword')"
                            />
                            <button
                                type="button"
                                class="uc-input-group__action"
                                :title="
                                    showPwd.confirm
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                :aria-label="
                                    showPwd.confirm
                                        ? t('security.hidePassword')
                                        : t('security.showPassword')
                                "
                                @click="togglePwd('confirm')"
                            >
                                <EyeOff v-if="showPwd.confirm" :size="14" aria-hidden="true" />
                                <Eye v-else :size="14" aria-hidden="true" />
                            </button>
                        </div>

                        <button
                            class="uc-btn uc-btn--primary uc-btn--block"
                            type="submit"
                            :disabled="isSubmitting"
                        >
                            <Loader2 v-if="isSubmitting" class="uc-spin" :size="14" aria-hidden="true" />
                            <Save v-else :size="14" aria-hidden="true" />
                            {{
                                isSubmitting
                                    ? t('security.submitting')
                                    : t('security.savePassword')
                            }}
                        </button>
                    </form>
                </section>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./SecurityTab.ts"></script>

<style scoped>
/*
  安全页：显示名 / 第三方绑定 / 修改密码
  卡片 / 输入组 / 按钮 / 说明条消费 assets/user-center-theme.css 的 uc-* 原语，
  本文件只保留第三方绑定行与密码强度条两处本页特有排版。
  放大态（容器 ≥860px）自动分两栏：左「显示名 + 绑定」，右「修改密码」。
*/

.uc-card-desc {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--fs-sm, 12px);
    line-height: 1.5;
}

/* ── 第三方绑定行：品牌标识 + 动作文案 + 已绑邮箱 ── */
.oauth-list {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.oauth-row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    min-width: 0;
    min-height: 48px;
    padding: 8px 10px;
    border: 1px solid var(--uc-hairline-strong);
    border-radius: var(--uc-radius-ctl);
    background: var(--bg-primary);
    color: var(--text-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.oauth-row + .oauth-row {
    margin-top: 8px;
}

.oauth-row:hover:not(:disabled) {
    border-color: rgba(var(--brand-primary-rgb), 0.4);
    background: var(--bg-hover);
}

.oauth-row:focus-visible {
    outline: 2px solid var(--brand-primary);
    outline-offset: 2px;
}

.oauth-row:disabled {
    opacity: 0.55;
    cursor: not-allowed;
}

/* 解绑二次确认态：整行转危险语义，避免误触 */
.oauth-row.is-confirm {
    border-color: rgba(var(--danger-rgb), 0.45);
    background: rgba(var(--danger-rgb), 0.06);
}

.oauth-row__brand {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: var(--uc-tint);
    color: var(--text-primary);
    font-size: 14px;
}

.oauth-row__copy {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
}

.oauth-row__title {
    overflow: hidden;
    color: var(--text-primary);
    font-size: var(--fs-md, 13px);
    font-weight: 600;
    line-height: 1.3;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.oauth-row.is-confirm .oauth-row__title {
    color: var(--danger-dark);
}

.oauth-row__desc {
    overflow: hidden;
    color: var(--text-secondary);
    font-size: var(--fs-xs, 11px);
    line-height: 1.3;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hf-logo {
    width: 16px;
    height: 16px;
    object-fit: contain;
}

/* ── 密码强度条 ── */
.pwd-strength {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text-secondary);
    font-size: var(--fs-xs, 11px);
    font-weight: 600;
}

.strength-bars {
    display: inline-flex;
    gap: 3px;
}

.strength-bars .bar {
    width: 18px;
    height: 4px;
    border-radius: 999px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.strength-bars .bar.on {
    background: currentColor;
}

.pwd-strength.level-1 {
    color: var(--danger-dark);
}

.pwd-strength.level-2 {
    color: var(--text-brand-dark);
}

.pwd-strength.level-3 {
    color: var(--success);
}

/* 供密码管理器关联账号的隐藏用户名字段：保留在 DOM 中但不可见、不可聚焦 */
.visually-hidden-input {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    border: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
}

/* ── 触屏档 ── */
@media (pointer: coarse) {
    .oauth-row {
        min-height: 56px;
    }
}
</style>
