"""网络出站护栏：本地开发 host 别名与 IP 字面量判定回归。"""

import unittest

from core.net_guard import is_loopback_host


class NetGuardLoopbackTests(unittest.TestCase):
    def test_host_docker_internal_is_loopback_for_local_gateway(self) -> None:
        """Docker Desktop 本地后端访问宿主网关时使用 host.docker.internal，不应被 http 明文护栏拒绝。"""
        self.assertTrue(is_loopback_host("host.docker.internal"))
        self.assertTrue(is_loopback_host("HOST.DOCKER.INTERNAL."))

    def test_regular_external_host_is_not_loopback(self) -> None:
        """外部域名不得被误判为回环，防止 http 明文放行面扩大。"""
        self.assertFalse(is_loopback_host("example.com"))


if __name__ == "__main__":
    unittest.main()
