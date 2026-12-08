<template>
    <div class="uc-view prefs-view">
        <div class="uc-cols uc-cols--even">
            <div class="uc-col">
                <!-- 偏好设置：设置行 + 底部动作 -->
                <section
                    class="uc-card"
                    aria-labelledby="preferences-settings-title"
                >
                    <div class="uc-card-head">
                        <h4
                            id="preferences-settings-title"
                            class="uc-card-title"
                        >
                            {{ t('preferences.settingsTitle') }}
                        </h4>
                        <span
                            class="uc-state"
                            :class="{ 'is-warn': hasPreferenceChanges }"
                        >
                            <i
                                class="fas"
                                :class="
                                    preferenceSaving || preferenceLoading
                                        ? 'fa-spinner fa-spin'
                                        : hasPreferenceChanges
                                          ? 'fa-circle'
                                          : 'fa-check-circle'
                                "
                                aria-hidden="true"
                            ></i>
                            {{ preferenceHint }}
                        </span>
                    </div>

                    <div class="uc-rows">
                        <label class="uc-row">
                            <span class="uc-row-copy">
                                <span class="uc-row-title">
                                    <i
                                        class="fas fa-map"
                                        aria-hidden="true"
                                    ></i>
                                    {{ t('preferences.defaultBasemap') }}
                                    <span
                                        v-if="isDirty('default_basemap')"
                                        class="dirty-dot"
                                    ></span>
                                </span>
                                <span class="uc-row-desc">{{
                                    t('preferences.defaultBasemapDesc')
                                }}</span>
                            </span>
                            <span class="uc-row-control">
                                <ThemedSelect
                                    :model-value="draftPreferences.default_basemap"
                                    :options="themedBasemapOptions"
                                    :disabled="preferenceSaving || preferenceLoading"
                                    @change="handleThemedSelectChange('default_basemap', $event)"
                                />
                            </span>
                        </label>

                        <label class="uc-row">
                            <span class="uc-row-copy">
                                <span class="uc-row-title">
                                    <i
                                        class="fas fa-language"
                                        aria-hidden="true"
                                    ></i>
                                    {{ t('preferences.language') }}
                                    <span
                                        v-if="isDirty('language')"
                                        class="dirty-dot"
                                    ></span>
                                </span>
                                <span class="uc-row-desc">{{
                                    t('preferences.languageDesc')
                                }}</span>
                            </span>
                            <span class="uc-row-control">
                                <ThemedSelect
                                    :model-value="draftPreferences.language"
                                    :options="themedLanguageOptions"
                                    :disabled="preferenceSaving || preferenceLoading"
                                    @change="handleThemedSelectChange('language', $event)"
                                />
                            </span>
                        </label>

                        <label class="uc-row">
                            <span class="uc-row-copy">
                                <span class="uc-row-title">
                                    <i
                                        class="fas fa-ruler-combined"
                                        aria-hidden="true"
                                    ></i>
                                    {{ t('preferences.unitSystem') }}
                                    <span
                                        v-if="isDirty('unit_system')"
                                        class="dirty-dot"
                                    ></span>
                                </span>
                                <span class="uc-row-desc">{{
                                    t('preferences.unitSystemDesc')
                                }}</span>
                            </span>
                            <span class="uc-row-control">
                                <ThemedSelect
                                    :model-value="draftPreferences.unit_system"
                                    :options="themedUnitOptions"
                                    :disabled="preferenceSaving || preferenceLoading"
                                    @change="handleThemedSelectChange('unit_system', $event)"
                                />
                            </span>
                        </label>

                        <label class="uc-row">
                            <span class="uc-row-copy">
                                <span class="uc-row-title">
                                    <i
                                        class="fas fa-robot"
                                        aria-hidden="true"
                                    ></i>
                                    {{ t('preferences.agentModel') }}
                                    <span
                                        v-if="isDirty('preferred_agent_model')"
                                        class="dirty-dot"
                                    ></span>
                                </span>
                                <span class="uc-row-desc">{{
                                    t('preferences.agentModelDesc')
                                }}</span>
                            </span>
                            <span class="uc-row-control">
                                <ThemedSelect
                                    :model-value="draftPreferences.preferred_agent_model"
                                    :options="themedModelOptions"
                                    :disabled="preferenceSaving || preferenceLoading"
                                    @change="
                                        handleThemedSelectChange('preferred_agent_model', $event)
                                    "
                                />
                            </span>
                        </label>
                    </div>

                    <div class="action-row">
                        <button
                            class="uc-btn uc-btn--ghost"
                            type="button"
                            :disabled="preferenceSaving || preferenceLoading || !hasPreferenceChanges"
                            @click="handleResetPreferences"
                        >
                            <i
                                class="fas fa-undo-alt"
                                aria-hidden="true"
                            ></i>
                            {{ t('common.restore') }}
                        </button>
                        <button
                            class="uc-btn uc-btn--primary"
                            type="button"
                            :disabled="preferenceSaving || preferenceLoading || !hasPreferenceChanges"
                            @click="handleSavePreferences"
                        >
                            <i
                                class="fas"
                                :class="preferenceSaving ? 'fa-spinner fa-spin' : 'fa-save'"
                                aria-hidden="true"
                            ></i>
                            {{ preferenceSaving ? t('preferences.saving') : t('preferences.savePrefs') }}
                        </button>
                    </div>
                </section>
            </div>

            <div class="uc-col">
                <!-- 主题：色板直选 -->
                <section
                    class="uc-card"
                    aria-labelledby="preferences-theme-title"
                >
                    <div class="uc-card-head">
                        <h4
                            id="preferences-theme-title"
                            class="uc-card-title"
                        >
                            {{ t('preferences.themeTitle') }}
                        </h4>
                        <span class="uc-state">
                            <i
                                class="fas fa-bolt"
                                aria-hidden="true"
                            ></i>
                            {{ t('preferences.status.instant') }}
                        </span>
                    </div>

                    <div
                        class="uc-choice-grid"
                        role="group"
                    >
                        <button
                            v-for="theme in THEME_OPTIONS"
                            :key="theme.value"
                            type="button"
                            class="uc-choice"
                            :class="{ 'is-selected': currentTheme === theme.value }"
                            :aria-pressed="currentTheme === theme.value"
                            @click="handleSetTheme(theme.value)"
                        >
                            <span
                                class="uc-choice__swatch"
                                :class="theme.previewClass"
                            ></span>
                            <span class="uc-choice__label">{{ t(theme.labelKey) }}</span>
                            <i
                                v-if="currentTheme === theme.value"
                                class="fas fa-check uc-choice__check"
                                aria-hidden="true"
                            ></i>
                            <span v-else></span>
                        </button>
                    </div>
                </section>

                <!-- 头像 -->
                <section
                    class="uc-card"
                    aria-labelledby="preferences-avatar-title"
                >
                    <div class="uc-card-head">
                        <h4
                            id="preferences-avatar-title"
                            class="uc-card-title"
                        >
                            {{ t('preferences.avatarTitle') }}
                        </h4>
                        <span
                            class="uc-state"
                            :class="{ 'is-warn': avatarChanged || hasThirdPartyAvatar }"
                        >
                            <i
                                class="fas"
                                :class="
                                    avatarSaving
                                        ? 'fa-spinner fa-spin'
                                        : avatarChanged || hasThirdPartyAvatar
                                          ? 'fa-circle'
                                          : 'fa-check-circle'
                                "
                                aria-hidden="true"
                            ></i>
                            {{ avatarHint }}
                        </span>
                    </div>

                    <div
                        v-if="hasThirdPartyAvatar"
                        class="uc-note uc-note--info"
                    >
                        <img
                            class="third-party-avatar"
                            :src="thirdPartyAvatarUrl"
                            :alt="t('preferences.thirdPartyAlt')"
                        />
                        <span>{{ t('preferences.thirdPartyNote') }}</span>
                    </div>

                    <div
                        class="uc-avatar-grid"
                        role="group"
                        :aria-label="t('preferences.avatarGroupLabel')"
                    >
                        <button
                            v-for="index in AVATAR_COUNT"
                            :key="index - 1"
                            type="button"
                            class="uc-avatar"
                            :class="{
                                'is-selected': selectedAvatarIndex === index - 1,
                                'is-current':
                                    !hasThirdPartyAvatar && currentAvatarIndex === index - 1,
                            }"
                            :disabled="avatarSaving"
                            :aria-pressed="selectedAvatarIndex === index - 1"
                            :aria-label="t('preferences.avatarSelectLabel', { index })"
                            @click="handleSelectAvatar(index - 1)"
                        >
                            <img
                                :src="getAvatarSrc(index - 1)"
                                :alt="t('preferences.avatarAlt', { index })"
                            />
                        </button>
                    </div>

                    <div class="action-row">
                        <button
                            class="uc-btn uc-btn--ghost"
                            type="button"
                            :disabled="avatarSaving || !avatarChanged"
                            @click="handleResetAvatar"
                        >
                            <i
                                class="fas fa-undo-alt"
                                aria-hidden="true"
                            ></i>
                            {{ t('common.restore') }}
                        </button>
                        <button
                            class="uc-btn uc-btn--primary"
                            type="button"
                            :disabled="avatarSaving || !showAvatarSave"
                            @click="handleSaveAvatar"
                        >
                            <i
                                class="fas"
                                :class="avatarSaving ? 'fa-spinner fa-spin' : 'fa-save'"
                                aria-hidden="true"
                            ></i>
                            {{ avatarSaving ? t('preferences.saving') : t('preferences.saveAvatar') }}
                        </button>
                    </div>
                </section>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./PreferencesTab.ts"></script>

