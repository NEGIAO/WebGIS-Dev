import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('51.la 统计口径回归', () => {
    it('min-enhanced.js 的 LA.init 必须关闭 hashMode（否则 replaceState 会被计为 PV）', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url));
        const source = readFileSync(`${root}public/min-enhanced.js`, 'utf8');
        expect(source).toMatch(/hashMode:\s*false/);
        expect(source).not.toMatch(/hashMode:\s*true/);
    });
});
