"""tile_engine / net_guard / georef_engine SSRF 纵深防御回归测试。"""

from __future__ import annotations

import asyncio
from pathlib import Path
import sys
from unittest import mock

import httpcore
import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from config.catalog import CONFIG_CATALOG
from core import net_guard
from core.net_guard import (
    SSRFBlockedError,
    SafeAsyncNetworkBackend,
    build_ssrf_safe_transport,
    resolve_public_ips,
    validate_outbound_url,
)
from domains.tiles.download import tile_engine


class _FakeStreamResponse:
    def __init__(self, status_code: int, chunks: list[bytes] | None = None, headers: dict | None = None):
        self.status_code = status_code
        self._chunks = chunks or []
        self.headers = headers or {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def aiter_bytes(self):
        for chunk in self._chunks:
            yield chunk


class _FakeStreamClient:
    def __init__(self, handler):
        self._handler = handler
        self.calls: list[tuple[str, float, bool]] = []

    def stream(self, method: str, url: str, timeout=None, headers=None, follow_redirects=False):
        self.calls.append((url, float(timeout), follow_redirects))
        return self._handler(url, timeout, headers, follow_redirects)


class _DummyStream(httpcore.AsyncNetworkStream):
    async def read(self, max_bytes: int, timeout=None) -> bytes:
        return b""

    async def write(self, buffer: bytes, timeout=None) -> None:
        return None

    async def aclose(self) -> None:
        return None


class _RecordingInnerBackend(httpcore.AsyncNetworkBackend):
    def __init__(self):
        self.connected: list[tuple[str, int]] = []

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.connected.append((host, port))
        return _DummyStream()

    async def connect_unix_socket(self, path, timeout=None, socket_options=None):
        raise AssertionError("unix socket must never be called")

    async def sleep(self, seconds: float) -> None:
        return None


def test_default_private_host_flags_remain_false():
    assert CONFIG_CATALOG["PROXY_ALLOW_PRIVATE_HOSTS"]["default"] is False
    assert CONFIG_CATALOG["DOWNLOAD_ALLOW_PRIVATE_HOSTS"]["default"] is False

    env_path = Path(__file__).resolve().parents[2] / "deploy" / ".env"
    if env_path.is_file():
        env_text = env_path.read_text(encoding="utf-8")
        assert "PROXY_ALLOW_PRIVATE_HOSTS=false" in env_text
        assert "DOWNLOAD_ALLOW_PRIVATE_HOSTS=false" in env_text


@pytest.mark.parametrize(
    "blocked_url",
    [
        "http://127.0.0.1/0/0/0.png",
        "http://127.1/0/0/0.png",
        "http://2130706433/0/0/0.png",
        "http://0x7f000001/0/0/0.png",
        "http://0177.0.0.1/0/0/0.png",
        "http://10.0.0.1/0/0/0.png",
        "http://172.16.0.10/0/0/0.png",
        "http://192.168.1.1/0/0/0.png",
        "http://100.64.0.1/0/0/0.png",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/0/0/0.png",
        "http://[::ffff:127.0.0.1]/0/0/0.png",
        "http://[::ffff:169.254.169.254]/latest/meta-data/",
        "http://[fe80::1%25eth0]/0/0/0.png",
        "http://localhost/0/0/0.png",
        "http://metadata.google.internal/computeMetadata/v1/",
        "http://service.local/0/0/0.png",
        "file:///etc/passwd",
        "ftp://tiles.example.com/0/0/0.png",
        "gopher://127.0.0.1:6379/_INFO",
        "http://example.com\\@127.0.0.1/0/0/0.png",
        "https://tiles.example.com/0/0/0.png\r\nX-Injected: 1",
    ],
)
def test_validate_outbound_url_rejects_private_metadata_and_bad_schemes(blocked_url: str):
    with pytest.raises(SSRFBlockedError):
        validate_outbound_url(blocked_url, allow_private_hosts=False, resolver=lambda _h: ["93.184.216.34"])


@pytest.mark.parametrize("bad_scheme_url", ["file:///etc/passwd", "ftp://10.0.0.1/a.png", "gopher://127.0.0.1/"])
def test_non_http_schemes_rejected_even_when_allow_private_hosts_enabled(bad_scheme_url: str):
    with pytest.raises(SSRFBlockedError):
        validate_outbound_url(bad_scheme_url, allow_private_hosts=True)


def test_resolve_public_ips_is_uncached_and_fail_closed():
    calls = {"n": 0}

    def fake_getaddrinfo(host, port, proto=0):
        calls["n"] += 1
        if calls["n"] == 1:
            return [(2, 1, 6, "", ("93.184.216.34", 0))]
        return [(2, 1, 6, "", ("169.254.169.254", 0))]

    with mock.patch.object(net_guard.socket, "getaddrinfo", side_effect=fake_getaddrinfo):
        assert resolve_public_ips("rebind.example.com") == ["93.184.216.34"]
        with pytest.raises(SSRFBlockedError):
            resolve_public_ips("rebind.example.com")
    assert calls["n"] == 2

    with mock.patch.object(net_guard.socket, "getaddrinfo", side_effect=OSError("nxdomain")):
        with pytest.raises(SSRFBlockedError):
            resolve_public_ips("nxdomain.example.com")

    with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=[]):
        with pytest.raises(SSRFBlockedError):
            resolve_public_ips("empty.example.com")


