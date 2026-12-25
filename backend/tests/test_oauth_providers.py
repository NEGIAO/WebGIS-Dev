"""R2-W3 behavior tests for oauth_providers."""

from __future__ import annotations

import asyncio

import pytest
from fastapi import HTTPException

from api.auth import oauth_providers as op


def test_parse_strict_bool_prevents_string_false_truthy():
    assert op._parse_strict_bool(True) is True
    assert op._parse_strict_bool("true") is True
    assert op._parse_strict_bool(" TRUE ") is True
    assert op._parse_strict_bool("false") is False
    assert op._parse_strict_bool(1) is False
    assert op._parse_strict_bool(None) is False


def test_normalize_google_and_hf_profiles_require_provider_id():
    with pytest.raises(HTTPException) as exc:
        op._normalize_google_profile({"email": "a@example.com"})
    assert exc.value.status_code == 401

    g = op._normalize_google_profile({"sub": "123", "email": "A@Example.com", "email_verified": "true", "name": "Alice"})
    assert g["email"] == "a@example.com"
    assert g["email_verified"] is True

    hf = op._normalize_huggingface_profile({"id": "hf1", "email": "b@example.com", "fullname": "Bob"})
    assert hf["email_verified"] is True
    assert hf["display_name"] == "Bob"

    hf_no_email = op._normalize_huggingface_profile({"id": "hf2", "name": "Anon"})
    assert hf_no_email["email_verified"] is False


def test_verify_google_id_token_checks_audience_and_expiry(monkeypatch):
    class _Resp:
        def __init__(self, body):
            self.status_code = 200
            self._body = body
        def json(self):
            return self._body

    def _run_with(body):
        class _Client:
            def __init__(self, *a, **k): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            async def get(self, *a, **k): return _Resp(body)
        monkeypatch.setattr(op.httpx, "AsyncClient", _Client)
        return asyncio.run(op.verify_google_id_token("tok", config_loader=lambda _p: {"client_id": "expected-aud"}))

    with pytest.raises(HTTPException) as bad_aud:
        _run_with({"iss": "https://accounts.google.com", "aud": "wrong", "sub": "1", "exp": "9999999999"})
    assert bad_aud.value.status_code == 401

    with pytest.raises(HTTPException) as expired:
        _run_with({"iss": "https://accounts.google.com", "aud": "expected-aud", "sub": "1", "exp": "100"})
    assert expired.value.status_code == 401

    ok = _run_with({"iss": "accounts.google.com", "aud": "expected-aud", "sub": "1", "email": "ok@example.com", "email_verified": True, "exp": "9999999999"})
    assert ok["provider_user_id"] == "1"
    assert ok["email_verified"] is True
