"""网络出站护栏（SSRF 判定单点）。

用途：agent `override_base_url` 等「按调用方 URL 出站」场景的主机校验。
**不是**公开代理；本仓库无 /proxy 中转（已迁出，见 tile-proxy 开源仓）。

导出：
- coerce_ip_literal(host)         非点分十进制 IP 字面量归一（inet_aton 语义）
- is_private_ip(ip)               IP 是否属于不可代为访问的段
- is_disallowed_host(host)        host 字面量判定（本机名/内网后缀/IP 字面量），**不做 DNS**
- is_loopback_host(host)          是否指向本机回环
- resolve_host_has_private_ip(h)  DNS 解析后复判（堵域名指向内网；解析失败视为不安全）
- host_matches_allowlist(h, list) 白名单匹配（精确 + `*.suffix` 通配 + 裸后缀）
- parse_host_allowlist(raw)       逗号分隔白名单串解析
- SSRFBlockedError                SSRF 护栏拒绝异常
- resolve_public_ips(h)           无缓存实时 DNS 解析并校验全部 IP 为公网
- validate_outbound_url(url, ...) 严格校验出站 URL（仅 http/https + 私网/DNS 拦截）
- SafeAsyncNetworkBackend         httpcore 网络后端（TCP 建连阶段绑定已校验公网 IP，堵 DNS rebinding）
- build_ssrf_safe_transport(...)  构造绑定 SafeAsyncNetworkBackend 的 httpx.AsyncHTTPTransport
"""

import asyncio
import ipaddress
import socket
from typing import Any, Callable, Iterable, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit, urlunsplit

import httpcore
import httpx

# 本机/内网保留名（字面量层面直接拒绝，无需解析）
LOCAL_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    # Docker Desktop 本地后端访问宿主服务的标准 host-gateway 别名；仅用于
    # AGENT_ALLOW_INSECURE_BASE_URL=true 的回环 http 调试，生产默认关闭。
    "host.docker.internal",
}
LOCAL_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa")

import threading
import time

# DNS 解析结果缓存：{host: (到期时间戳 monotonic, 是否含私网 IP)}；解析有网络开销，瓦片请求高频故加短缓存
_DNS_GUARD_TTL_SECONDS = 60.0
_dns_guard_lock = threading.Lock()
_dns_guard_cache: dict = {}


def normalize_host(hostname: str) -> str:
    """host 归一：去空白、去 IPv6 的 [] 包裹、转小写、去尾点（DNS 根点）。"""
    return str(hostname or "").strip().strip("[]").lower().rstrip(".")


def coerce_ip_literal(hostname: str) -> Optional[Any]:
    """把各种「非点分十进制」IP 字面量归一为 ipaddress 对象。

    参数：hostname —— URL 中的 host 部分（已去 [] 包裹的 IPv6 亦可）。
    返回：IPv4Address/IPv6Address；host 不是 IP 字面量（普通域名）时返回 None。
    核心逻辑：标准解析失败后，按 C 库 inet_aton 语义补齐 1~3 段写法与整数/十六进制/八进制形式——
    `2130706433`、`0x7f000001`、`127.1`、`0177.0.0.1` 全部等价于 127.0.0.1，
    只按点分十进制过滤会被这些写法绕过。

    （实现自 api/agent_chat/utils.py 迁入，逐行等价——V3.4.63 的 23 例单测语义不变。）
    """
    host = str(hostname or "").strip().strip("[]")
    if not host:
        return None

    try:
        return ipaddress.ip_address(host)
    except ValueError:
        pass

    parts = host.split(".")
    if len(parts) > 4 or not all(parts):
        return None

    values: List[int] = []
    for piece in parts:
        text = piece.lower()
        try:
            if text.startswith("0x"):
                values.append(int(text, 16))
            elif text.startswith("0") and len(text) > 1:
                values.append(int(text, 8))
            else:
                values.append(int(text, 10))
        except ValueError:
            return None  # 含非数字字符 → 普通域名

    # inet_aton：最后一段填满剩余字节（如 127.1 → 127.0.0.1；2130706433 → 单段 32 位）
    packed = 0
    head, tail = values[:-1], values[-1]
    if any(item < 0 or item > 0xFF for item in head):
        return None
    remaining_bits = 32 - 8 * len(head)
    if remaining_bits <= 0 or tail < 0 or tail >= (1 << remaining_bits):
        return None
    for index, item in enumerate(head):
        packed |= item << (32 - 8 * (index + 1))
    packed |= tail

    try:
        return ipaddress.ip_address(packed)
    except ValueError:
        return None