def test_safe_network_backend_pins_public_ip_and_blocks_dns_rebinding():
    inner = _RecordingInnerBackend()
    backend = SafeAsyncNetworkBackend(
        allow_private_hosts=False,
        resolver=lambda _h: ["93.184.216.34"],
        inner=inner,
    )
    asyncio.run(backend.connect_tcp("tiles.example.com", 443, timeout=5.0))
    assert inner.connected == [("93.184.216.34", 443)]

    with pytest.raises(httpcore.ConnectError):
        asyncio.run(backend.connect_unix_socket("/var/run/docker.sock"))

    # 模拟 DNS rebinding：建连阶段解析为元数据 IP，必须拦截且不得调用底层 connect_tcp
    rebind_inner = _RecordingInnerBackend()
    rebind_backend = SafeAsyncNetworkBackend(
        allow_private_hosts=False,
        resolver=lambda _h: (_ for _ in ()).throw(SSRFBlockedError("rebound to 169.254.169.254")),
        inner=rebind_inner,
    )
    with pytest.raises(httpcore.ConnectError) as exc_info:
        asyncio.run(rebind_backend.connect_tcp("rebind.example.com", 80, timeout=5.0))
    assert isinstance(exc_info.value.__cause__, SSRFBlockedError)
    assert rebind_inner.connected == []


