"""
IP 地理定位统一服务

功能：
- 统一的 IP 定位接口，支持多服务降级
- 内存 TTL 缓存，避免重复请求
- 服务优先级：高德（精度高）→ ip-api.com（免费无限制）→ ipapi.co（备用）

使用方式：
    from services.ip_geo import ip_geo_service

    result = await ip_geo_service.locate(ip="8.8.8.8")
    if result:
        print(result.city, result.country)
"""

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional

import httpx

from config import get_int, get_str
from core.log_sanitizer import sanitize_log_text

logger = logging.getLogger(__name__)

# ==================== 配置 ====================

# 高德 IP 定位（优先由 L2 api_keys.amap_key 动态读取，env 仅旧部署兜底）
AMAP_IP_ENDPOINT = get_str("IP_GEO_AMAP_ENDPOINT")

# ip-api.com（免费，无速率限制，仅 HTTP）
IP_API_ENDPOINT = get_str("IP_GEO_IP_API_ENDPOINT")

# ipwho.is（免费，不屏蔽数据中心 IP，支持 HTTPS）
IPWHO_ENDPOINT = get_str("IP_GEO_IPWHO_ENDPOINT")

# ipapi.co（有速率限制 30次/分钟）
IPAPI_ENDPOINT = get_str("IP_GEO_IPAPI_ENDPOINT")

# HTTP 客户端配置
HTTP_TIMEOUT = httpx.Timeout(
    connect=float(get_int("IP_GEO_TIMEOUT_CONNECT_SECONDS", 3, minimum=1, maximum=120)),
    read=float(get_int("IP_GEO_TIMEOUT_READ_SECONDS", 5, minimum=1, maximum=300)),
    write=float(get_int("IP_GEO_TIMEOUT_WRITE_SECONDS", 5, minimum=1, maximum=300)),
    pool=float(get_int("IP_GEO_TIMEOUT_POOL_SECONDS", 3, minimum=1, maximum=120)),
)
HTTP_HEADERS = {
    "User-Agent": get_str("IP_GEO_USER_AGENT"),
    "Accept": "application/json",
}

# 缓存配置
CACHE_TTL = get_int("IP_GEO_CACHE_TTL_SECONDS", 3600, minimum=60, maximum=24 * 3600)
CACHE_MAX_SIZE = get_int("IP_GEO_CACHE_MAX_SIZE", 2000, minimum=1, maximum=100000)
NEGATIVE_CACHE_TTL = 120
# 总超时预算（避免 4 个上游串行叠加最差 24–32s 拖慢调用方）
IP_GEO_TOTAL_BUDGET_SECONDS = 4.0


# ==================== 数据模型 ====================

@dataclass
class IpGeoResult:
    """IP 地理定位结果"""
    ip: str
    country: str
    country_code: str
    region: str  # 省份/州
    city: str
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    source: str = "unknown"  # "amap", "ip-api", "ipwho", "ipapi"

    @property
    def province(self) -> str:
        """兼容旧代码的 province 字段"""
        return self.region


# ─── 私有 IP 检测 ───
# Docker 容器 IP（172.18.0.1 等）属于私有地址段，任何外部服务都无法定位。
# 使用标准库 ipaddress 判断，避免无意义的外部请求和 403/超时日志噪音。


def _is_private_ip(ip: str) -> bool:
    """判断是否为私有/保留/非公网 IP（含 IPv6 zone-id 拒绝，复用 core.net_guard 单点）"""
    text = str(ip or "").strip()
    if not text or "%" in text:
        return True
    try:
        import ipaddress
        from core.net_guard import is_private_ip

        parsed = ipaddress.ip_address(text)
        if getattr(parsed, "scope_id", None) is not None:
            return True
        return is_private_ip(parsed)
    except ValueError:
        return True  # 非法 IP 格式，视为私有（跳过）


# ==================== 缓存实现 ====================