def is_private_ip(ip: Any) -> bool:
    """IP 是否属于「后端不得代为访问」的段（私网/回环/链路本地/保留/组播/未指定/非全局）。

    注：`not ip.is_global` 额外覆盖 100.64.0.0/10（CGNAT/共享地址空间）等
    `is_private` 为 False 但不可路由到公网的地址，防止 SSRF 经由运营商级 NAT 段。
    """
    if ip is None:
        return False
    if isinstance(ip, str):
        text = ip.strip().strip("[]")
        if not text or "%" in text:
            return True
        try:
            ip = ipaddress.ip_address(text)
        except ValueError:
            return True
    return bool(
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    )


def is_disallowed_host(hostname: str) -> bool:
    """host **字面量**是否属于内网/本机目标（不做 DNS 解析）。

    参数：hostname —— URL host。返回：True=拒绝（空 host 亦拒绝，fail-closed）。
    核心逻辑：先按本机名/内网后缀字面量拒绝，再把 IP 字面量归一后按私网属性拒绝；
    普通域名返回 False，由 `resolve_host_has_private_ip` 决定是否进一步解析复判。
    """
    host = normalize_host(hostname)
    if not host:
        return True
    if host in LOCAL_HOSTNAMES or host.endswith(LOCAL_HOST_SUFFIXES):
        return True
    return is_private_ip(coerce_ip_literal(host))


def is_loopback_host(hostname: str) -> bool:
    """host 是否指向本机回环（供「允许 http 明文仅限本机」类放行判定）。"""
    host = normalize_host(hostname)
    if host in LOCAL_HOSTNAMES:
        return True
    ip = coerce_ip_literal(host)
    return bool(ip is not None and ip.is_loopback)


def resolve_host_has_private_ip(hostname: str, *, timeout: float = 1.0) -> Tuple[bool, str]:
    """DNS 解析 host 后判断是否落在私网段（堵「域名 A 记录指向内网」的绕过）。

    参数：hostname —— URL host；timeout —— 解析超时秒数。
    返回：(是否不安全, 原因串)；解析失败按 **fail-closed** 视为不安全。
    核心逻辑：`getaddrinfo` 取全部 A/AAAA，任一落私网即拒（DNS rebinding 场景无法完全消除，
    但代理请求紧随判定发出，窗口极小）；结果按 60s TTL 缓存，避免高频瓦片请求逐次解析。
    """
    host = normalize_host(hostname)
    if not host:
        return True, "空主机名"

    # IP 字面量无需解析，交由 is_disallowed_host 判定（此处直接复用其结论）
    literal = coerce_ip_literal(host)
    if literal is not None:
        return is_private_ip(literal), "IP 字面量"

    now = time.monotonic()
    with _dns_guard_lock:
        cached = _dns_guard_cache.get(host)
        if cached and cached[0] > now:
            return cached[1], "缓存结果"

    # 注：不在 worker 线程中调用进程全局的 socket.setdefaulttimeout()（它本身不影响
    # getaddrinfo，且并发线程交叉恢复会永久污染全局 socket 默认超时）。
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except Exception as exc:  # DNS 失败/超时：fail-closed（不缓存，下次重试）
        return True, f"解析失败：{exc!r}"

    if not infos:
        return True, "解析结果为空"

    unsafe = False
    for info in infos:
        address = info[4][0] if isinstance(info[4], tuple) and info[4] else ""
        try:
            ip = ipaddress.ip_address(str(address).split("%")[0])
        except ValueError:
            continue
        if is_private_ip(ip):
            unsafe = True
            break

    with _dns_guard_lock:
        # 缓存无界增长防御：条目极多时先整表清空再写入
        if len(_dns_guard_cache) > 2048:
            _dns_guard_cache.clear()
        _dns_guard_cache[host] = (time.monotonic() + _DNS_GUARD_TTL_SECONDS, unsafe)
    return unsafe, "解析后判定"


