/** 有界静态材质模板池；每次返回独立容器，防图层透明度互相改写。 */
import type * as Cesium from 'cesium';
import type { SymbolSpec } from '@common/portrayal/types';

const pools = new WeakMap<object, Map<string, Cesium.MaterialProperty>>();

/** CSS颜色自身alpha与符号alpha相乘；不在这里乘图层alpha。 */
export function presentationColor(C: typeof Cesium, css: string, alpha = 1): Cesium.Color {
    const result = C.Color.fromCssColorString(css) || C.Color.WHITE.clone();
    result.alpha *= alpha;
    return result;
}

/** 共享编译模板并复制材质容器；动态Property始终走来源路径，不入池。 */
export function pooledCesiumMaterial(C: typeof Cesium, options: { color: string; opacity?: number; dash?: SymbolSpec['lineDash'] }): Cesium.MaterialProperty {
    let pool = pools.get(C);
    if (!pool) { pool = new Map(); pools.set(C, pool); }
    const key = JSON.stringify([options.color, options.opacity ?? 1, options.dash || 'solid']);
    let template = pool.get(key);
    if (!template) {
        const color = presentationColor(C, options.color, options.opacity ?? 1);
        const patterns = { dash: 0xff00, dot: 0x8888, 'dash-dot': 0xf088 };
        template = !options.dash || options.dash === 'solid' ? new C.ColorMaterialProperty(color)
            : new C.PolylineDashMaterialProperty({ color, dashLength: 16, dashPattern: patterns[options.dash] });
        if (pool.size >= 128) pool.delete(pool.keys().next().value!);
        pool.set(key, template);
    }
    if (template instanceof C.PolylineDashMaterialProperty) return new C.PolylineDashMaterialProperty({ color: template.color, gapColor: template.gapColor, dashLength: template.dashLength, dashPattern: template.dashPattern });
    return new C.ColorMaterialProperty((template as Cesium.ColorMaterialProperty).color);
}

/** 场景整体销毁时可释放模板；已发出的材质容器仍独立有效。 */
export function clearCesiumMaterialPool(C: typeof Cesium): void { pools.delete(C); }
