<template>
    <div
        id="admin-panel-system"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="admin-tab-system"
    >
        <div class="grid-layout-2col">
            <!-- 卡片 1：{{ t('admin.sysAnnouncementTitle') }} -->
            <section class="card">
                <div class="card-header">
                    <div class="card-head-main">
                        <h3 class="card-title">
                            <Megaphone
                                :size="16"
                                aria-hidden="true"
                            />
                            {{ t('admin.sysAnnouncementTitle') }}
                        </h3>
                        <p class="card-subtitle">{{ t('admin.sysAnnouncementSubtitle') }}</p>
                    </div>
                </div>
                <div class="form-stack">
                    <div class="form-group">
                        <label
                            class="field-label"
                            for="admin-contact-input"
                        >{{ t('admin.adminContact') }}</label>
                        <div class="field-action-group">
                            <input
                                id="admin-contact-input"
                                :value="adminContactText"
                                class="form-input"
                                type="text"
                                :placeholder="t('admin.adminContactPlaceholder')"
                                @input="onTextInput('update:adminContactText', $event)"
                            />
                            <button
                                class="btn btn-primary"
                                type="button"
                                :disabled="submittingConfig"
                                @click="emit('save-contact')"
                            >
                                {{ t('admin.saveContact') }}
                            </button>
                        </div>
                    </div>
                    <div class="form-group">
                        <label
                            class="field-label"
                            for="admin-announcement-input"
                        >{{ t('admin.topAnnouncement') }}</label>
                        <textarea
                            id="admin-announcement-input"
                            :value="announcementText"
                            class="form-textarea"
                            rows="3"
                            :placeholder="t('admin.announcementPlaceholder')"
                            @input="onTextInput('update:announcementText', $event)"
                        ></textarea>
                        <div class="form-actions-right">
                            <button
                                class="btn btn-primary"
                                type="button"
                                :disabled="submittingConfig"
                                @click="emit('publish-announcement')"
                            >
                                {{ t('admin.publishAnnouncement') }}
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 卡片 2：{{ t('admin.sysLimitsTitle') }} -->
            <section class="card">
                <div class="card-header">
                    <div class="card-head-main">
                        <h3 class="card-title">
                            <Timer
                                :size="16"
                                aria-hidden="true"
                            />
                            {{ t('admin.sysLimitsTitle') }}
                        </h3>
                        <p class="card-subtitle">
                            {{ t('admin.sysLimitsSubtitle') }}
                        </p>
                    </div>
                </div>
                <div class="setting-list">
                    <div class="setting-row">
                        <div class="setting-copy">
                            <label
                                class="field-label"
                                for="admin-download-ttl"
                            >{{ t('admin.downloadTtlLabel') }}</label>
                            <p class="field-hint">{{ t('admin.downloadTtlHint') }}</p>
                        </div>
                        <div class="setting-control">
                            <input
                                id="admin-download-ttl"
                                :value="downloadTtlMinutes"
                                class="form-input"
                                type="number"
                                min="1"
                                max="1440"
                                :placeholder="t('admin.downloadTtlPlaceholder')"
                                @input="onNumberInput('update:downloadTtlMinutes', $event)"
                            />
                            <button
                                class="btn btn-soft"
                                type="button"
                                :disabled="submittingConfig"
                                @click="emit('save-download-ttl')"
                            >
                                {{ t('admin.saveDownloadTtl') }}
                            </button>
                        </div>
                    </div>
                    <div class="setting-row">
                        <div class="setting-copy">
                            <label
                                class="field-label"
                                for="admin-agent-tokens"
                            >{{ t('admin.agentTokensPerUnitLabel') }}</label>
                            <p class="field-hint">
                                {{ t('admin.agentTokensPerUnitHint') }}
                            </p>
                        </div>
                        <div class="setting-control">
                            <input
                                id="admin-agent-tokens"
                                :value="agentTokensPerUnit"
                                class="form-input"
                                type="number"
                                min="100"
                                max="100000"
                                :placeholder="t('admin.agentTokensPerUnitPlaceholder')"
                                @input="onNumberInput('update:agentTokensPerUnit', $event)"
                            />
                            <button
                                class="btn btn-soft"
                                type="button"
                                :disabled="submittingConfig"
                                @click="emit('save-agent-tokens-per-unit')"
                            >
                                {{ t('admin.saveAgentTokensPerUnit') }}
                            </button>
                        </div>
                    </div>
                    <div class="setting-row">
                        <div class="setting-copy">
                            <label
                                class="field-label"
                                for="admin-proxy-rate-limit"
                            >{{ t('admin.proxyRateLimitLabel') }}</label>
                            <p class="field-hint">{{ t('admin.proxyRateLimitHint') }}</p>
                        </div>
                        <div class="setting-control">
                            <input
                                id="admin-proxy-rate-limit"
                                :value="proxyRateLimit"
                                class="form-input"
                                type="number"
                                min="0"
                                max="100000"
                                :placeholder="t('admin.proxyRateLimitPlaceholder')"
                                @input="onNumberInput('update:proxyRateLimit', $event)"
                            />
                            <button
                                class="btn btn-soft"
                                type="button"
                                :disabled="submittingConfig"
                                @click="emit('save-proxy-rate-limit')"
                            >
                                {{ t('admin.saveProxyRateLimit') }}
                            </button>
                        </div>
                    </div>
                </div>
            </section>
        </div>
    </div>
</template>

<script setup lang="ts">
import { Megaphone, Timer } from '@lucide/vue';

defineProps<{
    adminContactText: string;
    announcementText: string;
    downloadTtlMinutes: number;
    agentTokensPerUnit: number;
    proxyRateLimit: number;
    submittingConfig: boolean;
    t: (key: string, params?: Record<string, any>) => string;
}>();

const emit = defineEmits<{
    (e: 'update:adminContactText', value: string): void;
    (e: 'update:announcementText', value: string): void;
    (e: 'update:downloadTtlMinutes', value: number): void;
    (e: 'update:agentTokensPerUnit', value: number): void;
    (e: 'update:proxyRateLimit', value: number): void;
    (e: 'save-contact'): void;
    (e: 'publish-announcement'): void;
    (e: 'save-download-ttl'): void;
    (e: 'save-agent-tokens-per-unit'): void;
    (e: 'save-proxy-rate-limit'): void;
}>();

function onTextInput(
    eventName: 'update:adminContactText' | 'update:announcementText',
    event: Event,
) {
    const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value;
    if (eventName === 'update:adminContactText') emit('update:adminContactText', value);
    else emit('update:announcementText', value);
}

function onNumberInput(
    eventName: 'update:downloadTtlMinutes' | 'update:agentTokensPerUnit' | 'update:proxyRateLimit',
    event: Event,
) {
    const raw = (event.target as HTMLInputElement).value;
    const parsed = parseFloat(raw);
    const value = (Number.isNaN(parsed) ? raw : parsed) as number;
    if (eventName === 'update:downloadTtlMinutes') emit('update:downloadTtlMinutes', value);
    else if (eventName === 'update:agentTokensPerUnit') emit('update:agentTokensPerUnit', value);
    else emit('update:proxyRateLimit', value);
}
</script>
