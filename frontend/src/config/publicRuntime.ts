/**
 * 前端公开运行时配置（单点基址派生）
 *
 * 双 env 文件架构（两个文件都提交 git，L1 不涉密）：
 *   .env       → 部署环境（npm run build 由 Vite 读取）
 *   .env.local → 本地开发（npm run dev 由 Vite 读取）
 *
 * Vite 配置（vite.config.js）通过 selectiveEnvPlugin 实现按 mode 二选一：
 *   mode=production（npm run build）→ 只读 .env
 *   mode=development（npm run dev）→ 只读 .env.local
 *
 * 规则：业务代码不得再硬编码后端域名，
 * 也不要散落 import.meta.env 读取——统一从本模块取值/拼接。
 *
 * 输入（构建期 env）：
 * - VITE_BACKEND_URL           后端 API 基址
 * - VITE_TILE_PROXY_BASE_URL   瓦片代理基址（缺省同 VITE_BACKEND_URL）
 * - VITE_TILE_PROXY_MODE       fallback | always | off（缺省 fallback）
 * - VITE_TILE_AUTO_PROXY_ENABLED  直连失败/超时后是否自动走 VPS 代理（1 开 / 0 关，缺省 0）
 * - VITE_*_TIMEOUT_MS          公开请求超时与 CDN 加载超时
 * - VITE_*_BASE_URL(S)         公开第三方服务端点 / CDN 候选链
 */

/** 去除尾部斜杠，保证拼接时不出现双斜杠（OL/Cesium 在线服务适配器与云资源路径共用） */
export function stripTrailingSlash(value: string): string {
    return String(value || '').replace(/\/+$/, '');
}

/** 保证以 / 结尾；保留 './' 相对形态，供静态资源相对解析（子路径部署兼容） */
export function withTrailingSlash(value: string): string {
    const v = String(value || '');
    return v.endsWith('/') ? v : `${v}/`;
}

function parsePositiveNumber(raw: unknown, fallback: number): number {
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parseCsvEnv(raw: unknown, fallback: string[]): string[] {
    const text = String(raw || '').trim();
    const values = text ? text.split(',').map((item) => item.trim()).filter(Boolean) : [];
    return values.length ? values : fallback;
}

/** 后端 API 基址（axios client、鉴权、runtime-config 等均以此为准） */
export const BACKEND_BASE_URL: string = stripTrailingSlash(
    String(import.meta.env.VITE_BACKEND_URL || 'http://localhost:7860'),
);

/** 应急游客强制模式（VITE_EMERGENCY_GUEST_MODE，默认关闭）。
 * 后端下线时置 1，前端未登录直接以游客身份进地图浏览；后端恢复后置 0 重建即可一键回原登录流程。
 * 仅应急/临时使用，不属正式功能。 */
export const EMERGENCY_GUEST_MODE: boolean =
    String(import.meta.env.VITE_EMERGENCY_GUEST_MODE || '0').trim() === '1';

/** 瓦片代理基址（/proxy/*、/proxy/gcj2wgs/*、/tiles/* 等瓦片类服务） */
export const TILE_PROXY_BASE_URL: string = stripTrailingSlash(
    String(import.meta.env.VITE_TILE_PROXY_BASE_URL || import.meta.env.VITE_BACKEND_URL || 'http://localhost:7860'),
);

/** 瓦片代理模式：fallback（直连失败才代理）| always（全部走代理）| off */
export const TILE_PROXY_MODE: string = String(
    import.meta.env.VITE_TILE_PROXY_MODE || 'fallback',
).toLowerCase();

/**
 * 直连失败/超时后是否自动回退到 VPS 代理（V3.7.16）。
 *
 * 缺省关闭：瓦片定义层已显式声明 correction/proxy，网络波动不应再隐式触发代理。
 * - 仅关闭 fallback 自动代理；`TILE_PROXY_MODE=always` 仍按显式配置全量代理。
 * - 不影响定义里的 `correction` / `proxy:'proxy'`（这些是源定义契约，必须继续生效）。
 */
export const TILE_AUTO_PROXY_ENABLED: boolean =
    String(import.meta.env.VITE_TILE_AUTO_PROXY_ENABLED || '0').trim() === '1';

/** 大文件下载请求超时（ms）：远长于全局 8s，GeoTIFF 流式传输耗时久（缺省 2000000ms ≈ 33 分钟） */
export const DOWNLOAD_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_DOWNLOAD_REQUEST_TIMEOUT, 2000000);

