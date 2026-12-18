"""HTTPException 统一处理器必须透传 exc.headers（如 429 Retry-After）的回归测试。"""

import asyncio
import sys
from pathlib import Path

from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as app_module


def test_dict_detail_preserves_retry_after_header():
    exc = HTTPException(
        status_code=429,
        detail={"code": "GEOREF_RATE_LIMITED", "message": "too many requests"},
        headers={"Retry-After": "7"},
    )
    response = asyncio.run(app_module.http_exception_handler(None, exc))

    assert response.status_code == 429
    assert response.headers.get("retry-after") == "7"
    assert b"GEOREF_RATE_LIMITED" in response.body


def test_string_detail_preserves_retry_after_header():
    exc = HTTPException(status_code=429, detail="slow down", headers={"Retry-After": "3"})
    response = asyncio.run(app_module.http_exception_handler(None, exc))

    assert response.status_code == 429
    assert response.headers.get("retry-after") == "3"


def test_missing_headers_is_not_an_error():
    exc = HTTPException(status_code=404, detail="not found")
    response = asyncio.run(app_module.http_exception_handler(None, exc))

    assert response.status_code == 404
    assert response.headers.get("retry-after") is None
