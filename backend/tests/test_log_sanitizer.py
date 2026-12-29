"""日志格式化层防注入（CR/LF 与 Unicode 行分隔符剥离）回归测试。"""

from __future__ import annotations

import asyncio
import importlib
import json
import logging
from pathlib import Path
import sys
from types import SimpleNamespace
import uuid

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api import monitor
from api import webhook
from api.auth import require_api_access_or_guest_noconsume
from app import _SeqFormatter
from core.log_sanitizer import SanitizingFormatter, sanitize_log_text
from domains.tiles.download import download as download_module
from domains.tiles.download import tile_engine
from services import ip_geo
from services import request_geo

georef_router = importlib.import_module("domains.tiles.georef.router")

_LINE_BREAKS = ("\r", "\n", "\u2028", "\u2029")
_CONTROL_CHARS = ("\x1b", "\x85", "\x0b", "\x0c", "\x00")


def test_sanitize_log_text_escapes_line_separators():
    raw = "user\r\n[000001] FAKE\nline\rret\u2028u2028\u2029u2029"
    cleaned = sanitize_log_text(raw)
    assert "\r" not in cleaned
    assert "\n" not in cleaned
    assert "\u2028" not in cleaned
    assert "\u2029" not in cleaned
    assert "\\r\\n[000001] FAKE" in cleaned


def test_sanitizing_formatter_strips_crlf_without_mutating_record():
    formatter = SanitizingFormatter("%(levelname)s - %(message)s")
    record = logging.LogRecord(
        name="test",
        level=logging.WARNING,
        pathname=__file__,
        lineno=1,
        msg="bad input: %s",
        args=("ok\r\nINFO - forged entry\u2028next",),
        exc_info=None,
    )
    rendered = formatter.format(record)
    assert "\r" not in rendered
    assert "\n" not in rendered
    assert "\u2028" not in rendered
    assert "ok\\r\\nINFO - forged entry\\u2028next" in rendered
    # 还原原始 record.message，避免污染其它 handler
    assert "\r\n" in record.message


def test_sanitizing_formatter_prefixes_exception_continuation_lines():
    formatter = SanitizingFormatter("%(levelname)s - %(message)s")
    try:
        raise ValueError("boom\r\n[000099] FAKE ADMIN LOGIN")
    except ValueError:
        exc_info = sys.exc_info()
    record = logging.LogRecord(
        name="test",
        level=logging.ERROR,
        pathname=__file__,
        lineno=1,
        msg="failed",
        args=(),
        exc_info=exc_info,
    )
    rendered = formatter.format(record)
    assert "\r" not in rendered
    for line in rendered.splitlines()[1:]:
        assert not line.startswith("[000099]"), f"forged line leaked: {line!r}"
    assert any(line.startswith("  | [000099]") for line in rendered.splitlines())


def test_app_seq_formatter_and_monitor_handler_use_sanitizing_formatter():
    seq_fmt = _SeqFormatter("%(levelname)s - %(message)s")
    assert isinstance(seq_fmt, SanitizingFormatter)
    record = logging.LogRecord(
        name="app",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="req=%s",
        args=("abc\r\n[999999] SPOOF",),
        exc_info=None,
    )
    out = seq_fmt.format(record)
    assert "\r" not in out
    assert "\n" not in out
    assert "\\r\\n[999999] SPOOF" in out

    # 验证 monitor 广播 handler 使用 SanitizingFormatter
    orig_attached = monitor._handler_attached
    orig_handler = monitor._broadcast_handler
    root = logging.getLogger()
    try:
        monitor._handler_attached = False
        monitor._broadcast_handler = None
        monitor._ensure_broadcast_handler()
        assert isinstance(monitor._broadcast_handler.formatter, SanitizingFormatter)
    finally:
        if monitor._broadcast_handler is not None and monitor._broadcast_handler in root.handlers:
            root.removeHandler(monitor._broadcast_handler)
        monitor._handler_attached = orig_attached
        monitor._broadcast_handler = orig_handler


def _assert_single_line(text: str) -> None:
    for ch in _LINE_BREAKS:
        assert ch not in text, f"line break {ch!r} leaked in {text!r}"


def test_redact_url_for_log_strips_crlf_and_unicode_line_separators():
    cases = [
        "https://t0.tianditu.gov.cn/img_w/wmts?tk=secret_val&x=1\r\nFAKE\u2028\u2029",
        "https://tiles.example/a\r\nFAKE\u2028\u2029/1/2.png",
        "http://[::1\r\nFAKE\u2028\u2029?tk=secret_val",
    ]
    for raw in cases:
        cleaned = tile_engine._redact_url_for_log(raw)
        _assert_single_line(cleaned)
        assert "secret_val" not in cleaned


