/**
 * 影像矢量化色卡组与指定 RGB 直提规则编辑状态 composable。
 * 从 useGeorefVectorize.ts 拆出，保持主工作台状态机聚焦预检/执行/暂存复用。
 */
import { computed, ref, type Ref } from 'vue';
import type { GeorefVectorizeInspectResult } from '@/api/georef';
import { LAND_COVER_FIXED_PALETTE } from '../utils/georefPromptPresets';
import {
    buildLandCoverDirectRgbRules,
    mergeSwatchGroups,
    normalizeHexColor,
    parseRgbInput,
    splitColorFromGroup,
    type DirectRgbRule,
    type VectorizeSwatchGroup,
} from '../utils/georefVectorizeUtils';

export interface GeorefVectorizeRulesDeps {
    inspectResult: Ref<GeorefVectorizeInspectResult | null>;
    t: (key: string, params?: Record<string, any>) => string;
}

export function useGeorefVectorizeRules(deps: GeorefVectorizeRulesDeps) {
    const swatchGroups: Ref<VectorizeSwatchGroup[]> = ref([]);
    const directRgbRules: Ref<DirectRgbRule[]> = ref([]);
    let rgbRuleSeq = 0;

    const selectedSwatchCount = computed(
        () => swatchGroups.value.filter((group) => group.selected).length,
    );
    const selectedDirectRgbCount = computed(
        () => directRgbRules.value.filter((rule) => rule.selected).length,
    );

    const toggleSwatchSelected = (id: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, selected: !group.selected } : group,
        );
    };

    const selectAllSwatches = (): void => {
        swatchGroups.value = swatchGroups.value.map((group) => ({ ...group, selected: true }));
    };

    const clearAllSwatches = (): void => {
        swatchGroups.value = swatchGroups.value.map((group) => ({ ...group, selected: false }));
    };

    const updateSwatchClassCn = (id: string, value: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, classCn: value } : group,
        );
    };

    const updateSwatchClassId = (id: string, value: string): void => {
        swatchGroups.value = swatchGroups.value.map((group) =>
            group.id === id ? { ...group, classId: value } : group,
        );
    };

    const mergeGroupInto = (sourceId: string, targetId: string): void => {
        if (!targetId || sourceId === targetId) return;
        swatchGroups.value = mergeSwatchGroups(swatchGroups.value, sourceId, targetId);
    };

    const splitSwatchColor = (groupId: string, hex: string): void => {
        swatchGroups.value = splitColorFromGroup(
            swatchGroups.value,
            groupId,
            hex,
            deps.t('georef.vectorizeClassPrefix'),
        );
    };

    const applyLandCoverRgbPreset = (): void => {
        directRgbRules.value = buildLandCoverDirectRgbRules(deps.t);
    };

    const importPaletteToDirectRgb = (): void => {
        const palette = deps.inspectResult.value?.palette || [];
        if (!palette.length) return;
        directRgbRules.value = palette.map((item, idx) => ({
            id: `rgb_p_${++rgbRuleSeq}_${normalizeHexColor(item.hex).slice(1)}`,
            selected: palette.length === 1 ? true : idx > 0,
            classId: `class_${idx + 1}`,
            classCn: `${deps.t('georef.vectorizeClassPrefix')} ${idx + 1}`,
            hex: normalizeHexColor(item.hex),
        }));
    };

    const addDirectRgbRule = (): void => {
        const idx = directRgbRules.value.length + 1;
        directRgbRules.value = [
            ...directRgbRules.value,
            {
                id: `rgb_u_${++rgbRuleSeq}`,
                selected: true,
                classId: `class_${idx}`,
                classCn: `${deps.t('georef.vectorizeClassPrefix')} ${idx}`,
                hex: LAND_COVER_FIXED_PALETTE[1].hex,
            },
        ];
    };

    const removeDirectRgbRule = (id: string): void => {
        directRgbRules.value = directRgbRules.value.filter((item) => item.id !== id);
    };

    const toggleDirectRgbRule = (id: string): void => {
        directRgbRules.value = directRgbRules.value.map((item) =>
            item.id === id ? { ...item, selected: !item.selected } : item,
        );
    };

    const updateDirectRgbRule = (
        id: string,
        patch: Partial<Pick<DirectRgbRule, 'classId' | 'classCn' | 'hex'>>,
    ): void => {
        directRgbRules.value = directRgbRules.value.map((item) => {
            if (item.id !== id) return item;
            const nextHex = patch.hex !== undefined
                ? parseRgbInput(patch.hex) ?? item.hex
                : item.hex;
            return {
                ...item,
                ...(patch.classId !== undefined ? { classId: patch.classId } : {}),
                ...(patch.classCn !== undefined ? { classCn: patch.classCn } : {}),
                hex: nextHex,
            };
        });
    };

    return {
        swatchGroups,
        selectedSwatchCount,
        directRgbRules,
        selectedDirectRgbCount,
        toggleSwatchSelected,
        selectAllSwatches,
        clearAllSwatches,
        updateSwatchClassCn,
        updateSwatchClassId,
        mergeGroupInto,
        splitSwatchColor,
        applyLandCoverRgbPreset,
        importPaletteToDirectRgb,
        addDirectRgbRule,
        removeDirectRgbRule,
        toggleDirectRgbRule,
        updateDirectRgbRule,
    };
}
