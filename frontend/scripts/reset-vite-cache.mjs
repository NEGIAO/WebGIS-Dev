/**
 * 清理 Vite 预构建缓存后启动 dev server。
 *
 * 背景：源文件重命名 / 移动后，运行中的 Vite 仍持有旧模块路径，表现为
 * `Failed to fetch dynamically imported module`；仅重启进程未必重建依赖图，
 * 需连同 `node_modules/.vite` 一并清掉再 `--force`。
 *
 * 用法：npm run dev:reset
 */
import { rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const cacheDir = resolve(here, '..', 'node_modules', '.vite');

await rm(cacheDir, { recursive: true, force: true });
console.log(`[dev:reset] 已清理 ${cacheDir}`);

const viteBin = resolve(here, '..', 'node_modules', 'vite', 'bin', 'vite.js');
const child = spawn(process.execPath, [viteBin, '--force'], {
    stdio: 'inherit',
    cwd: resolve(here, '..'),
});

child.on('exit', (code, signal) => {
    if (signal) {
        process.kill(process.pid, signal);
        return;
    }
    process.exit(code ?? 0);
});