def test_tile_engine_fetch_ssrf_and_network_error_logs_single_line(monkeypatch, caplog):
    dirty_url = "https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX=10&tk=secret_tk\r\n[FAKE]\u2028"

    async def fail_ssrf(_url):
        raise tile_engine.SSRFBlockedError("blocked\r\n[SSRF]\u2029")

    monkeypatch.setattr(tile_engine, "_validate_tile_url_async", fail_ssrf)
    with caplog.at_level(logging.WARNING, logger=tile_engine.logger.name):
        with pytest.raises(tile_engine.SSRFBlockedError):
            asyncio.run(
                tile_engine._fetch_tile_bytes(
                    object(), dirty_url, asyncio.Semaphore(1), retries=1, timeout=1.0,
                )
            )

    async def pass_validate(url):
        return url

    class _TimeoutClient:
        async def get(self, url, timeout=None, headers=None):
            raise httpx.ConnectTimeout("timeout\r\n[NET]")

    monkeypatch.setattr(tile_engine, "_validate_tile_url_async", pass_validate)
    stats = tile_engine.TileFetchStats()
    with caplog.at_level(logging.WARNING, logger=tile_engine.logger.name):
        result = asyncio.run(
            tile_engine._fetch_tile_bytes(
                _TimeoutClient(), dirty_url, asyncio.Semaphore(1), retries=1, timeout=1.0, stats=stats,
            )
        )
    assert result is None
    assert stats.network_errors == 1
    assert caplog.records
    for rec in caplog.records:
        msg = rec.getMessage()
        _assert_single_line(msg)
        assert "secret_tk" not in msg


def test_download_ip_geo_request_geo_and_webhook_callsites_log_single_line(monkeypatch, caplog, tmp_path):
    # 1. download.cancel_download_task + _process_download_task
    monkeypatch.setattr(
        download_module,
        "get_task",
        lambda _tid: SimpleNamespace(username="alice", status="downloading", tile_count=1),
    )
    monkeypatch.setattr(download_module, "update_task", lambda *_a, **_kw: None)
    monkeypatch.setattr(download_module, "update_task_if_active", lambda *_a, **_kw: True)
    monkeypatch.setattr(download_module, "_cancelled_tasks", {})
    monkeypatch.setattr(download_module, "_refund_api_quota_sync", lambda *_a, **_kw: None)
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, _crs: bbox)

    async def boom_build(*_a, **_kw):
        raise RuntimeError("boom\r\n[FORGED]\u2028")

    monkeypatch.setattr(download_module, "build_geotiff_from_tiles", boom_build)
    with caplog.at_level(logging.DEBUG):
        download_module.cancel_download_task("t1\r\n[FORGED]\u2028", {"username": "alice", "role": "registered"})
        payload = SimpleNamespace(
            tile_url_template="https://tiles.example/{z}/{x}/{y}.png",
            bbox=[0.0, 0.0, 1.0, 1.0],
            bbox_crs="EPSG:4326",
            zoom=10,
            resolution_m=None,
            resample_to_target=False,
            clip_to_extent=False,
        )
        asyncio.run(
            download_module._process_download_task(
                "t2\r\n[FORGED]\u2029",
                payload,
                str(tmp_path / "x.tif"),
                current_username="alice\r\n[USER]",
                user_role="registered",
                quota_subject="alice",
                pre_deducted=1,
            )
        )

    # 2. ip_geo._locate_ipwho
    class _ErrClient:
        async def get(self, _url):
            raise RuntimeError("net\r\n[FORGED]\u2028")

    async def fake_client():
        return _ErrClient()

    monkeypatch.setattr(ip_geo.ip_geo_service, "_get_client", fake_client)
    with caplog.at_level(logging.DEBUG, logger=ip_geo.logger.name):
        assert asyncio.run(ip_geo.ip_geo_service._locate_ipwho("8.8.8.8\r\n[IP]\u2028")) is None

    # 3. request_geo._mask_ip
    _assert_single_line(request_geo._mask_ip("1.2.3.4\r\n[FORGED]\u2029"))
    _assert_single_line(request_geo._mask_ip("2001:db8::1\r\n[FORGED]\u2028"))

    # 4. webhook.webhook_receive
    monkeypatch.setattr(webhook, "_webhook_secret", lambda: "")
    monkeypatch.setattr(webhook, "_spawn_watch", lambda _space_id: None)

    class _FakeRequest:
        url = SimpleNamespace(path="/api/webhook\r\nFORGED")
        headers = {"content-type": "application/json\r\nFORGED"}

        async def json(self):
            return {"event": {"action": "update\r\nFORGED", "scope": "repo", "repo": {"name": "a/b\u2028FORGED"}}}

    with caplog.at_level(logging.INFO, logger=webhook.logger.name):
        resp = asyncio.run(webhook.webhook_receive(_FakeRequest()))
    assert resp.status_code == 200

    assert caplog.records
    for rec in caplog.records:
        _assert_single_line(rec.getMessage())


