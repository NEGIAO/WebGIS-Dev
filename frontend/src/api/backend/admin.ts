/**
 * 管理员接口
 */

import backendAPI from './client';

export async function apiAdminOverview() {
    return backendAPI.get('/api/admin/overview');
}

// ==================== 访问事件管理 ====================

export async function apiAdminListVisitEvents(params: any = {}) {
    return backendAPI.get('/api/statistics/admin/visit-events', { params });
}

export async function apiAdminGetVisitEvent(eventId: any) {
    return backendAPI.get(`/api/statistics/admin/visit-events/${encodeURIComponent(eventId)}`);
}

export async function apiAdminCreateVisitEvent(payload: any) {
    return backendAPI.post('/api/statistics/admin/visit-events', payload);
}

export async function apiAdminUpdateVisitEvent(eventId: string | number, payload: any) {
    return backendAPI.put(
        `/api/statistics/admin/visit-events/${encodeURIComponent(eventId)}`,
        payload,
    );
}

export async function apiAdminDeleteVisitEvent(eventId: any) {
    return backendAPI.delete(`/api/statistics/admin/visit-events/${encodeURIComponent(eventId)}`);
}

export async function apiAdminSyncVisitEventToSupabase(eventId: any) {
    return backendAPI.post(
        `/api/statistics/admin/visit-events/${encodeURIComponent(eventId)}/sync-supabase`,
    );
}

// ==================== 数据库管理 ====================

export async function apiAdminListTables() {
    return backendAPI.get('/api/admin/db/tables');
}

export async function apiAdminGetTableRows(
    tableName: string,
    limit = 30,
    offset = 0,
    search = '',
    sortKey = '',
    sortDir = 'desc',
) {
    return backendAPI.get(`/api/admin/db/table/${encodeURIComponent(tableName)}/rows`, {
        params: { limit, offset, search, sort_key: sortKey, sort_dir: sortDir },
    });
}

export async function apiAdminInsertRow(tableName: string, row: Record<string, any>) {
    return backendAPI.post(`/api/admin/db/table/${encodeURIComponent(tableName)}/insert`, {
        row,
    });
}

export async function apiAdminUpdateRows(tableName: string, where: Record<string, any>, values: Record<string, any>) {
    return backendAPI.post(`/api/admin/db/table/${encodeURIComponent(tableName)}/update`, {
        where,
        values,
    });
}

export async function apiAdminDeleteRows(tableName: string, where: Record<string, any>) {
    return backendAPI.post(`/api/admin/db/table/${encodeURIComponent(tableName)}/delete`, {
        where,
    });
}

// ==================== 公告与配置 ====================

export async function apiAdminPublishAnnouncement(message: any) {
    return backendAPI.post('/api/admin/announcement/publish', { message });
}

export async function apiAdminUpdateContact(contact: any) {
    return backendAPI.post('/api/admin/config/contact', { contact });
}

// ==================== API 管理 ====================

export async function apiAdminApiUsageByUser(days = 7, limit = 100) {
    return backendAPI.get('/api/admin/api-management/usage/by-user', {
        params: { days, limit },
    });
}

export async function apiAdminQuotaUsageByUser(days = 7, limit = 100) {
    return backendAPI.get('/api/admin/api-management/usage/quota-by-user', {
        params: { days, limit },
    });
}

export async function apiAdminApiUsageByEndpoint(days = 7, limit = 50) {
    return backendAPI.get('/api/admin/api-management/usage/by-endpoint', {
        params: { days, limit },
    });
}

export async function apiAdminApiUsageByModel(days = 7, limit = 50) {
    return backendAPI.get('/api/admin/api-management/usage/by-model', {
        params: { days, limit },
    });
}

export async function apiAdminApiLogs(limit = 500, offset = 0, username?: string, endpoint?: string, days = 7) {
    const params: { limit: number; offset: number; days: number; endpoint?: any; username?: any } = { limit, offset, days };
    if (username) params.username = username;
    if (endpoint) params.endpoint = endpoint;
    return backendAPI.get('/api/admin/api-management/logs', { params });
}

