<template>
    <div class="style-panel">
        <!-- ① 目标区：回答「我在编辑谁」，常驻顶部，不参与折叠 -->
        <section class="target-zone">
            <label class="field">
                <span>{{ t('portrayal.target') }}</span>
                <ThemedSelect
                    v-model="selectedEditLayerId"
                    :disabled="!editableLayers.length || presentation.busy.value || batch.enabled.value"
                    :options="editableLayers.map((layer: any) => ({ value: layer.id, label: layer.name }))"
                    searchable
                    :aria-label="t('portrayal.target')"
                />
            </label>
            <p v-if="!editableLayers.length" class="notice" role="status">{{ t('portrayal.noEditableLayers') }}</p>
            <label v-if="batch.availableCount.value > 1" class="check">
                <input v-model="batch.enabled.value" type="checkbox" :disabled="presentation.busy.value" />{{ t('portrayal.batchEdit', { count: batch.availableCount.value }) }}
            </label>
            <div v-if="batch.enabled.value" class="section">
                <p class="hint">{{ t('portrayal.batchHint') }}</p>
                <details v-if="batch.mixedFields.value.length">
                    <summary>{{ t('portrayal.mixedValues') }}</summary>
                    <p class="hint">{{ t('portrayal.mixedHint') }}</p>
                    <label v-for="field in batch.mixedFields.value" :key="field.path" class="check">
                        <input :checked="batch.forcedFields.value.includes(field.path)" type="checkbox" :disabled="presentation.busy.value" @change="batch.forceField(field.path)" />{{ mixedFieldLabel(field) }}
                    </label>
                </details>
                <ul v-if="batch.outcomes.value.length" class="diagnostics" role="status">
                    <li v-for="outcome in batch.outcomes.value" :key="outcome.id">{{ editableLayers.find((layer) => layer.id === outcome.id)?.name ?? outcome.id }}: {{ outcome.result.success ? t('portrayal.applied') : outcome.result.message || outcome.result.code }}</li>
                </ul>
            </div>
            <p v-if="!presentation.snapshot.value && editableLayers.length" class="notice" role="status">{{ t('portrayal.unavailable') }}</p>
            <button type="button" class="showcase-trigger" @click="openShowcase"><Sparkles :size="13" />{{ t('portrayal.showcaseTrigger') }}</button>
        </section>

        <!-- ② 低频工具：项目文件 / 独立注记，默认折叠，不占首屏 -->
        <details class="panel-disclosure">
            <summary>{{ t('portrayal.projectTools') }}</summary>
            <div class="tools-grid">
                <button :disabled="presentation.busy.value" @click="presentation.exportProject"><Download :size="13" />{{ t('portrayal.exportProject') }}</button>
                <label class="file-btn" :class="{ disabled: presentation.busy.value }"><Upload :size="13" />{{ t('portrayal.importProject') }}<input type="file" accept="application/json,.json" :disabled="presentation.busy.value" @change="presentation.importProject" /></label>
            </div>
        </details>
        <details class="panel-disclosure">
            <summary>{{ t('portrayal.annotation') }}</summary>
            <div class="section">
                <label class="field"><span>{{ t('portrayal.text') }}</span><input v-model="presentation.annotationText.value" type="text" maxlength="4096" /></label>
                <div class="field-grid">
                    <label class="field"><span>{{ t('portrayal.longitude') }}</span><input v-model.number="presentation.annotationLon.value" type="number" min="-180" max="180" step="any" /></label>
                    <label class="field"><span>{{ t('portrayal.latitude') }}</span><input v-model.number="presentation.annotationLat.value" type="number" min="-90" max="90" step="any" /></label>
                </div>
                <button class="secondary-btn" :disabled="presentation.busy.value || !presentation.annotationText.value.trim()" @click="presentation.addAnnotation"><Plus :size="14" />{{ t('portrayal.addAnnotation') }}</button>
            </div>
        </details>

        <p v-if="!presentation.snapshot.value && presentation.error.value" class="error" role="alert">{{ presentation.error.value.startsWith('portrayal.') ? t(presentation.error.value) : presentation.error.value }}</p>
        <PortrayalShowcasePanel v-model:open="showcaseOpen" />

        <template v-if="presentation.snapshot.value">
            <label v-if="!batch.enabled.value" class="field">
                <span>{{ t('portrayal.featureId') }}</span>
                <input v-model.lazy.trim="presentation.featureId.value" type="text" :disabled="presentation.busy.value" />
                <small class="hint">{{ t('portrayal.featureHint') }}</small>
            </label>

            <!-- ③ 编辑器：三分段控件复用 .panel-tabs 原语，面板内唯一的主导航 -->
            <div class="panel-tabs" role="tablist" :aria-label="t('layer.styleEdit')">
                <button
                    v-for="item in tabs"
                    :key="item.value"
                    role="tab"
                    class="panel-tab"
                    :aria-selected="presentation.tab.value === item.value"
                    :disabled="item.disabled"
                    :class="{ active: presentation.tab.value === item.value }"
                    @click="presentation.tab.value = item.value"
                >
                    <component :is="item.icon" :size="14" />{{ item.label }}
                </button>
            </div>

            <fieldset :disabled="presentation.busy.value" class="editor-body">
                <!-- 符号：来源策略单列在外，其余按「面 / 线 / 点」三类语义分组 -->
                <div v-show="presentation.tab.value === 'symbol'" class="tab-pane" :inert="presentation.capabilities.value?.symbol.support === 'unsupported'">
                    <p v-if="presentation.capabilities.value?.symbol.support === 'unsupported'" class="hint">{{ t('portrayal.labelsOnly') }}</p>
                    <label v-if="!presentation.featureId.value" class="field">
                        <span>{{ t('portrayal.sourcePolicy') }}</span>
                        <ThemedSelect v-model="presentation.sourcePolicy.value" :options="sourceOptions" :aria-label="t('portrayal.sourcePolicy')" />
                    </label>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupTemplates') }}</h4>
                        <div class="template-grid">
                            <button
                                v-for="card in symbolCards"
                                :key="card.template.id"
                                type="button"
                                class="tpl-card"
                                :class="{ selected: selectedTemplateId === card.template.id }"
                                :title="`${card.template.name} · ${card.template.category}`"
                                :aria-label="card.template.name"
                                @click="applyTemplate(card.template.id)"
                            >
                                <div class="tpl-visual">
                                    <span
                                        class="poly-chip"
                                        :style="{
                                            backgroundColor: card.template.polygon.fillColor,
                                            opacity: card.template.polygon.fillOpacity + 0.18,
                                            boxShadow: `inset 0 0 0 2px ${card.template.polygon.strokeColor}`,
                                        }"
                                    ></span>
                                    <img v-if="card.iconUrl" class="pt-icon" :src="card.iconUrl" :alt="card.template.name" />
                                </div>
                                <div
                                    class="line-strip"
                                    :style="{
                                        borderTopStyle: card.dashCss,
                                        borderTopColor: card.template.line.strokeColor,
                                        boxShadow: `0 0 0 1px ${card.template.line.casingColor}`,
                                    }"
                                ></div>
                                <div class="tpl-meta">
                                    <span class="tpl-name">{{ card.template.name }}</span>
                                    <span class="tpl-tag">{{ card.archetypeLabel }} · {{ card.opacityPct }}%</span>
                                </div>
                            </button>
                        </div>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupPolygon') }}</h4>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.fill') }}</span><input v-model="styleForm.fillColor" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.fillPattern') }}</span><ThemedSelect v-model="styleForm.fillPattern" :options="patternOptions" :disabled="presentation.capabilities.value?.fillPattern.support === 'unsupported'" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.fillOpacity') }} · {{ styleForm.fillOpacityPct }}%</span><input v-model.number="styleForm.fillOpacityPct" type="range" min="0" max="100" /></label>
                        </div>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupLine') }}</h4>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.stroke') }}</span><input v-model="styleForm.strokeColor" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.lineDash') }}</span><ThemedSelect v-model="styleForm.lineDash" :options="dashOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.width') }} (px)</span><input v-model.number="styleForm.strokeWidth" type="number" min="0" max="64" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.casingWidth') }} (px)</span><input v-model.number="styleForm.casingWidth" type="number" min="0" max="32" step="0.5" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.casing') }}</span><input v-model="styleForm.casingColor" type="color" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.strokeOpacity') }} · {{ styleForm.strokeOpacityPct }}%</span><input v-model.number="styleForm.strokeOpacityPct" type="range" min="0" max="100" /></label>
                        </div>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupPoint') }}</h4>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.shape') }}</span><ThemedSelect v-model="styleForm.pointShape" :options="shapeOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.radius') }} (px)</span><input v-model.number="styleForm.pointRadius" type="number" min="0" max="128" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.rotation') }} (°)</span><input v-model.number="styleForm.rotation" type="number" min="-360" max="360" /></label>
                            <label v-if="styleForm.iconUrl" class="field"><span>{{ t('portrayal.iconSize') }} (px)</span><input v-model.number="styleForm.iconSize" type="number" min="1" max="256" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.icon') }}</span><input v-model.trim="styleForm.iconUrl" type="text" placeholder="https://…" /></label>
                        </div>
                    </section>
                </div>

                <!-- 标注：内容 / 文字 / 底板位置 / 显示规则四组，避免二十余项平铺 -->
                <div v-show="presentation.tab.value === 'label'" class="tab-pane">
                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupContent') }}</h4>
                        <label class="check"><input v-model="labelForm.enabled" type="checkbox" :disabled="presentation.capabilities.value?.label.support === 'unsupported'" />{{ t('portrayal.enabled') }}</label>
                        <div class="label-preset-grid">
                            <button
                                v-for="item in labelTemplates"
                                :key="item.id"
                                type="button"
                                class="label-preset-chip"
                                :class="{ selected: selectedLabelPresetId === item.id }"
                                :title="item.description"
                                @click="applyLabelTemplate(item.id)"
                            >
                                <Sun v-if="item.basemapTone === 'light'" :size="12" />
                                <Moon v-else :size="12" />
                                <span>{{ item.name }}</span>
                            </button>
                        </div>
                        <label class="field"><span>{{ t('portrayal.field') }}</span><ThemedSelect v-model="labelForm.field" :options="labelFieldOptions" searchable :aria-label="t('portrayal.field')" /></label>
                        <p class="hint">{{ t('portrayal.labelFallbackHint') }}</p>
                        <label class="field"><span>{{ t('portrayal.text') }}</span><input v-model="labelForm.text" type="text" maxlength="4096" /></label>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupText') }}</h4>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.fontSize') }} (px)</span><input v-model.number="labelForm.fontSize" type="number" min="6" max="96" /></label>
                            <label class="field"><span>{{ t('portrayal.haloWidth') }} (px)</span><input v-model.number="labelForm.haloWidth" type="number" min="0" max="16" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.textColor') }}</span><input v-model="labelForm.color" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.haloColor') }}</span><input v-model="labelForm.haloColor" type="color" /></label>
                            <label class="check field-wide"><input :checked="labelForm.fontWeight === 'bold'" type="checkbox" @change="setFontWeight" />{{ t('portrayal.bold') }}</label>
                        </div>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupPlate') }}</h4>
                        <label class="check"><input v-model="labelForm.backgroundEnabled" type="checkbox" />{{ t('portrayal.background') }}</label>
                        <label v-if="labelForm.backgroundEnabled" class="field"><span>{{ t('portrayal.backgroundColor') }}</span><input v-model="labelForm.backgroundColor" type="text" placeholder="rgba(255,255,255,0.88)" /></label>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.padding') }} (px)</span><input v-model.number="labelForm.padding" type="number" min="0" max="64" /></label>
                            <label class="field"><span>{{ t('portrayal.placementLabel') }}</span><ThemedSelect v-model="labelForm.placement" :options="placementOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.offsetX') }} (px)</span><input v-model.number="labelForm.offsetX" type="number" min="-1024" max="1024" /></label>
                            <label class="field"><span>{{ t('portrayal.offsetY') }} (px)</span><input v-model.number="labelForm.offsetY" type="number" min="-1024" max="1024" /></label>
                            <label v-if="labelForm.placement === 'line'" class="field field-wide"><span>{{ t('portrayal.repeat') }} (px)</span><input v-model.number="labelForm.repeat" type="number" min="0" max="10000" /></label>
                        </div>
                    </section>

                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.groupVisibility') }}</h4>
                        <label class="check"><input v-model="labelForm.declutter" type="checkbox" :disabled="presentation.capabilities.value?.declutter.support === 'unsupported'" />{{ t('portrayal.declutter') }}</label>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.maxLabels') }}</span><input v-model.number="labelForm.maxLabels" type="number" min="0" max="10000" /></label>
                            <label class="field"><span>{{ t('portrayal.priority') }}</span><input v-model.number="labelForm.priority" type="number" min="-1000000" max="1000000" /></label>
                            <label class="field"><span>{{ t('portrayal.minResolution') }}</span><input v-model.number="labelForm.minResolution" type="number" min="0" step="0.1" /></label>
                            <label class="field"><span>{{ t('portrayal.maxResolution') }}</span><input v-model.number="labelForm.maxResolution" type="number" min="0" step="0.1" /></label>
                        </div>
                        <template v-if="presentation.target.value?.engine === 'cesium'">
                            <label class="check"><input v-model="labelForm.depthTest" type="checkbox" />{{ t('portrayal.depthTest') }}</label>
                            <div class="field-grid">
                                <label class="field"><span>{{ t('portrayal.nearDistance') }}</span><input v-model.number="labelForm.nearDistance" type="number" min="0" /></label>
                                <label class="field"><span>{{ t('portrayal.farDistance') }}</span><input v-model.number="labelForm.farDistance" type="number" min="0" max="1000000000" /></label>
                            </div>
                        </template>
                    </section>
                </div>

                <!-- 分类与规则：渲染器选择在外，规则列表与图例各自成组 -->
                <div v-show="presentation.tab.value === 'rules'" class="tab-pane">
                    <label class="field">
                        <span>{{ t('portrayal.rules') }}</span>
                        <ThemedSelect v-model="presentation.rendererType.value" :options="rendererOptions" :disabled="!!presentation.featureId.value || presentation.capabilities.value?.rules.support === 'unsupported'" />
                    </label>
                    <template v-if="presentation.rendererType.value !== 'single' && !presentation.featureId.value">
                        <label class="field"><span>{{ t('portrayal.classifyField') }}</span><ThemedSelect v-if="presentation.fields.value.length" v-model="presentation.rendererField.value" :options="fieldOptions" searchable /><input v-else v-model.trim="presentation.rendererField.value" type="text" /></label>
                        <section class="group panel-disclosure">
                            <h4 class="panel-surface-title">{{ t('portrayal.groupRuleList') }}</h4>
                            <div v-for="(rule, index) in presentation.rules.value" :key="rule.id" class="rule-card">
                                <div class="rule-heading"><input v-model="rule.title" :placeholder="t('portrayal.title')" type="text" /><button class="icon-btn" :aria-label="t('portrayal.removeRule')" @click="presentation.rules.value.splice(index, 1)"><X :size="14" /></button></div>
                                <div v-if="presentation.rendererType.value === 'class-breaks'" class="field-grid">
                                    <label class="field"><span>{{ t('portrayal.min') }}</span><input v-model.number="rule.min" type="number" /></label>
                                    <label class="field"><span>{{ t('portrayal.max') }}</span><input v-model.number="rule.max" type="number" /></label>
                                </div>
                                <template v-else>
                                    <ThemedSelect v-if="presentation.rendererType.value === 'rules'" v-model="rule.operator" :options="operatorOptions" :aria-label="t('portrayal.comparison')" />
                                    <label class="field"><span>{{ t('portrayal.value') }}</span><input v-model="rule.value" type="text" /></label>
                                    <label class="check"><input v-model="rule.numeric" type="checkbox" />{{ t('portrayal.numeric') }}</label>
                                </template>
                                <label class="field"><span>{{ t('portrayal.fill') }}</span><input v-model="rule.color" type="color" /></label>
                            </div>
                            <button class="secondary-btn" @click="presentation.addRule"><Plus :size="14" />{{ t('portrayal.addRule') }}</button>
                        </section>
                    </template>
                    <section class="group panel-disclosure">
                        <h4 class="panel-surface-title">{{ t('portrayal.legend') }}</h4>
                        <div class="legend" :aria-label="t('portrayal.legend')">
                            <span v-for="item in presentation.legend.value" :key="item.id"><i :style="{ background: item.symbol.fillColor, borderColor: item.symbol.strokeColor }"></i>{{ item.id === 'single' ? t('portrayal.defaultLegend') : item.id === 'default' ? t('portrayal.otherLegend') : item.title }}</span>
                        </div>
                    </section>
                </div>
            </fieldset>

            <!-- ④ 反馈：紧贴动作条，语义色区分提示 / 错误 -->
            <p v-if="presentation.previewing.value" class="notice" role="status">{{ t('portrayal.previewing') }}</p>
            <p v-if="presentation.error.value" class="error" role="alert">{{ presentation.error.value.startsWith('portrayal.') ? t(presentation.error.value) : presentation.error.value }}</p>
            <p v-else-if="presentation.result.value?.status === 'applied' && !presentation.previewing.value" class="hint" role="status">{{ t('portrayal.applied') }}</p>
            <ul v-if="presentation.result.value?.diagnostics.length" class="diagnostics" :aria-label="t('portrayal.capability')"><li v-for="(item, index) in presentation.result.value.diagnostics" :key="index">{{ item.message }}</li></ul>

            <details v-if="!batch.enabled.value" class="panel-disclosure">
                <summary>{{ t('portrayal.styleFiles') }}</summary>
                <div class="tools-grid">
                    <button :disabled="presentation.busy.value" @click="presentation.reset('source')"><RotateCcw :size="13" />{{ t('portrayal.resetSource') }}</button>
                    <button :disabled="presentation.busy.value" @click="presentation.reset('default')">{{ t('portrayal.resetDefault') }}</button>
                    <button :disabled="presentation.busy.value" @click="presentation.exportStyle"><Download :size="13" />{{ t('portrayal.export') }}</button>
                    <label class="file-btn" :class="{ disabled: presentation.busy.value }"><Upload :size="13" />{{ t('portrayal.import') }}<input type="file" accept="application/json,.json" :disabled="presentation.busy.value" @change="presentation.importStyle" /></label>
                </div>
            </details>

            <!-- ⑤ 动作条：吸底，主操作在长表单里始终可见 -->
            <div class="action-bar">
                <button class="secondary-btn" :disabled="!presentation.canApply.value || batch.enabled.value" @click="presentation.previewStyle"><Eye :size="14" />{{ t('portrayal.preview') }}</button>
                <button class="apply-btn" :disabled="!presentation.canApply.value" :aria-busy="presentation.busy.value" @click="applyStyle"><Paintbrush :size="14" />{{ t('portrayal.apply') }}</button>
                <button class="ghost-btn" :disabled="presentation.busy.value" @click="presentation.cancel">{{ t('portrayal.cancel') }}</button>
            </div>
        </template>
    </div>
