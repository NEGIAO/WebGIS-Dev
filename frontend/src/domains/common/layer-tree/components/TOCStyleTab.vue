<template>
    <div class="style-panel">
        <!-- ① 目标编辑卡：与图层/绘制/下载统一的玻璃白卡，常驻顶部 -->
        <section class="style-card target-card">
            <div class="style-card-head">
                <div class="style-card-title">
                    <span class="style-head-icon" aria-hidden="true">
                        <Paintbrush :size="14" :stroke-width="2" />
                    </span>
                    <span>{{ t('portrayal.target') }}</span>
                </div>
                <button
                    type="button"
                    class="showcase-pill"
                    @click="openShowcase"
                >
                    <Sparkles :size="12" aria-hidden="true" />
                    <span>{{ t('portrayal.showcaseTrigger') }}</span>
                </button>
            </div>

            <ThemedSelect
                v-model="selectedEditLayerId"
                :disabled="!editableLayers.length || presentation.busy.value || batch.enabled.value"
                :options="editableLayers.map((layer: any) => ({ value: layer.id, label: layer.name }))"
                searchable
                :aria-label="t('portrayal.target')"
            />

            <p v-if="!editableLayers.length" class="notice" role="status">{{ t('portrayal.noEditableLayers') }}</p>
            <label v-if="batch.availableCount.value > 1" class="check">
                <input v-model="batch.enabled.value" type="checkbox" :disabled="presentation.busy.value" />{{ t('portrayal.batchEdit', { count: batch.availableCount.value }) }}
            </label>
            <div v-if="batch.enabled.value" class="section">
                <p class="hint">{{ t('portrayal.batchHint') }}</p>
                <AccordionCard
                    v-if="batch.mixedFields.value.length"
                    :title="t('portrayal.mixedValues')"
                    :default-open="false"
                    variant="soft"
                >
                    <template #badge>
                        <span class="acc-status-pill">{{ batch.mixedFields.value.length }}</span>
                    </template>
                    <p class="hint">{{ t('portrayal.mixedHint') }}</p>
                    <label v-for="field in batch.mixedFields.value" :key="field.path" class="check">
                        <input :checked="batch.forcedFields.value.includes(field.path)" type="checkbox" :disabled="presentation.busy.value" @change="batch.forceField(field.path)" />{{ mixedFieldLabel(field) }}
                    </label>
                </AccordionCard>
                <ul v-if="batch.outcomes.value.length" class="diagnostics" role="status">
                    <li v-for="outcome in batch.outcomes.value" :key="outcome.id">{{ editableLayers.find((layer) => layer.id === outcome.id)?.name ?? outcome.id }}: {{ outcome.result.success ? t('portrayal.applied') : outcome.result.message || outcome.result.code }}</li>
                </ul>
            </div>
            <p v-if="!presentation.snapshot.value && editableLayers.length" class="notice" role="status">{{ t('portrayal.unavailable') }}</p>
        </section>

        <p v-if="!presentation.snapshot.value && presentation.error.value" class="error" role="alert">{{ presentation.error.value.startsWith('portrayal.') ? t(presentation.error.value) : presentation.error.value }}</p>
        <PortrayalShowcasePanel v-model:open="showcaseOpen" />

        <!-- ② 主编辑卡：直接紧跟目标卡，把高频操作（模板/标注/规则）留在首屏 -->
        <template v-if="presentation.snapshot.value">
            <section class="style-card editor-card">
                <div class="style-tabs" role="tablist" :aria-label="t('layer.styleEdit')">
                    <button
                        v-for="item in tabs"
                        :key="item.value"
                        type="button"
                        role="tab"
                        class="style-tab"
                        :aria-selected="presentation.tab.value === item.value"
                        :disabled="item.disabled"
                        :class="{ active: presentation.tab.value === item.value }"
                        @click="presentation.tab.value = item.value"
                    >
                        <component :is="item.icon" :size="13" :stroke-width="2" />
                        <span>{{ item.label }}</span>
                    </button>
                </div>

                <fieldset :disabled="presentation.busy.value" class="editor-body">
                    <!-- 符号：来源策略 + 9 套复合模板常开，面/线/点精调默认折叠带实时摘要 -->
                    <div v-show="presentation.tab.value === 'symbol'" class="tab-pane" :inert="presentation.capabilities.value?.symbol.support === 'unsupported'">
                        <p v-if="presentation.capabilities.value?.symbol.support === 'unsupported'" class="hint">{{ t('portrayal.labelsOnly') }}</p>
                        <label v-if="!presentation.featureId.value" class="field">
                            <span>{{ t('portrayal.sourcePolicy') }}</span>
                            <ThemedSelect v-model="presentation.sourcePolicy.value" :options="sourceOptions" :aria-label="t('portrayal.sourcePolicy')" />
                        </label>

                        <section class="group">
                            <div class="group-head">
                                <h4 class="group-title">{{ t('portrayal.groupTemplates') }}</h4>
                                <span v-if="selectedTemplateId" class="acc-status-pill active">{{ symbolCards.find((c) => c.template.id === selectedTemplateId)?.template.name }}</span>
                            </div>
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
                                                backgroundColor: card.polyFillCss,
                                                backgroundImage: card.polyPatternCss,
                                                backgroundSize: card.polyPatternSize,
                                                borderStyle: card.polyDashCss,
                                                borderWidth: `${card.polyStrokeWidth}px`,
                                                borderColor: card.polyStrokeCss,
                                                boxShadow: card.polyCasingCss,
                                            }"
                                        ></span>
                                        <img v-if="card.iconUrl" class="pt-icon" :src="card.iconUrl" :alt="card.template.name" />
                                    </div>
                                    <div class="line-track">
                                        <div
                                            class="line-strip"
                                            :style="{
                                                borderTopWidth: `${card.polyStrokeWidth}px`,
                                                borderTopStyle: card.polyDashCss,
                                                borderTopColor: card.polyStrokeCss,
                                                boxShadow: card.polyCasingCss,
                                            }"
                                        ></div>
                                    </div>
                                    <div class="tpl-meta">
                                        <span class="tpl-name">{{ card.template.name }}</span>
                                        <span class="tpl-tag">{{ card.tagLabel }}</span>
                                    </div>
                                </button>
                            </div>
                        </section>

                    <AccordionCard
                        :title="t('portrayal.groupPolygon')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill">
                                <i class="acc-swatch" :style="{ backgroundColor: styleForm.fillColor }"></i>
                                {{ Math.round(styleForm.fillOpacityPct) }}%
                            </span>
                        </template>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.fill') }}</span><input v-model="styleForm.fillColor" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.fillPattern') }}</span><ThemedSelect v-model="styleForm.fillPattern" :options="patternOptions" :disabled="presentation.capabilities.value?.fillPattern.support === 'unsupported'" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.fillOpacity') }} · {{ styleForm.fillOpacityPct }}%</span><input v-model.number="styleForm.fillOpacityPct" type="range" min="0" max="100" /></label>
                        </div>
                    </AccordionCard>

                    <AccordionCard
                        :title="t('portrayal.groupLine')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill">
                                <i class="acc-swatch" :style="{ backgroundColor: styleForm.strokeColor }"></i>
                                {{ styleForm.strokeWidth }}px
                            </span>
                        </template>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.stroke') }}</span><input v-model="styleForm.strokeColor" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.lineDash') }}</span><ThemedSelect v-model="styleForm.lineDash" :options="dashOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.width') }} (px)</span><input v-model.number="styleForm.strokeWidth" type="number" min="0" max="64" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.casingWidth') }} (px)</span><input v-model.number="styleForm.casingWidth" type="number" min="0" max="32" step="0.5" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.casing') }}</span><input v-model="styleForm.casingColor" type="color" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.strokeOpacity') }} · {{ styleForm.strokeOpacityPct }}%</span><input v-model.number="styleForm.strokeOpacityPct" type="range" min="0" max="100" /></label>
                        </div>
                    </AccordionCard>

                    <AccordionCard
                        :title="t('portrayal.groupPoint')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill">{{ styleForm.pointRadius }}px</span>
                        </template>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.shape') }}</span><ThemedSelect v-model="styleForm.pointShape" :options="shapeOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.radius') }} (px)</span><input v-model.number="styleForm.pointRadius" type="number" min="0" max="128" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.rotation') }} (°)</span><input v-model.number="styleForm.rotation" type="number" min="-360" max="360" /></label>
                            <label v-if="styleForm.iconUrl" class="field"><span>{{ t('portrayal.iconSize') }} (px)</span><input v-model.number="styleForm.iconSize" type="number" min="1" max="256" /></label>
                            <label class="field field-wide"><span>{{ t('portrayal.icon') }}</span><input v-model.trim="styleForm.iconUrl" type="text" placeholder="https://…" /></label>
                        </div>
                    </AccordionCard>
                </div>

                <!-- 标注：内容 / 文字 / 底板位置 / 显示规则四组，避免二十余项平铺 -->
                <div v-show="presentation.tab.value === 'label'" class="tab-pane">
                    <section class="group">
                        <h4 class="group-title">{{ t('portrayal.groupContent') }}</h4>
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

                    <AccordionCard
                        :title="t('portrayal.groupText')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill">{{ activeFontShortName }} · {{ labelForm.fontSize }}px</span>
                        </template>
                        <div class="field-grid">
                            <label class="field field-wide"><span>{{ t('portrayal.fontFamily') }}</span><ThemedSelect v-model="labelForm.fontFamily" :options="fontOptions" :aria-label="t('portrayal.fontFamily')" /></label>
                            <label class="field"><span>{{ t('portrayal.fontSize') }} (px)</span><input v-model.number="labelForm.fontSize" type="number" min="6" max="96" /></label>
                            <label class="field"><span>{{ t('portrayal.haloWidth') }} (px)</span><input v-model.number="labelForm.haloWidth" type="number" min="0" max="16" step="0.5" /></label>
                            <label class="field"><span>{{ t('portrayal.textColor') }}</span><input v-model="labelForm.color" type="color" /></label>
                            <label class="field"><span>{{ t('portrayal.haloColor') }}</span><input v-model="labelForm.haloColor" type="color" /></label>
                            <label class="check field-wide"><input :checked="labelForm.fontWeight === 'bold'" type="checkbox" @change="setFontWeight" />{{ t('portrayal.bold') }}</label>
                        </div>
                    </AccordionCard>

                    <AccordionCard
                        :title="t('portrayal.groupPlate')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill" :class="{ active: labelForm.backgroundEnabled }">
                                {{ labelForm.backgroundEnabled ? t('portrayal.background') : 'OFF' }}
                            </span>
                        </template>
                        <label class="check"><input v-model="labelForm.backgroundEnabled" type="checkbox" />{{ t('portrayal.background') }}</label>
                        <label v-if="labelForm.backgroundEnabled" class="field"><span>{{ t('portrayal.backgroundColor') }}</span><input v-model="labelForm.backgroundColor" type="text" placeholder="rgba(255,255,255,0.88)" /></label>
                        <div class="field-grid">
                            <label class="field"><span>{{ t('portrayal.padding') }} (px)</span><input v-model.number="labelForm.padding" type="number" min="0" max="64" /></label>
                            <label class="field"><span>{{ t('portrayal.placementLabel') }}</span><ThemedSelect v-model="labelForm.placement" :options="placementOptions" /></label>
                            <label class="field"><span>{{ t('portrayal.offsetX') }} (px)</span><input v-model.number="labelForm.offsetX" type="number" min="-1024" max="1024" /></label>
                            <label class="field"><span>{{ t('portrayal.offsetY') }} (px)</span><input v-model.number="labelForm.offsetY" type="number" min="-1024" max="1024" /></label>
                            <label v-if="labelForm.placement === 'line'" class="field field-wide"><span>{{ t('portrayal.repeat') }} (px)</span><input v-model.number="labelForm.repeat" type="number" min="0" max="10000" /></label>
                        </div>
                    </AccordionCard>

                    <AccordionCard
                        :title="t('portrayal.groupVisibility')"
                        :default-open="false"
                        variant="soft"
                    >
                        <template #badge>
                            <span class="acc-status-pill">{{ labelForm.maxLabels }}</span>
                        </template>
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
                    </AccordionCard>
                </div>

                <!-- 分类与规则：渲染器选择在外，规则列表与图例各自成组 -->
                <div v-show="presentation.tab.value === 'rules'" class="tab-pane">
                    <label class="field">
                        <span>{{ t('portrayal.rules') }}</span>
                        <ThemedSelect v-model="presentation.rendererType.value" :options="rendererOptions" :disabled="!!presentation.featureId.value || presentation.capabilities.value?.rules.support === 'unsupported'" />
                    </label>
                    <template v-if="presentation.rendererType.value !== 'single' && !presentation.featureId.value">
                        <label class="field"><span>{{ t('portrayal.classifyField') }}</span><ThemedSelect v-if="presentation.fields.value.length" v-model="presentation.rendererField.value" :options="fieldOptions" searchable /><input v-else v-model.trim="presentation.rendererField.value" type="text" /></label>
                        <section class="group">
                            <h4 class="group-title">{{ t('portrayal.groupRuleList') }}</h4>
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
                    <section class="group">
                        <h4 class="group-title">{{ t('portrayal.legend') }}</h4>
                        <div class="legend" :aria-label="t('portrayal.legend')">
                            <span v-for="item in presentation.legend.value" :key="item.id"><i :style="{ background: item.symbol.fillColor, borderColor: item.symbol.strokeColor }"></i>{{ item.id === 'single' ? t('portrayal.defaultLegend') : item.id === 'default' ? t('portrayal.otherLegend') : item.title }}</span>
                        </div>
                    </section>
                </div>
            </fieldset>
            </section>

            <!-- ③ 反馈：紧贴动作条上方 -->
            <p v-if="presentation.previewing.value" class="notice" role="status">{{ t('portrayal.previewing') }}</p>
            <p v-if="presentation.error.value" class="error" role="alert">{{ presentation.error.value.startsWith('portrayal.') ? t(presentation.error.value) : presentation.error.value }}</p>
            <p v-else-if="presentation.result.value?.status === 'applied' && !presentation.previewing.value" class="hint ok-hint" role="status">{{ t('portrayal.applied') }}</p>
            <ul v-if="presentation.result.value?.diagnostics.length" class="diagnostics" :aria-label="t('portrayal.capability')"><li v-for="(item, index) in presentation.result.value.diagnostics" :key="index">{{ item.message }}</li></ul>

            <!-- ④ 低频进阶区：统一采用玻璃白卡 AccordionCard，默认折叠不占首屏 -->
            <AccordionCard
                v-if="!batch.enabled.value"
                :title="t('portrayal.featureId')"
                :default-open="false"
                variant="card"
            >
                <template #icon>
                    <Layers :size="14" :stroke-width="2" />
                </template>
                <template v-if="presentation.featureId.value" #badge>
                    <span class="acc-status-pill active">{{ presentation.featureId.value }}</span>
                </template>
                <label class="field">
                    <input v-model.lazy.trim="presentation.featureId.value" type="text" :disabled="presentation.busy.value" :placeholder="t('portrayal.featureId')" />
                    <small class="hint">{{ t('portrayal.featureHint') }}</small>
                </label>
            </AccordionCard>

            <AccordionCard
                v-if="!batch.enabled.value"
                :title="t('portrayal.styleFiles')"
                :default-open="false"
                variant="card"
            >
                <template #icon>
                    <Download :size="14" :stroke-width="2" />
                </template>
                <div class="tools-grid">
                    <button type="button" :disabled="presentation.busy.value" @click="presentation.reset('source')"><RotateCcw :size="13" />{{ t('portrayal.resetSource') }}</button>
                    <button type="button" :disabled="presentation.busy.value" @click="presentation.reset('default')">{{ t('portrayal.resetDefault') }}</button>
                    <button type="button" :disabled="presentation.busy.value" @click="presentation.exportStyle"><Download :size="13" />{{ t('portrayal.export') }}</button>
                    <label class="file-btn" :class="{ disabled: presentation.busy.value }"><Upload :size="13" />{{ t('portrayal.import') }}<input type="file" accept="application/json,.json" :disabled="presentation.busy.value" @change="presentation.importStyle" /></label>
                </div>
            </AccordionCard>

            <!-- ⑤ 吸底动作坞：柔和玻璃浮层，与卡片语言一致 -->
            <div class="action-bar">
                <button type="button" class="secondary-btn" :disabled="!presentation.canApply.value || batch.enabled.value" @click="presentation.previewStyle"><Eye :size="14" />{{ t('portrayal.preview') }}</button>
                <button type="button" class="apply-btn" :disabled="!presentation.canApply.value" :aria-busy="presentation.busy.value" @click="applyStyle"><Paintbrush :size="14" />{{ t('portrayal.apply') }}</button>
                <button type="button" class="ghost-btn" :disabled="presentation.busy.value" @click="presentation.cancel">{{ t('portrayal.cancel') }}</button>
            </div>
        </template>

        <!-- ⑤ 全局低频工具：项目文件 / 独立注记（未选中图层也可访问） -->
        <AccordionCard
            :title="t('portrayal.projectTools')"
            :default-open="false"
            variant="card"
        >
            <template #icon>
                <Palette :size="14" :stroke-width="2" />
            </template>
            <div class="tools-grid">
                <button type="button" :disabled="presentation.busy.value" @click="presentation.exportProject"><Download :size="13" />{{ t('portrayal.exportProject') }}</button>
                <label class="file-btn" :class="{ disabled: presentation.busy.value }"><Upload :size="13" />{{ t('portrayal.importProject') }}<input type="file" accept="application/json,.json" :disabled="presentation.busy.value" @change="presentation.importProject" /></label>
            </div>
        </AccordionCard>

        <AccordionCard
            :title="t('portrayal.annotation')"
            :default-open="false"
            variant="card"
        >
            <template #icon>
                <Plus :size="14" :stroke-width="2" />
            </template>
            <div class="section">
                <label class="field"><span>{{ t('portrayal.text') }}</span><input v-model="presentation.annotationText.value" type="text" maxlength="4096" /></label>
                <div class="field-grid">
                    <label class="field"><span>{{ t('portrayal.longitude') }}</span><input v-model.number="presentation.annotationLon.value" type="number" min="-180" max="180" step="any" /></label>
                    <label class="field"><span>{{ t('portrayal.latitude') }}</span><input v-model.number="presentation.annotationLat.value" type="number" min="-90" max="90" step="any" /></label>
                </div>
                <button type="button" class="secondary-btn" :disabled="presentation.busy.value || !presentation.annotationText.value.trim()" @click="presentation.addAnnotation"><Plus :size="14" />{{ t('portrayal.addAnnotation') }}</button>
            </div>
        </AccordionCard>
    </div>
