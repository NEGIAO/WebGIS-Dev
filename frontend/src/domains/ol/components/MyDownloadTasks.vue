<template>
    <div class="my-tasks-section">
        <!-- 列表头部 -->
        <div class="my-tasks-header">
            <div class="header-left">
                <span class="header-title">{{ t('mapDownload.myTasks') }}</span>
                <span v-if="store.myTasks.length" class="task-count-badge">
                    {{ store.myTasks.length }}
                </span>
            </div>
            <button
                class="btn-icon-text"
                type="button"
                :disabled="store.loadingMyTasks"
                @click="store.fetchMyTasks"
            >
                <svg
                    class="refresh-icon"
                    :class="{ spinning: store.loadingMyTasks }"
                    viewBox="0 0 24 24"
                    width="13"
                    height="13"
                    stroke="currentColor"
                    stroke-width="2"
                    fill="none"
                >
                    <path d="M23 4v6h-6M1 20v-6h6"/>
                    <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
                </svg>
                {{ t('mapDownload.refreshList') }}
            </button>
        </div>

        <!-- 加载骨架（V3.7.25）：3 张任务卡占位。
             结构对齐 .task-card：任务 ID 行（含状态徽标）+ 进度条 + 操作按钮行，
             加载完成后列表高度基本不变，不再出现「转圈 → 列表整体撑开」。 -->
        <div
            v-if="store.loadingMyTasks"
            class="my-tasks-list"
            role="status"
            aria-busy="true"
            :aria-label="t('common.loading')"
        >
            <div
                v-for="i in 3"
                :key="`sk-task-${i}`"
                class="task-card task-card--skeleton"
                aria-hidden="true"
            >
                <div class="sk-row">
                    <span class="sk sk-line sk-w-40"></span>
                    <span class="sk sk-pill task-sk-badge"></span>
                </div>
                <span class="sk sk-bar sk-w-full"></span>
                <div class="sk-row">
                    <span class="sk sk-pill task-sk-btn"></span>
                    <span class="sk sk-pill task-sk-btn"></span>
                </div>
            </div>
        </div>

        <!-- 空数据状态 -->
        <div v-else-if="store.myTasks.length === 0" class="empty-state">
            <svg viewBox="0 0 24 24" width="36" height="36" stroke="currentColor" stroke-width="1.5" fill="none" class="empty-icon">
                <path d="M9 17h6m-3-3v3m0-12a9 9 0 100 18 9 9 0 000-18z" />
            </svg>
            <span class="empty-text">{{ t('mapDownload.noTasks') }}</span>
        </div>

        <!-- 任务列表容器 (自适应滚动) -->
        <div v-else class="my-tasks-list">
            <div
                v-for="task in store.myTasks"
                :key="task.task_id"
                class="task-card"
                :class="`status-${task.status}`"
            >
                <!-- 第一行：任务 ID、复制按钮、状态 Badge -->
                <div class="task-item-info">
                    <span class="task-item-id" :title="task.task_id">
                        {{ task.task_id }}
                    </span>

                    <span v-if="task.basemap_name" class="task-item-basemap">
                        <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
                        {{ task.basemap_name }}
                    </span>

                    <button
                        class="icon-btn copy-btn"
                        type="button"
                        :title="t('mapDownload.copyTaskId')"
                        @click="copyTaskId(task.task_id)"
                    >
                        <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
                        </svg>
                    </button>

                    <span class="task-item-status" :class="`badge-${task.status}`">
                        <span class="status-dot"></span>
                        {{ resolveTaskStatus(task) }}
                    </span>
                </div>

                <!-- 第二行：处理进度条与估算剩余时间 -->
                <div v-if="shouldShowProgress(task)" class="task-item-progress">
                    <div class="progress-track">
                        <div
                            class="progress-bar"
                            :style="{ width: Math.min(100, Math.max(0, task.progress || 0)) + '%' }"
                        ></div>
                    </div>
                    <div class="progress-meta">
                        <span class="progress-num">{{ Math.round(task.progress || 0) }}%</span>
                        <span v-if="(task.tile_count ?? 0) > 0" class="tile-count-text">
                            {{ task.tiles_downloaded || 0 }}/{{ task.tile_count }}
                        </span>
                        <span v-if="resolveTaskRemaining(task)" class="remaining-text">
                            {{ resolveTaskRemaining(task) }}
                        </span>
                    </div>
                </div>

                <!-- 过期提示（独立于进度条，success 状态也显示） -->
                <div v-if="task.status === 'success' && (task.expires_in_seconds ?? 0) > 0" class="task-item-expiry">
                    {{ resolveTaskRemaining(task) }}
                </div>

                <!-- 第三行：快捷操作按钮组 -->
                <div class="task-item-actions">
                    <!-- 详情/查看进度 -->
                    <button
                        v-if="['downloading', 'pending', 'stitching'].includes(task.status || '')"
                        class="action-btn"
                        type="button"
                        @click="$emit('view', task)"
                    >
                        <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                        {{ t('mapDownload.view') }}
                    </button>

                    <!-- 取消任务 -->
                    <button
                        v-if="['downloading', 'pending'].includes(task.status || '')"
                        class="action-btn danger"
                        type="button"
                        @click="$emit('cancel', task)"
                    >
                        <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>
                        {{ t('mapDownload.cancel') }}
                    </button>

                    <!-- 下载本地文件 -->
                    <button
                        v-if="task.status === 'success' && task.file_ready"
                        class="action-btn primary"
                        type="button"
                        @click="$emit('download', task)"
                    >
                        <svg viewBox="0 0 24 24" width="12" height="12" stroke="currentColor" stroke-width="2" fill="none"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
                        {{ t('mapDownload.download') }}
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>