export async function apiAdminQuotaConfig() {
    return backendAPI.get('/api/admin/api-management/quota-config');
}

export async function apiAdminUserTodayUsage(username: any) {
    return backendAPI.get(
        `/api/admin/api-management/user/${encodeURIComponent(username)}/today-usage`,
    );
}

// ==================== API 密钥管理 ====================

export async function apiAdminGetApiKeysStatus() {
    return backendAPI.get('/api/admin/api-keys/status');
}

export async function apiAdminSetApiKey(keyName: string, keyValue: string) {
    return backendAPI.post('/api/admin/api-keys/set', {
        key_name: keyName,
        key_value: keyValue,
    });
}

export async function apiAdminAppendApiKeyBackup(keyName: string, keyValue: string) {
    return backendAPI.post(`/api/admin/api-keys/${encodeURIComponent(keyName)}/backups`, {
        key_value: keyValue,
    });
}

export async function apiAdminReplaceApiKeyBackups(keyName: any, backupValues = []) {
    return backendAPI.put(`/api/admin/api-keys/${encodeURIComponent(keyName)}/backups`, {
        backup_values: Array.isArray(backupValues) ? backupValues : [],
    });
}

export async function apiAdminDeleteApiKeyBackup(keyName: string, backupId: string | number) {
    return backendAPI.delete(
        `/api/admin/api-keys/${encodeURIComponent(keyName)}/backups/${encodeURIComponent(backupId)}`,
    );
}

export async function apiAdminDeleteApiKey(keyName: any) {
    return backendAPI.delete(`/api/admin/api-keys/${encodeURIComponent(keyName)}`);
}

export async function apiAdminGetApiKey(keyName: any) {
    return backendAPI.get(`/api/admin/api-keys/${encodeURIComponent(keyName)}`);
}

/**
 * 显式拉取密钥明文（V3.7.6：/status 与 GET 默认仅掩码，明文逐 key 按需拉取）。
 * 供管理面板「查看/复制」按钮调用；每次请求本身即审计信号。
 */
export async function apiAdminRevealApiKey(keyName: any) {
    return backendAPI.get(`/api/admin/api-keys/${encodeURIComponent(keyName)}/reveal`);
}

// ==================== Agent 配置管理 ====================

export async function apiAdminGetAgentConfig() {
    return backendAPI.get('/api/admin/agent/config');
}

export async function apiAdminUpdateAgentConfig(payload: any = {}) {
    const safePayload: Record<string, any> = {};

    if ('base_url' in payload) safePayload.base_url = String(payload.base_url || '').trim();
    if ('model' in payload) safePayload.model = String(payload.model || '').trim();
    if (Array.isArray(payload.available_models)) {
        safePayload.available_models = payload.available_models
            .map((item: any) => String(item || '').trim())
            .filter(Boolean)
            .slice(0, 200);
    }
    if ('system_prompt' in payload) safePayload.system_prompt = String(payload.system_prompt || '').trim();
    if (typeof payload.timeout_seconds !== 'undefined')
        safePayload.timeout_seconds = Number(payload.timeout_seconds);
    if (typeof payload.max_tokens !== 'undefined')
        safePayload.max_tokens = Number(payload.max_tokens);
    if (typeof payload.temperature !== 'undefined')
        safePayload.temperature = Number(payload.temperature);
    if (typeof payload.top_p !== 'undefined' && payload.top_p !== null)
        safePayload.top_p = Number(payload.top_p);
    // V3.7.25 CR 修复：本函数是字段白名单，V3.7.25 新增的管理员流式默认值 stream_mode
    // 未登记即被静默丢弃——管理后台选「自动/强制流式/关闭」保存后后端永远收不到，
    // system_config.agent_stream_mode 恒为默认 auto，整条「管理员默认」链路形同虚设。
    // 与后端 AgentConfigUpdateRequest.stream_mode（Literal["auto","on","off"]）对齐：
    // 这里只做大小写/空白归一，非法值交由后端 422 拦下，不擅自兜底成合法值。
    if (typeof payload.stream_mode !== 'undefined' && payload.stream_mode !== null)
        safePayload.stream_mode = String(payload.stream_mode).trim().toLowerCase();
    // V3.7.25 CR：旧版 stream 布尔开关已彻底移除——后端 AgentConfigUpdateRequest 自始就没有
    // 此字段（pydantic 按 extra 忽略），AdminControlPanel 那个从未生效的复选框也已一并删除。
    if (typeof payload.extra_body !== 'undefined' && payload.extra_body !== null)
        safePayload.extra_body = payload.extra_body;

    return backendAPI.post('/api/admin/agent/config', safePayload);
}