</template>

<script lang="ts" src="./TOCStyleTab.ts"></script>

<style scoped>
/* ============================================================
   TOC 样式编辑器 · 与图层/绘制/下载页签完全统一的玻璃白卡设计语言
   - 顶层容器使用统一 .style-card（12px 圆角 / 半透玻璃白 / 轻柔投影）
   - 内嵌精调分组复用 AccordionCard（variant="soft"）带实时状态摘要胶囊
   - 吸底动作坞采用悬浮玻璃条，去除厚重暗影
   ============================================================ */

.style-panel { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 0; color: var(--toc-text-primary); font-size: var(--toc-font-sm); }
.style-panel svg { flex: none; }

/* ── 统一玻璃白卡（与 Upload / Shared / Draw 卡片同源） ── */
.style-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border: 1px solid rgba(153, 195, 170, 0.34);
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.82);
    backdrop-filter: blur(10px);
    box-shadow: 0 6px 18px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.09);
    min-width: 0;
}

.style-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
}

.style-card-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 700;
    color: var(--toc-card-title-dark, var(--text-primary));
    min-width: 0;
}

.style-head-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    color: var(--brand-primary-dark);
    background: rgba(var(--brand-primary-rgb), 0.12);
    flex: none;
}

.showcase-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    min-height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: 999px;
    background: rgba(var(--brand-primary-rgb), 0.10);
    color: var(--brand-primary-dark);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, transform 0.15s ease;
}

