import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type ConfigEnv, type UserConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import vueDevTools from 'vite-plugin-vue-devtools';
import { visualizer } from 'rollup-plugin-visualizer';
import { generateShareDataManifest } from './scripts/generate-sharedata-manifest.mjs';
import { bundleShaders } from './scripts/bundle-shaders.mjs';
import { createBackendProxyRules } from './scripts/devProxyRules.ts';

// 解析 .env 为 kv，支持引号与行尾注释
function parseEnvFile(filePath: string): Record<string, string> {
    const env: Record<string, string> = {};
    if (!fs.existsSync(filePath)) return env;
    const content = fs.readFileSync(filePath, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || !line.includes('=')) continue;
        const eqIdx = line.indexOf('=');
        const key = line.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        let value = line.slice(eqIdx + 1).trim();
        // 去除未被引号包裹的行尾注释
        let quote = '';
        for (let i = 0; i < value.length; i++) {
            const ch = value[i];
            if (ch === '\\') {
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                if (!quote) quote = ch;
                else if (quote === ch) quote = '';
            } else if (ch === '#' && !quote) {
                value = value.slice(0, i).trim();
                break;
            }
        }
        // 去引号
        if (
            value.length >= 2 &&
            value[0] === value[value.length - 1] &&
            (value[0] === '"' || value[0] === "'")
        ) {
            value = value.slice(1, -1);
        }
        env[key] = value;
    }
    return env;
}

/**
 * 校验构建工具链与 lockfile / engines 一致。
 * 背景：本地曾因陈旧 node_modules（vite 8.3.5 / rolldown 1.2.15）与 lockfile
 * （vite 8.4.4 / rolldown 1.5.1）分包策略不同，产出与 CI 不一致的 chunk 归属。
 * 任何构建/启动前先对齐版本，不一致直接失败并提示 npm ci，避免污染产物与包体积基线。
 */
function assertToolchainAligned() {
    const frontendDir = fileURLToPath(new URL('.', import.meta.url));
    const pkgPath = path.resolve(frontendDir, 'package.json');
    const lockPath = path.resolve(frontendDir, 'package-lock.json');
    if (!fs.existsSync(pkgPath) || !fs.existsSync(lockPath)) return;

    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { engines?: { node?: string } };
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf-8')) as {
        packages?: Record<string, { version?: string }>;
    };
    const problems: string[] = [];

    const nodeRange = pkg.engines?.node;
    if (nodeRange) {
        const major = Number(process.versions.node.split('.')[0]);
        const minMatch = />=?\s*(\d+)/.exec(nodeRange);
        const maxMatch = /<\s*(\d+)/.exec(nodeRange);
        const minMajor = minMatch ? Number(minMatch[1]) : 0;
        const maxMajor = maxMatch ? Number(maxMatch[1]) : Number.POSITIVE_INFINITY;
        if (major < minMajor || major >= maxMajor) {
            problems.push(`node ${process.versions.node} 不满足 engines.node "${nodeRange}"`);
        }
    }

    for (const name of ['vite', 'rolldown', 'terser']) {
        const expected = lock.packages?.[`node_modules/${name}`]?.version;
        const installedPath = path.resolve(frontendDir, 'node_modules', name, 'package.json');
        if (!expected) continue;
        if (!fs.existsSync(installedPath)) {
            problems.push(`${name}: 未安装（lockfile ${expected}）`);
            continue;
        }
        const installed = (
            JSON.parse(fs.readFileSync(installedPath, 'utf-8')) as { version?: string }
        ).version;
        if (installed !== expected) {
            problems.push(`${name}: 已安装 ${installed ?? '未知'} ≠ lockfile ${expected}`);
        }
    }

    if (problems.length > 0) {
        throw new Error(
            '[toolchain] 本地依赖与 frontend/package-lock.json 不一致，拒绝继续（避免与 CI 分包漂移）：\n' +
                problems.map((item) => `  - ${item}`).join('\n') +
                '\n请在 frontend/ 执行 npm ci 后重试。'
        );
    }
}

