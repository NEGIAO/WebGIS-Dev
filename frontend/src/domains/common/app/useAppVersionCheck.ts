/**
 * 应用版本过期检查（V3.7.18）。
 *
 * 前端构建期从根 README 提取版本并注入 `__APP_VERSION__`（见 vite.config.ts）；
 * 后端运行时读取同一 README，经 `/api/config/public` 的 `data.version` 下发。
 * 两者同源、但分别代表「用户当前加载的 bundle」与「当前已部署版本」：
 * 用户长期开着旧标签页时二者会分叉，本模块据此提醒用户刷新。
 *
 * 设计约束：
 * - 比对用 bundle 内 `__APP_VERSION__`，不用 URL `?v=`（后者是派生值且用户可改）；
 * - 数字分段比较：`V3.7.9` < `V3.7.17`，禁止字符串字典序；
 * - 任一侧不可解析或为回退值 `0.0.0` 时静默跳过（本地 dev / 后端未就绪均属正常）；
 * - 只提醒不自动刷新；同一远端版本在同一标签会话内只提醒一次；
 * - 网络失败静默，不打断任何业务流程。
 */
import { backendUrl } from '@/config/publicRuntime';
import { translate, loadLocaleMessages } from './useLocale';
import { useMessage } from '@common/shell/useMessage';

declare const __APP_VERSION__: string;

/** 远端版本缓存键：值为已提醒过的版本，sessionStorage 语义 = 同一标签页只提醒一次 */
const VERSION_NOTICE_KEY = 'webgis-version-notice-v1';
const VERSION_CHECK_TIMEOUT_MS = 8000;

/** 版本元组：[主, 次, 修订] */
export type VersionTuple = [number, number, number];

/**
 * 解析版本串为数字元组：`V3.7.18` / `3.7.18` → `[3, 7, 18]`。
 *
 * @param raw 版本串，允许前导 V/v 与首尾空白
 * @returns 解析成功返回三元组；格式不符返回 null
 */
export function parseVersionTuple(raw: unknown): VersionTuple | null {
    if (typeof raw !== 'string') return null;
    const matched = /V?\s*(\d+)\.(\d+)\.(\d+)/i.exec(raw.trim());
    if (!matched) return null;
    return [Number(matched[1]), Number(matched[2]), Number(matched[3])];
}

/**
 * 按数字分段比较两个版本元组。
 *
 * @param a 左侧版本元组
 * @param b 右侧版本元组
 * @returns a > b 返回 1；a < b 返回 -1；相等返回 0
 */
export function compareVersionTuples(a: VersionTuple, b: VersionTuple): number {
    for (let index = 0; index < 3; index += 1) {
        if (a[index] > b[index]) return 1;
        if (a[index] < b[index]) return -1;
    }
    return 0;
}

/** 判断元组是否为构建失败回退值 `0.0.0` */
function isFallbackVersion(tuple: VersionTuple): boolean {
    return tuple[0] === 0 && tuple[1] === 0 && tuple[2] === 0;
}

/** 读取 bundle 内构建版本（dev 环境 `__APP_VERSION__` 由 Vite define 提供） */
function readLocalVersion(): VersionTuple | null {
    try {
        const raw = typeof __APP_VERSION__ === 'undefined' ? '' : String(__APP_VERSION__);
        return parseVersionTuple(raw);
    } catch {
        return null;
    }
}

/** 读取已提醒过的远端版本；隐私模式下存储不可用则返回 null */
function readNotifiedVersion(): string | null {
    try {
        return globalThis.sessionStorage?.getItem(VERSION_NOTICE_KEY) ?? null;
    } catch {
        return null;
    }
}

/** 记录已提醒的远端版本；隐私模式下静默失败 */
function writeNotifiedVersion(version: string): void {
    try {
        globalThis.sessionStorage?.setItem(VERSION_NOTICE_KEY, version);
    } catch {
        /* 隐私模式无存储：本次仍提醒，后续刷新可能重复，可接受 */
    }
}

/**
 * 拉取后端已部署版本（原生 fetch，避免将 axios/client.ts 拉入落地页关键路径）。
 *
 * @returns 形如 `V3.7.18` 的版本串；网络失败 / 超时 / 字段缺失返回 null
 */
async function fetchDeployedVersion(): Promise<string | null> {
    if (typeof fetch !== 'function') return null;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
        ? setTimeout(() => {
              controller.abort();
          }, VERSION_CHECK_TIMEOUT_MS)
        : null;
    try {
        const resp = await fetch(backendUrl('/api/config/public'), {
            method: 'GET',
            credentials: 'omit',
            headers: { Accept: 'application/json' },
            signal: controller?.signal,
        });
        if (!resp.ok) return null;
        const payload: any = await resp.json();
        const raw = payload?.data?.version ?? payload?.version;
        return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    } catch {
        return null;
    } finally {
        if (timer !== null) {
            clearTimeout(timer);
        }
    }
}

/**
 * 执行版本过期检查：远端版本高于本地时弹出持久提示。
 * 可在应用启动后任意时刻调用；内部全程静默降级。
 */
export async function checkAppVersionStale(): Promise<void> {
    const local = readLocalVersion();
    if (!local || isFallbackVersion(local)) return;

    const remoteRaw = await fetchDeployedVersion();
    if (!remoteRaw) return;
    const remote = parseVersionTuple(remoteRaw);
    if (!remote || isFallbackVersion(remote)) return;
    if (compareVersionTuples(remote, local) <= 0) return;

    if (readNotifiedVersion() === remoteRaw) return;
    writeNotifiedVersion(remoteRaw);

    // 确保文案已就位：入口虽已触发 loadLocaleMessages，这里 await 可避免首屏竞态下显示原始 key。
    await loadLocaleMessages();
    const { warning } = useMessage();
    warning(
        translate('versionCheck.staleNotice', {
            latest: remoteRaw,
            current: `V${local.join('.')}`,
        }),
        { duration: 0, closable: true },
    );
}