.showcase-pill:hover:not(:disabled) {
    background: rgba(var(--brand-primary-rgb), 0.18);
    transform: translateY(-1px);
}

/* ── 主编辑器三分段切换器：柔和胶囊轨道 + 浮起白面选中态 ── */
.style-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    padding: 4px;
    border-radius: 10px;
    background: rgba(var(--shadow-rgb, 20, 45, 25), 0.048);
}

.style-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 0;
    min-height: 30px;
    padding: 0 8px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.style-tab:hover:not(:disabled):not(.active) {
    color: var(--text-primary);
    background: rgba(255, 255, 255, 0.5);
}

.style-tab.active {
    background: var(--bg-primary);
    color: var(--brand-primary-dark);
    box-shadow: 0 1px 4px rgba(var(--shadow-rgb, 20, 45, 25), 0.12);
}

.editor-body { display: flex; flex-direction: column; gap: 10px; border: 0; min-width: 0; margin: 0; padding: 0; }
.tab-pane { display: flex; flex-direction: column; gap: 10px; }
.section { display: flex; flex-direction: column; gap: 10px; }

.group { display: flex; flex-direction: column; gap: 8px; }
.group-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.group-title { margin: 0; font-size: 11.5px; font-weight: 700; color: var(--text-secondary); letter-spacing: 0.02em; }
.acc-status-pill { display: inline-flex; align-items: center; gap: 5px; max-width: 130px; padding: 2px 7px; border-radius: 999px; background: rgba(var(--shadow-rgb), 0.06); color: var(--text-secondary); font-size: 10.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.acc-status-pill.active { background: rgba(var(--brand-primary-rgb), 0.14); color: var(--brand-primary-dark); }
.acc-swatch { display: inline-block; width: 9px; height: 9px; border-radius: 50%; flex: none; box-shadow: inset 0 0 0 1px rgba(var(--shadow-rgb), 0.2); }

/* ── 字段 ── */
.field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.field > span { color: var(--text-secondary); font-size: 11px; font-weight: 600; }
.field-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 8px; }
.field-wide { grid-column: 1 / -1; }
.field input:not([type='range']):not([type='color']), .rule-heading input { width: 100%; min-width: 0; box-sizing: border-box; min-height: 32px; padding: 6px 9px; border: 1px solid var(--border-light); border-radius: 8px; background: var(--bg-primary); color: var(--text-primary); font: inherit; font-size: 12px; transition: border-color 0.15s ease, box-shadow 0.15s ease; }
.field input:not([type='range']):not([type='color']):hover:not(:disabled), .rule-heading input:hover { border-color: rgba(var(--brand-primary-rgb), 0.45); }
.field input:not([type='range']):not([type='color']):focus, .rule-heading input:focus { outline: none; border-color: var(--brand-primary); box-shadow: 0 0 0 2px rgba(var(--brand-primary-rgb), 0.14); }
.field input[type='color'] { width: 100%; height: 32px; padding: 3px; border: 1px solid var(--border-light); border-radius: 8px; background: var(--bg-primary); cursor: pointer; transition: border-color 0.15s ease; }
.field input[type='color']:hover { border-color: rgba(var(--brand-primary-rgb), 0.45); }
.field input[type='color']::-webkit-color-swatch-wrapper { padding: 0; }
.field input[type='color']::-webkit-color-swatch { border: 0; border-radius: 5px; }
.field input[type='range'] { width: 100%; height: 28px; margin: 0; accent-color: var(--brand-primary); cursor: pointer; }
.check { display: flex; align-items: center; gap: 8px; min-height: 28px; color: var(--text-secondary); font-size: 12px; cursor: pointer; }
.check input { flex: none; width: 15px; height: 15px; accent-color: var(--brand-primary); }

