"""日志格式化层防注入清洗工具（CR/LF 与 Unicode 行分隔符统一剥离）。"""

from __future__ import annotations

import logging


def sanitize_log_text(text: str) -> str:
    """将可导致日志伪造的换行与行分隔符转为可见转义序列。"""
    return (
        str(text)
        .replace("\r", "\\r")
        .replace("\n", "\\n")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


class SanitizingFormatter(logging.Formatter):
    """在格式化阶段统一剥离日志消息与异常续行中的 CR/LF 伪造风险。"""

    def formatMessage(self, record: logging.LogRecord) -> str:
        raw_message = record.message
        record.message = sanitize_log_text(raw_message)
        try:
            return super().formatMessage(record)
        finally:
            record.message = raw_message

    def formatException(self, ei) -> str:
        raw = super().formatException(ei)
        cleaned = (
            raw.replace("\r", "\\r")
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        )
        lines = cleaned.split("\n")
        if len(lines) <= 1:
            return cleaned
        prefixed = [lines[0]]
        for line in lines[1:]:
            if line and not line[0].isspace():
                prefixed.append(f"  | {line}")
            else:
                prefixed.append(line)
        return "\n".join(prefixed)
