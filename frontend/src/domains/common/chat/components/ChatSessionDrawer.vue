<template>
    <Transition name="drawer-pop">
        <div
            v-if="open"
            class="session-drawer"
            role="dialog"
            :aria-label="t('chat.sessionsTitle')"
            @click.stop
        >
            <div class="drawer-head">
                <div class="drawer-title-wrap">
                    <History
                        :size="14"
                        class="drawer-title-icon"
                    />
                    <span class="drawer-title">{{ t('chat.sessionsTitle') }}</span>
                    <span class="drawer-count">{{ sortedSessions.length }}</span>
                </div>
                <div class="drawer-head-actions">
                    <button
                        class="drawer-new-btn"
                        type="button"
                        :disabled="disabled"
                        @click="emit('create')"
                    >
                        <SquarePen :size="13" />
                        <span>{{ t('chat.newSession') }}</span>
                    </button>
                    <button
                        class="drawer-icon-btn"
                        type="button"
                        :title="t('chat.close')"
                        @click="emit('close')"
                    >
                        <X :size="15" />
                    </button>
                </div>
            </div>

            <div class="drawer-list">
                <div
                    v-if="!sortedSessions.length"
                    class="drawer-empty"
                >
                    {{ t('chat.sessionEmpty') }}
                </div>

                <div
                    v-for="item in sortedSessions"
                    :key="item.id"
                    class="session-item"
                    :class="{ 'is-active': item.id === activeSessionId }"
                    @click="onPickSession(item.id)"
                >
                    <span
                        class="session-dot"
                        aria-hidden="true"
                    />

                    <div
                        v-if="editingId === item.id"
                        class="session-edit-wrap"
                        @click.stop
                    >
                        <input
                            ref="editInputRef"
                            v-model="editingTitle"
                            type="text"
                            class="session-edit-input"
                            maxlength="40"
                            @keydown="onEditKeydown($event, item.id)"
                        />
                        <button
                            class="drawer-icon-btn ok"
                            type="button"
                            @click="commitRename(item.id)"
                        >
                            <Check :size="14" />
                        </button>
                        <button
                            class="drawer-icon-btn"
                            type="button"
                            @click="cancelRename"
                        >
                            <X :size="14" />
                        </button>
                    </div>

                    <template v-else>
                        <div class="session-meta">
                            <span class="session-title">{{ item.title }}</span>
                            <span class="session-sub">
                                {{ t('chat.sessionTurns', { n: getTurnCount(item) }) }} · {{ formatRelative(item.updatedAt) }}
                            </span>
                        </div>
                        <div
                            class="session-actions"
                            @click.stop
                        >
                            <button
                                class="drawer-icon-btn"
                                type="button"
                                :title="t('chat.renameSession')"
                                @click="startRename(item)"
                            >
                                <Pencil :size="13" />
                            </button>
                            <button
                                class="drawer-icon-btn danger"
                                type="button"
                                :title="t('chat.deleteSession')"
                                @click="emit('delete', item)"
                            >
                                <Trash2 :size="13" />
                            </button>
                        </div>
                    </template>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script lang="ts" src="./ChatSessionDrawer.ts"></script>

<style scoped>
.session-drawer {
    position: absolute;
    top: 48px;
    left: 10px;
    right: 10px;
    max-height: min(62vh, 380px);
    display: flex;
    flex-direction: column;
    border-radius: 14px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 14px 36px -12px rgba(var(--shadow-rgb, 20, 45, 25), 0.28);
    overflow: hidden;
    z-index: var(--z-local-menu);
}

.drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: var(--bg-secondary);
    border-bottom: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.drawer-title-wrap {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.drawer-title-icon {
    color: var(--brand-primary-dark);
    flex-shrink: 0;
}

.drawer-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-primary);
}

.drawer-count {
    font-size: 10.5px;
    font-weight: 600;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
    border-radius: 999px;
    padding: 1px 6px;
    font-variant-numeric: tabular-nums;
}

.drawer-head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
}

.drawer-new-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: none;
    border-radius: 999px;
    padding: 4px 10px;
    background: rgba(var(--brand-primary-rgb), 0.12);
    color: var(--brand-primary-dark);
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s, color 0.15s;
}

.drawer-new-btn:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.2);
}

.drawer-new-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.drawer-icon-btn {
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.15s, color 0.15s;
}

.drawer-icon-btn:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.08);
    color: var(--text-primary);
}

.drawer-icon-btn.ok {
    color: var(--brand-primary-dark);
}

.drawer-icon-btn.danger:hover {
    background: rgba(var(--danger-rgb), 0.1);
    color: var(--danger-dark);
}

.drawer-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 6px;
    display: flex;
    flex-direction: column;
    gap: 3px;
    overscroll-behavior: contain;
}

.drawer-empty {
    padding: 20px 12px;
    text-align: center;
    font-size: 12px;
    color: var(--text-secondary);
}

.session-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 9px;
    cursor: pointer;
    transition: background-color 0.15s;
}

.session-item:hover {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.045);
}

.session-item.is-active {
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.session-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
}

.session-item.is-active .session-dot {
    background: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.2);
}

.session-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.session-title {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.session-item.is-active .session-title {
    color: var(--brand-primary-dark);
    font-weight: 600;
}

.session-sub {
    font-size: 11px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
}

.session-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    opacity: 0;
    transition: opacity 0.15s;
}

.session-item:hover .session-actions,
.session-item.is-active .session-actions {
    opacity: 1;
}

.session-edit-wrap {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
}

.session-edit-input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--brand-primary);
    border-radius: 6px;
    padding: 4px 8px;
    font-size: 12.5px;
    font-family: inherit;
    color: var(--text-primary);
    background: var(--bg-primary);
    outline: none;
}

.drawer-pop-enter-active,
.drawer-pop-leave-active {
    transition: opacity 0.16s ease, transform 0.16s ease;
}

.drawer-pop-enter-from,
.drawer-pop-leave-to {
    opacity: 0;
    transform: translateY(-6px);
}

@media (pointer: coarse) {
    .drawer-icon-btn {
        width: 40px;
        height: 40px;
    }

    .drawer-new-btn {
        min-height: 40px;
        padding: 0 12px;
    }

    .session-item {
        min-height: 48px;
    }

    .session-actions {
        opacity: 1;
    }
}
</style>
