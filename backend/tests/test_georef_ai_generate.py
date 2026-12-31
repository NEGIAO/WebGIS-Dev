# -*- coding: utf-8 -*-
"""AI 影像地理重建通用生图 API 单元测试与端点契约回归。"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import sys
import uuid
from pathlib import Path
from typing import Any, Dict

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_admin, require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef import ai_generate_config, ai_generate_engine, ai_generate_router  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402
from domains.tiles.georef.raster_cache import clear_staged_rasters  # noqa: E402


META = GeorefMetadata(
    x0=-9215263.8773,
    y0=3238443.8633,
    width_m=256.0,
    height_m=192.0,
    out_w=64,
    out_h=48,
)


def _make_png(color=(40, 120, 60), size=(64, 48)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _make_b64_png(color=(220, 60, 40), size=(64, 48)) -> str:
    return base64.b64encode(_make_png(color, size)).decode("ascii")


class _FakeStore:
    """内存模拟 system_config 键值表，隔离测试与 SQLite。"""

    def __init__(self) -> None:
        self.data: Dict[str, str] = {}

    def get(self, key: str, default: str = "") -> str:
        val = self.data.get(key, "")
        return val if val else default

    def set(self, key: str, value: str) -> None:
        self.data[key] = str(value or "")


@pytest.fixture
def fake_store(monkeypatch):
    store = _FakeStore()
    monkeypatch.setattr(ai_generate_config, "_get_system_config_value_sync", store.get)
    monkeypatch.setattr(ai_generate_config, "_set_system_config_value_sync", store.set)
    return store


@pytest.fixture(autouse=True)
def _reset_staged_cache():
    clear_staged_rasters()
    yield
    clear_staged_rasters()


class TestProtocolDetection:
    def test_auto_detects_all_major_endpoints(self):
        assert ai_generate_engine.detect_protocol_and_endpoint(
            "https://api.openai.com/v1", "auto", "gpt-image-1"
        ) == ("openai_edits", "https://api.openai.com/v1/images/edits")

        assert ai_generate_engine.detect_protocol_and_endpoint(
            "https://relay.example.com/v1", "auto", "gemini-2.5-flash-image-preview"
        ) == ("openai_chat", "https://relay.example.com/v1/chat/completions")

        assert ai_generate_engine.detect_protocol_and_endpoint(
            "https://ark.example.com/v1", "auto", "doubao-seedream-3-0"
        ) == ("openai_generations", "https://ark.example.com/v1/images/generations")

        assert ai_generate_engine.detect_protocol_and_endpoint(
            "https://generativelanguage.googleapis.com/v1beta", "auto", "gemini-2.5-flash-image"
        ) == (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
        )

        assert ai_generate_engine.detect_protocol_and_endpoint(
            "https://custom.example.com/api/img2img", "auto", ""
        ) == ("openai_edits", "https://custom.example.com/api/img2img")

    def test_explicit_gemini_requires_model_without_generate_content(self):
        with pytest.raises(ValueError, match="模型名"):
            ai_generate_engine.detect_protocol_and_endpoint(
                "https://proxy.example.com/v1beta", "gemini", ""
            )


class TestRequestBuilder:
    def test_builds_gemini_native_vs_relay_headers(self):
        ref = _make_png()
        native = ai_generate_engine.build_upstream_request(
            protocol="gemini",
            endpoint="https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
            api_token="AIzaTestKey123",
            ref_bytes=ref,
            ref_filename="ref.png",
            ref_mime="image/png",
            prompt="enhance",
            extra_body={"generationConfig": {"temperature": 0.2}},
        )
        assert native["headers"]["x-goog-api-key"] == "AIzaTestKey123"
        assert "Authorization" not in native["headers"]
        assert native["json"]["generationConfig"]["responseModalities"] == ["IMAGE", "TEXT"]
        assert native["json"]["generationConfig"]["temperature"] == 0.2

        relay = ai_generate_engine.build_upstream_request(
            protocol="gemini",
            endpoint="https://relay.example.com/v1beta/models/gemini-2.5-flash-image:generateContent",
            api_token="sk-relay-secret",
            ref_bytes=ref,
            ref_filename="ref.png",
            ref_mime="image/png",
            prompt="enhance",
        )
        assert relay["headers"]["x-goog-api-key"] == "sk-relay-secret"
        assert relay["headers"]["Authorization"] == "Bearer sk-relay-secret"

    def test_builds_openai_edits_multipart_and_magpie_defaults(self):
        ref = _make_png()
        req = ai_generate_engine.build_upstream_request(
            protocol="openai_edits",
            endpoint="https://ai.negiao.cn/v1/images/edits",
            api_token="sk-abc",
            ref_bytes=ref,
            ref_filename="map.png",
            ref_mime="image/png",
            prompt="sharpen",
            model="workbuddy-ai/hy-image-3.5",
            size="1024x1024",
            extra_body={"size": "2048x2048", "quality": "high"},
        )
        assert req["headers"]["Authorization"] == "Bearer sk-abc"
        assert req["data"]["prompt"] == "sharpen"
        assert req["data"]["model"] == "workbuddy-ai/hy-image-3.5"
        assert req["data"]["n"] == "1"
        assert req["data"]["size"] == "1024x1024"  # explicit size overrides extra_body
        assert req["data"]["quality"] == "high"
        assert req["files"]["image"][0] == "map.png"

        # Without explicit size, platform extra_body["size"] is preserved
        req_fallback = ai_generate_engine.build_upstream_request(
            protocol="openai_edits",
            endpoint="https://ai.negiao.cn/v1/images/edits",
            api_token="sk-abc",
            ref_bytes=ref,
            ref_filename="map.png",
            ref_mime="image/png",
            prompt="sharpen",
            model="workbuddy-ai/hy-image-3.5",
            size="",
            extra_body={"size": "2048x2048"},
        )
        assert req_fallback["data"]["n"] == "1"
        assert req_fallback["data"]["size"] == "2048x2048"


class TestResponseExtractor:
    def test_extracts_from_gemini_openai_chat_and_generic_shapes(self):
        b64 = _make_b64_png()

        # Gemini inlineData
        img, url, note = ai_generate_engine.extract_image_candidate_from_json({
            "candidates": [{
                "content": {
                    "parts": [
                        {"text": "done"},
                        {"inlineData": {"mimeType": "image/png", "data": b64}},
                    ]
                }
            }]
        })
        assert img is not None and img.startswith(b"\x89PNG")
        assert url is None
        assert "done" in note

        # OpenAI images b64_json
        img, url, _ = ai_generate_engine.extract_image_candidate_from_json({
            "data": [{"b64_json": b64, "revised_prompt": "ok"}]
        })
        assert img is not None and img.startswith(b"\x89PNG")
        assert url is None

        # OpenAI chat message.images
        img, url, _ = ai_generate_engine.extract_image_candidate_from_json({
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "rendered",
                    "images": [{"image_url": {"url": f"data:image/png;base64,{b64}"}}],
                }
            }]
        })
        assert img is not None and img.startswith(b"\x89PNG")

        # OpenAI chat markdown URL
        img, url, _ = ai_generate_engine.extract_image_candidate_from_json({
            "choices": [{
                "message": {
                    "content": "Here is your image: ![result](https://cdn.example.com/out.png)",
                }
            }]
        })
        assert img is None
        assert url == "https://cdn.example.com/out.png"

        # Generic output.url
        img, url, _ = ai_generate_engine.extract_image_candidate_from_json({
            "output": {"image_url": "https://cdn.example.com/generic.webp"}
        })
        assert img is None
        assert url == "https://cdn.example.com/generic.webp"

        # Text-only response returns no image
        img, url, note = ai_generate_engine.extract_image_candidate_from_json({
            "choices": [{"message": {"content": "I cannot edit that image."}}]
        })
        assert img is None and url is None
        assert "cannot edit" in note


class TestSsrfGuardAndRedaction:
    @pytest.mark.parametrize(
        "bad_url",
        [
            "http://example.com/v1/images/edits",
            "https://127.0.0.1/v1/images/edits",
            "https://169.254.169.254/latest/meta-data",
            "https://10.0.0.5/v1/images/edits",
            "file:///etc/passwd",
        ],
    )
    def test_rejects_unsafe_urls(self, bad_url: str):
        with pytest.raises(ValueError):
            ai_generate_engine.validate_ai_generate_url(bad_url, allow_insecure_loopback=False)

    def test_rejects_private_dns_resolution(self, monkeypatch):
        def _fake_resolve(_host: str):
            raise ai_generate_engine.SSRFBlockedError("private IP")

        monkeypatch.setattr(ai_generate_engine, "resolve_public_ips", _fake_resolve)
        with pytest.raises(ValueError, match="安全校验"):
            ai_generate_engine.validate_ai_generate_url("https://evil.example.com/v1")

    def test_redacts_api_token_in_error_message(self):
        secret = "sk-super-secret-token-999"
        msg = ai_generate_engine._extract_error_message(
            json.dumps({"error": {"message": f"Invalid key: {secret}"}}).encode("utf-8"),
            401,
            secret,
        )
        assert secret not in msg
        assert "***" in msg

    def test_blocks_unsafe_redirect_during_image_download(self, monkeypatch):
        class _RedirectClient:
            def __init__(self, **_kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            def stream(self, method: str, url: str):
                class _Ctx:
                    async def __aenter__(self_inner):
                        return httpx.Response(
                            302,
                            headers={"location": "http://127.0.0.1:8000/secret.png"},
                            request=httpx.Request(method, url),
                        )

                    async def __aexit__(self_inner, *_args):
                        return False

                return _Ctx()

        monkeypatch.setattr(ai_generate_engine.httpx, "AsyncClient", _RedirectClient)
        monkeypatch.setattr(
            ai_generate_engine,
            "validate_outbound_url",
            lambda url, **_kw: (_ for _ in ()).throw(ai_generate_engine.SSRFBlockedError("loopback"))
            if "127.0.0.1" in url
            else (url, ["93.184.216.34"]),
        )
        with pytest.raises(ai_generate_engine.AiImageUpstreamError) as exc_info:
            asyncio.run(
                ai_generate_engine._download_image_url_safe(
                    "https://cdn.example.com/img.png",
                    allow_loopback=False,
                    timeout_seconds=30,
                    api_token="sk-x",
                )
            )
        assert exc_info.value.code == "GEOREF_AI_IMAGE_URL_BLOCKED"


class TestEndpointsAndIsolation:
    def _build_app(self, *, username: str, is_admin: bool = False) -> FastAPI:
        app = FastAPI()
        app.include_router(ai_generate_router.ai_generate_router)
        app.include_router(ai_generate_router.ai_generate_admin_router)
        app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
            "username": username,
            "role": "admin" if is_admin else "registered",
        }
        if is_admin:
            app.dependency_overrides[require_admin] = lambda: {"username": username, "role": "admin"}
        else:
            def _deny():
                raise HTTPException(status_code=403, detail="admin only")

            app.dependency_overrides[require_admin] = _deny
        return app

    def test_public_config_hides_secret_and_admin_endpoints_enforce_role(self, fake_store, monkeypatch):
        monkeypatch.setattr(
            ai_generate_router,
            "validate_ai_generate_url_async",
            lambda url, **_kw: asyncio.sleep(0, result=(url, False)),
        )
        user_client = TestClient(self._build_app(username="user-a", is_admin=False))
        admin_client = TestClient(self._build_app(username="admin-a", is_admin=True))

        # Non-admin denied on admin routes
        assert user_client.get("/api/admin/georef/ai-config").status_code == 403
        assert user_client.post("/api/admin/georef/ai-config", json={"api_url": "https://img.example.com/v1"}).status_code == 403

        # Admin configures platform API (including quota_cost)
        save_resp = admin_client.post(
            "/api/admin/georef/ai-config",
            json={
                "api_url": "https://img.example.com/v1",
                "api_key": "sk-platform-secret",
                "model": "gpt-image-1",
                "protocol": "openai_edits",
                "extra_body": {"quality": "high"},
                "quota_cost": 15,
            },
        )
        assert save_resp.status_code == 200
        assert save_resp.json()["data"]["is_configured"] is True
        assert save_resp.json()["data"]["quota_cost"] == 15

        # Public config exposes only safe summary
        pub = user_client.get("/api/georef/ai-config").json()["data"]
        assert pub == {
            "is_configured": True,
            "model": "gpt-image-1",
            "protocol": "openai_edits",
            "api_host": "img.example.com",
            "quota_cost": 15,
        }
        assert "api_key" not in pub
        assert "sk-platform-secret" not in json.dumps(pub)

    def test_ai_generate_auto_restores_stages_and_isolates_users(self, fake_store, monkeypatch):
        captured: Dict[str, Any] = {}
        consumed_calls: list[dict[str, Any]] = []

        monkeypatch.setattr(
            ai_generate_router,
            "_precheck_api_quota_sync",
            lambda _u, _r, _s, cost=1: {"sufficient": True, "limit": 100, "used": 0, "remaining": 100, "required": cost},
        )

        def _fake_consume(username, role, subject, cost=1, action="api_call", cap_on_exceed=False):
            consumed_calls.append({"username": username, "role": role, "subject": subject, "cost": cost, "action": action})
            return {"allowed": True, "limit": 100, "used": cost, "remaining": 100 - cost}

        monkeypatch.setattr(ai_generate_router, "_consume_api_quota_sync", _fake_consume)

        async def _fake_generate(**kwargs):
            captured.update(kwargs)
            img = _make_png((200, 50, 50), (64, 48))
            return {
                "image_bytes": img,
                "protocol_used": "openai_edits",
                "text_note": "ok",
                "width": 64,
                "height": 48,
                "mime_type": "image/png",
                "size_bytes": len(img),
                "preview_data_url": f"data:image/png;base64,{base64.b64encode(img).decode('ascii')}",
            }

        monkeypatch.setattr(ai_generate_router, "generate_image_via_api", _fake_generate)

        user_a = f"ai-user-a-{uuid.uuid4().hex[:8]}"
        user_b = f"ai-user-b-{uuid.uuid4().hex[:8]}"
        client_a = TestClient(self._build_app(username=user_a))
        client_b = TestClient(self._build_app(username=user_b))

        # 1) Custom mode requires url + token and never reads platform key or consumes quota
        fake_store.set(ai_generate_config.CONFIG_KEY_URL, "https://platform.example.com/v1")
        fake_store.set(ai_generate_config.CONFIG_KEY_API_KEY, "sk-platform-only")
        fake_store.set(ai_generate_config.CONFIG_KEY_QUOTA_COST, "10")
        miss_resp = client_a.post(
            "/api/georef/ai-generate",
            data={"prompt": "enhance", "mode": "custom"},
            files={"reference_image": ("ref.png", _make_png(), "image/png")},
        )
        assert miss_resp.status_code == 400

        # 2) Platform mode ignores user-supplied url/token and deducts quota_cost after success
        ok_platform = client_a.post(
            "/api/georef/ai-generate",
            data={
                "prompt": "enhance parcels",
                "mode": "platform",
                "api_url": "https://attacker.example.com/v1",
                "api_token": "sk-attacker",
            },
            files={
                "reference_image": ("campus.png", _make_png(), "image/png"),
                "metadata": ("campus.georef.json", META.model_dump_json().encode("utf-8"), "application/json"),
            },
        )
        assert ok_platform.status_code == 200
        body = ok_platform.json()
        assert body["restored"] is True
        assert body["quota_cost"] == 10
        assert body["quota"]["used"] == 10
        assert body["quota"]["remaining"] == 90
        assert len(consumed_calls) == 1
        assert consumed_calls[0]["cost"] == 10
        assert captured["api_url"] == "https://platform.example.com/v1"
        assert captured["api_token"] == "sk-platform-only"

        raster_id = body["staged"]["raster_id"]
        # Owner can download raw AI generated source image
        src_ok = client_a.get(f"/api/georef/staged/{raster_id}/source-image")
        assert src_ok.status_code == 200
        assert src_ok.content.startswith(b"\x89PNG")
        # Another user cannot access owner's staged source image
        src_deny = client_b.get(f"/api/georef/staged/{raster_id}/source-image")
        assert src_deny.status_code == 404

        # 3) Custom mode without metadata returns image_base64, restored=False, and ZERO platform quota deduction
        no_meta = client_a.post(
            "/api/georef/ai-generate",
            data={
                "prompt": "sharpen",
                "mode": "custom",
                "api_url": "https://custom.example.com/v1",
                "api_token": "sk-custom-key",
            },
            files={"reference_image": ("plain.png", _make_png(), "image/png")},
        )
        assert no_meta.status_code == 200
        nm = no_meta.json()
        assert nm["restored"] is False
        assert nm["staged"] is None
        assert nm["quota"] is None
        assert nm["quota_cost"] == 0
        assert len(consumed_calls) == 1
        assert nm["generated"]["image_base64"]
        assert captured["api_url"] == "https://custom.example.com/v1"
        assert captured["api_token"] == "sk-custom-key"

    def test_platform_quota_precheck_402_and_failure_refund_guard(self, fake_store, monkeypatch):
        fake_store.set(ai_generate_config.CONFIG_KEY_URL, "https://platform.example.com/v1")
        fake_store.set(ai_generate_config.CONFIG_KEY_API_KEY, "sk-platform-only")
        fake_store.set(ai_generate_config.CONFIG_KEY_QUOTA_COST, "10")

        upstream_called = False
        net_consumed = 0
        refunded_calls = 0

        async def _boom(**_kwargs):
            nonlocal upstream_called
            upstream_called = True
            raise ai_generate_engine.AiImageUpstreamError("upstream down", status_code=502)

        def _consume(*_args, **_kwargs):
            nonlocal net_consumed
            net_consumed += int(_kwargs.get("cost") or 0)
            return {"allowed": True, "limit": 100, "used": net_consumed, "remaining": 100 - net_consumed}

        def _refund(_u, _r, amount, _subj=None):
            nonlocal net_consumed, refunded_calls
            refunded_calls += 1
            net_consumed = max(0, net_consumed - int(amount))

        monkeypatch.setattr(ai_generate_router, "generate_image_via_api", _boom)
        monkeypatch.setattr(ai_generate_router, "_consume_api_quota_sync", _consume)
        monkeypatch.setattr(ai_generate_router, "_refund_api_quota_sync", _refund)

        # Guest with insufficient quota is blocked with 402 BEFORE calling upstream
        app = FastAPI()
        app.include_router(ai_generate_router.ai_generate_router)
        app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
            "username": "guest-test-1",
            "role": "guest",
            "guest_uid": "g-1",
        }
        client = TestClient(app)

        monkeypatch.setattr(
            ai_generate_router,
            "_precheck_api_quota_sync",
            lambda *_a, **_kw: {"sufficient": False, "limit": 100, "used": 95, "remaining": 5, "required": 10},
        )
        r402 = client.post(
            "/api/georef/ai-generate",
            data={"prompt": "enhance", "mode": "platform"},
            files={"reference_image": ("ref.png", _make_png(), "image/png")},
        )
        assert r402.status_code == 402
        assert r402.json()["detail"]["code"] == "QUOTA_EXCEEDED"
        assert upstream_called is False
        assert net_consumed == 0
        assert refunded_calls == 0

        # Guest with sufficient quota: upstream failure MUST refund precharged quota (net 0)
        monkeypatch.setattr(
            ai_generate_router,
            "_precheck_api_quota_sync",
            lambda *_a, **_kw: {"sufficient": True, "limit": 100, "used": 0, "remaining": 100, "required": 10},
        )
        r502 = client.post(
            "/api/georef/ai-generate",
            data={"prompt": "enhance", "mode": "platform"},
            files={"reference_image": ("ref.png", _make_png(), "image/png")},
        )
        assert r502.status_code == 502
        assert upstream_called is True
        assert refunded_calls == 1
        assert net_consumed == 0


class TestSecurityHardeningV3765:
    def test_gemini_model_rejects_path_traversal(self):
        with pytest.raises(ValueError):
            ai_generate_engine.detect_protocol_and_endpoint(
                "https://generativelanguage.googleapis.com/v1beta",
                protocol="gemini",
                model="../../v1/other-endpoint",
            )
        with pytest.raises(ValueError):
            ai_generate_engine.validate_model_name("foo/bar?x=1")
        with pytest.raises(ValueError):
            ai_generate_engine.validate_model_name("vendor/model", allow_slash=False)
        assert ai_generate_engine.validate_model_name("workbuddy-ai/hy-image-3.5") == "workbuddy-ai/hy-image-3.5"
        assert ai_generate_engine.validate_model_name("gemini-2.5-flash-image:preview") == "gemini-2.5-flash-image:preview"

    def test_platform_size_validation(self):
        assert ai_generate_engine.sanitize_platform_size("1024x1024") == "1024x1024"
        assert ai_generate_engine.sanitize_platform_size("") == ""
        with pytest.raises(ValueError):
            ai_generate_engine.sanitize_platform_size("9999x9999")
        with pytest.raises(ValueError):
            ai_generate_engine.sanitize_platform_size("invalid")


class TestTimeoutsDoubled:
    def test_default_timeout_is_360_and_download_caps_at_240(self, monkeypatch):
        from domains.tiles.georef import ai_generate_engine as eng

        monkeypatch.setattr(eng, "get_int", lambda key, default=360, **_kw: default)
        assert eng._get_timeout_seconds() == 360

        seen = {}

        class _FakeClient:
            def __init__(self, **kwargs):
                seen["timeout"] = kwargs.get("timeout")

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_args):
                return False

            def stream(self, method: str, url: str):
                class _Ctx:
                    async def __aenter__(self_inner):
                        return httpx.Response(
                            200,
                            headers={"content-type": "image/png"},
                            content=_make_png((10, 20, 30), (16, 16)),
                            request=httpx.Request(method, url),
                        )

                    async def __aexit__(self_inner, *_args):
                        return False

                return _Ctx()

        monkeypatch.setattr(eng.httpx, "AsyncClient", _FakeClient)
        monkeypatch.setattr(eng, "validate_outbound_url", lambda url, **_kw: (url, ["93.184.216.34"]))
        asyncio.run(
            eng._download_image_url_safe(
                "https://cdn.example.com/ok.png",
                allow_loopback=False,
                timeout_seconds=360,
                api_token="",
            )
        )
        assert seen["timeout"] is not None
        assert seen["timeout"].read == 240.0
        assert seen["timeout"].connect == 30.0
