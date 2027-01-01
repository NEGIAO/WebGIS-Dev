<template>
    <div class="chat-footer">
        <div
            class="input-shell"
            :class="{ 'is-busy': isLoading }"
        >
            <textarea
                ref="textareaRef"
                v-model="text"
                :placeholder="placeholder"
                rows="1"
                maxlength="8000"
                @keydown="onKeydown"
                @input="autoResize"
            ></textarea>

            <div class="composer-toolbar">
                <div class="toolbar-left">
                    <button
                        class="tool-btn quick-btn"
                        type="button"
                        :class="{ 'is-open': quickOpen }"
                        :title="t('chat.quickCommandsTitle')"
                        :aria-expanded="quickOpen"
                        :disabled="isLoading"
                        @click="toggleQuick"
                    >
                        <Layers3 :size="15" />
                    </button>
                    <button
                        class="tool-btn skill-btn"
                        type="button"
                        :class="{ 'is-open': skillOpen }"
                        :title="t('chat.georefSkillsTitle')"
                        :aria-expanded="skillOpen"
                        :disabled="isLoading"
                        @click="toggleSkill"
                    >
                        <Sparkles :size="15" />
                    </button>
                    <span
                        v-if="mapContextLabel"
                        class="map-ctx-chip"
                        :title="`${t('chat.mapContextPrefix')}: ${mapContextLabel}`"
                    >
                        <Compass :size="12" />
                        <span class="map-ctx-text">{{ mapContextLabel }}</span>
                    </span>
                </div>

                <div class="toolbar-right">
                    <span
                        v-if="text.length >= 500"
                        class="char-counter"
                        :class="{ 'is-near-limit': text.length >= 7500 }"
                    >{{ t('chat.charCountLimit', { n: text.length, max: 8000 }) }}</span>

                    <button
                        v-if="isLoading"
                        class="round-btn stop-btn"
                        type="button"
                        :title="t('chat.stop')"
                        @click="emit('stop')"
                    >
                        <Square
                            :size="12"
                            fill="currentColor"
                        />
                    </button>
                    <button
                        v-else
                        class="round-btn send-btn"
                        type="button"
                        :disabled="sendDisabled"
                        :title="t('chat.send')"
                        @click="submit"
                    >
                        <SendHorizontal :size="15" />
                    </button>
                </div>
            </div>
        </div>

        <!-- 预设命令面板 -->
        <Transition name="quick-pop">
            <div
                v-if="quickOpen"
                class="quick-panel"
                @click.stop
            >
                <div class="quick-panel-title">{{ t('chat.quickCommandsTitle') }}</div>
                <div
                    v-for="group in quickGroups"
                    :key="group.id"
                    class="quick-group"
                >
                    <div class="quick-group-title">{{ t(group.labelKey) }}</div>
                    <div class="quick-grid">
                        <button
                            v-for="cmd in group.commands"
                            :key="cmd.id"
                            type="button"
                            class="quick-item"
                            :title="cmd.intent"
                            @click="pickQuick(cmd)"
                        >
                            {{ t(cmd.labelKey) }}
                        </button>
                    </div>
                </div>
            </div>
        </Transition>

        <!-- AI 影像重建技能快捷入口 -->
        <Transition name="quick-pop">
            <div
                v-if="skillOpen"
                class="quick-panel"
                @click.stop
            >
                <div class="quick-panel-title">{{ t('chat.georefSkillsTitle') }}</div>
                <div class="quick-grid">
                    <button
                        v-for="item in georefSkills"
                        :key="item.id"
                        type="button"
                        class="quick-item"
                        @click="pickSkill(item)"
                    >
                        {{ t(item.labelKey) }}
                    </button>
                </div>
            </div>
        </Transition>

        <div class="footer-hint">{{ t('chat.enterSend') }}</div>
    </div>
</template>

<script lang="ts" src="./ChatInputBar.ts"></script>

<style scoped>
.chat-footer {
    position: relative;
    flex: 0 0 auto;
    padding: 8px 12px max(6px, env(safe-area-inset-bottom, 0px));
    background: var(--bg-primary);
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
}

.input-shell {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-radius: 18px;
    background: var(--bg-secondary);
    padding: 9px 9px 7px 14px;
    border: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.1);
    box-shadow: 0 2px 10px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.14);
    transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;
}

.input-shell:hover {
    border-color: rgba(var(--brand-primary-rgb), 0.38);
}

.input-shell:focus-within {
    background: var(--bg-primary);
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(var(--brand-primary-rgb), 0.12);
}

.input-shell.is-busy {
    border-color: rgba(var(--danger-rgb), 0.42);
    box-shadow: none;
}

.input-shell.is-busy:focus-within {
    border-color: var(--danger);
    box-shadow: 0 0 0 3px rgba(var(--danger-rgb), 0.12);
}