@pytest.mark.parametrize(
    "location",
    [
        "http://127.0.0.1/secret",
        "http://169.254.169.254/latest/meta-data/",
        "http://internal.rebind.example/tile.png",
        "file:///etc/passwd",
    ],
)
def test_fetch_tile_bytes_blocks_redirect_to_private_or_metadata(monkeypatch, location: str):
    def fake_resolver(host: str):
        if host == "public.example.com":
            return ["93.184.216.34"]
        if host == "internal.rebind.example":
            raise SSRFBlockedError("resolved to private IP")
        return ["93.184.216.34"]

    monkeypatch.setattr(tile_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(tile_engine, "resolve_public_ips", fake_resolver)

    client = _FakeStreamClient(
        lambda url, _t, _h, _f: _FakeStreamResponse(302, headers={"Location": location})
    )
    with pytest.raises(SSRFBlockedError):
        asyncio.run(
            tile_engine._fetch_tile_bytes(
                client,
                "https://public.example.com/1/2/3.png",
                asyncio.Semaphore(2),
                retries=3,
                timeout=5.0,
            )
        )
    # 仅请求了初始公网 URL，重定向目标绝未发出，且 SSRFBlockedError 不触发重试
    assert len(client.calls) == 1
    assert client.calls[0][2] is False


def test_fetch_tile_bytes_follows_safe_public_redirects_and_limits_hops(monkeypatch):
    monkeypatch.setattr(tile_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(tile_engine, "resolve_public_ips", lambda _h: ["93.184.216.34"])

    def ok_redirect(url, _t, _h, _f):
        if url.endswith("/1.png"):
            return _FakeStreamResponse(302, headers={"location": "/2.png"})
        return _FakeStreamResponse(200, chunks=[b"TILE", b"-OK"])

    client = _FakeStreamClient(ok_redirect)
    data = asyncio.run(
        tile_engine._fetch_tile_bytes(
            client,
            "https://tiles.example.com/1.png",
            asyncio.Semaphore(1),
            retries=1,
            timeout=999.0,
        )
    )
    assert data == b"TILE-OK"
    assert [c[0] for c in client.calls] == [
        "https://tiles.example.com/1.png",
        "https://tiles.example.com/2.png",
    ]
    # 超时必须被钳制到 MAX_TILE_TIMEOUT
    assert all(c[1] == tile_engine.MAX_TILE_TIMEOUT for c in client.calls)
    assert all(c[2] is False for c in client.calls)

    # 超过 MAX_REDIRECTS 必须中止
    loop_client = _FakeStreamClient(
        lambda _url, _t, _h, _f: _FakeStreamResponse(302, headers={"Location": "https://tiles.example.com/loop.png"})
    )
    stats = tile_engine.TileFetchStats()
    loop_res = asyncio.run(
        tile_engine._fetch_tile_bytes(
            loop_client,
            "https://tiles.example.com/start.png",
            asyncio.Semaphore(1),
            retries=2,
            timeout=5.0,
            stats=stats,
        )
    )
    assert loop_res is None
    assert len(loop_client.calls) == tile_engine.MAX_REDIRECTS + 1
    assert stats.network_errors == 1


def test_fetch_tile_bytes_propagates_dns_rebinding_from_transport_without_retry(monkeypatch):
    monkeypatch.setattr(tile_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    resolve_calls = {"n": 0}

    def rebinding_resolver(_host: str):
        resolve_calls["n"] += 1
        if resolve_calls["n"] == 1:
            return ["93.184.216.34"]
        raise SSRFBlockedError("DNS rebound to 169.254.169.254")

    monkeypatch.setattr(tile_engine, "resolve_public_ips", rebinding_resolver)

    class _RebindClient:
        def __init__(self):
            self.attempts = 0

        def stream(self, *args, **kwargs):
            self.attempts += 1
            try:
                ssrf_err = rebinding_resolver("rebind.example.com")
                raise AssertionError(f"unexpected ips: {ssrf_err}")
            except SSRFBlockedError as exc:
                raise httpx.ConnectError("connect failed") from exc

    client = _RebindClient()
    with pytest.raises(SSRFBlockedError):
        asyncio.run(
            tile_engine._fetch_tile_bytes(
                client,
                "https://rebind.example.com/1/2/3.png",
                asyncio.Semaphore(1),
                retries=3,
                timeout=5.0,
            )
        )
    assert client.attempts == 1


def test_fetch_tile_bytes_enforces_content_length_and_stream_size_limits(monkeypatch):
    monkeypatch.setattr(tile_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(tile_engine, "resolve_public_ips", lambda _h: ["93.184.216.34"])

    # Content-Length 超限直接拒收
    cl_stats = tile_engine.TileFetchStats()
    cl_client = _FakeStreamClient(
        lambda _u, _t, _h, _f: _FakeStreamResponse(
            200,
            chunks=[b"tiny"],
            headers={"Content-Length": str(tile_engine.MAX_TILE_BYTES + 1)},
        )
    )
    assert (
        asyncio.run(
            tile_engine._fetch_tile_bytes(
                cl_client,
                "https://tiles.example.com/big-header.png",
                asyncio.Semaphore(1),
                retries=1,
                timeout=5.0,
                stats=cl_stats,
            )
        )
        is None
    )
    assert cl_stats.network_errors == 1

    # 无 Content-Length 时流式累加超限拒收
    st_stats = tile_engine.TileFetchStats()
    big_chunk = b"a" * (tile_engine.MAX_TILE_BYTES // 2 + 1)
    st_client = _FakeStreamClient(
        lambda _u, _t, _h, _f: _FakeStreamResponse(200, chunks=[big_chunk, big_chunk])
    )
    assert (
        asyncio.run(
            tile_engine._fetch_tile_bytes(
                st_client,
                "https://tiles.example.com/big-stream.png",
                asyncio.Semaphore(1),
                retries=1,
                timeout=5.0,
                stats=st_stats,
            )
        )
        is None
    )
    assert st_stats.network_errors == 1


def test_build_ssrf_safe_transport_sets_network_backend_and_trust_env():
    inner = _RecordingInnerBackend()
    custom_backend = SafeAsyncNetworkBackend(allow_private_hosts=False, inner=inner)
    transport = build_ssrf_safe_transport(allow_private_hosts=False, network_backend=custom_backend)
    assert transport._pool._network_backend is custom_backend
    asyncio.run(transport.aclose())


def test_georef_resolve_valid_zoom_uses_ssrf_safe_client(monkeypatch):
    from domains.tiles.georef import georef_engine

    captured: dict = {}

    class _CaptureAsyncClient:
        def __init__(self, *args, **kwargs):
            captured.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

    async def _fake_probe(*_args, **_kwargs):
        return True

    monkeypatch.setattr(georef_engine, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)
    monkeypatch.setattr(georef_engine.httpx, "AsyncClient", _CaptureAsyncClient)
    monkeypatch.setattr(georef_engine, "_probe_zoom_valid", _fake_probe)

    zoom = asyncio.run(
        georef_engine._resolve_valid_zoom(
            "https://tiles.example.com/{z}/{x}/{y}.png",
            (113.9, 34.8, 113.91, 34.81),
            planned_zoom=16,
            width_m=500.0,
            height_m=500.0,
        )
    )
    assert zoom == 16
    assert captured["follow_redirects"] is False
    assert captured["trust_env"] is False
    assert isinstance(captured["transport"]._pool._network_backend, SafeAsyncNetworkBackend)
    asyncio.run(captured["transport"].aclose())
