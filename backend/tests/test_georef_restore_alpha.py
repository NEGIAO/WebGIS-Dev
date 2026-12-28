# -*- coding: utf-8 -*-
"""坐标回注的透明背景（alpha）保持回归测试。

背景（V3.7.29）：AI 生图平台常输出透明底 PNG，旧实现把 alpha 合成到白底，
回注后的 GeoTIFF 里透明背景变成白色实心块 —— 再导入系统就是一块白斑。
本测试锁定三件事：

1. 有透明像元时写 4 波段 RGBA，且第 4 波段被 GDAL 登记为 alpha；
2. alpha 全不透明时不写第 4 波段（不白付体积），行为与旧版一致；
3. 透明像素的 RGB 原值不被改写（不能把背景压成白/黑后靠 nodata 猜回来）；
4. 半透明按 0~255 原值写入，不被二值化（软边缘不被削平）。

顺带锁住「范围守恒」不变量：任何 alpha 分支下四角偏差都必须为 0。
"""

from __future__ import annotations

import importlib
import io
import json
import sys
import uuid
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from rasterio.io import MemoryFile

BACKEND_ROOT = Path(__file__).resolve().parent.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api.auth import require_api_access_or_guest_noconsume  # noqa: E402
from domains.tiles.georef.georef_engine import restore_geotiff  # noqa: E402
from domains.tiles.georef.metadata import GeorefMetadata  # noqa: E402

georef_restore_router = importlib.import_module("domains.tiles.georef.router")  # noqa: E402


def _metadata(width_px: int = 8, height_px: int = 8) -> GeorefMetadata:
    """构造一个 8×8 像素、100m×100m 幅面的最小元数据。"""

    return GeorefMetadata(
        x0=0.0,
        y0=100.0,
        width_m=100.0,
        height_m=100.0,
        out_w=width_px,
        out_h=height_px,
        bbox_4326=[0.0, 0.0, 0.001, 0.001],
    )


def _png_bytes(mode: str, array: np.ndarray) -> bytes:
    buffer = io.BytesIO()
    Image.fromarray(array, mode).save(buffer, format="PNG")
    return buffer.getvalue()


def _rgba_with_transparent_left_half() -> bytes:
    """左半边全透明（RGB 保持原值），右半边不透明红。"""

    array = np.zeros((8, 8, 4), dtype=np.uint8)
    array[:, 4:, 0] = 200
    array[:, 4:, 3] = 255
    return _png_bytes("RGBA", array)


def _palette_png_with_trns() -> bytes:
    """P 模式 + tRNS：调色板索引 0 透明（左半边），索引 1 为不透明红。"""

    array = np.zeros((8, 8), dtype=np.uint8)
    array[:, 4:] = 1
    image = Image.fromarray(array, "P")
    palette = [0] * (256 * 3)
    palette[0:3] = (10, 20, 30)
    palette[3:6] = (200, 0, 0)
    image.putpalette(palette)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", transparency=0)
    return buffer.getvalue()


def test_transparent_png_writes_rgba_with_alpha_band():
    meta = _metadata()
    result = restore_geotiff(_rgba_with_transparent_left_half(), meta)

    assert result["alpha_preserved"] is True
    assert result["band_count"] == 4
    # 左半边 32/64 像元全透明
    assert result["transparent_ratio"] == pytest.approx(0.5, abs=1e-6)

    expected_left, expected_bottom, expected_right, expected_top = meta.extent()
    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            assert dataset.count == 4
            # 第 4 波段必须是 alpha 语义（ColorInterp.alpha），
            # 否则外部工具会把它当成第四条数据波段，透明信息形同不存在
            assert dataset.colorinterp[3].name == "alpha"

            # 范围守恒改为回读实际 GeoTIFF 的四角与像元大小：
            # result["extent_drift"] 在引擎内已由 `drift > 1e-6 → RuntimeError` 兜底，
            # 拿到结果即必然 ≤ 1e-6，断言它没有判别力。
            assert dataset.bounds.left == pytest.approx(expected_left, abs=1e-9)
            assert dataset.bounds.bottom == pytest.approx(expected_bottom, abs=1e-9)
            assert dataset.bounds.right == pytest.approx(expected_right, abs=1e-9)
            assert dataset.bounds.top == pytest.approx(expected_top, abs=1e-9)
            assert dataset.transform.a == pytest.approx(meta.width_m / 8, abs=1e-9)
            assert dataset.transform.e == pytest.approx(-meta.height_m / 8, abs=1e-9)

            alpha = dataset.read(4)
            assert alpha.min() == 0
            assert alpha.max() == 255


def test_palette_trns_png_is_not_flattened_to_opaque():
    """tRNS / 调色板透明没有 alpha 波段，但不能因此被压成不透明。"""

    result = restore_geotiff(_palette_png_with_trns(), _metadata())

    assert result["alpha_preserved"] is True
    assert result["band_count"] == 4
    assert result["transparent_ratio"] == pytest.approx(0.5, abs=1e-6)
    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            assert dataset.count == 4
            assert dataset.colorinterp[3].name == "alpha"
            alpha = dataset.read(4)
            assert int(alpha[:, :4].max()) == 0
            assert int(alpha[:, 4:].min()) == 255


def test_opaque_png_keeps_three_bands():
    array = np.zeros((8, 8, 4), dtype=np.uint8)
    array[..., 0] = 12
    array[..., 3] = 255
    result = restore_geotiff(_png_bytes("RGBA", array), _metadata())

    assert result["alpha_preserved"] is False
    assert result["band_count"] == 3
    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            assert dataset.count == 3
            assert [interp.name for interp in dataset.colorinterp] == ["red", "green", "blue"]


