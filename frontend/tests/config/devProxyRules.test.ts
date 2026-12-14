import { describe, expect, it } from 'vitest';
import { backendProxyPattern, createBackendProxyRules } from '../../scripts/devProxyRules';

describe('backend proxy path segments', () => {
    it('keeps static tilesets out of the backend while retaining tile roots and encoded requests', () => {
        const tileRule = new RegExp(backendProxyPattern('/tiles'));
        for (const request of ['/tiles', '/tiles?x=1', '/tiles/3/2/1.png', '/tiles/a%2Fb?token=x']) {
            expect(tileRule.test(request), request).toBe(true);
        }
        for (const request of ['/tileset/city/tileset.json', '/tiles-extra', '/tiles2', '/x/tiles']) {
            expect(tileRule.test(request), request).toBe(false);
        }
        const rules = createBackendProxyRules('http://api:7860');
        expect(Object.values(rules).every((rule) => rule.target === 'http://api:7860')).toBe(true);
        expect(Object.keys(rules).some((rule) => new RegExp(rule).test('/tileset/city/tileset.json'))).toBe(false);
    });
});