<script lang="ts" src="./MyDownloadTasks.ts"></script>

<style scoped>
.my-tasks-section {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    box-sizing: border-box;
    gap: 12px;
}

/* 顶部栏 */
.my-tasks-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 2px;
}

.header-left {
    display: flex;
    align-items: center;
    gap: 6px;
}

.header-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
}

.task-count-badge {
    font-size: 10px;
    font-weight: 600;
    background: var(--border-light);
    color: var(--text-secondary);
    padding: 1px 6px;
    border-radius: 10px;
}

.btn-icon-text {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: transparent;
    border: none;
    font-size: 12px;
    color: var(--text-secondary);
    cursor: pointer;
    padding: 4px 6px;
    border-radius: 4px;

    transition: background 0.2s, color 0.2s;
}

.btn-icon-text:hover:not(:disabled) {
    background: var(--bg-secondary);
    color: var(--brand-primary);
}

.btn-icon-text:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.refresh-icon.spinning {
    animation: spin 1s linear infinite;
}

@keyframes spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
}

/* 任务列表核心容器 */
.my-tasks-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow-y: auto;
    flex: 1;
    padding-right: 2px;
}

/* 任务卡片定义 */
.task-card {
    background: var(--bg-primary);
    border: 1px solid var(--border-light);
    border-radius: 8px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;

    transition: background-color 0.2s ease-in-out, border-color 0.2s ease-in-out, box-shadow 0.2s ease-in-out, color 0.2s ease-in-out, opacity 0.2s ease-in-out, transform 0.2s ease-in-out;
}

.task-card:hover {
    border-color: var(--border-light);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.04);
}

/* 状态相关发光边缘提示 */
.task-card.status-downloading,
.task-card.status-stitching {
    border-left: 3px solid var(--info-dark);
}

.task-card.status-success {
    border-left: 3px solid var(--brand-primary);
}

.task-card.status-failed {
    border-left: 3px solid var(--danger);
}

/* 1. 单行 ID 与状态配置 (核心防溢出逻辑) */
.task-item-info {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
}