/**
 * 瓦片下载服务基址（默认跟随主后端，不再有独立节点）。
 *
 * V3.7.28 起下载管线已恢复主后端 /api/download/*，抓取/拼装/裁剪/存储均由主后端完成，
 * 前端只调同一 origin 的接口。故默认回落 VITE_BACKEND_URL：
 * - 本地 dev：VITE_BACKEND_URL=/ → 同源相对路径，由 vite proxy 转发到后端 7860；
 * - 线上 HF：VITE_BACKEND_URL 指向主后端 Space 地址 → 同一 origin，无端口错配。
 * 仅当未来确需直连独立下载节点时才显式配置 VITE_DOWNLOAD_SERVICE_URL。
 */
export const DOWNLOAD_SERVICE_BASE_URL: string = stripTrailingSlash(
    String(import.meta.env.VITE_DOWNLOAD_SERVICE_URL || '').trim() || BACKEND_BASE_URL,
);

/** 普通后端 API 请求超时（ms） */
export const BACKEND_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_BACKEND_REQUEST_TIMEOUT_MS, 40000);

/**
 * 上传并等待服务端处理的请求超时（ms）。
 * 坐标回注需「上传整张图片 + 服务端解码/写 GeoTIFF + 下载结果文件」三步走完，
 * 线上跨区域链路上 3MB 图片就可能超过全局 40s；缺省 360000ms（6 分钟）。
 */
export const UPLOAD_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_UPLOAD_REQUEST_TIMEOUT_MS, 360000);

/**
 * AI 影像重建同步生图/回注请求超时（ms）。
 * 须严格长于后端 GEOREF_AI_GENERATE_TIMEOUT_SECONDS（默认 360s），缺省 480000ms（8 分钟）。
 */
export const GEOREF_AI_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_GEOREF_AI_REQUEST_TIMEOUT_MS, 480000);

/** Agent 对话请求超时（ms，须长于后端 AGENT_TIMEOUT_SECONDS=90s 及流式思考开销） */
export const AGENT_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_AGENT_REQUEST_TIMEOUT_MS, 180000);

/** 空间分析请求超时（ms） */
export const SPATIAL_ANALYSIS_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_SPATIAL_ANALYSIS_TIMEOUT_MS, 60000);

/** 瓦片能力探测与请求超时（ms） */
export const TILE_CAPABILITIES_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_TILE_CAPABILITIES_TIMEOUT_MS, 20000);
export const TILE_REQUEST_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_TILE_REQUEST_TIMEOUT_MS, 30000);

/**
 * 应用基础路径（Vite BASE_URL，即 vite.config.js 的 base 配置）。
 * 用于拼接静态资源路径（如 ShareData/、cloud-atmosphere/、Cesium 自托管资源等）。
 * 保留原始形态（'./' 保持相对），保证根域名与子路径多处部署均可正确解析；
 * 业务代码不得散落 import.meta.env.BASE_URL，统一从本模块取值。
 */
export const ASSET_BASE_URL: string = withTrailingSlash(String(import.meta.env.BASE_URL || './'));

/**
 * Cesium 静态资源候选链（本地自托管，不走公共 CDN）：
 * public/cesium/ 由 node_modules/cesium 的 Build/Cesium 拷贝而来，随站点一同部署
 * （GitHub Pages + Cloudflare 边缘缓存，同源无 CORS 问题）。
 * 默认跟随 ASSET_BASE_URL（'./' → './cesium/'），相对解析兼容多处部署；
 * Workers/Assets/Widgets 子资源由 window.CESIUM_BASE_URL 跟随实际生效的候选基址解析。
 * 如需覆写（含临时回退公共 CDN），通过 VITE_CESIUM_ASSET_BASE_URLS 传入完整候选链即可。
 */
export const CESIUM_ASSET_BASE_URLS: string[] = parseCsvEnv(import.meta.env.VITE_CESIUM_ASSET_BASE_URLS, [
    `${ASSET_BASE_URL}cesium/`,
]);
export const CESIUM_ASSET_ATTEMPT_TIMEOUT_MS: number = parsePositiveNumber(import.meta.env.VITE_CESIUM_ASSET_ATTEMPT_TIMEOUT_MS, 20000);

