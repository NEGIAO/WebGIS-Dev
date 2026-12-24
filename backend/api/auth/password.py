"""
密码哈希与验证（PBKDF2-SHA256）。
"""

import hashlib
import hmac
import os
from typing import Optional

from .constants import PASSWORD_HASH_ITERATIONS

# 防止被篡改的库记录指定超大迭代次数拖死认证工作线程
MAX_PASSWORD_HASH_ITERATIONS = 5_000_000


def _hash_password(password: str, salt: Optional[bytes] = None, iterations: Optional[int] = None) -> str:
    raw = str(password or "")
    salt_bytes = salt or os.urandom(16)
    iters = int(iterations if iterations is not None else PASSWORD_HASH_ITERATIONS)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        raw.encode("utf-8"),
        salt_bytes,
        iters,
    )
    return f"pbkdf2_sha256${iters}${salt_bytes.hex()}${digest.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    try:
        parts = str(stored_hash).split("$")
        if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
            iters = int(parts[1])
            salt_hex, digest_hex = parts[2], parts[3]
            if iters <= 0 or iters > MAX_PASSWORD_HASH_ITERATIONS:
                return False
            expected = hashlib.pbkdf2_hmac(
                "sha256",
                str(password or "").encode("utf-8"),
                bytes.fromhex(salt_hex),
                iters,
            ).hex()
            return hmac.compare_digest(expected, digest_hex)
        # 兼容历史 2 段格式：{salt_hex}${digest_hex}
        salt_hex, digest_hex = parts[0], parts[1]
        if len(parts) != 2:
            return False
        expected = hashlib.pbkdf2_hmac(
            "sha256",
            str(password or "").encode("utf-8"),
            bytes.fromhex(salt_hex),
            PASSWORD_HASH_ITERATIONS,
        ).hex()
        return hmac.compare_digest(expected, digest_hex)
    except Exception:
        return False
