/** OpenLayers KML 样式编译与批量应用；解析与可移植定义由 common 提供，样式由统一编译器产出。 */
import { Icon, Style } from 'ol/style';
import { useMessage } from '@common/shell/useMessage';
import { createStyleDocument, getPreset, resolvePresentation } from '@common/portrayal';
import { compileOlGeometry, compileOlLabel, extractOlSourcePresentation } from '@ol/services/portrayal/olPresentationCompiler';
import { extractKmlStyleDefinitions, extractPlacemarkStyle, normalizeStyleUrl, stripKmlDefaultNamespace, kmlStyleToPresentation } from '@common/data-import/parsers/kmlStyleParser';

/** 验证导入 KML 图标资源，只接受浏览器图像协议或图片路径。 */
function isLikelyIconHref(rawValue: any) {
    const value = String(rawValue || '').trim();
    if (!value) return false;
    if (/^data:image\//i.test(value)) return true;
    if (/^blob:/i.test(value)) return true;
    if (/^https?:\/\//i.test(value)) return true;
    if (/[/\\]/.test(value) && /\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?)$/i.test(value)) return true;
    if (/\.(png|jpe?g|gif|webp|bmp|svg|ico|tiff?)$/i.test(value)) return true;
    return false;
}

/**
 * 将 KML 样式定义转换为 OpenLayers Style 对象
 * 支持多边形（填充+描边）、线（描边）、点（圆形）的可视化
 *
 * @param {object} styleDef - KML 样式定义
 * @param {object} options - 转换选项
 *   - {string} featureGeometry - 几何类型（'Polygon', 'LineString', 'Point'）
 *   - {object} defaultFill - 默认填充配置
 *   - {object} defaultStroke - 默认描边配置
 * @returns {Style|null} OpenLayers Style 对象或 null
 */
export function convertKmlStyleToOlStyle(styleDef: any, options: any = {}) {
    if (!styleDef) return null;

    const {
        featureGeometry = 'Polygon',
        defaultFill = { color: 'white' },
        defaultStroke = { color: 'white', width: 1 },
        name = '',
    } = options;

    try {
        const isPolygonLike = ['Polygon', 'MultiPolygon'].includes(featureGeometry);
        const isPointLike = ['Point', 'MultiPoint'].includes(featureGeometry);
        const sourcePres = kmlStyleToPresentation(styleDef, name);
        const symbolPatch: Record<string, any> = { ...(sourcePres.symbol || {}) };
        if (styleDef.poly && !styleDef.poly.fill) {
            symbolPatch.fillOpacity = 0;
        } else if (symbolPatch.fillColor === undefined && isPolygonLike && defaultFill?.color) {
            symbolPatch.fillColor = defaultFill.color;
            symbolPatch.fillOpacity = 1;
        }
        const outlineOn = styleDef.poly ? styleDef.poly.outline : true;
        if (!outlineOn) {
            symbolPatch.strokeWidth = 0;
        } else if (symbolPatch.strokeColor === undefined && defaultStroke?.color) {
            symbolPatch.strokeColor = defaultStroke.color;
            if (symbolPatch.strokeWidth === undefined) symbolPatch.strokeWidth = defaultStroke.width ?? 1;
        }
        if (isPointLike) {
            symbolPatch.pointRadius = 6 * (styleDef.icon?.scale ?? 1);
            if (!styleDef.icon?.colorParsed && symbolPatch.fillColor === undefined) {
                symbolPatch.fillColor = 'white';
                symbolPatch.fillOpacity = 1;
            }
            if (!styleDef.line && symbolPatch.strokeColor === undefined) {
                symbolPatch.strokeColor = 'white';
                symbolPatch.strokeWidth = 1;
            }
        } else {
            symbolPatch.iconUrl = '';
        }

        // 保留 KML 专有 hotSpot 锚点语义
        let customIcon: Icon | null = null;
        if (styleDef.icon && styleDef.icon.href) {
            const iconStyle = styleDef.icon;
            const validHref = isLikelyIconHref(iconStyle.href) ? iconStyle.href : null;
            if (validHref) {
                try {
                    const iconOptions: Record<string, any> = {
                        src: validHref,
                        scale: Math.max(0, iconStyle.scale ?? 1),
                        rotation: (iconStyle.heading ?? 0) * Math.PI / 180,
                        ...(iconStyle.colorParsed ? { color: iconStyle.colorParsed.css } : {}),
                        ...(iconStyle.hotSpot ? {
                            anchor: [iconStyle.hotSpot.x, iconStyle.hotSpot.y],
                            anchorOrigin: 'bottom-left',
                            anchorXUnits: iconStyle.hotSpot.xunits === 'fraction' ? 'fraction' : 'pixels',
                            anchorYUnits: iconStyle.hotSpot.yunits === 'fraction' ? 'fraction' : 'pixels',
                        } : {}),
                    };
                    customIcon = new Icon(iconOptions);
                    delete symbolPatch.iconUrl;
                } catch (err) {
                    console.warn('[kmlStyleParser] Icon 转换失败', err);
                }
            }
        }

        const resolved = resolvePresentation(
            createStyleDocument({
                sourcePolicy: 'replace',
                ...symbolPatch,
                pointArchetype: undefined,
                casingWidth: 0,
                label: {
                    ...getPreset('import').label,
                    ...(sourcePres.label || {}),
                    enabled: Boolean(sourcePres.label?.enabled && name),
                    text: name,
                },
            }, 'import'),
        );
        const compiledList = compileOlGeometry(resolved);
        const baseStyle = compiledList.at(-1) || new Style();
        if (customIcon) baseStyle.setImage(customIcon);
        if (resolved.label.enabled && name) {
            baseStyle.setText(compileOlLabel(resolved.label, name).getText());
        }
        return baseStyle;
    } catch (err) {
        console.warn('[kmlStyleParser] 样式转换异常', err);
        return null;
    }
}

/**
 * 为 OpenLayers feature 应用 KML 样式
 * 根据 feature 的几何类型智能选择样式配置
 *
 * @param {Feature} feature - OpenLayers Feature 对象
 * @param {object} styleDef - KML 样式定义
 * @returns {boolean} 是否成功应用样式
 */
export function applyKmlStyleToFeature(feature: any, styleDef: any) {
    if (!feature || !styleDef) return false;

    try {
        const geometry = feature.getGeometry();
        if (!geometry) return false;

        const geometryType = geometry.getType();
        const name = String(feature.get?.('name') ?? feature.get?.('Name') ?? '');
        const source = kmlStyleToPresentation(styleDef, name);
        const nativeStyle = feature.getStyle?.();
        const evaluated = typeof nativeStyle === 'function' ? nativeStyle(feature, 1) : nativeStyle;
        const nativeStyles = Array.isArray(evaluated) ? evaluated : evaluated ? [evaluated] : [];
        if (nativeStyles.some((style: unknown) => style instanceof Style)) {
            const snapshots = nativeStyles.filter((style: unknown) => style instanceof Style).map((style: Style) => style.clone());
            const portable = extractOlSourcePresentation(snapshots);
            const nativeLabel = snapshots.find((style: Style) => style.getText())?.getText();
            feature.set?.('_sourcePresentation', { symbol: { ...source.symbol, ...portable.symbol },
                label: { ...source.label, ...portable.label, text: name,
                    enabled: styleDef?.label?.scale === 0 || nativeLabel?.getScaleArray()[0] === 0 ? false : true } }, true);
            feature.set?.('_kmlSource', true, true);
            feature.setStyle(snapshots);
            return true;
        }

        const olStyle = convertKmlStyleToOlStyle(styleDef, {
            featureGeometry: geometryType,
            name,
        });

        if (olStyle) {
            feature.set?.('_sourcePresentation', source, true);
            feature.set?.('_kmlSource', true, true);
            feature.setStyle(olStyle);
            return true;
        }

        return false;
    } catch (err) {
        console.warn('[kmlStyleParser] 样式应用失败', err);
        return false;
    }
}

/** 大 KML 走惰性来源样式路径的要素阈值：跳过逐面解析/编译，渲染时按视口按需提取。 */
const LAZY_KML_STYLE_FEATURE_THRESHOLD = 1000;

/**
 * 批量处理 features，为其应用 KML 样式
 *
 * @param {Feature[]} features - features 数组
 * @param {string} kmlText - KML 完整文本（用于提取样式定义和内联样式）
 * @returns {object} { successCount, failureCount, errors }
 */
export function applyKmlStylesToFeatures(features: any, kmlText: string) {
    const result = {
        successCount: 0,
        failureCount: 0,
        errors: [] as string[],
    };
    const message = useMessage();

    if (!Array.isArray(features) || !features.length) {
        return result;
    }

    // 大 KML（如 4207 个限飞区面）：OL KML 解析器已生成原生 Style，跳过此处的 XML 二次解析 +
    // 逐要素 StyleDocument 编译；_sourcePresentation 在要素进入视口时由 sourceFor 惰性提取。
    if (features.length >= LAZY_KML_STYLE_FEATURE_THRESHOLD) {
        result.successCount = features.length;
        return result;
    }

    try {
        // 第一步：提取全局样式定义
        const globalStyles = extractKmlStyleDefinitions(kmlText);

        // 第二步：解析 XML 获得 Placemark 元素映射（需移除命名空间以确保 querySelectorAll 正常工作）
        const normalizedKml = stripKmlDefaultNamespace(kmlText);
        const xmlDoc = new DOMParser().parseFromString(normalizedKml, 'text/xml');
        if (xmlDoc.documentElement.tagName === 'parsererror') {
            result.errors.push('KML XML 解析失败');
            return result;
        }

        const placemarks = Array.from(xmlDoc.querySelectorAll('Placemark'));
        const placemarkById = new Map();
        const placemarkByName = new Map();
        const placemarkEntries = placemarks.map((placemarkEl) => {
            const id = String(placemarkEl.getAttribute('id') || '').trim();
            const name = String(placemarkEl.querySelector('name')?.textContent || '').trim();
            const styleDef = extractPlacemarkStyle(placemarkEl, globalStyles);

            if (styleDef) {
                if (id) placemarkById.set(id, styleDef);
                if (name) {
                    const list = placemarkByName.get(name) || [];
                    list.push(styleDef);
                    placemarkByName.set(name, list);
                }
            }

            return { id, name, styleDef };
        });
        const placemarkNameCursor = new Map();

        // 第三步：为每个 feature 应用样式
        features.forEach((feature, index) => {
            try {
                const geometryType = feature?.getGeometry?.()?.getType?.() || '';
                const isLine = ['LineString', 'MultiLineString'].includes(geometryType);
                const isPolygon = ['Polygon', 'MultiPolygon'].includes(geometryType);

                const featureId = feature?.getId?.() || feature?.get?.('id');
                const featureName =
                    feature?.get?.('name') ||
                    feature?.get?.('Name') ||
                    feature?.get?.('NAME') ||
                    feature?.get?.('title') ||
                    feature?.get?.('Title') ||
                    feature?.get?.('TITLE');
                const featureStyleUrl = normalizeStyleUrl(
                    feature?.get?.('styleUrl') || feature?.get?.('StyleUrl') || ''
                );

                let styleDef: any = null;

                if (featureStyleUrl && globalStyles.has(featureStyleUrl)) {
                    styleDef = globalStyles.get(featureStyleUrl);
                } else if (featureId != null && placemarkById.has(String(featureId))) {
                    styleDef = placemarkById.get(String(featureId));
                } else if (featureName && placemarkByName.has(featureName)) {
                    const list = placemarkByName.get(featureName) || [];
                    const used = placemarkNameCursor.get(featureName) || 0;
                    styleDef = list[Math.min(used, list.length - 1)] || null;
                    placemarkNameCursor.set(featureName, used + 1);
                } else if (index < placemarkEntries.length) {
                    styleDef = placemarkEntries[index]?.styleDef || null;
                }

                if (!styleDef) styleDef = {};
                if (styleDef) {
                    const hasIcon = !!styleDef.icon?.href;
                    const hasLine = !!styleDef.line;
                    const hasPoly = !!styleDef.poly;
                    const incompatibleIconOnly = (isLine || isPolygon) && hasIcon && !hasLine && !hasPoly;

                    if (!incompatibleIconOnly && applyKmlStyleToFeature(feature, styleDef)) {
                        result.successCount += 1;
                        return;
                    }
                }

                result.failureCount += 1;
            } catch (err: unknown) {
                result.failureCount += 1;
                result.errors.push(`Feature ${index}: ${(err as { message?: string })?.message || String(err)}`);
            }
        });

    } catch (err: unknown) {
        // 批量样式应用异常:不阻断图层加载,以 warning 提示用户
        message.warning('KML 样式批量应用失败，已回退默认样式');
        result.errors.push((err as { message?: string })?.message || String(err));
    }

    return result;
}