/** 公开第三方服务默认端点 */
export const TIANDITU_API_BASE_URL: string = stripTrailingSlash(String(import.meta.env.VITE_TIANDITU_API_BASE_URL || 'https://api.tianditu.gov.cn'));
export const DISTRICT_BOUNDARY_BASE_URL: string = stripTrailingSlash(String(import.meta.env.VITE_DISTRICT_BOUNDARY_BASE_URL || 'https://geo.datav.aliyun.com/areas_v3/bound'));
/** 五级行政区划代理基址（CF Worker negiao-api；源站无 CORS，禁止浏览器直连） */
export const DISTRICT_FIVE_LEVEL_BASE_URL: string = stripTrailingSlash(String(import.meta.env.VITE_DISTRICT_FIVE_LEVEL_BASE_URL || 'https://api.negiao.cn/api/district'));
/** Wayback 瓦片版本探测基址（CF Worker negiao-api；ESRI 源站无 CORS，禁止浏览器直连 HEAD） */
export const WAYBACK_RESOLVE_URL: string = stripTrailingSlash(String(import.meta.env.VITE_WAYBACK_RESOLVE_URL || 'https://api.negiao.cn/api/wayback/resolve'));

/** 第三方数据接口基址（Cloudflare Worker `negiao-api`，源码见 NEGIAO.github.io 仓库 workers/github-stats/）。
 * 落地页的 Stars / Forks / 版本号 / Star History 趋势图、页脚访客数据统一走它：
 * Worker 在边缘抓上游并缓存，前端只跟自己的 Worker 通信（国内直连 GitHub 不稳定）。
 * 为空则回退为前端直连 GitHub（有本地缓存兜底）。部署 Worker 后通过
 * VITE_GITHUB_STATS_WORKER_URL 传入，如 https://negiao-api.negiao.workers.dev。 */
export const GITHUB_STATS_WORKER_URL: string = stripTrailingSlash(String(import.meta.env.VITE_GITHUB_STATS_WORKER_URL || '').trim());



/** Google OAuth Client ID（公开，供 One Tap / GIS 初始化；空则跳过） */
export const GOOGLE_OAUTH_CLIENT_ID: string = String(
    import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID || '',
).trim();

/** 游客账号密码（从环境变量读取，避免前端硬编码） */
export const GUEST_PASSWORD: string = String(import.meta.env.VITE_GUEST_PASSWORD || '').trim();

/**
 * 本地开发环境的管理员凭据提示（仅 npm run dev 时存在）。
 *
 * 安全约束：
 * - 后端管理员密码属 L3（SUPER_USER），生产环境未配置时管理员登录直接禁用；
 * - 生产构建时 Vite 将 import.meta.env.DEV 折叠为 false，整条表达式被 tree-shake，
 *   密码字符串不会进入生产 bundle，避免静态分析提取与公网暴露「默认口令可用」线索。
 * - 与后端 DEV_DEFAULT_ADMIN_PASSWORD（catalog.py）保持一致，仅本地兜底场景有效。
 */
export const DEV_ADMIN_HINT: { username: string; password: string } | null = import.meta.env.DEV
    ? { username: 'admin', password: '123456' }
    : null;

/**
 * 拼接后端 API URL
 * @param path 以 / 开头的路径，如 /api/config/public
 */
export function backendUrl(path: string): string {
    return `${BACKEND_BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;
}

/**
 * 拼接瓦片代理 URL（通用 /proxy/{host+path} 形式）
 * @param hostAndPath 上游 host+path（不带协议），如 mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}
 */
export function tileProxyUrl(hostAndPath: string): string {
    return `${TILE_PROXY_BASE_URL}/proxy/${hostAndPath}`;
}

// 纠偏代理子路径（/proxy/{gcj2wgs|wgs2gcj|bd2wgs|wgs2bd}/…）不再提供独立 helper：
// V3.7.16 起定义层只存原始 URL + correction 声明，纠偏 URL 由
// common/basemap/definitions/resolveTileUrl.ts 统一拼装（其 CORRECTION_PROXY_SEGMENT
// 注释承载纠偏路径的索引契约）。

