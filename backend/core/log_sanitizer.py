"""日志格式化层防注入清洗工具（CR/LF、Unicode 行分隔符与控制字符统一剥离）。"""

from __future__ import annotations

import logging

# 非换行控制字符映射表（保留 \t 与普通可打印字符；\n 由调用方按需处理）
_CONTROL_CHAR_ESCAPE_TABLE: dict[int, str] = {
    **{code: f"\\x{code:02x}" for code in range(0x00, 0x09)},
    0x0B: "\\x0b",
    0x0C: "\\x0c",
    **{code: f"\\x{code:02x}" for code in range(0x0E, 0x20)},
    0x7F: "\\x7f",
    0x85: "\\x85",
}


def sanitize_log_text(text: object) -> str:
    """将可导致日志伪造与终端转义注入的换行、行分隔符及控制字符转为可见转义序列。"""
    return (
        str(text)
        .replace("\r", "\\r")
        .replace("\n", "\\n")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
        .translate(_CONTROL_CHAR_ESCAPE_TABLE)
    )


class SanitizingFormatter(logging.Formatter):
    """在格式化阶段统一剥离日志消息与异常续行中的 CR/LF 及控制字符伪造风险。"""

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
            .translate(_CONTROL_CHAR_ESCAPE_TABLE)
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