class _TTLCache:
    """简单的 TTL 内存缓存，带命中率统计"""

    def __init__(self, ttl: int = CACHE_TTL, max_size: int = CACHE_MAX_SIZE):
        self._store: Dict[str, Dict[str, Any]] = {}
        self._ttl = ttl
        self._max_size = max_size
        self._hits = 0
        self._misses = 0

    def get(self, key: str) -> Optional[IpGeoResult]:
        """获取缓存，过期返回 None"""
        entry = self._store.get(key)
        if not entry:
            self._misses += 1
            return None
        if entry.get("expire_at", 0) <= time.time():
            self._store.pop(key, None)
            self._misses += 1
            return None
        self._hits += 1
        return entry.get("data")

    def set(self, key: str, data: IpGeoResult) -> None:
        """设置缓存，自动清理过期条目"""
        if not key or not data:
            return

        # 缓存满时清理
        if len(self._store) >= self._max_size:
            self._evict_expired()
            if len(self._store) >= self._max_size:
                oldest = next(iter(self._store), None)
                if oldest:
                    self._store.pop(oldest, None)

        self._store[key] = {
            "data": data,
            "expire_at": time.time() + self._ttl,
        }

    def _evict_expired(self) -> None:
        """清理所有过期条目"""
        now = time.time()
        expired = [k for k, v in self._store.items() if v.get("expire_at", 0) <= now]
        for k in expired:
            self._store.pop(k, None)

    def clear(self) -> None:
        """清空缓存"""
        self._store.clear()
        self._hits = 0
        self._misses = 0

    @property
    def stats(self) -> Dict[str, Any]:
        """返回缓存统计信息"""
        total = self._hits + self._misses
        return {
            "size": len(self._store),
            "max_size": self._max_size,
            "hits": self._hits,
            "misses": self._misses,
            "hit_rate": round(self._hits / total, 4) if total > 0 else 0,
        }


# 全局缓存实例
_cache = _TTLCache()


def _cache_key(ip: str, prefer_amap: bool) -> str:
    """缓存键按解析模式分维：prefer_amap=False 不得复用高德预热结果。"""
    return f"{ip}|{'amap' if prefer_amap else 'free'}"


def _resolve_amap_key() -> str:
    """读取 L2 高德 key；旧部署若仍写 env，则作为兜底兼容。"""
    try:
        from api.api_keys_management import _get_api_key_candidates_sync

        candidates = _get_api_key_candidates_sync("amap_key")
        if candidates:
            return str(candidates[0] or "").strip()
    except Exception:
        pass
    return (
        get_str("AMAP_WEB_SERVICE_KEY", "")
        or get_str("AMAP_KEY", "")
        or get_str("GAODE_KEY", "")
    )


# ==================== 服务实现 ====================

