import type { Expression, Literal } from './types';

const blockedFields = new Set(['__proto__', 'constructor', 'prototype']);
/** 只读取属性自有字段，防止通过表达式访问对象原型。 */
export function readProperty(properties: Record<string, unknown>, field: string): unknown {
    return !blockedFields.has(field) && Object.hasOwn(properties, field) ? properties[field] : undefined;
}

const _safeExprCache = new WeakMap<object, boolean>();

/** 检查AST结构、节点预算与深度；返回false时不执行表达式。 */
export function isSafeExpression(value: unknown, depth = 0, budget = { nodes: 0 }): value is Expression {
    if (depth === 0 && value && typeof value === 'object' && _safeExprCache.has(value)) {
        return _safeExprCache.get(value) === true;
    }
    const ok = _checkSafeExpression(value, depth, budget);
    if (depth === 0 && value && typeof value === 'object') {
        _safeExprCache.set(value, ok);
    }
    return ok;
}

function _checkSafeExpression(value: unknown, depth: number, budget: { nodes: number }): value is Expression {
    if (++budget.nodes > 256 || depth > 12 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
    const node = value as Record<string, unknown>;
    const child = (input: unknown) => _checkSafeExpression(input, depth + 1, budget);
    switch (node.op) {
        case 'literal': return node.value === null || ['string', 'number', 'boolean'].includes(typeof node.value) && (typeof node.value !== 'number' || Number.isFinite(node.value));
        case 'get': case 'has': return typeof node.field === 'string' && node.field.length <= 256 && !blockedFields.has(node.field);
        case 'not': return child(node.arg);
        case 'all': case 'any': case 'concat': case 'coalesce': return Array.isArray(node.args) && node.args.length <= 32 && node.args.every(child);
        case '==': case '!=': case '<': case '<=': case '>': case '>=': case '+': case '-': case '*': case '/': return child(node.left) && child(node.right);
        case 'format': return child(node.value) && Number.isInteger(node.decimals) && Number(node.decimals) >= 0 && Number(node.decimals) <= 12 && (node.suffix === undefined || typeof node.suffix === 'string' && node.suffix.length <= 80);
        default: return false;
    }
}

/** 求值经过预算检查的声明式AST；未知数据返回null，不执行脚本。 */
export function evaluateExpression(expression: Expression, properties: Record<string, unknown> = {}): Literal {
    if (!isSafeExpression(expression)) return null;
    const evaluate = (node: Expression): Literal => {
        switch (node.op) {
            case 'literal': return node.value;
            case 'get': { const value = readProperty(properties, node.field); return value === null || ['string', 'number', 'boolean'].includes(typeof value) ? value as Literal : null; }
            case 'has': return readProperty(properties, node.field) !== undefined;
            case 'not': return !evaluate(node.arg);
            case 'all': return node.args.every((arg) => Boolean(evaluate(arg)));
            case 'any': return node.args.some((arg) => Boolean(evaluate(arg)));
            case 'concat': return node.args.map((arg) => String(evaluate(arg) ?? '')).join('').slice(0, 4096);
            case 'coalesce': { for (const arg of node.args) { const value = evaluate(arg); if (value !== null && value !== '') return value; } return null; }
            case 'format': { const value = evaluate(node.value); return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(node.decimals)}${node.suffix ?? ''}` : ''; }
            default: {
                const left = evaluate(node.left); const right = evaluate(node.right);
                if (node.op === '==') return left === right;
                if (node.op === '!=') return left !== right;
                if (typeof left !== 'number' || typeof right !== 'number' || !Number.isFinite(left) || !Number.isFinite(right)) return false;
                switch (node.op) {
                    case '<': return left < right;
                    case '<=': return left <= right;
                    case '>': return left > right;
                    case '>=': return left >= right;
                    case '+': return finite(left + right);
                    case '-': return finite(left - right);
                    case '*': return finite(left * right);
                    case '/': return right === 0 ? null : finite(left / right);
                }
            }
        }
    };
    return evaluate(expression);
}

/** 拒绝算术溢出生成的非JSON数值。 */
function finite(value: number): number | null { return Number.isFinite(value) ? value : null; }
