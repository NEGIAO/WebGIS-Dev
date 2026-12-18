"""空间分析接口必须要求登录或游客身份的回归测试。

修复前：/api/v1/spatial/analysis 无任何 Depends，匿名请求可直接触发
Shapely/pyproj 重计算（含 10 万格网渔网）。
"""

import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import require_api_access_or_guest_noconsume
from api.spatial.router import router as spatial_router


def test_spatial_route_depends_on_identity_dependency():
    route = next(r for r in spatial_router.routes if getattr(r, "path", "") == "/api/v1/spatial/analysis")
    dep_calls = [dep.call for dep in route.dependant.dependencies]
    assert require_api_access_or_guest_noconsume in dep_calls


def test_spatial_analysis_rejects_anonymous_request():
    app = FastAPI()
    app.include_router(spatial_router)
    client = TestClient(app)

    resp = client.post(
        "/api/v1/spatial/analysis",
        json={
            "operation": "buffer",
            "features_a": {"type": "FeatureCollection", "features": []},
        },
    )

    assert resp.status_code == 401
    detail = resp.json().get("detail")
    assert isinstance(detail, dict)
    assert detail.get("code") == "GUEST_TOKEN_REQUIRED"
