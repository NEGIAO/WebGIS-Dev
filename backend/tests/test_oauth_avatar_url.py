"""OAuth 第三方头像 URL 归一化回归测试（HF 相对路径补全 + 协议白名单）。"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

# 与其余 tests/*.py 一致：自插 backend 到 sys.path，使任意 cwd 下均可直接运行本文件
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth.constants import _huggingface_base_url, _normalize_avatar_url
from api.auth.oauth_providers import _normalize_huggingface_profile, _normalize_google_profile


class HuggingFaceAvatarUrlTests(unittest.TestCase):
    def test_relative_avatar_url_resolved_to_absolute(self) -> None:
        """HF whoami-v2 返回的 /avatars/xxx.svg 必须补全为绝对 URL。"""
        with patch.dict(os.environ, {"HUGGINGFACE_OAUTH_PROFILE_URL": "https://huggingface.co/api/whoami-v2"}):
            profile = _normalize_huggingface_profile(
                {
                    "id": "6ad92f78c36fa38c30ded447",
                    "email": "malkocby@gmail.com",
                    "fullname": "Malkox",
                    "avatarUrl": "/avatars/9c8ca648e033ba0767dfc7b1be287aaf.svg",
                }
            )
        self.assertEqual(
            profile["avatar_url"],
            "https://huggingface.co/avatars/9c8ca648e033ba0767dfc7b1be287aaf.svg",
        )

    def test_absolute_avatar_url_preserved(self) -> None:
        """已是绝对 URL 的头像地址原样保留。"""
        absolute = "https://huggingface.co/avatars/other.svg"
        result = _normalize_avatar_url(absolute, provider="huggingface")
        self.assertEqual(result, absolute)

    def test_relative_url_without_provider_rejected(self) -> None:
        """未提供 provider 基址时，裸相对路径返回空串（禁止外泄到前端）。"""
        self.assertEqual(_normalize_avatar_url("/avatars/x.svg"), "")

    def test_non_http_scheme_rejected(self) -> None:
        """javascript: / data: 等伪协议一律置空，维持前端协议白名单防线。"""
        self.assertEqual(_normalize_avatar_url("javascript:alert(1)", provider="huggingface"), "")
        self.assertEqual(_normalize_avatar_url("data:image/png;base64,AAAA", provider="huggingface"), "")

    def test_custom_hf_profile_url_derives_base(self) -> None:
        """基址从已登记配置 key 推导，不硬编码域名。"""
        with patch.dict(os.environ, {"HUGGINGFACE_OAUTH_PROFILE_URL": "https://hf.example.com/api/whoami-v2"}):
            self.assertEqual(_huggingface_base_url(), "https://hf.example.com")
            result = _normalize_avatar_url("/avatars/x.svg", provider="huggingface")
        self.assertEqual(result, "https://hf.example.com/avatars/x.svg")

    def test_invalid_profile_url_returns_empty_base(self) -> None:
        """配置异常时不猜域名，返回空串。"""
        with patch.dict(os.environ, {"HUGGINGFACE_OAUTH_PROFILE_URL": "not-a-url"}):
            self.assertEqual(_huggingface_base_url(), "")

    def test_google_absolute_avatar_preserved(self) -> None:
        """Google profile 的绝对头像 URL 保持原样。"""
        profile = _normalize_google_profile(
            {
                "sub": "12345",
                "email": "user@gmail.com",
                "email_verified": True,
                "name": "User",
                "picture": "https://lh3.googleusercontent.com/a/avatar.png",
            }
        )
        self.assertEqual(profile["avatar_url"], "https://lh3.googleusercontent.com/a/avatar.png")


if __name__ == "__main__":
    unittest.main()
