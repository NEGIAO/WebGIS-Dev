/**
 * 值与对象工具：克隆 / 纯对象判定 / 原始值归一 / 类型推断 / 类型计数 / 嵌套扁平化
 *
 * 从 useLayerMetadataNormalization 拆出：这些函数不依赖 DOM、不依赖几何，
 * 是属性表、字段配置、统计三处的公共底座。
 */

export function isPlainObject(value: any): boolean {
    return !!value && Object.prototype.toString.call(value) === '[object Object]';
}

export function safeClone(value: any): any {
    if (value === null || value === undefined) return value;
    if (typeof structuredClone === 'function') {
        try {
            return structuredClone(value);
        } catch {
            // fall through
        }
    }
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return value;
    }
}

function normalizePrimitiveValue(value: any): any {
    if (value === null || value === undefined) return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'boolean') return value;
    if (value instanceof Date)
        return Number.isFinite(value.getTime()) ? value.toISOString() : String(value);
    if (typeof value === 'string') return value.trim();
    return String(value);
}

const _BOOL_RE = /^(true|false)$/i;
const _NUM_RE = /^-?\d+(?:\.\d+)?$/;
const _DATE_HINT_RE = /[-/:T ]/;

export function inferValueType(value: any): string {
    if (value === null || value === undefined || value === '') return 'string';
    const kind = typeof value;
    if (kind === 'boolean') return 'boolean';
    if (kind === 'number') return Number.isFinite(value) ? 'number' : 'string';
    if (kind === 'string') {
        const compact = value.trim();
        if (!compact) return 'string';
        const first = compact.charCodeAt(0);
        if ((first === 116 || first === 84 || first === 102 || first === 70) && _BOOL_RE.test(compact)) {
            return 'boolean';
        }
        if (((first >= 48 && first <= 57) || first === 45) && _NUM_RE.test(compact) && Number.isFinite(Number(compact))) {
            return 'number';
        }
        if (_DATE_HINT_RE.test(compact) && Number.isFinite(Date.parse(compact))) {
            return 'date';
        }
        return 'string';
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) return 'date';

    return 'string';
}

export function mergeTypeCounts(target: any, source: any) {
    const next: Record<string, any> = { ...target };
    Object.entries(source || {}).forEach(([key, value]) => {
        next[key] = (next[key] || 0) + Number(value || 0);
    });
    return next;
}

export function flattenAttributes(
    input: any,
    prefix = '',
    target: Record<string, any> = {},
    seen: WeakSet<object> = new WeakSet(),
): Record<string, any> {
    if (input === null || input === undefined) return target;

    const inputType = typeof input;
    if (inputType !== 'object') {
        if (prefix) target[prefix] = normalizePrimitiveValue(input);
        return target;
    }

    if (input instanceof Date) {
        if (prefix) target[prefix] = normalizePrimitiveValue(input);
        return target;
    }

    if (Array.isArray(input)) {
        if (!input.length && prefix) {
            target[prefix] = [];
            return target;
        }

        for (let index = 0; index < input.length; index++) {
            const nextKey = prefix ? `${prefix}.${index}` : String(index);
            flattenAttributes(input[index], nextKey, target, seen);
        }
        return target;
    }

    if (!isPlainObject(input)) {
        if (prefix) target[prefix] = normalizePrimitiveValue(input);
        return target;
    }

    if (seen.has(input)) {
        if (prefix) target[prefix] = '[Circular]';
        return target;
    }
    seen.add(input);

    let count = 0;
    const keys = Object.keys(input);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key === 'geometry' || key === 'style' || key === 'id' || key === '_gid') continue;
        count++;
        const value = input[key];
        const nextKey = prefix ? `${prefix}.${key}` : key;
        if (value === null || value === undefined) {
            target[nextKey] = value;
            continue;
        }
        const vType = typeof value;
        if (vType === 'string' || vType === 'number' || vType === 'boolean' || value instanceof Date) {
            target[nextKey] = normalizePrimitiveValue(value);
            continue;
        }
        flattenAttributes(value, nextKey, target, seen);
    }

    if (count === 0 && prefix) {
        target[prefix] = {};
    }

    return target;
}