textarea {
    width: 100%;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    font-family: inherit;
    font-size: 13.5px;
    line-height: 1.55;
    padding: 2px 4px 2px 0;
    min-height: 24px;
    max-height: 132px;
    color: var(--text-primary);
}

textarea::-webkit-scrollbar {
    width: 5px;
}

textarea::-webkit-scrollbar-thumb {
    background-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.18);
    border-radius: 3px;
}

textarea::placeholder {
    color: var(--text-secondary);
    opacity: 0.75;
}

.composer-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.toolbar-left,
.toolbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}

.tool-btn {
    width: 28px;
    height: 28px;
    border: none;
    border-radius: 8px;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: background-color 0.15s, color 0.15s;
}

.tool-btn:hover:not(:disabled),
.tool-btn.is-open {
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.1);
}

.tool-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

.map-ctx-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 190px;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.08);
    color: var(--brand-primary-dark);
    font-size: 10.5px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    user-select: none;
}

.map-ctx-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.char-counter {
    font-size: 10.5px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

.char-counter.is-near-limit {
    color: var(--danger-dark);
    font-weight: 600;
}

.round-btn {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: transform 0.16s ease, box-shadow 0.16s ease, filter 0.16s ease, background-color 0.16s ease;
}

.send-btn {
    background: linear-gradient(135deg, var(--brand-primary), var(--brand-primary-dark));
    color: var(--text-on-brand);
    box-shadow: 0 2px 8px rgba(var(--brand-primary-rgb), 0.32);
}

.send-btn:hover:not(:disabled) {
    filter: brightness(1.06);
    transform: translateY(-1px);
}

.send-btn:disabled {
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
    color: var(--text-on-brand);
    box-shadow: none;
    cursor: not-allowed;
}

.stop-btn {
    background: var(--danger);
    color: var(--text-on-brand);
    box-shadow: 0 2px 8px rgba(var(--danger-rgb), 0.35);
    animation: stopPulse 1.4s ease-in-out infinite;
}

.stop-btn:hover {
    filter: brightness(0.92);
}

@keyframes stopPulse {
    0%, 100% { box-shadow: 0 2px 8px rgba(var(--danger-rgb), 0.35); }
    50% { box-shadow: 0 2px 12px rgba(var(--danger-rgb), 0.55); }
}

.quick-panel {
    position: absolute;
    bottom: calc(100% - 2px);
    left: 12px;
    right: 12px;
    max-height: min(52vh, 420px);
    overflow-y: auto;
    z-index: var(--z-local-menu);
    padding: 12px;
    border-radius: 14px;
    background: var(--bg-primary);
    box-shadow:
        0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.08),
        0 -8px 28px -8px rgba(var(--shadow-rgb, 20, 45, 25), 0.24);
}

.quick-panel-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 8px;
}

.quick-group + .quick-group {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.quick-group-title {
    font-size: 10.5px;
    color: var(--text-secondary);
    margin-bottom: 6px;
}

.quick-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: 6px;
}

.quick-item {
    padding: 7px 9px;
    min-height: 32px;
    border: none;
    border-radius: 8px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: 11.5px;
    text-align: left;
    cursor: pointer;
    box-shadow: 0 0 0 1px rgba(var(--shadow-rgb, 20, 45, 25), 0.07);
    transition: background-color 0.15s, box-shadow 0.15s, color 0.15s;
}

.quick-item:hover {
    background: rgba(var(--brand-primary-rgb), 0.09);
    color: var(--brand-primary-dark);
    box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.3);
}

.quick-pop-enter-active,
.quick-pop-leave-active {
    transition: opacity 0.16s ease, transform 0.16s ease;
}

.quick-pop-enter-from,
.quick-pop-leave-to {
    opacity: 0;
    transform: translateY(6px);
}

.footer-hint {
    margin-top: 4px;
    height: 13px;
    line-height: 13px;
    text-align: center;
    font-size: 10.5px;
    color: var(--text-secondary);
    user-select: none;
    opacity: 0;
    transition: opacity 0.18s ease;
}

.chat-footer:hover .footer-hint,
.chat-footer:focus-within .footer-hint {
    opacity: 0.85;
}

@media (max-width: 700px) {
    .chat-footer {
        padding: 8px 10px max(8px, env(safe-area-inset-bottom, 0px));
    }

    textarea {
        font-size: 16px;
    }

    .footer-hint {
        opacity: 0.85;
    }

    .map-ctx-chip {
        max-width: 150px;
    }
}

@media (pointer: coarse) {
    .footer-hint {
        display: none;
    }

    .round-btn,
    .tool-btn,
    .quick-item {
        min-width: 40px;
        min-height: 40px;
    }
}
</style>
