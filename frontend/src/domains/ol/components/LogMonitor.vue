<template>
    <div class="webgis-log-panel">
        <div class="panel-header">
            <div class="status-info">
                <Terminal
                    :size="14"
                    class="header-icon"
                />
                <div
                    v-if="displaySourceLabel === 'REMOTE'"
                    class="log-type-switcher"
                >
                    <button
                        type="button"
                        :class="['type-btn', { active: currentType === 'run' }]"
                        @click="switchType('run')"
                    >
                        RUN
                    </button>
                    <button
                        type="button"
                        :class="['type-btn', { active: currentType === 'build' }]"
                        @click="switchType('build')"
                    >
                        BUILD
                    </button>
                </div>
                <span class="title">TERMINAL</span>
                <div class="divider"></div>

                <div
                    class="lock-scroll-option"
                    @click="isLocked = !isLocked"
                >
                    <div :class="['custom-checkbox', { checked: isLocked }]">
                        <div
                            v-if="isLocked"
                            class="inner-check"
                        ></div>
                    </div>
                    <span class="lock-text">Lock scroll</span>
                </div>

                <div class="divider"></div>
                <span
:class="[
                    'status-dot',
                    { active: isConnected, pending: streamDesired && !isConnected },
                ]"></span>
                <span class="env-hint">{{ displaySourceLabel }}</span>
                <div class="color-legend-wrap">
                    <CircleHelp
                        :size="13"
                        class="legend-icon"
                    />
                    <div class="color-legend">
                        <div class="legend-title">{{ t('panelUx.logLegendTitle') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-err)"
                            ></span>{{ t('panelUx.logServerError') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-warn)"
                            ></span>{{ t('panelUx.logClientError') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-info)"
                            ></span>{{ t('panelUx.logInfo') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-success)"
                            ></span>{{ t('panelUx.logSuccess') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-build)"
                            ></span>{{ t('panelUx.logBuild') }}</div>
                        <div class="legend-item"><span
                                class="dot"
                                style="background:var(--console-run)"
                            ></span>{{ t('panelUx.logRun') }}</div>
                    </div>
                </div>
            </div>
            <div class="header-actions">
                <button
                    type="button"
                    class="action-btn secondary"
                    :disabled="logEntries.length === 0"
                    @click="copyAllLogs"
                >
                    <component
                        :is="isCopiedAll ? Check : Copy"
                        :size="14"
                    />
                    <span class="btn-label">{{ isCopiedAll ? t('panelUx.copied') : t('panelUx.copyAll') }}</span>
                </button>

                <button
                    type="button"
                    class="action-btn secondary"
                    :disabled="logEntries.length === 0"
                    @click="clearLogs"
                >
                    <Trash2 :size="14" />
                    {{ t('panelUx.clear') }}
                </button>

                <button
                    type="button"
                    :class="['action-btn', streamDesired ? 'danger' : 'success']"
                    @click="toggleConnection"
                >
                    <component
                        :is="streamDesired ? Square : Play"
                        :size="14"
                    />
                    {{ streamDesired ? t('panelUx.stop') : t('panelUx.start') }}
                </button>
            </div>
        </div>

        <div
            ref="scrollContainer"
            class="log-viewport"
        >
            <!-- key 用稳定自增 id：头部裁剪后 index 整体前移，index key 会导致全列表重 patch -->
            <div
                v-for="(log, index) in logEntries"
                :key="log.id"
                class="log-line"
                :title="t('panelUx.doubleClickCopyLine')"
                @dblclick="copySingleLine(log.message)"
            >
                <span class="line-number">{{ index + 1 }}</span>
                <span class="timestamp">{{ log.time }}</span>
                <!-- 优化：改为直接从对象读取预计算好的类名 -->
                <span :class="['content', log.className]">{{ log.message }}</span>
            </div>
            <div
                v-if="logEntries.length === 0"
                class="empty-tip"
            >
                Waiting for logs...<span class="scan-line"></span>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./LogMonitor.ts"></script>
<style scoped>
/* 保持原本的所有样式 */
.log-type-switcher {
    display: flex;
    background: var(--console-surface-alt);
    padding: 2px;
    border-radius: 4px;
}

.type-btn {
    padding: 2px 10px;
    font-size: 10px;
    border: none;
    background: transparent;
    color: var(--console-muted);
    cursor: pointer;
    border-radius: 2px;
    font-weight: 700;

    transition: background 0.2s, color 0.2s;
}

.type-btn.active {
    background: var(--console-border);
    color: var(--console-text-bright);
}

.webgis-log-panel {
    width: 40%;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--console-bg);
    color: var(--console-text);
    border: 1px solid var(--console-surface-alt);
    border-radius: 6px;
    font-family: 'Fira Code', 'Cascadia Code', Consolas, monospace;
    overflow: hidden;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
}

.panel-header {
    background: var(--console-surface);
    padding: 6px 12px;
    min-height: 36px;
    height: auto;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border-bottom: 1px solid var(--console-surface-alt);
    flex-wrap: wrap;
    gap: 6px;
}

.status-info {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
}

.title {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: var(--console-text-dim);
}

.divider {
    width: 1px;
    height: 14px;
    background: var(--console-border);
}

.env-hint {
    font-size: 10px;
    background: var(--console-surface-alt);
    padding: 1px 6px;
    border-radius: 4px;
    color: var(--console-muted);
}

.color-legend-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    cursor: pointer;
}

.legend-icon {
    color: var(--console-muted-strong);

    transition: color 0.2s;
}

.color-legend-wrap:hover .legend-icon {
    color: var(--console-text-dim);
}

.color-legend {
    display: none;
    position: absolute;
    top: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    background: var(--console-surface);
    border: 1px solid var(--console-border);
    border-radius: 6px;
    padding: 8px 12px;
    z-index: var(--z-float);
    white-space: nowrap;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
}

.color-legend-wrap:hover .color-legend {
    display: block;
}

.legend-title {
    font-size: 10px;
    color: var(--console-muted);
    margin-bottom: 6px;
    font-weight: 600;
    letter-spacing: 0.05em;
}

.legend-item {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--console-text-dim);
    padding: 2px 0;
}

.dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
}

.header-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
}