</template>

<script lang="ts" src="./TOCStyleTab.ts"></script>

<style scoped>
/* ============================================================
   TOC 样式编辑器 · 视觉层次说明（dev-conventions「视觉层次规范」）
   - 面板底色即 --bg-primary（白），因此分组容器不出投影、不出描边，
     一律用「弱底明度差 + 留白」分层；卡片类控件反白落在弱底上。
   - 圆角对齐既有原语：控件 8px（.panel-btn / .panel-input）、容器 12px（.panel-disclosure）。
   - 投影只消费 --shadow-float / --shadow-sm，不新开一套。
   - 语义态（focus / selected / error）保留描边与环，属可用性提示，例外允许。
   ============================================================ */

.style-panel { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 2px 2px 0; color: var(--toc-text-primary); font-size: var(--toc-font-sm); }
.style-panel svg { flex: none; }

.target-zone { display: flex; flex-direction: column; gap: 8px; }
.editor-body { display: flex; flex-direction: column; gap: 12px; border: 0; min-width: 0; margin: 0; padding: 0; }
.tab-pane { display: flex; flex-direction: column; gap: 12px; }
.section { display: flex; flex-direction: column; gap: 10px; }

/* 分组容器：复用 .panel-disclosure 的弱底配方，本地只补 flex 节奏 */
.group { display: flex; flex-direction: column; gap: 10px; }
.group > .panel-surface-title { margin: 0; }