/* ── 符号模板卡：在主白卡上用柔和浅灰托盘衬出卡片 ── */
.template-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; padding: 7px; border-radius: 10px; background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032); }
.tpl-card { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 7px; border: 0; border-radius: 8px; background: var(--bg-primary); color: var(--text-primary); text-align: left; cursor: pointer; box-shadow: 0 1px 3px rgba(var(--shadow-rgb), 0.05); transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease; }
.tpl-card:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 0 0 1px rgba(var(--brand-primary-rgb), 0.35), 0 4px 10px -4px rgba(var(--shadow-rgb), 0.12); }
.tpl-card.selected { background: rgba(var(--brand-primary-rgb), 0.07); box-shadow: 0 0 0 1.5px var(--brand-primary), 0 4px 12px -4px rgba(var(--brand-primary-rgb), 0.25); }
.tpl-visual { position: relative; height: 42px; display: flex; align-items: center; justify-content: center; border-radius: 6px; overflow: hidden; background-color: var(--bg-secondary); background-image: linear-gradient(to right, rgba(var(--shadow-rgb), 0.055) 1px, transparent 1px), linear-gradient(to bottom, rgba(var(--shadow-rgb), 0.055) 1px, transparent 1px); background-size: 8px 8px; }
.poly-chip { position: absolute; inset: 4px; box-sizing: border-box; border-radius: 5px; }
.pt-icon { position: relative; width: 25px; height: 25px; object-fit: contain; pointer-events: none; filter: drop-shadow(0 2px 3px rgba(var(--shadow-rgb), 0.28)); }
.line-track { display: flex; align-items: center; height: 8px; padding: 0 2px; border-radius: 999px; background: rgba(var(--shadow-rgb), 0.04); }
.line-strip { width: 100%; height: 0; border-top-width: 1px; border-radius: 2px; }
.tpl-meta { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.tpl-name { font-size: 11.5px; font-weight: 600; letter-spacing: 0.01em; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tpl-tag { font-size: 10px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ── 标注预设 chip：与模板卡同源视觉语言 ── */
.label-preset-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
.label-preset-chip { display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 34px; padding: 6px 9px; border: 0; border-radius: 8px; background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04); color: var(--text-primary); font-size: 11.5px; font-weight: 500; line-height: 1.3; text-align: left; cursor: pointer; transition: background-color 0.15s ease, box-shadow 0.15s ease; }
.label-preset-chip span { min-width: 0; overflow-wrap: anywhere; }
.label-preset-chip:hover:not(:disabled) { background: rgba(var(--brand-primary-rgb), 0.08); }
.label-preset-chip.selected { background: rgba(var(--brand-primary-rgb), 0.10); color: var(--brand-primary-dark); font-weight: 600; box-shadow: 0 0 0 1.5px var(--brand-primary); }

/* ── 规则卡 & 图例 ── */
.rule-card { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 9px; background: rgba(var(--shadow-rgb, 20, 45, 25), 0.036); }
.rule-heading { display: flex; gap: 6px; }
.icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 32px; flex: none; border: 0; border-radius: 8px; background: rgba(var(--shadow-rgb), 0.06); color: var(--text-secondary); cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease; }
.icon-btn:hover:not(:disabled) { background: rgba(var(--danger-rgb), 0.1); color: var(--danger-dark); }
.legend { display: flex; gap: 6px 12px; flex-wrap: wrap; padding: 8px 10px; border-radius: 9px; background: rgba(var(--shadow-rgb, 20, 45, 25), 0.032); }
.legend span { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-secondary); }
.legend i { display: inline-block; width: 14px; height: 11px; border: 1.5px solid; border-radius: 3px; }