def parse_host_allowlist(raw: Any) -> List[str]:
    """解析逗号分隔的 host 白名单串 → 归一小写列表（空串/None → 空列表=不启用）。"""
    if not raw:
        return []
    if isinstance(raw, (list, tuple, set)):
        items: Iterable[Any] = raw
    else:
        items = str(raw).split(",")
    result: List[str] = []
    for item in items:
        text = normalize_host(item).lstrip("*").lstrip(".")
        if text:
            result.append(text)
    return result


def host_matches_allowlist(hostname: str, allowlist: Sequence[str]) -> bool:
    """host 是否命中白名单（精确匹配或作为其子域）。

    安全规则：白名单为空时恒 False（=拒绝所有），必须显式配置白名单才启用代理。
    """
    if not allowlist:
        return False
    host = normalize_host(hostname)
    if not host:
        return False
    return any(host == item or host.endswith(f".{item}") for item in allowlist)


class SSRFBlockedError(ValueError):
    """出站请求被 SSRF 护栏拒绝时抛出（协议非法、私网/元数据目标、DNS 异常或重绑定）。"""


def resolve_public_ips(hostname: str) -> List[str]:
    """无缓存实时 DNS 解析 host，并校验全部 A/AAAA 记录均为公网地址。

    与带 60s TTL 缓存的 `resolve_host_has_private_ip` 不同，本函数专用于实际出站
    建连与逐跳重定向校验，杜绝缓存滞后与 DNS rebinding 窗口；解析失败/结果为空
    /含 IPv6 zone-id/任一记录落在非公网段均 fail-closed 抛 `SSRFBlockedError`。
    """
    host = normalize_host(hostname)
    if not host:
        raise SSRFBlockedError("目标主机名为空")
    if "%" in host:
        raise SSRFBlockedError(f"目标主机名包含非法 zone-id：{host}")
    if is_disallowed_host(host):
        raise SSRFBlockedError(f"目标主机属于本机/内网/保留地址：{host}")

    literal = coerce_ip_literal(host)
    if literal is not None:
        if is_private_ip(literal):
            raise SSRFBlockedError(f"目标 IP 属于非公网地址：{literal}")
        return [str(literal)]

    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except Exception as exc:
        raise SSRFBlockedError(f"目标域名 DNS 解析失败：{host} ({exc!r})") from exc

    if not infos:
        raise SSRFBlockedError(f"目标域名 DNS 解析结果为空：{host}")

    public_ips: List[str] = []
    seen: set[str] = set()
    for info in infos:
        raw_address = str(info[4][0]) if isinstance(info[4], tuple) and info[4] else ""
        if not raw_address or "%" in raw_address:
            raise SSRFBlockedError(f"目标域名解析出非法地址：{host}")
        try:
            ip = ipaddress.ip_address(raw_address)
        except ValueError as exc:
            raise SSRFBlockedError(f"目标域名解析出无效 IP：{host}") from exc
        if is_private_ip(ip):
            raise SSRFBlockedError(f"目标域名解析到非公网地址：{host} -> {ip}")
        ip_str = str(ip)
        if ip_str not in seen:
            seen.add(ip_str)
            public_ips.append(ip_str)

    if not public_ips:
        raise SSRFBlockedError(f"目标域名未解析出有效公网 IP：{host}")
    return public_ips


