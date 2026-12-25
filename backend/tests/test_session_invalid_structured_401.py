"""会话失效 401 必须结构化携带 SESSION_EXPIRED 业务码的回归测试。

修复前：auth/routes.py 六处「登录状态异常，请重新登录」用纯字符串 detail，
全局 HTTPException 处理器返回 {code:401, message:"...", data:null}，无 detail_code。
前端 V3.7.41 把「无业务码的 401」重分类为 isCredentialError（不再 markSessionExpired），
导致这类真实会话失效残留旧登录态、不跳登录页。改为 _auth_error_detail(SESSION_EXPIRED, ...)
后 401 契约与 dependencies.py 的会话失效出口保持一致。
"""

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import routes
from domains.tiles.download import download as download_routes


def test_get_user_preferences_without_username_raises_structured_session_expired():
    with pytest.raises(HTTPException) as ctx:
        asyncio.run(routes.get_user_preferences(session={"username": "", "role": "registered"}))

    exc = ctx.value
    assert exc.status_code == 401
    assert isinstance(exc.detail, dict), "会话失效 detail 必须是结构化对象"
    assert exc.detail.get("code") == "SESSION_EXPIRED"
    assert "登录状态异常" in exc.detail.get("message", "")


def test_download_quota_estimate_and_list_tasks_without_username_raise_structured_401():
    with pytest.raises(HTTPException) as quota_ctx:
        asyncio.run(
            routes.estimate_download_quota_cost(
                tile_count=0,
                session={"username": "", "role": "registered"},
            )
        )
    assert quota_ctx.value.status_code == 401
    assert isinstance(quota_ctx.value.detail, dict)
    assert quota_ctx.value.detail.get("code") == "SESSION_EXPIRED"

    with pytest.raises(HTTPException) as tasks_ctx:
        asyncio.run(download_routes.list_my_tasks(_current_user={"username": ""}))
    assert tasks_ctx.value.status_code == 401
    assert isinstance(tasks_ctx.value.detail, dict)
    assert tasks_ctx.value.detail.get("code") == "SESSION_EXPIRED"


def test_all_session_invalid_401_sites_are_structured():
    """静态回归：auth/routes*.py 不再有纯字符串「登录状态异常」401 出口。"""
    source = "\n".join(
        path.read_text(encoding="utf-8")
        for path in sorted(Path(routes.__file__).parent.glob("routes*.py"))
    )
    assert 'detail="登录状态异常，请重新登录"' not in source
    assert 'detail="登录状态异常"' not in source
    assert source.count('_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录")') >= 7