/* ── 提示 / 状态 ── */
.hint, .notice, .error { margin: 0; overflow-wrap: anywhere; }
.hint { color: var(--text-secondary); font-size: 11px; line-height: 1.5; }
.ok-hint { padding: 6px 10px; border-radius: 8px; background: rgba(var(--brand-primary-rgb), 0.09); color: var(--brand-primary-dark); font-weight: 600; }
.notice, .error { padding: 8px 10px; border-radius: 9px; font-size: 11.5px; line-height: 1.5; }
.notice { background: rgba(var(--info-rgb), 0.08); color: var(--info-dark); }
.error { background: rgba(var(--danger-rgb), 0.08); color: var(--danger-dark); }
.diagnostics { margin: 0; padding-inline-start: 18px; color: var(--text-secondary); font-size: 11.5px; line-height: 1.55; }

/* ── 按钮族 ── */
.secondary-btn, .ghost-btn, .apply-btn, .tools-grid button, .file-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-height: 32px; padding: 0 11px; border: 0; border-radius: 8px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, box-shadow 0.15s ease, color 0.15s ease, filter 0.15s ease, transform 0.15s ease; }
.secondary-btn { background: rgba(var(--shadow-rgb), 0.06); color: var(--text-primary); }
.secondary-btn:hover:not(:disabled) { background: rgba(var(--shadow-rgb), 0.1); }
.ghost-btn { background: transparent; color: var(--text-secondary); }
.ghost-btn:hover:not(:disabled) { background: rgba(var(--shadow-rgb), 0.06); color: var(--text-primary); }
.apply-btn { border-radius: 999px; background: var(--brand-gradient); color: var(--text-on-brand); box-shadow: 0 2px 8px -2px rgba(var(--brand-primary-rgb), 0.42); }
.apply-btn:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
.tools-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
.tools-grid button, .file-btn { background: rgba(var(--shadow-rgb, 20, 45, 25), 0.04); color: var(--text-primary); font-size: 11.5px; }
.tools-grid button:hover:not(:disabled), .file-btn:hover:not(.disabled) { background: rgba(var(--brand-primary-rgb), 0.10); color: var(--brand-primary-dark); }
.file-btn { position: relative; overflow: hidden; }
.file-btn input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }

