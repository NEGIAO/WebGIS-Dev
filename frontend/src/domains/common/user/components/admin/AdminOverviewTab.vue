<template>
    <div
        id="admin-panel-overview"
        class="tab-panel"
        role="tabpanel"
        aria-labelledby="admin-tab-overview"
    >
        <!-- KPI：单张表面内的 2×2 / 4×1 单元格，发丝线分隔 -->
        <section class="card kpi-strip">
            <div class="kpi-grid">
                <div class="kpi-cell">
                    <span class="kpi-icon">
                        <Table2
                            :size="16"
                            aria-hidden="true"
                        />
                    </span>
                    <span class="kpi-body">
                        <span class="kpi-value">{{ overview.table_count }}</span>
                        <span class="kpi-label">{{ t('admin.dataTable') }}</span>
                    </span>
                </div>
                <div class="kpi-cell">
                    <span class="kpi-icon">
                        <Users
                            :size="16"
                            aria-hidden="true"
                        />
                    </span>
                    <span class="kpi-body">
                        <span class="kpi-value">{{ overview.total_users }}</span>
                        <span class="kpi-label">{{ t('admin.users') }}</span>
                    </span>
                </div>
                <div class="kpi-cell">
                    <span class="kpi-icon">
                        <Activity
                            :size="16"
                            aria-hidden="true"
                        />
                    </span>
                    <span class="kpi-body">
                        <span class="kpi-value">{{ overview.total_sessions }}</span>
                        <span class="kpi-label">{{ t('admin.onlineSessions') }}</span>
                    </span>
                </div>
                <div class="kpi-cell">
                    <span class="kpi-icon">
                        <MessageSquareText
                            :size="16"
                            aria-hidden="true"
                        />
                    </span>
                    <span class="kpi-body">
                        <span class="kpi-value">{{ overview.total_messages }}</span>
                        <span class="kpi-label">{{ t('admin.messages') }}</span>
                    </span>
                </div>
            </div>
        </section>

        <!-- 环境密钥状态（L3 只读） -->
        <section class="card">
            <div class="card-header">
                <div class="card-head-main">
                    <h3 class="card-title">
                        <ShieldCheck
                            :size="16"
                            aria-hidden="true"
                        />
                        {{ t('admin.envStatusTitle') }}
                    </h3>
                    <p class="card-subtitle">{{ t('admin.envStatusDesc') }}</p>
                </div>
                <span
                    v-if="envSummary.total"
                    class="env-summary"
                    :class="{ 'is-complete': envSummary.configured === envSummary.total }"
                >
                    {{
                        t('admin.envConfiguredSummary', {
                            configured: envSummary.configured,
                            total: envSummary.total,
                        })
                    }}
                </span>
            </div>
            <p class="card-note">
                {{ t('admin.envStatusNote') }}
                <code>.env.example</code>
                {{ t('admin.envStatusDocsHint') }}
            </p>
            <ul class="env-list">
                <li
                    v-for="(configured, label) in overview.l3_env_status"
                    :key="label"
                    class="env-item"
                >
                    <span class="env-name">{{ label }}</span>
                    <span
                        :class="['status-badge', configured ? 'is-configured' : 'is-unset']"
                    >
                        <span class="dot"></span>
                        {{ configured ? t('admin.configured') : t('admin.notConfigured') }}
                    </span>
                </li>
            </ul>
        </section>
    </div>
</template>

<script setup lang="ts">
import { Activity, MessageSquareText, ShieldCheck, Table2, Users } from '@lucide/vue';

defineProps<{
    overview: Record<string, any>;
    envSummary: { total: number; configured: number };
    t: (key: string, params?: Record<string, any>) => string;
}>();
</script>