function mergeProcessViteEnv(fileEnv: Record<string, string>): Record<string, string> {
    const merged: Record<string, string> = { ...fileEnv };
    for (const [key, value] of Object.entries(process.env)) {
        if (key.startsWith('VITE_') && value !== undefined && value !== '') {
            merged[key] = value;
        }
    }
    return merged;
}

/**
 * 按 command/mode 二选一读取 deploy/ 下的 env（production/build→.env，dev→.env.local），
 * 并允许 process.env 中的 VITE_* 显式覆盖文件默认值；仅暴露 VITE_ 前缀变量。
 */
function selectiveEnvPlugin() {
    return {
        name: 'selective-env',
        config(_config: UserConfig, { command, mode }: ConfigEnv) {
            const envDir = fileURLToPath(new URL('../deploy', import.meta.url));
            const isProd = command === 'build' && mode !== 'development';
            const envFile = isProd ? '.env' : '.env.local';
            const env = mergeProcessViteEnv(parseEnvFile(path.resolve(envDir, envFile)));

            const prefixedEnv: Record<string, string> = {};
            for (const [key, value] of Object.entries(env)) {
                if (key.startsWith('VITE_')) {
                    prefixedEnv[`import.meta.env.${key}`] = JSON.stringify(value);
                }
            }

            return {
                define: {
                    ...(_config.define || {}),
                    ...prefixedEnv,
                },
            };
        },
    };
}

