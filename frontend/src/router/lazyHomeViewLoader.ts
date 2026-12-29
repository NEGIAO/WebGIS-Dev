/**
 * Second-stage Home view loader used to isolate Home route transitive GIS deps
 * from the register/login entry chunk preload graph.
 */
let homeViewPromise: Promise<any> | null = null;

export function loadHomeView() {
    if (!homeViewPromise) {
        homeViewPromise = import('../app/HomeView.vue')
            .then((mod) => mod.default)
            .catch((error) => {
                homeViewPromise = null;
                throw error;
            });
    }
    return homeViewPromise;
}

/**
 * 并行预取 HomeView 与（可选）运行时地图 Token。
 * 放在懒加载路由模块中，避免 router/index.ts 直接引用 runtimeMapTokens 导致 entry chunk 膨胀。
 */
export function preloadHomeEntry(withTokens = false): void {
    void loadHomeView().catch(() => undefined);
    if (withTokens) {
        void import('@common/services/runtimeMapTokens')
            .then((mod) => mod.loadRuntimeMapTokens({ silent: true }))
            .catch(() => undefined);
    }
}