/* ── 悬浮吸底动作坞：柔和玻璃浮层，彻底告别生硬黑影 ── */
.action-bar {
    position: sticky;
    bottom: 0;
    z-index: var(--z-local-sticky);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 9px 10px;
    border: 1px solid rgba(153, 195, 170, 0.34);
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.92);
    backdrop-filter: blur(12px);
    box-shadow: 0 8px 22px -6px rgba(var(--shadow-rgb, 20, 45, 25), 0.16);
}
.action-bar .apply-btn { flex: 1; }
.action-bar .secondary-btn, .action-bar .ghost-btn { flex: none; }

button:active:not(:disabled) { transform: translateY(0); }
button:focus-visible, input:focus-visible, .file-btn:focus-within { outline: 2px solid var(--brand-primary); outline-offset: 2px; }
button:disabled, fieldset:disabled, .disabled { opacity: 0.55; cursor: default; }

/* ── 触屏基线 ── */
@media (pointer: coarse) {
    .field-grid, .tools-grid { grid-template-columns: minmax(0, 1fr); }
    .secondary-btn, .ghost-btn, .apply-btn, .tools-grid button, .file-btn, .icon-btn, .label-preset-chip, .style-tab, .showcase-pill { min-height: 40px; }
    .tpl-card { min-height: 82px; padding: 9px 7px; }
    .field input:not([type='range']), .check { min-height: 40px; }
    .check input { min-height: 20px; width: 20px; height: 20px; }
}
@media (prefers-reduced-motion: reduce) {
    .style-panel button,
    .style-panel input { transition: none; }
}
</style>