.action-btn {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px;
    font-size: 11px;
    border-radius: 4px;
    cursor: pointer;

    transition: background 0.2s, color 0.2s;
    border: 1px solid transparent;
    white-space: nowrap;
    /* 防止按钮文字换行 */
    flex-shrink: 0;
    /* 防止按钮被压缩 */
}

.action-btn.secondary {
    background: transparent;
    color: var(--console-text-dim);
}

.action-btn.secondary:hover {
    color: var(--console-text-bright);
    background: var(--console-surface-alt);
}

.action-btn.success {
    background: var(--console-ok-bg);
    color: var(--console-ok-text);
}

.action-btn.danger {
    background: var(--console-err-bg);
    color: var(--danger-light);
}

.log-viewport {
    flex: 1;
    overflow-y: auto;
    padding: 8px 0;

}

.log-line {
    display: flex;
    padding: 1px 12px;
    gap: 12px;
    line-height: 1.6;
    font-size: 12px;

    transition: background 0.1s;
}

.log-line:hover {
    background: var(--console-surface);
}

.line-number {
    color: var(--console-stream);
    width: 24px;
    text-align: right;
    user-select: none;
}

.timestamp {
    color: var(--console-muted-strong);
    flex-shrink: 0;
    font-size: 11px;
}

.content {
    word-break: break-all;
    white-space: pre-wrap;
    color: var(--console-text-mid);
}

.log-error {
    color: var(--console-err);
    font-weight: 500;
}

.log-warning {
    color: var(--console-warn);
}

.log-info {
    color: var(--console-info);
}

.log-success {
    color: var(--console-success);
}

.log-build {
    color: var(--console-build);
    font-weight: 500;
}

.log-run {
    color: var(--console-run);
    font-weight: 500;
}

.status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--console-border);

    transition: background 0.3s, box-shadow 0.3s;
}

.status-dot.active {
    background: var(--console-live);
    box-shadow: 0 0 8px var(--console-live);
}

.status-dot.pending {
    background: var(--console-paused);
}

/* --- 按照图片新增的 Lock scroll 样式 --- */
.lock-scroll-option {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    padding: 2px 4px;
    user-select: none;
    white-space: nowrap;
    /* 防止文字换行 */
}

.custom-checkbox {
    width: 14px;
    height: 14px;
    border: 1px solid var(--console-border);
    border-radius: 3px;
    background: var(--console-surface);
    display: flex;
    align-items: center;
    justify-content: center;

    transition: background 0.2s, border-color 0.2s;
}

.custom-checkbox.checked {
    border-color: var(--console-muted-strong);
    background: var(--console-surface-alt);
}

.inner-check {
    width: 6px;
    height: 6px;
    background: var(--console-accent);
    border-radius: 1px;
}

.lock-text {
    font-size: 11px;
    color: var(--console-text-soft);
    /* 稍微亮一点，符合图片感观 */
    font-weight: 500;
}

.lock-scroll-option:hover .lock-text {
    color: var(--text-on-brand);
}

.empty-tip {
    padding: 20px;
    color: var(--console-border);
    font-style: italic;
}

.scan-line {
    width: 2px;
    height: 14px;
    background: var(--console-success);
    display: inline-block;
    animation: blink 1s infinite;
    vertical-align: middle;
}

