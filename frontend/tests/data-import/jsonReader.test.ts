import { afterEach, describe, expect, it, vi } from 'vitest';
import { readImportJson } from '../../src/domains/common/data-import/jsonReader';

afterEach(() => vi.unstubAllGlobals());

describe('JSON import thread ownership', () => {
    it('keeps parsed objects by identity and parses small JSON without a worker', async () => {
        const worker = vi.fn(); vi.stubGlobal('Worker', worker);
        const object = { features: [] };
        expect(await readImportJson(object)).toBe(object);
        expect(await readImportJson('{"type":"FeatureCollection","features":[]}')).toEqual({ type: 'FeatureCollection', features: [] });
        expect(worker).not.toHaveBeenCalled();
        await expect(readImportJson('{broken')).rejects.toBeInstanceOf(SyntaxError);
    });

    it('passes a large Blob to the worker without reading its text on the main thread, then releases the worker', async () => {
        const terminate = vi.fn(); const instances: any[] = [];
        vi.stubGlobal('Worker', class {
            onmessage: any; onerror: any; onmessageerror: any;
            terminate = terminate;
            constructor() { instances.push(this); }
            postMessage = vi.fn();
        });
        const file = new Blob([' '.repeat(1024 * 1024), '{"features":[]}']); const text = vi.spyOn(file, 'text');
        const result = readImportJson(file);
        const created = instances[0];
        expect(created.postMessage).toHaveBeenCalledWith(file); expect(text).not.toHaveBeenCalled();
        created.onmessage({ data: { ok: true, value: { features: [] } } });
        expect(await result).toEqual({ features: [] }); expect(terminate).toHaveBeenCalledTimes(1);
    });

    it('terminates an uninterruptible parse on cancellation and ignores a late response', async () => {
        const terminate = vi.fn(); const instances: any[] = [];
        vi.stubGlobal('Worker', class {
            onmessage: any; onerror: any; onmessageerror: any;
            terminate = terminate;
            constructor() { instances.push(this); }
            postMessage() {}
        });
        const controller = new AbortController(); const pending = readImportJson(' '.repeat(1024 * 1024) + '{}', { signal: controller.signal });
        const created = instances[0];
        const late = created.onmessage; controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        late({ data: { ok: true, value: {} } }); expect(terminate).toHaveBeenCalledTimes(1);
        expect(created.onmessage).toBeNull();
    });
});
