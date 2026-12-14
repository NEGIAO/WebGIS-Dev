import { describe, expect, it } from 'vitest';
import { normalizeImportError } from '../../src/domains/common/data-import/pipeline/errors';

/** 兜底文案必须可定位：SDK 常抛空 message，统一退化成通用文案会让用户无法判断原因。 */
describe('导入错误归一化的可定位性', () => {
    it('空 message 且带资源地址时，兜底串必须包含该地址', () => {
        const diagnostic = normalizeImportError({ name: 'RuntimeError', url: 'https://example.com/baimo/tileset.json' });
        expect(diagnostic.message).not.toBe('导入失败，请重试或检查数据。');
        expect(diagnostic.message).toContain('https://example.com/baimo/tileset.json');
        expect(diagnostic.resource).toBe('https://example.com/baimo/tileset.json');
    });

    it('空 message 且无地址时，至少带出错误类型', () => {
        const diagnostic = normalizeImportError({ name: 'RuntimeError' });
        expect(diagnostic.message).toContain('RuntimeError');
    });

    it('HTTP 状态优先于原始 message，并映射为稳定错误码', () => {
        const diagnostic = normalizeImportError({ statusCode: 403, message: 'raw' });
        expect(diagnostic.code).toBe('HTTP_FORBIDDEN');
        expect(diagnostic.httpStatus).toBe(403);
        expect(diagnostic.message).toContain('403');
    });

    it('字符串异常保留原文，凭证被脱敏', () => {
        expect(normalizeImportError('数据无法解析').message).toBe('数据无法解析');
        const redacted = normalizeImportError('failed https://user:pass@host/x?token=abc');
        expect(redacted.message).not.toContain('pass');
        expect(redacted.message).not.toContain('token=abc');
    });
});