<style scoped>
/*
  偏好页：偏好设置 / 主题 / 头像三张卡片
  卡片 / 设置行 / 选项砖 / 头像栅格 / 按钮 / 状态胶囊全部消费 assets/user-center-theme.css 的 uc-*，
  本文件只保留主题色板预览与「未保存」圆点等本页面特有元素。
  放大态（容器 ≥860px）自动分两栏：左「偏好设置」，右「主题 + 头像」。
*/

/* 「未保存」圆点：跟随标题，提示该字段与已保存值不同 */
.dirty-dot {
    flex-shrink: 0;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--warning);
}

/* 动作行：整行铺满的两列按钮（次要 0.75 / 主要 1.25），与原版一致 */
.action-row {
    display: grid;
    grid-template-columns: minmax(0, 0.75fr) minmax(0, 1.25fr);
    gap: 8px;
    padding-top: 10px;
}

/* 主题色板：必须展示「另一套主题」的真实品牌色，故不跟随当前主题令牌 */
.theme-preview-default {
    background: linear-gradient(135deg, #57b861, #2e7d32);
}

.theme-preview-blue {
    background: linear-gradient(135deg, #42a5f5, #0d47a1);
}

/* 第三方头像提示 */
.third-party-avatar {
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--bg-primary);
    object-fit: cover;
}
</style>