/* ── 字段 ── */
.field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.field > span { color: var(--text-secondary); font-size: 11px; font-weight: 500; }
.field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 8px; }
.field-wide { grid-column: 1 / -1; }
.field input:not([type='range']):not([type='color']), .rule-heading input { width: 100%; min-width: 0; box-sizing: border-box; min-height: 32px; padding: 6px 9px; border: 1px solid var(--border-light); border-radius: 8px; background: var(--bg-primary); color: var(--text-primary); font: inherit; transition: border-color 0.15s ease; }
.field input:not([type='range']):not([type='color']):hover:not(:disabled), .rule-heading input:hover { border-color: rgba(var(--brand-primary-rgb), 0.45); }
.field input[type='color'] { width: 100%; max-width: 96px; height: 32px; padding: 3px; border: 1px solid var(--border-light); border-radius: 8px; background: var(--bg-primary); cursor: pointer; transition: border-color 0.15s ease; }
.field input[type='color']:hover { border-color: rgba(var(--brand-primary-rgb), 0.45); }
.field input[type='color']::-webkit-color-swatch-wrapper { padding: 0; }
.field input[type='color']::-webkit-color-swatch { border: 0; border-radius: 5px; }
.field input[type='range'] { width: 100%; height: 32px; margin: 0; accent-color: var(--brand-primary); cursor: pointer; }
.check { display: flex; align-items: center; gap: 8px; min-height: 32px; color: var(--text-secondary); cursor: pointer; }
.check input { flex: none; width: 16px; height: 16px; accent-color: var(--brand-primary); }

