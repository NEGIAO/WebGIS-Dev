"""网络出站护栏：本地开发 host 别名、IP 字面量判定与 DNS 解析复判回归。"""

import ipaddress
import unittest
from unittest import mock

import core.net_guard as net_guard
from core.net_guard import (
    is_disallowed_host,
    is_loopback_host,
    is_private_ip,
    resolve_host_has_private_ip,
)


class NetGuardLoopbackTests(unittest.TestCase):
    def test_host_docker_internal_is_loopback_for_local_gateway(self) -> None:
        """Docker Desktop 本地后端访问宿主网关时使用 host.docker.internal，不应被 http 明文护栏拒绝。"""
        self.assertTrue(is_loopback_host("host.docker.internal"))
        self.assertTrue(is_loopback_host("HOST.DOCKER.INTERNAL."))

    def test_regular_external_host_is_not_loopback(self) -> None:
        """外部域名不得被误判为回环，防止 http 明文放行面扩大。"""
        self.assertFalse(is_loopback_host("example.com"))


class NetGuardPrivateIpTests(unittest.TestCase):
    """is_private_ip 必须覆盖 is_private=False 但不可公网路由的段（CGNAT 等）。"""

    def test_cgnat_shared_address_space_is_rejected(self) -> None:
        # 100.64.0.0/10：is_private=False 但 is_global=False，此前会漏放
        self.assertTrue(is_private_ip(ipaddress.ip_address("100.64.0.1")))
        self.assertTrue(is_disallowed_host("100.64.0.1"))

    def test_standard_private_and_loopback_ranges_are_rejected(self) -> None:
        for addr in ("10.0.0.1", "172.16.0.1", "192.168.1.1", "127.0.0.1", "169.254.1.1", "0.0.0.0"):
            self.assertTrue(is_private_ip(ipaddress.ip_address(addr)), addr)

    def test_public_addresses_are_allowed(self) -> None:
        for addr in ("8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"):
            self.assertFalse(is_private_ip(ipaddress.ip_address(addr)), addr)
        self.assertFalse(is_private_ip(None))


def _addr_info(ip: str):
    return [(2, 1, 6, "", (ip, 0))]


class NetGuardDnsResolutionTests(unittest.TestCase):
    """resolve_host_has_private_ip：DNS 解析到内网 / 解析失败 fail-closed / 60s 缓存。"""

    def setUp(self) -> None:
        net_guard._dns_guard_cache.clear()

    def tearDown(self) -> None:
        net_guard._dns_guard_cache.clear()

    def test_public_domain_resolving_to_public_ip_is_allowed(self) -> None:
        with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=_addr_info("93.184.216.34")):
            unsafe, _reason = resolve_host_has_private_ip("example.com")
        self.assertFalse(unsafe)

    def test_domain_resolving_to_private_ip_is_rejected(self) -> None:
        with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=_addr_info("10.0.0.5")):
            unsafe, _reason = resolve_host_has_private_ip("internal-alias.example.com")
        self.assertTrue(unsafe)

    def test_mixed_records_with_any_private_ip_is_rejected(self) -> None:
        mixed = _addr_info("93.184.216.34") + _addr_info("192.168.0.10")
        with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=mixed):
            unsafe, _reason = resolve_host_has_private_ip("mixed.example.com")
        self.assertTrue(unsafe)

    def test_dns_failure_is_fail_closed(self) -> None:
        with mock.patch.object(
            net_guard.socket, "getaddrinfo", side_effect=OSError("name resolution failed")
        ):
            unsafe, reason = resolve_host_has_private_ip("nxdomain.example.com")
        self.assertTrue(unsafe)
        self.assertIn("解析失败", reason)

    def test_resolution_result_is_cached(self) -> None:
        with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=_addr_info("93.184.216.34")) as m:
            resolve_host_has_private_ip("cache.example.com")
            resolve_host_has_private_ip("cache.example.com")
        self.assertEqual(m.call_count, 1)

    def test_ip_literal_uses_private_ip_check_without_dns(self) -> None:
        with mock.patch.object(net_guard.socket, "getaddrinfo") as m:
            self.assertTrue(resolve_host_has_private_ip("100.64.0.1")[0])
            self.assertFalse(resolve_host_has_private_ip("8.8.8.8")[0])
        m.assert_not_called()

    def test_empty_dns_result_is_fail_closed(self) -> None:
        with mock.patch.object(net_guard.socket, "getaddrinfo", return_value=[]):
            unsafe, reason = resolve_host_has_private_ip("empty.example.com")
        self.assertTrue(unsafe)
        self.assertIn("空", reason)

    def test_does_not_mutate_global_socket_default_timeout(self) -> None:
        with mock.patch.object(net_guard.socket, "setdefaulttimeout") as set_timeout, mock.patch.object(
            net_guard.socket, "getaddrinfo", return_value=_addr_info("93.184.216.34")
        ):
            unsafe, _reason = resolve_host_has_private_ip("safe.example.com")
        self.assertFalse(unsafe)
        set_timeout.assert_not_called()


if __name__ == "__main__":
    unittest.main()