def validate_outbound_url(
    url: str,
    *,
    allow_private_hosts: bool = False,
    resolver: Optional[Callable[[str], List[str]]] = None,
) -> Tuple[str, Optional[List[str]]]:
    """校验单次出站 URL 并返回 `(规范化URL, 已校验公网IP列表或None)`。

    - 恒拒绝非字符串、控制字符、非 http/https 协议、空主机、非法端口与 netloc 反斜杠；
    - 剥离 fragment；
    - `allow_private_hosts=False` 时强制字面量 + 实时 DNS 全部公网校验。
    """
    if not isinstance(url, str):
        raise SSRFBlockedError("出站 URL 必须是字符串")
    text = url.strip()
    if not text:
        raise SSRFBlockedError("出站 URL 不能为空")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in text):
        raise SSRFBlockedError("出站 URL 含非法控制字符")

    try:
        parts = urlsplit(text)
    except ValueError as exc:
        raise SSRFBlockedError(f"出站 URL 格式无效：{exc}") from exc

    scheme = (parts.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise SSRFBlockedError(f"仅允许 http/https 协议，已拒绝：{scheme or '<empty>'}")
    if "\\" in (parts.netloc or ""):
        raise SSRFBlockedError("出站 URL 主机部分含非法反斜杠")
    hostname = parts.hostname
    if not hostname:
        raise SSRFBlockedError("出站 URL 缺少主机名")
    try:
        _ = parts.port
    except ValueError as exc:
        raise SSRFBlockedError(f"出站 URL 端口无效：{exc}") from exc

    normalized = urlunsplit((scheme, parts.netloc, parts.path, parts.query, ""))
    if allow_private_hosts:
        return normalized, None

    if is_disallowed_host(hostname):
        raise SSRFBlockedError(f"目标主机属于本机/内网/保留地址：{hostname}")
    resolve_fn = resolver or resolve_public_ips
    ips = resolve_fn(hostname)
    if not ips:
        raise SSRFBlockedError(f"目标域名未解析出有效公网 IP：{hostname}")
    return normalized, ips


class SafeAsyncNetworkBackend(httpcore.AsyncNetworkBackend):
    """在 TCP 建连瞬间实时校验并直接绑定公网 IP 的 httpcore 网络后端。

    连接目标改为已校验的公网 IP 字面量，httpcore 随后在 start_tls 阶段仍以原始域名
    做 TLS SNI 与证书主机名校验，从而彻底消除校验与建连之间的 DNS rebinding TOCTOU。
    """

    def __init__(
        self,
        *,
        allow_private_hosts: bool = False,
        resolver: Optional[Callable[[str], List[str]]] = None,
        inner: Optional[httpcore.AsyncNetworkBackend] = None,
    ) -> None:
        self._allow_private_hosts = allow_private_hosts
        self._resolver = resolver or resolve_public_ips
        self._inner = inner or httpcore.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: Optional[float] = None,
        local_address: Optional[str] = None,
        socket_options: Optional[Iterable[Any]] = None,
    ) -> httpcore.AsyncNetworkStream:
        if self._allow_private_hosts:
            return await self._inner.connect_tcp(
                host=host,
                port=port,
                timeout=timeout,
                local_address=local_address,
                socket_options=socket_options,
            )

        try:
            ips = await asyncio.to_thread(self._resolver, host)
            if not ips:
                raise SSRFBlockedError(f"目标域名未解析出有效公网 IP：{host}")
            validated_ips: List[str] = []
            for ip_text in ips:
                literal = coerce_ip_literal(ip_text)
                if literal is None or is_private_ip(literal):
                    raise SSRFBlockedError(f"解析返回非公网或无效 IP：{host} -> {ip_text}")
                validated_ips.append(str(literal))
        except SSRFBlockedError as exc:
            raise httpcore.ConnectError(f"SSRF blocked: {exc}") from exc

        last_exc: Optional[BaseException] = None
        for ip in validated_ips:
            try:
                return await self._inner.connect_tcp(
                    host=ip,
                    port=port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout, OSError) as exc:
                last_exc = exc
        if last_exc is not None:
            raise last_exc
        raise httpcore.ConnectError(f"无法连接到已校验公网地址：{host}")

    async def connect_unix_socket(
        self,
        path: str,
        timeout: Optional[float] = None,
        socket_options: Optional[Iterable[Any]] = None,
    ) -> httpcore.AsyncNetworkStream:
        raise httpcore.ConnectError("Unix socket connections are disallowed by SSRF guard")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


def build_ssrf_safe_transport(
    *,
    allow_private_hosts: bool = False,
    limits: Optional[httpx.Limits] = None,
    network_backend: Optional[httpcore.AsyncNetworkBackend] = None,
) -> httpx.AsyncHTTPTransport:
    """构造挂载 `SafeAsyncNetworkBackend` 且按开关控制 `trust_env` 的 httpx 传输层。"""
    transport = httpx.AsyncHTTPTransport(
        limits=limits if limits is not None else httpx.Limits(),
        trust_env=allow_private_hosts,
    )
    pool = getattr(transport, "_pool", None)
    if pool is not None and hasattr(pool, "_network_backend"):
        pool._network_backend = network_backend or SafeAsyncNetworkBackend(
            allow_private_hosts=allow_private_hosts,
        )
    return transport