/* ── 符号模板卡：白面落在弱底分组上，选中才出环（静态克制、状态显影） ── */
.template-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.tpl-card { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 8px; border: 0; border-radius: 8px; background: var(--bg-primary); color: var(--text-primary); text-align: left; cursor: pointer; transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease; }
.tpl-card:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.35); }
.tpl-card.selected { background: rgba(var(--brand-primary-rgb), 0.06); box-shadow: 0 0 0 1.5px var(--brand-primary); }
.tpl-visual { position: relative; height: 38px; display: flex; align-items: center; justify-content: center; border-radius: 6px; overflow: hidden; background: var(--bg-secondary); }
.poly-chip { position: absolute; inset: 4px; border-radius: 4px; }
.pt-icon { position: relative; width: 26px; height: 26px; object-fit: contain; pointer-events: none; }
.line-strip { height: 0; border-top-width: 2.5px; border-radius: 2px; }
.tpl-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tpl-name { font-size: 12px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tpl-tag { font-size: 11px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ── 标注预设 chip：与模板卡同一套表面语言 ── */
.label-preset-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.label-preset-chip { display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 34px; padding: 6px 10px; border: 0; border-radius: 8px; background: var(--bg-primary); color: var(--text-primary); font-size: 12px; line-height: 1.35; text-align: left; cursor: pointer; transition: background-color 0.15s ease, box-shadow 0.15s ease; }
.label-preset-chip span { min-width: 0; overflow-wrap: anywhere; }
.label-preset-chip:hover:not(:disabled) { box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.35); }
.label-preset-chip.selected { background: rgba(var(--brand-primary-rgb), 0.06); color: var(--brand-accent-dark); box-shadow: 0 0 0 1.5px var(--brand-primary); }

/* ── 规则卡 ── */
.rule-card { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 8px; background: var(--bg-primary); }
.rule-heading { display: flex; gap: 6px; }
.icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 32px; flex: none; border: 0; border-radius: 8px; background: rgba(var(--shadow-rgb), 0.06); color: var(--text-secondary); cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease; }
.icon-btn:hover:not(:disabled) { background: rgba(var(--danger-rgb), 0.1); color: var(--danger-dark); }
.legend { display: flex; gap: 8px 14px; flex-wrap: wrap; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.legend i { display: inline-block; width: 16px; height: 12px; border: 1.5px solid; border-radius: 3px; }

/* ── 提示 / 状态：语义色区分，不再一律绿底 ── */
.hint, .notice, .error { margin: 0; overflow-wrap: anywhere; }
.hint { color: var(--text-secondary); font-size: 11.5px; line-height: 1.6; }
.notice, .error { padding: 8px 10px; border-radius: 8px; font-size: 12px; line-height: 1.55; }
.notice { background: rgba(var(--info-rgb), 0.08); color: var(--info-dark); }
.error { background: rgba(var(--danger-rgb), 0.08); color: var(--danger-dark); }
.diagnostics { margin: 0; padding-inline-start: 18px; color: var(--text-secondary); font-size: var(--fs-sm); line-height: 1.6; }

/* ── 按钮族 ── */
.secondary-btn, .ghost-btn, .apply-btn, .showcase-trigger, .tools-grid button, .file-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 0 12px; border: 0; border-radius: 8px; font: inherit; cursor: pointer; transition: background-color 0.15s ease, box-shadow 0.15s ease, color 0.15s ease, filter 0.15s ease, transform 0.15s ease; }
.secondary-btn { background: rgba(var(--shadow-rgb), 0.06); color: var(--text-primary); }
.secondary-btn:hover:not(:disabled) { background: rgba(var(--shadow-rgb), 0.1); }
.ghost-btn { background: transparent; color: var(--text-secondary); }
.ghost-btn:hover:not(:disabled) { background: rgba(var(--shadow-rgb), 0.06); color: var(--text-primary); }
.apply-btn { border-radius: 999px; background: var(--brand-gradient); color: var(--text-on-brand); font-weight: 600; box-shadow: var(--shadow-sm); }
.apply-btn:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
.showcase-trigger { background: rgba(var(--brand-primary-rgb), 0.1); color: var(--brand-accent-dark); font-weight: 600; }
.showcase-trigger:hover:not(:disabled) { background: rgba(var(--brand-primary-rgb), 0.16); }
.tools-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.tools-grid button, .file-btn { background: var(--bg-primary); color: var(--text-primary); font-size: var(--fs-sm); }
.tools-grid button:hover:not(:disabled), .file-btn:hover:not(.disabled) { background: rgba(var(--brand-primary-rgb), 0.08); }
.file-btn { position: relative; overflow: hidden; }
.file-btn input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }

