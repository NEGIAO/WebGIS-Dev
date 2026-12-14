/** Parse files inside the worker so their decoded text never needs a main-thread copy. */
const scope = self as unknown as {
    onmessage: ((event: MessageEvent<Blob | string>) => Promise<void>) | null;
    postMessage(value: unknown): void;
};
scope.onmessage = async ({ data }) => {
    try {
        const text = typeof data === 'string' ? data : await data.text();
        scope.postMessage({ ok: true, value: JSON.parse(text) });
    } catch (error) {
        scope.postMessage({ ok: false, message: error instanceof Error ? error.message : 'JSON 数据无法解析' });
    }
};
export {};
