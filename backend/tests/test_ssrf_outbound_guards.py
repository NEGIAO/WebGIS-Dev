"""出站 URL 校验的 DNS SSRF 复判回归（agent override_base_url / 底图下载 tile_url_template）。

修复前：两处校验只做 host 字面量判定（is_disallowed_host），普通域名解析到内网 IP
可绕过护栏；core.net_guard.resolve_host_has_private_ip 虽已实现却零调用。
"""

import sys
from pathlib import Path
from unittest import mock

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.agent_chat import utils as agent_utils
from domains.tiles.download import download_helpers as download_module


class TestOverrideBaseUrlDnsGuard:
    def test_domain_resolving_to_private_ip_is_rejected(self):
        with mock.patch.object(
            agent_utils, "resolve_host_has_private_ip", return_value=(True, "解析后判定")
        ) as dns_mock:
            with pytest.raises(HTTPException) as exc:
                agent_utils._validate_override_base_url(
                    "https://evil.example.com/v1", has_override_key=True
                )
        assert exc.value.status_code == 400
        assert "内网" in exc.value.detail
        dns_mock.assert_called_once_with("evil.example.com")

    def test_dns_resolution_failure_is_fail_closed(self):
        with mock.patch.object(
            agent_utils, "resolve_host_has_private_ip", return_value=(True, "解析失败")
        ):
            with pytest.raises(HTTPException) as exc:
                agent_utils._validate_override_base_url(
                    "https://nxdomain.example.com/v1", has_override_key=True
                )
        assert exc.value.status_code == 400

    def test_public_domain_passes(self):
        with mock.patch.object(
            agent_utils, "resolve_host_has_private_ip", return_value=(False, "解析后判定")
        ):
            result = agent_utils._validate_override_base_url(
                "https://api.example.com/v1/", has_override_key=True
            )
        assert result == "https://api.example.com/v1"

    def test_loopback_http_branch_skips_dns_check(self):
        with mock.patch.object(agent_utils, "AGENT_ALLOW_INSECURE_BASE_URL", True), mock.patch.object(
            agent_utils, "resolve_host_has_private_ip"
        ) as dns_mock:
            result = agent_utils._validate_override_base_url(
                "http://127.0.0.1:8080/v1", has_override_key=True
            )
        assert result == "http://127.0.0.1:8080/v1"
        dns_mock.assert_not_called()

    def test_literal_private_ip_rejected_without_dns_lookup(self):
        with mock.patch.object(agent_utils, "resolve_host_has_private_ip") as dns_mock:
            with pytest.raises(HTTPException) as exc:
                agent_utils._validate_override_base_url(
                    "https://10.0.0.8/v1", has_override_key=True
                )
        assert exc.value.status_code == 400
        dns_mock.assert_not_called()


class TestTileTemplateDnsGuard:
    def test_domain_resolving_to_private_ip_is_rejected(self):
        with mock.patch.object(download_module, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False), mock.patch.object(
            download_module, "resolve_host_has_private_ip", return_value=(True, "解析后判定")
        ) as dns_mock:
            with pytest.raises(HTTPException) as exc:
                download_module._validate_tile_template("https://evil.example.com/{z}/{x}/{y}.png")
        assert exc.value.status_code == 400
        assert "内网" in exc.value.detail
        dns_mock.assert_called_once_with("evil.example.com")

    def test_dns_resolution_failure_is_fail_closed(self):
        with mock.patch.object(download_module, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False), mock.patch.object(
            download_module, "resolve_host_has_private_ip", return_value=(True, "解析失败")
        ):
            with pytest.raises(HTTPException) as exc:
                download_module._validate_tile_template("https://nx.example.com/{z}/{x}/{y}.png")
        assert exc.value.status_code == 400

    def test_public_domain_passes(self):
        with mock.patch.object(download_module, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False), mock.patch.object(
            download_module, "resolve_host_has_private_ip", return_value=(False, "解析后判定")
        ):
            download_module._validate_tile_template("https://tiles.example.com/{z}/{x}/{y}.png")

    def test_allow_private_hosts_skips_dns_check(self):
        with mock.patch.object(download_module, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", True), mock.patch.object(
            download_module, "resolve_host_has_private_ip"
        ) as dns_mock:
            download_module._validate_tile_template("http://192.168.1.10/{z}/{x}/{y}.png")
        dns_mock.assert_not_called()

    def test_literal_private_ip_rejected_without_dns_lookup(self):
        with mock.patch.object(download_module, "_DOWNLOAD_ALLOW_PRIVATE_HOSTS", False), mock.patch.object(
            download_module, "resolve_host_has_private_ip"
        ) as dns_mock:
            with pytest.raises(HTTPException) as exc:
                download_module._validate_tile_template("http://127.0.0.1/{z}/{x}/{y}.png")
        assert exc.value.status_code == 400
        dns_mock.assert_not_called()