def test_rgb_png_unchanged_behaviour():
    array = np.zeros((8, 8, 3), dtype=np.uint8)
    array[..., 1] = 90
    result = restore_geotiff(_png_bytes("RGB", array), _metadata())

    assert result["alpha_preserved"] is False
    assert result["band_count"] == 3
    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            assert dataset.count == 3
            assert int(dataset.read(2).max()) == 90


def test_transparent_pixels_keep_original_rgb():
    """透明像元的 RGB 不能被改写：否则下游无法再用 RGB 值判背景。"""

    array = np.zeros((8, 8, 4), dtype=np.uint8)
    array[:, :4, 0] = 7  # 透明区仍带原始 R 值
    array[:, 4:, 0] = 200
    array[:, 4:, 3] = 255
    result = restore_geotiff(_png_bytes("RGBA", array), _metadata())

    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            red = dataset.read(1)
            alpha = dataset.read(4)
            assert int(red[0, 0]) == 7
            assert int(alpha[0, 0]) == 0
            assert int(red[0, 7]) == 200
            assert int(alpha[0, 7]) == 255


def test_partial_alpha_is_preserved_as_value_not_binary():
    """半透明必须按原值写入，不能被二值化成 0/255（否则软边缘会被削平）。"""

    array = np.zeros((8, 8, 4), dtype=np.uint8)
    array[..., 0] = 50
    array[..., 3] = 128
    result = restore_geotiff(_png_bytes("RGBA", array), _metadata())

    assert result["alpha_preserved"] is True
    with MemoryFile(result["tif_bytes"]) as mem:
        with mem.open() as dataset:
            assert int(dataset.read(4).max()) == 128
            assert int(dataset.read(4).min()) == 128


def test_restore_response_has_no_legacy_nodata_header(monkeypatch):
    """路由层不得再读取引擎已删除的 nodata 键（V3.7.29 的 500 根因）。

    引擎写盘成功但路由读 `result["nodata"]` 抛 KeyError，会让每次透明底回注都变成 500。
    这里在 HTTP 层锁定响应头契约：只暴露 alpha 头，不再有遗留的 nodata 头。
    """

    def fake_restore(_image_bytes: bytes, _meta: GeorefMetadata):
        return {
            "tif_bytes": b"II*\x00",
            "aspect_warning": False,
            "downscaled": False,
            "alpha_preserved": True,
        }

    monkeypatch.setattr(georef_restore_router, "restore_geotiff", fake_restore)
    app = FastAPI()
    app.include_router(georef_restore_router.router)
    app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
        "username": f"georef-header-test-{uuid.uuid4().hex[:8]}",
        "role": "registered",
    }

    files = {
        "image": ("edited.png", _rgba_with_transparent_left_half(), "image/png"),
        "metadata": (
            "sidecar.georef.json",
            json.dumps(_metadata().model_dump()).encode("utf-8"),
            "application/json",
        ),
    }
    with TestClient(app) as client:
        response = client.post("/api/georef/restore", files=files)

    assert response.status_code == 200, response.text
    assert response.headers.get("x-georef-alpha-preserved") == "1"
    assert "x-georef-nodata" not in response.headers


def test_cors_exposes_alpha_preserved_header():
    """CORS 必须显式暴露该响应头：跨源时浏览器默认只放行安全列表内的头，
    未登记时前端 JS 读到的是 null（静默降级，「透明背景已保留」提示永不出现）。"""

    from starlette.middleware.cors import CORSMiddleware

    import app as app_module

    cors_entries = [
        entry
        for entry in app_module.app.user_middleware
        if issubclass(entry.cls, CORSMiddleware)
    ]
    assert cors_entries, "app.py 未注册 CORS 中间件"
    exposed = {
        str(name).lower()
        for entry in cors_entries
        for name in entry.kwargs.get("expose_headers", [])
    }
    assert "x-georef-alpha-preserved" in exposed


def test_internal_exception_text_is_not_leaked_to_client(monkeypatch):
    """内部异常文本不得随错误响应回显（V3.7.29 Code Review 修复）。

    覆盖两处历史泄露面：
    1. `_read_embedded_metadata` 的 PIL 解码异常曾拼进 ValueError，沿 400 detail 透传；
    2. `/estimate` 兜底分支曾把 `str(exc)[:100]` 拼进 400 detail。
    两处都应改为通用文案 + 服务端 logger.exception。
    """

    def _make_client() -> TestClient:
        app = FastAPI()
        app.include_router(georef_restore_router.router)
        app.dependency_overrides[require_api_access_or_guest_noconsume] = lambda: {
            "username": f"georef-leak-test-{uuid.uuid4().hex[:8]}",
            "role": "registered",
        }
        return TestClient(app)

    secret = "/secret/internal/path/PIL-decoder-detail"

    # 1. 直接调内部函数：损坏字节触发解码异常，文案不得含 exc 片段
    with pytest.raises(ValueError) as exc_info:
        georef_restore_router._read_embedded_metadata(b"not a png at all")
    assert "not a png" not in str(exc_info.value)
    assert "PNG" in str(exc_info.value) or "补传" in str(exc_info.value)

    # 2. /estimate 兜底分支：强制 plan_export 抛带敏感文本的内部异常
    def fake_plan(_bbox, _edge):
        raise RuntimeError(secret)

    monkeypatch.setattr(georef_restore_router, "plan_export", fake_plan)
    with _make_client() as client:
        response = client.get(
            "/api/georef/estimate",
            params={"bbox": "0,0,0.001,0.001", "max_edge": 1024},
        )
    assert response.status_code == 400
    assert secret not in response.text
    assert "预览失败" in response.text
