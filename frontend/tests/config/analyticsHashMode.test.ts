import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('51.la 统计口径回归', () => {
    it('min-enhanced.js 的 LA.init 保持开启 hashMode（用户确认保留完整统计）', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url));
        const source = readFileSync(`${root}public/min-enhanced.js`, 'utf8');
        expect(source).toMatch(/hashMode:\s*true/);
        expect(source).not.toMatch(/hashMode:\s*false/);
    });
});