@keyframes blink {
    50% {
        opacity: 0;
    }
}

/* 平板横屏适配 (iPad 横屏: 1024px ~ 1366px) */
@media (min-width: 1024px) and (max-width: 1366px) {
    .webgis-log-panel {
        width: 50%;
        /* iPad 横屏适中宽度 */
        min-width: 400px;
        /* 增加最小宽度，确保按钮有足够空间 */
    }

    .panel-header {
        padding: 8px 12px;
        gap: 8px;
        min-height: 44px;
        /* 增加最小高度 */
    }

    .status-info {
        gap: 10px;
    }

    .header-actions {
        gap: 10px;
        flex-wrap: nowrap;
        /* 防止按钮换行 */
    }

    .action-btn {
        padding: 6px 14px;
        font-size: 12px;
        min-height: 34px;
        /* 增加触摸区域 */
        white-space: nowrap;
        /* 防止文字换行 */
        flex-shrink: 0;
        /* 防止按钮被压缩 */
    }

    /* 隐藏 Lock scroll 节省空间 */
    .lock-scroll-option {
        display: none;
    }

    /* 隐藏分隔线节省空间 */
    .divider {
        display: none;
    }

    .log-line {
        font-size: 12px;
        gap: 10px;
        padding: 2px 12px;
    }
}

/* 平板竖屏适配 (Pad: 769px ~ 1023px) */
@media (min-width: 769px) and (max-width: 1023px) {
    .webgis-log-panel {
        width: 60%;
        /* Pad 上比 PC 端更宽，保证日志可读 */
        min-width: 280px;
        /* 最小宽度保证 */
    }

    .panel-header {
        padding: 6px 8px;
        gap: 6px;
        min-height: 36px;
    }

    .status-info {
        gap: 6px;
    }

    .header-actions {
        gap: 6px;
    }

    .action-btn {
        padding: 5px 10px;
        font-size: 11px;
        min-height: 30px;
        /* 保证触摸区域 */
        white-space: nowrap;
        /* 防止文字换行 */
    }

    /* Pad 上隐藏分隔线和 Lock scroll 节省空间 */
    .divider {
        display: none;
    }

    .lock-scroll-option {
        display: none;
    }

    .log-line {
        font-size: 11px;
        gap: 8px;
        padding: 1px 8px;
    }

    .lock-text {
        font-size: 10px;
    }
}

/* 移动端适配 */
@media (max-width: 768px) {
    .webgis-log-panel {
        width: 100%;
        /* 移动端占满宽度 */
        height: 35vh;
        /* 移动端更紧凑，避免与其他面板冲突 */
        min-height: 200px;
        /* 最小高度保证基本可用 */
        border-radius: 0;
        /* 移动端边缘通常不需要圆角 */
    }

    .panel-header {
        height: auto;
        /* 高度自适应 */
        flex-direction: column;
        /* 纵向排列，解决遮挡 */
        align-items: flex-start;
        padding: 8px 12px;
        gap: 10px;
    }

    .status-info {
        width: 100%;
        justify-content: flex-start;
        flex-wrap: wrap;
        /* 如果状态信息太多，允许换行 */
        gap: 8px;
    }

    .header-actions {
        width: 100%;
        justify-content: space-between;
        /* 按钮横向平铺 */
        gap: 8px;
    }

    /* 移动端按钮优化：更大的触摸区域 */
    .action-btn {
        padding: 8px 12px;
        flex: 1;
        /* 让按钮平分宽度 */
        justify-content: center;
        font-size: 12px;
        min-height: 36px;
        /* 保证触摸区域足够大 */
    }

    /* 隐藏一些次要的装饰元素，节省空间 */
    .divider {
        display: none;
    }

    .lock-scroll-option {
        padding: 4px;
    }

    .lock-text {
        font-size: 11px;
    }

    .custom-checkbox {
        width: 16px;
        height: 16px;
    }
}

/* 针对极窄屏幕（如 iPhone SE）进一步优化 */
@media (max-width: 380px) {
    .webgis-log-panel .title {
        display: none;
        /* 隐藏 TERMINAL 字样，保留图标 */
    }

    .webgis-log-panel .color-legend-wrap {
        display: none;
    }

    .webgis-log-panel .action-btn .btn-label {
        display: none;
        /* 只显示图标，隐藏按钮文字 */
    }

    .webgis-log-panel .action-btn {
        padding: 8px;
        min-width: 40px;
    }
}

@media (pointer: coarse) {

    .webgis-log-panel .action-btn,
    .webgis-log-panel .type-btn,
    .webgis-log-panel button {
        min-height: 40px;
        min-width: 40px;
    }

    .webgis-log-panel {
        padding-bottom: env(safe-area-inset-bottom, 0px);
    }
}
</style>