.task-item-id {
    font-family: ui-monospace, SFMono-Regular, Monaco, Consolas, monospace;
    font-size: 11px;
    color: var(--text-secondary);
    background: var(--bg-secondary);
    border: 1px solid var(--border-light);
    padding: 2px 6px;
    border-radius: 4px;

    /* 防超长拉变形截断处理 */
    flex: 1;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.task-item-basemap {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 500;
    color: var(--info);
    background: var(--state-info-bg);
    border: 1px solid var(--state-info-border);
    padding: 2px 8px;
    border-radius: 10px;
    max-width: 150px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.icon-btn {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid var(--border-light);
    background: var(--bg-primary);
    color: var(--text-muted);
    cursor: pointer;

    transition: background 0.2s, border-radius 0.2s, color 0.2s, height 0.2s, width 0.2s;
}

.icon-btn:hover {
    background: var(--bg-secondary);
    color: var(--brand-primary);
    border-color: var(--brand-primary);
}

.task-item-status {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-muted);
}

.status-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--text-muted);
}

/* 状态 Badge 高亮样式 */
.badge-success { background: var(--state-success-bg); color: var(--brand-primary-dark); }
.badge-success .status-dot { background: var(--success); }

.badge-downloading, .badge-stitching { background: var(--state-info-bg); color: var(--info-dark); }
.badge-downloading .status-dot, .badge-stitching .status-dot { background: var(--info-dark); }

.badge-failed { background: var(--state-danger-bg); color: var(--danger-dark); }
.badge-failed .status-dot { background: var(--danger); }

.badge-cancelled, .badge-expired { background: var(--bg-secondary); color: var(--text-muted); }

/* 2. 进度条与状态数字 */
.task-item-progress {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.progress-track {
    height: 5px;
    background: var(--bg-secondary);
    border-radius: 3px;
    overflow: hidden;
}

.progress-bar {
    height: 100%;
    background: var(--info-dark);
    border-radius: 3px;

    transition: width 0.3s ease;
}

.status-success .progress-bar {
    background: var(--brand-primary);
}

.progress-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 10px;
    color: var(--text-muted);
}

.progress-num { font-weight: 600; }

.tile-count-text {
    font-size: 10px;
    color: var(--info);
    font-weight: 500;
}

/* 过期提示 */
.task-item-expiry {
    font-size: 10px;
    color: var(--warning-dark);
    background: var(--warning-bg);
    border: 1px solid var(--warning-border);
    border-radius: 4px;
    padding: 3px 8px;
    text-align: center;
}

/* 3. 底部快捷操作栏 */
.task-item-actions {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
    padding-top: 4px;
    border-top: 1px dashed var(--bg-secondary);
}

.action-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 500;
    padding: 3px 8px;
    border-radius: 4px;
    border: 1px solid var(--border-light);
    background: var(--bg-primary);
    color: var(--text-secondary);
    cursor: pointer;

    transition: background 0.2s, border-color 0.2s, color 0.2s;
}

.action-btn:hover {
    background: var(--bg-secondary);
    border-color: var(--border-light);
    color: var(--text-primary);
}

.action-btn.primary {
    background: var(--brand-primary);
    border-color: var(--brand-primary);
    color: var(--text-on-brand);
}

.action-btn.primary:hover {
    background: var(--brand-primary-dark);
}

.action-btn.danger {
    color: var(--danger);
    border-color: var(--danger-light);
}

.action-btn.danger:hover {
    background: var(--state-danger-bg);
}

/* 空状态与加载中 */
/* 任务卡骨架（V3.7.25）：保留 .task-card 的外框与内边距，只把内容换成灰块。
   去掉 hover 位移与描边高亮，避免用户对占位卡产生可交互预期。 */
.task-card--skeleton {
    pointer-events: none;
    border-color: rgba(var(--shadow-rgb, 20, 45, 25), 0.06);
}

.task-sk-badge {
    width: 64px;
    height: 18px;
    margin-left: auto;
}

.task-sk-btn {
    width: 56px;
    height: 22px;
    border-radius: 6px;
}

.loading-state, .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 30px 0;
    gap: 8px;
    color: var(--text-muted);
}

.empty-icon { color: var(--border-light); }
.empty-text, .loading-text { font-size: 12px; }

.spinner-ring {
    width: 16px;
    height: 16px;
    border: 2px solid var(--border-light);
    border-top-color: var(--brand-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
}
</style>