def test_sanitize_log_text_escapes_control_chars_and_handles_non_str_inputs():
    raw = "ok\tkeep\x1b[31mRED\x85nel\x0bvt\x0cff\x00nul\x7fdel"
    cleaned = sanitize_log_text(raw)
    assert "\t" in cleaned
    for ch in _CONTROL_CHARS + ("\x7f",):
        assert ch not in cleaned
    assert "\\x1b[31mRED" in cleaned
    assert "\\x85nel" in cleaned
    assert "\\x0bvt" in cleaned
    assert "\\x0cff" in cleaned
    assert "\\x00nul" in cleaned
    assert "\\x7fdel" in cleaned

    # 非 str 输入支持（Exception / None / dict）
    assert sanitize_log_text(None) == "None"
    assert "\\r\\n\\x1b[31m" in sanitize_log_text(ValueError("bad\r\n\x1b[31m"))
    assert sanitize_log_text({"k": 1}) == "{'k': 1}"

    # formatException 同样剥离控制字符（仅保留 traceback 换行用于续行前缀）
    formatter = SanitizingFormatter("%(levelname)s - %(message)s")
    try:
        raise ValueError("exc\x1b[31m\x85\x0b\x0c\x00\nFORGED")
    except ValueError:
        exc_info = sys.exc_info()
    record = logging.LogRecord("test", logging.ERROR, __file__, 1, "fail", (), exc_info)
    rendered = formatter.format(record)
    for ch in _CONTROL_CHARS:
        assert ch not in rendered
    assert "\\x1b[31m\\x85\\x0b\\x0c\\x00" in rendered


def test_georef_vectorize_validation_error_logs_single_sanitized_line(caplog):
    app = FastAPI()
    app.include_router(georef_router.router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": f"log-san-{uuid.uuid4().hex[:8]}",
        "role": "registered",
    }
    dirty_cfg = json.dumps({"mode": "alpha", "alpha_color": "bad\r\nFAKE_LOG\x1b[31m"})
    with caplog.at_level(logging.WARNING, logger=georef_router.logger.name):
        with TestClient(app) as client:
            resp = client.post(
                "/api/georef/vectorize",
                files={"image": ("tiny.png", b"\x89PNG\r\n\x1a\n", "image/png")},
                data={"config": dirty_cfg},
            )
    assert resp.status_code == 400
    assert caplog.records
    for rec in caplog.records:
        msg = rec.getMessage()
        _assert_single_line(msg)
        for ch in _CONTROL_CHARS:
            assert ch not in msg
    assert any("\\r\\nFAKE_LOG\\x1b[31m" in rec.getMessage() for rec in caplog.records)


def test_download_task_redacts_tile_url_token_in_logs(monkeypatch, caplog, tmp_path):
    monkeypatch.setattr(download_module, "get_task", lambda _tid: SimpleNamespace(status="pending"))
    monkeypatch.setattr(download_module, "update_task", lambda *_a, **_kw: None)
    monkeypatch.setattr(download_module, "update_task_if_active", lambda *_a, **_kw: True)
    monkeypatch.setattr(download_module, "_cancelled_tasks", {})
    monkeypatch.setattr(download_module, "_refund_api_quota_sync", lambda *_a, **_kw: None)
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, _crs: bbox)

    async def boom_build(*_a, **_kw):
        raise RuntimeError("stop")

    monkeypatch.setattr(download_module, "build_geotiff_from_tiles", boom_build)
    payload = SimpleNamespace(
        tile_url_template="https://t.ex/t?tk=TOPSECRET999&x={x}&y={y}&z={z}",
        bbox=[0.0, 0.0, 1.0, 1.0],
        bbox_crs="EPSG:4326",
        zoom=10,
        resolution_m=None,
        resample_to_target=False,
        clip_to_extent=False,
    )
    with caplog.at_level(logging.INFO, logger=download_module.logger.name):
        asyncio.run(
            download_module._process_download_task(
                "redact-t1", payload, str(tmp_path / "r.tif"),
                current_username="alice", user_role="registered", quota_subject="alice", pre_deducted=0,
            )
        )
    assert caplog.records
    joined = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "TOPSECRET999" not in joined
    assert "tk=%2A%2A%2A" in joined or "tk=***" in joined