// ==================== 默认底图配置 ====================

/** 获取管理员配置的全局默认底图索引 */
export async function apiAdminGetDefaultBasemapIndex() {
    return backendAPI.get('/api/admin/config/default-basemap-index');
}

/** 设置全局默认底图索引（对应 BASEMAP_PRESETS 数组下标） */
export async function apiAdminUpdateDefaultBasemapIndex(index: any) {
    return backendAPI.post('/api/admin/config/default-basemap-index', { index: Number(index) });
}

// ==================== 下载任务 TTL 配置 ====================

/** 获取下载任务 TTL 配置（分钟） */
export async function apiAdminGetDownloadTTL() {
    return backendAPI.get('/api/admin/config/download-ttl');
}

/** 更新下载任务 TTL 配置（分钟） */
export async function apiAdminUpdateDownloadTTL(ttlMinutes: any) {
    return backendAPI.post('/api/admin/config/download-ttl', { ttl_minutes: Number(ttlMinutes) });
}

// ==================== 下载配额估算（统一 API 配额池）===================

/** 估算给定瓦片数的下载配额消耗（不消耗） */
export async function apiEstimateDownloadCost(tileCount: any) {
    return backendAPI.get('/api/auth/download-quota/estimate', { params: { tile_count: tileCount } });
}

// ==================== API 配额配置（统一配额池）===================

/** 获取当前 API 配额配置 */
export async function apiAdminGetApiQuota() {
    return backendAPI.get('/api/admin/config/api-quota');
}

/** 更新 API 配额配置（admin 参数可选，兼容旧调用） */
export async function apiAdminUpdateApiQuota(
    guestQuota: number | string,
    registeredQuota: number | string,
    adminQuota?: number | string,
) {
    const payload: Record<string, number> = {
        guest_daily_quota: Number(guestQuota),
        registered_daily_quota: Number(registeredQuota),
    };
    if (adminQuota !== undefined && adminQuota !== null && adminQuota !== '') {
        payload.admin_daily_quota = Number(adminQuota);
    }
    return backendAPI.post('/api/admin/config/api-quota', payload);
}

// ==================== Agent tokens_per_unit 配置 ====================

/** 获取 Agent tokens_per_unit 配置 */
export async function apiAdminGetAgentTokensPerUnit() {
    return backendAPI.get('/api/admin/config/agent-tokens-per-unit');
}

// ==================== 瓦片代理限流（L2）===================

/** 获取瓦片/纠偏代理限流（每 IP 每分钟；0=不限流） */
export async function apiAdminGetProxyRateLimit() {
    return backendAPI.get('/api/admin/config/proxy-rate-limit');
}

/** 更新瓦片/纠偏代理限流 */
export async function apiAdminUpdateProxyRateLimit(rateLimit: any) {
    return backendAPI.post('/api/admin/config/proxy-rate-limit', {
        rate_limit: Number(rateLimit),
    });
}

/** 更新 Agent tokens_per_unit 配置 */
export async function apiAdminUpdateAgentTokensPerUnit(tokensPerUnit: any) {
    return backendAPI.post('/api/admin/config/agent-tokens-per-unit', {
        tokens_per_unit: Number(tokensPerUnit),
    });
}