/* ── 吸底动作条：长表单下主操作始终可见 ── */
.action-bar { position: sticky; bottom: 0; z-index: var(--z-local-sticky); display: flex; align-items: center; gap: 8px; padding: 12px 0 8px; background: var(--bg-primary); box-shadow: 0 -1px 0 rgba(var(--shadow-rgb), 0.12), 0 -16px 26px -14px rgba(var(--shadow-rgb), 0.55); }
.action-bar .apply-btn { flex: 1; }
.action-bar .secondary-btn, .action-bar .ghost-btn { flex: none; }

button:active:not(:disabled) { transform: translateY(0); }
button:focus-visible, input:focus-visible, .file-btn:focus-within, summary:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
button:disabled, fieldset:disabled, .disabled { opacity: 0.55; cursor: default; }

/* ── 移动端基线：判据用触屏能力，不用宽度断点（Force_command §3） ── */
@media (pointer: coarse) {
    .style-panel { min-width: 0; }
    .field-grid, .tools-grid { grid-template-columns: minmax(0, 1fr); }
    .secondary-btn, .ghost-btn, .apply-btn, .showcase-trigger, .tools-grid button, .file-btn, .icon-btn, .label-preset-chip, .panel-tab { min-height: 40px; }
    .template-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .tpl-card { min-height: 84px; padding: 10px 8px; }
    .field input:not([type='range']), .check { min-height: 40px; }
    .style-panel :deep(svg) { width: 18px; height: 18px; }
    .check input { min-height: 20px; width: 20px; height: 20px; }
}
@media (prefers-reduced-motion: reduce) { .style-panel button, .style-panel input { transition: none; } }
</style>
