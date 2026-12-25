"""日志格式化层防注入（CR/LF 与 Unicode 行分隔符剥离）回归测试。"""

from __future__ import annotations

import logging
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api import monitor
from app import _SeqFormatter
from core.log_sanitizer import SanitizingFormatter, sanitize_log_text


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