class IpGeoService:
    """IP 地理定位服务"""

    def __init__(self):
        self._client: Optional[httpx.AsyncClient] = None
        self._client_lock = asyncio.Lock()
        self._neg_cache: Dict[str, float] = {}
        self._inflight: Dict[str, asyncio.Future] = {}

    def _is_negative_cached(self, key: str) -> bool:
        expire_at = self._neg_cache.get(key)
        if expire_at is None:
            return False
        if expire_at <= time.monotonic():
            self._neg_cache.pop(key, None)
            return False
        return True

    def _mark_negative_cached(self, key: str) -> None:
        if len(self._neg_cache) >= CACHE_MAX_SIZE:
            now_m = time.monotonic()
            expired = [k for k, exp in self._neg_cache.items() if exp <= now_m]
            for k in expired:
                self._neg_cache.pop(k, None)
            if len(self._neg_cache) >= CACHE_MAX_SIZE:
                oldest = next(iter(self._neg_cache), None)
                if oldest:
                    self._neg_cache.pop(oldest, None)
        self._neg_cache[key] = time.monotonic() + NEGATIVE_CACHE_TTL

    async def _get_client(self) -> httpx.AsyncClient:
        """获取或创建 HTTP 客户端（线程安全）"""
        if self._client is not None and not self._client.is_closed:
            return self._client
        async with self._client_lock:
            # 双重检查：等待锁期间可能已被其他协程创建
            if self._client is not None and not self._client.is_closed:
                return self._client
            self._client = httpx.AsyncClient(
                timeout=HTTP_TIMEOUT,
                headers=HTTP_HEADERS,
                follow_redirects=True,
            )
            return self._client

    def get_cached(self, ip: str, *, prefer_amap: bool = True) -> Optional[IpGeoResult]:
        """纯内存读取正缓存，不发起网络请求。"""
        if not ip or _is_private_ip(ip):
            return None
        return _cache.get(_cache_key(ip, prefer_amap))

    def is_negative_cached(self, ip: str, *, prefer_amap: bool = True) -> bool:
        """纯内存检查负缓存，不发起网络请求。"""
        if not ip or _is_private_ip(ip):
            return False
        return self._is_negative_cached(_cache_key(ip, prefer_amap))

    async def locate(
        self,
        ip: str = "",
        *,
        prefer_amap: bool = True,
        use_cache: bool = True,
    ) -> Optional[IpGeoResult]:
        """
        定位 IP 地址

        Args:
            ip: IP 地址，留空则返回 None（需要调用方传入）
            prefer_amap: 是否优先使用高德（需要配置 AMAP_KEY）
            use_cache: 是否使用缓存

        Returns:
            IpGeoResult 或 None（所有服务都失败时）
        """
        if not ip or _is_private_ip(ip):
            return None

        key = _cache_key(ip, prefer_amap)

        # 1. 检查正/负缓存
        if use_cache:
            cached = _cache.get(key)
            if cached:
                return cached
            if self._is_negative_cached(key):
                return None

        # 1.5 同键并发请求合并（singleflight），防止冷 IP 重复打满上游配额
        inflight = self._inflight.get(key)
        if inflight is not None:
            return await asyncio.shield(inflight)

        loop = asyncio.get_running_loop()
        future: asyncio.Future = loop.create_future()

        def _consume_future_exc(fut: asyncio.Future) -> None:
            if not fut.cancelled():
                fut.exception()

        future.add_done_callback(_consume_future_exc)
        self._inflight[key] = future
        try:
            try:
                result = await asyncio.wait_for(
                    self._locate_uncached(ip, prefer_amap=prefer_amap, key=key),
                    timeout=IP_GEO_TOTAL_BUDGET_SECONDS,
                )
            except asyncio.TimeoutError:
                self._mark_negative_cached(key)
                logger.warning(
                    "IP 定位超过总预算 %.1fs，已提前降级: ip=%s",
                    IP_GEO_TOTAL_BUDGET_SECONDS,
                    sanitize_log_text(ip),
                )
                result = None
            if not future.done():
                future.set_result(result)
            return result
        except asyncio.CancelledError:
            if not future.done():
                future.cancel()
            raise
        except BaseException as exc:
            if not future.done():
                future.set_exception(exc)
            raise
        finally:
            self._inflight.pop(key, None)

    async def _locate_uncached(
        self,
        ip: str,
        *,
        prefer_amap: bool,
        key: str,
    ) -> Optional[IpGeoResult]:
        # 2. 尝试服务（按优先级）
        result = None

        # 优先级 1: 高德（精度高，有 key 时使用）
        amap_key = await asyncio.to_thread(_resolve_amap_key) if prefer_amap else ""
        if prefer_amap and amap_key:
            result = await self._locate_amap(ip, amap_key)
            if result:
                _cache.set(key, result)
                self._neg_cache.pop(key, None)
                return result

        # 优先级 2: ipwho.is（免费，HTTPS，不屏蔽数据中心 IP）
        result = await self._locate_ipwho(ip)
        if result:
            _cache.set(key, result)
            self._neg_cache.pop(key, None)
            return result

        # 优先级 3: ip-api.com（免费，仅 HTTP，不稳定，可能返回 502）
        result = await self._locate_ip_api(ip)
        if result:
            _cache.set(key, result)
            self._neg_cache.pop(key, None)
            return result

        # 优先级 4: ipapi.co（有速率限制，最后兜底）
        result = await self._locate_ipapi(ip)
        if result:
            _cache.set(key, result)
            self._neg_cache.pop(key, None)
            return result

        self._mark_negative_cached(key)
        logger.warning("所有 IP 定位服务都失败: ip=%s", sanitize_log_text(ip))
        return None

    async def _locate_amap(self, ip: str, amap_key: str) -> Optional[IpGeoResult]:
        """
        高德 IP 定位

        注意：高德 IP 定位仅支持中国境内 IP，返回 province/city。
        country_code 固定为 CN（高德不返回此字段且仅覆盖中国）。
        """
        try:
            client = await self._get_client()
            resp = await client.get(
                AMAP_IP_ENDPOINT,
                params={"ip": ip, "key": amap_key},
            )

            if resp.status_code != 200:
                return None

            try:
                data = resp.json()
            except ValueError:
                logger.debug("高德返回非 JSON 响应: ip=%s", sanitize_log_text(ip))
                return None

            if not isinstance(data, dict) or data.get("status") != "1":
                error_msg = str(data.get("info", "")) if isinstance(data, dict) else ""
                if "查询" in error_msg or "服务" in error_msg:
                    logger.warning("高德 IP 定位配额用完: %s", sanitize_log_text(error_msg))
                return None

            # 高德对境外/无归属 IP 仍返回 status="1" 且 province=[] / city=[]；
            # 必须校验为非空字符串，否则返回 None 让上游继续降级到 ipwho.is / ip-api / ipapi.co。
            raw_province = data.get("province")
            raw_city = data.get("city")
            province = raw_province.strip() if isinstance(raw_province, str) else ""
            city = raw_city.strip() if isinstance(raw_city, str) else ""
            if not province and not city:
                return None

            # 高德仅覆盖中国 IP，country/country_code 固定
            return IpGeoResult(
                ip=ip,
                country="中国",
                country_code="CN",
                region=province,
                city=city,
                source="amap",
            )
        except Exception as e:
            logger.debug("高德 IP 定位失败: ip=%s, error=%s", sanitize_log_text(ip), sanitize_log_text(e))
            return None

    async def _locate_ip_api(self, ip: str) -> Optional[IpGeoResult]:
        """ip-api.com 定位（免费无限制）"""
        try:
            client = await self._get_client()
            resp = await client.get(f"{IP_API_ENDPOINT}/{ip}")

            if resp.status_code != 200:
                return None

            try:
                data = resp.json()
            except ValueError:
                logger.debug("ip-api.com 返回非 JSON 响应: ip=%s", sanitize_log_text(ip))
                return None

            if not isinstance(data, dict) or data.get("status") != "success":
                return None

            return IpGeoResult(
                ip=data.get("query", ip),
                country=data.get("country", ""),
                country_code=data.get("countryCode", ""),
                region=data.get("regionName", ""),
                city=data.get("city", ""),
                latitude=data.get("lat"),
                longitude=data.get("lon"),
                source="ip-api",
            )
        except Exception as e:
            logger.debug("ip-api.com 定位失败: ip=%s, error=%s", sanitize_log_text(ip), sanitize_log_text(e))
            return None

    async def _locate_ipwho(self, ip: str) -> Optional[IpGeoResult]:
        """ipwho.is 定位（免费，支持 HTTPS，不屏蔽数据中心 IP）"""
        try:
            client = await self._get_client()
            resp = await client.get(f"{IPWHO_ENDPOINT}/{ip}")

            if resp.status_code != 200:
                return None

            try:
                data = resp.json()
            except ValueError:
                logger.debug("ipwho.is 返回非 JSON 响应: ip=%s", sanitize_log_text(ip))
                return None

            if not isinstance(data, dict) or not data.get("success", True):
                return None

            return IpGeoResult(
                ip=data.get("ip", ip),
                country=data.get("country", ""),
                country_code=data.get("country_code", ""),
                region=data.get("region", ""),
                city=data.get("city", ""),
                latitude=data.get("latitude"),
                longitude=data.get("longitude"),
                source="ipwho",
            )
        except Exception as e:
            logger.debug("ipwho.is 定位失败: ip=%s, error=%s", sanitize_log_text(ip), sanitize_log_text(e))
            return None

    async def _locate_ipapi(self, ip: str) -> Optional[IpGeoResult]:
        """ipapi.co 定位（有速率限制，作为最后备用）"""
        try:
            client = await self._get_client()
            resp = await client.get(f"{IPAPI_ENDPOINT}/{ip}/json/")

            if resp.status_code != 200:
                if resp.status_code == 429:
                    logger.warning("ipapi.co 速率限制 (429)")
                return None

            # 防止非 JSON 响应导致未捕获异常
            try:
                data = resp.json()
            except ValueError:
                logger.debug("ipapi.co 返回非 JSON 响应: ip=%s", sanitize_log_text(ip))
                return None

            if not isinstance(data, dict) or data.get("error"):
                return None

            return IpGeoResult(
                ip=data.get("ip", ip),
                country=data.get("country_name", ""),
                country_code=data.get("country_code", ""),
                region=data.get("region", ""),
                city=data.get("city", ""),
                latitude=data.get("latitude"),
                longitude=data.get("longitude"),
                source="ipapi",
            )
        except (httpx.TimeoutException, httpx.RequestError) as e:
            logger.debug("ipapi.co 网络异常: ip=%s, error=%s", sanitize_log_text(ip), sanitize_log_text(e))
            return None
        except Exception as e:
            logger.debug("ipapi.co 定位失败: ip=%s, error=%s", sanitize_log_text(ip), sanitize_log_text(e))
            return None

    async def close(self) -> None:
        """关闭 HTTP 客户端，释放连接池资源"""
        async with self._client_lock:
            if self._client is not None and not self._client.is_closed:
                await self._client.aclose()
            self._client = None
        logger.info("IP 定位服务已关闭，缓存统计: %s", _cache.stats)

    def clear_cache(self) -> None:
        """清空缓存"""
        _cache.clear()
        self._neg_cache.clear()

    @property
    def cache_stats(self) -> Dict[str, Any]:
        """返回缓存统计信息，供运维监控使用"""
        return _cache.stats


# 全局服务实例
ip_geo_service = IpGeoService()
