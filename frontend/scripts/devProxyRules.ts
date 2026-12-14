/** Match a complete backend path segment, including a query on the segment root. */
export function backendProxyPattern(prefix: string): string {
    if (!/^\/[a-z-]+$/i.test(prefix)) throw new Error('Invalid backend proxy prefix');
    return `^${prefix}(?:/|\\?|$)`;
}

/** Keep backend requests unchanged; /tileset must remain a frontend static resource. */
export function createBackendProxyRules(target: string): Record<string, { target: string; changeOrigin: boolean }> {
    return Object.fromEntries(['/api', '/proxy', '/tiles', '/monitor'].map((prefix) => [
        backendProxyPattern(prefix), { target, changeOrigin: true },
    ]));
}
