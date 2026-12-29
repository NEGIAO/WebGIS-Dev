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

    it('min-enhanced.js 加载 51.la perf SDK 不强制设置 crossOrigin（避免 CDN 缺 ACAO 头被 CORS 拦截）', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url));
        const source = readFileSync(`${root}public/min-enhanced.js`, 'utf8');
        expect(source).toContain('https://sdk.51.la/perf/js-sdk-perf.min.js');
        expect(source).not.toMatch(/\.crossOrigin\s*=/);
    });

    it('min-enhanced.js 保持 screenRecord/sendSpaPv 开启且延后至 window.load 空闲注入', () => {
        const root = fileURLToPath(new URL('../../', import.meta.url));
        const source = readFileSync(`${root}public/min-enhanced.js`, 'utf8');
        const indexHtml = readFileSync(`${root}index.html`, 'utf8');
        expect(source).toMatch(/screenRecord:\s*true/);
        expect(source).toMatch(/sendSpaPv:\s*true/);
        expect(source).toContain("addEventListener('load'");
        expect(source).toContain('requestIdleCallback');
        expect(source).toContain('setTimeout(task, 1500)');
        expect(indexHtml).toContain('src="./min-enhanced.js"');
        expect(indexHtml).not.toContain('src="/min-enhanced.js"');
        expect(indexHtml).not.toContain('d-bg2_1.png');
    });
});