export default defineConfig(({ command, mode }) => {
    const isBuild = command === 'build';
    const isAnalyze = mode === 'analyze';
    const isProductionLikeBuild = isBuild && mode !== 'development';

    const envDir = fileURLToPath(new URL('../deploy', import.meta.url));
    const isProd = isProductionLikeBuild;
    const activeEnvFile = isProd ? '.env' : '.env.local';
    const env = mergeProcessViteEnv(parseEnvFile(path.resolve(envDir, activeEnvFile)));

    // 刷新共享资源清单（见 generate-sharedata-manifest.mjs）
    // 重建 shader bundle 及 public 镜像，避免源码与产物漂移（见 bundle-shaders.mjs）
    // Vitest（VITEST 环境 / test 模式）不触发：测试只读源码，不应改写仓库内受版本控制的产物文件
    const isVitestRun = !!process.env.VITEST || mode === 'test';
    if (!isVitestRun) {
        assertToolchainAligned();
        generateShareDataManifest();
        bundleShaders();
    }

    const baseUrl = env.VITE_BASE_URL || './';

    // 版本号从 README.md 提取，避免手动同步
    const readmePath = fileURLToPath(new URL('../README.md', import.meta.url));
    let appDisplayVersion = 'V0.0.0';
    try {
        const readmeContent = fs.readFileSync(readmePath, 'utf-8');
        const match = readmeContent.match(/当前版本[^\d]*(\d+\.\d+\.\d+)/);
        if (match) {
            appDisplayVersion = `V${match[1]}`;
        }
    } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`[vite] 无法读取 README.md 提取版本：${msg}`);
    }

    return {
        base: baseUrl,

        // 关闭 Vite 默认 .env 加载，改由 selectiveEnvPlugin 按 mode 读取。
        // Vite 8 起 envFile:false 已弃用，等效写法为 envDir:false（与上方同名常量无关）。
        envDir: false,

        // 注入从 README.md 提取的全局版本号
        define: {
            __APP_VERSION__: JSON.stringify(appDisplayVersion),
        },

        plugins: [
            vue(),
            selectiveEnvPlugin(),
            command === 'serve' && !isVitestRun && vueDevTools(),
            isAnalyze &&
                visualizer({
                    filename: 'stats.html',
                    template: 'treemap',
                    gzipSize: true,
                    brotliSize: true,
                    open: false,
                }),
        ].filter(Boolean),

        // 路径别名
        resolve: {
            alias: {
                '@': fileURLToPath(new URL('./src', import.meta.url)),
                '@domains': fileURLToPath(new URL('./src/domains', import.meta.url)),
                '@ol': fileURLToPath(new URL('./src/domains/ol', import.meta.url)),
                '@cesium-domain': fileURLToPath(new URL('./src/domains/cesium', import.meta.url)),
                '@common': fileURLToPath(new URL('./src/domains/common', import.meta.url)),
                // 映射到 CDN 的 window.Cesium，避免与 npm 包双实例冲突
                cesium: fileURLToPath(new URL('./src/cesium-shim.ts', import.meta.url)),
            },
        },

        // 开发代理：高德跨域、Docker 后端转发、局域网移动端调试
        server: {
            host: '0.0.0.0',
            port: 5173,
            // 固定端口便于局域网/书签调试，占用时直接报错
            strictPort: true,
            cors: true,
            proxy: (() => {
                // 后端顶级段原样透传（零改写），保证瓦片 URL 的百分号编码无损
                // 容器内由 compose 注入 VITE_DEV_PROXY_TARGET=http://api:7860
                const backend = process.env.VITE_DEV_PROXY_TARGET || 'http://127.0.0.1:7860';
                const routes: Record<string, {
                    target: string;
                    changeOrigin: boolean;
                    secure?: boolean;
                    rewrite?: (path: string) => string;
                }> = createBackendProxyRules(backend);
                // 高德 API 代理
                routes['/amap-api'] = {
                    target: 'https://restapi.amap.com',
                    changeOrigin: true,
                    secure: true,
                    rewrite: (path) => path.replace(/^\/amap-api/, ''),
                };
                return routes;
            })(),
            // 允许任意 Host，供局域网真机/内网穿透调试（仅 dev）
            allowedHosts: true,

            // 容器内 bind mount 的 inotify 失效时需轮询；放宽间隔并排除大目录，避免扫描风暴
            watch: {
                usePolling: process.env.VITE_WATCH_USEPOLLING === '1',
                interval: Number(process.env.VITE_WATCH_INTERVAL || 300),
                ignored: ['**/public/**', '**/dist/**', '**/node_modules/**', '**/.*'],
            },
        },

        // 排除 npm cesium 预构建，避免与 CDN 双实例
        optimizeDeps: {
            exclude: ['cesium'],
        },

        worker: {
            format: 'es',
        },

        build: {
            sourcemap: !isProductionLikeBuild,
            // Vite 8 的 oxc 压缩器不支持 drop console/debugger，改用 terser 保留日志剥离
            minify: 'terser',
            chunkSizeWarningLimit: 300,
            terserOptions: {
                compress: {
                    drop_console: true,
                    drop_debugger: true,
                },
                format: {
                    comments: false,
                },
            },

            // 交给 rolldown 默认分组：重库落在按需分片，不进入入口预加载图
            modulePreload: {
                polyfill: true,
            },

            // 分包保留 rolldown 1.5 默认自动策略（确定性依赖 lockfile 锁定的 vite/rolldown 版本）：
            // 入口与路由分片会吸收其静态闭包以降低请求数与重复压缩开销，门禁以闭包体积为准。
            // 实测显式 codeSplitting.groups（vue-vendor / ol-vendor）会退回细粒度公共分片：
            // entry 闭包 +1.7 kB、HomeView 闭包 +24.8 kB（ol-vendor 更会把懒加载模块提前吞入，+43%）；
            // manualChunks 亦会把应用模块卷入第三方分片导致入口被迫加载 geotiff。
            // 因此这里只约束 chunk 名不以下划线开头，不要再加手动分组。
            rolldownOptions: {
                output: {
                    /**
                     * GitHub Pages 的 Jekyll 会丢弃 `_` 前缀产物（如 _plugin-vue_export-helper-*.js），
                     * 导致入口 import 404、SPA 白屏；统一剥掉 chunk 名前导下划线。
                     */
                    chunkFileNames: (chunkInfo) =>
                        `assets/${String(chunkInfo.name || 'chunk').replace(/^_+/, '')}-[hash].js`,
                },
            },
        },
    };
});
