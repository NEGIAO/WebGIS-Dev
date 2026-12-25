<template>
    <Teleport to="body">
        <!-- 不做背景点击取消：数据录入弹窗，误点地图/通知栏会静默丢掉已填坐标；
             显式取消途径 = 取消按钮 / Esc 键 -->
        <div
            v-if="visible"
            class="cesium-data-dialog-overlay"
        >
            <div
                class="cesium-data-dialog"
                role="dialog"
                aria-modal="true"
                :aria-label="t('panelUx.modelCoordAria')"
            >
                <header class="dialog-header">
                    <div class="dialog-title-row">
                        <Box
                            :size="18"
                            stroke-width="2"
                        />
                        <span class="dialog-title">{{ mode === 'reposition' ? t('panelUx.modelRepositionTitle') : t('panelUx.modelCoordTitle') }}</span>
                    </div>
                    <p class="dialog-file-name">{{ fileName }}</p>
                    <p class="dialog-hint">
                        {{ mode === 'reposition' ? t('panelUx.modelRepositionDesc') : t('panelUx.modelCoordDesc') }}
                    </p>
                </header>

                <form
                    class="dialog-form"
                    @submit.prevent="handleConfirm"
                >
                    <div class="coord-fields">
                        <label class="coord-field">
                            <span class="coord-label">{{ t('panelUx.longitudeLabel') }}</span>
                            <input
                                ref="lngInputRef"
                                v-model="lngStr"
                                class="coord-input"
                                type="number"
                                step="any"
                                :min="-180"
                                :max="180"
                                :placeholder="t('panelUx.exampleLon')"
                                :disabled="busy"
                                @input="validate"
                            />
                            <span
                                v-if="lngError"
                                class="coord-error"
                            >{{ lngError }}</span>
                        </label>

                        <label class="coord-field">
                            <span class="coord-label">{{ t('panelUx.latitudeLabel') }}</span>
                            <input
                                v-model="latStr"
                                class="coord-input"
                                type="number"
                                step="any"
                                :min="-90"
                                :max="90"
                                :placeholder="t('panelUx.exampleLat')"
                                :disabled="busy"
                                @input="validate"
                            />
                            <span
                                v-if="latError"
                                class="coord-error"
                            >{{ latError }}</span>
                        </label>

                        <label class="coord-field">
                            <span class="coord-label">{{ t('panelUx.heightLabel') }}</span>
                            <input
                                v-model="heightStr"
                                class="coord-input"
                                type="number"
                                step="any"
                                min="0"
                                :placeholder="t('panelUx.exampleHeight')"
                                :disabled="busy"
                                @input="validate"
                            />
                            <span
                                v-if="heightError"
                                class="coord-error"
                            >{{ heightError }}</span>
                        </label>
                    </div>

                    <p
                        v-if="loadError"
                        class="dialog-load-error"
                    >
                        <TriangleAlert
                            :size="13"
                            stroke-width="2"
                        />
                        <span>{{ loadError }}{{ t('panelUx.modelLoadErrorSuffix') }}</span>
                    </p>

                    <div class="dialog-actions">
                        <button
                            class="dialog-btn cancel-btn"
                            type="button"
                            :disabled="busy"
                            @click="$emit('cancel')"
                        >
                            {{ t('panelUx.cancel') }}
                        </button>
                        <button
                            class="dialog-btn confirm-btn"
                            type="submit"
                            :disabled="!valid || busy"
                        >
                            <Send
                                :size="14"
                                stroke-width="2"
                            />
                            {{ busy ? t('panelUx.loadingEllipsis') : (mode === 'reposition' ? t('panelUx.confirmReposition') : t('panelUx.confirmPlace')) }}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    </Teleport>
</template>

<script lang="ts" src="./CesiumDataImportDialog.ts"></script>

<style scoped>
.cesium-data-dialog-overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-toast);
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(4, 14, 22, 0.78);
    backdrop-filter: blur(8px);
}

.cesium-data-dialog {
    width: min(400px, calc(100vw - 32px));
    border: 1px solid rgba(155, 216, 255, 0.28);
    border-radius: 12px;
    background: rgba(12, 28, 40, 0.96);
    box-shadow: 0 24px 56px rgba(0, 8, 15, 0.52);
    color: var(--dialog-text-mint);
    overflow: hidden;
}

.dialog-header {
    padding: 16px 18px;
    border-bottom: 1px solid rgba(155, 216, 255, 0.14);
}

.dialog-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 8px;
    color: var(--dialog-text-sky);
}

.dialog-title {
    font-size: 15px;
    font-weight: 800;
    color: var(--dialog-text-mint-bright);
}

.dialog-file-name {
    margin: 0 0 6px;
    padding: 4px 8px;
    border-radius: 6px;
    background: rgba(74, 222, 128, 0.12);
    color: var(--dialog-text-jade);
    font-size: 12px;
    font-weight: 700;
    word-break: break-all;
}

.dialog-hint {
    margin: 0;
    color: rgba(220, 243, 255, 0.58);
    font-size: 12px;
    line-height: 1.4;
}

.dialog-form {
    padding: 18px;
}

.coord-fields {
    display: grid;
    gap: 14px;
    margin-bottom: 18px;
}

.coord-field {
    display: grid;
    gap: 5px;
}

.coord-label {
    color: rgba(238, 251, 243, 0.82);
    font-size: 12px;
    font-weight: 700;
}

.coord-input {
    height: 36px;
    border: 1px solid rgba(155, 216, 255, 0.24);
    border-radius: 7px;
    padding: 0 10px;
    background: rgba(4, 22, 34, 0.92);
    color: var(--dialog-text-mint-bright);
    font-size: 14px;
    font-variant-numeric: tabular-nums;

    transition: border-color 0.18s ease;
}

.coord-input:focus {
    border-color: rgba(74, 222, 128, 0.56);
    outline: none;
    box-shadow: 0 0 0 2px rgba(74, 222, 128, 0.14);
}

.coord-input::placeholder {
    color: rgba(220, 243, 255, 0.32);
}

.coord-error {
    color: var(--danger-light);
    font-size: 12px;
}

.dialog-load-error {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: -6px 0 14px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid rgba(255, 143, 143, 0.34);
    background: rgba(255, 99, 99, 0.12);
    color: var(--danger-light);
    font-size: 12px;
    line-height: 1.5;
}

.dialog-load-error svg {
    flex-shrink: 0;
    margin-top: 1px;
}

.dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
}

.dialog-btn {
    min-width: 96px;
    height: 36px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    border-radius: 8px;
    border: 1px solid transparent;
    cursor: pointer;
    font-size: 13px;
    font-weight: 700;

    transition: border-radius 0.18s ease, font-size 0.18s ease, font-weight 0.18s ease, gap 0.18s ease, height 0.18s ease;
}

.cancel-btn {
    border-color: rgba(155, 216, 255, 0.22);
    background: rgba(255, 255, 255, 0.06);
    color: rgba(238, 251, 243, 0.78);
}

.cancel-btn:hover {
    border-color: rgba(155, 216, 255, 0.42);
    background: rgba(255, 255, 255, 0.12);
}

.confirm-btn {
    border-color: rgba(74, 222, 128, 0.48);
    background: rgba(21, 128, 79, 0.78);
    color: var(--dialog-text-mint-soft);
}

.confirm-btn:hover:not(:disabled) {
    border-color: rgba(74, 222, 128, 0.72);
    background: rgba(21, 128, 79, 0.92);
}

.confirm-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

@media (pointer: coarse) {
    .dialog-btn {
        min-height: 40px;
        min-width: 40px;
    }
}
</style>