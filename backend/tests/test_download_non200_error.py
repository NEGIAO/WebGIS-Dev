"""瓦片下载非 200 状态码识别、快速熔断、日志脱敏与全额退款回归测试。"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from domains.tiles.download import download as download_module
from domains.tiles.download import tile_engine


class _FakeResponse:
    def __init__(self, status_code: int, content: bytes = b"", headers=None, json_data=None):
        self.status_code = status_code
        self.content = content
        self.headers = headers or {}
        self._json_data = json_data

    def json(self):
        if self._json_data is None:
            raise ValueError("not json")
        return self._json_data


class _FakeAsyncClient:
    def __init__(self, responder, *args, **kwargs):
        self._responder = responder

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, timeout=None, headers=None):
        return self._responder(url)


def test_redact_url_for_log_masks_sensitive_query_params():
    raw = (
        "https://t0.tianditu.gov.cn/img_w/wmts"
        "?SERVICE=WMTS&TILEMATRIX=18&tk=secret_tdt&key=secret_amap&token=secret_tok"
    )
    redacted = tile_engine._redact_url_for_log(raw)
    assert "secret_tdt" not in redacted
    assert "secret_amap" not in redacted
    assert "secret_tok" not in redacted
    assert "SERVICE=WMTS" in redacted
    assert "TILEMATRIX=18" in redacted
    assert "tk=%2A%2A%2A" in redacted or "tk=***" in redacted


@pytest.mark.parametrize("status_code,expected_hint", [
    (418, "HTTP 418"),
    (403, "HTTP 403"),
    (401, "HTTP 401"),
])
def test_seed_tile_non_retryable_status_fails_fast_without_creating_tiff(
    monkeypatch, tmp_path, status_code, expected_hint
):
    requested_urls = []

    def responder(url):
        requested_urls.append(url)
        if status_code == 403:
            return _FakeResponse(
                403,
                headers={"content-type": "application/json"},
                json_data={"code": 301012, "msg": "权限类型错误"},
            )
        return _FakeResponse(status_code, content=b"blocked")

    monkeypatch.setattr(tile_engine, "resolve_public_ips", lambda _host: ["93.184.216.34"])
    monkeypatch.setattr(
        tile_engine.httpx,
        "AsyncClient",
        lambda *args, **kwargs: _FakeAsyncClient(responder, *args, **kwargs),
    )

    output_file = tmp_path / "should_not_exist.tif"
    with pytest.raises(tile_engine.TileDownloadUpstreamError) as exc_info:
        asyncio.run(
            tile_engine.build_geotiff_from_tiles(
                "https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=abc",
                (111.8462, 32.7162, 111.8522, 32.7194),
                resolution_m=1.0,
                output_path=str(output_file),
                zoom=18,
            )
        )

    assert len(requested_urls) == 1
    assert exc_info.value.status_code == status_code
    assert expected_hint in str(exc_info.value)
    assert not output_file.exists()
    if status_code == 403:
        assert "权限类型错误" in str(exc_info.value)


def test_seed_tile_404_is_not_refetched_in_batch_loop(monkeypatch, tmp_path):
    requested_urls = []

    def responder(url):
        requested_urls.append(url)
        return _FakeResponse(404)

    monkeypatch.setattr(tile_engine, "resolve_public_ips", lambda _host: ["93.184.216.34"])
    monkeypatch.setattr(
        tile_engine.httpx,
        "AsyncClient",
        lambda *args, **kwargs: _FakeAsyncClient(responder, *args, **kwargs),
    )

    output_file = tmp_path / "all_404.tif"
    bbox = (111.8462, 32.7162, 111.8522, 32.7194)
    min_x, max_x, min_y, max_y = tile_engine.bbox4326_to_tile_range(bbox, 18)
    expected_total = (max_x - min_x + 1) * (max_y - min_y + 1)

    result = asyncio.run(
        tile_engine.build_geotiff_from_tiles(
            "https://tiles.example/{z}/{x}/{y}.png",
            bbox,
            resolution_m=1.0,
            output_path=str(output_file),
            zoom=18,
            retries=1,
        )
    )

    assert result["downloaded_tiles"] == 0
    assert result["http_error_counts"] == {404: expected_total}
    assert len(requested_urls) == expected_total
    assert len(set(requested_urls)) == expected_total


def test_process_download_task_all_failed_marks_failed_cleans_file_and_refunds(
    monkeypatch, tmp_path
):
    refunds = []
    updates = []
    output_file = tmp_path / "blank.tif"
    output_file.write_bytes(b"blank-geotiff")

    monkeypatch.setattr(
        download_module,
        "get_task",
        lambda task_id: SimpleNamespace(status="pending", tile_count=24),
    )
    monkeypatch.setattr(
        download_module,
        "update_task",
        lambda task_id, **fields: updates.append(fields),
    )
    monkeypatch.setattr(
        download_module,
        "update_task_if_active",
        lambda task_id, **fields: (updates.append(fields), True)[1],
    )
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, crs: [0.0, 0.0, 1.0, 1.0])

    async def fake_build(*args, **kwargs):
        return {
            "downloaded_tiles": 0,
            "tile_count": 24,
            "failed_tiles": 24,
            "http_error_counts": {502: 24},
            "network_errors": 0,
            "upstream_message": "",
            "resampled": False,
        }

    monkeypatch.setattr(download_module, "build_geotiff_from_tiles", fake_build)
    monkeypatch.setattr(
        download_module,
        "_refund_api_quota_sync",
        lambda username, role, **kwargs: refunds.append((username, role, kwargs)),
    )
    monkeypatch.setattr(download_module, "_cancelled_tasks", {})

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
            "task-all-502",
            payload,
            str(output_file),
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=2,
        )
    )

    final_update = updates[-1]
    assert final_update["status"] == "failed"
    assert final_update["tiles_downloaded"] == 0
    assert "HTTP 502" in final_update["message"]
    assert "success" not in [u.get("status") for u in updates]
    assert refunds == [("alice", "registered", {"amount": 2, "quota_subject": "alice"})]
    assert not output_file.exists()


def test_process_download_task_upstream_error_marks_failed_and_refunds(monkeypatch, tmp_path):
    refunds = []
    updates = []
    output_file = tmp_path / "upstream.tif"

    monkeypatch.setattr(
        download_module,
        "get_task",
        lambda task_id: SimpleNamespace(status="pending", tile_count=24),
    )
    monkeypatch.setattr(
        download_module,
        "update_task",
        lambda task_id, **fields: updates.append(fields),
    )
    monkeypatch.setattr(
        download_module,
        "update_task_if_active",
        lambda task_id, **fields: (updates.append(fields), True)[1],
    )
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, crs: [0.0, 0.0, 1.0, 1.0])

    async def fake_build(*args, **kwargs):
        raise tile_engine.TileDownloadUpstreamError(
            "下载失败：上游瓦片服务拦截了本次请求（HTTP 418），可能触发了服务端 WAF/出口 IP 风控（已退还预扣额度）",
            status_code=418,
            status_counts={418: 1},
        )

    monkeypatch.setattr(download_module, "build_geotiff_from_tiles", fake_build)
    monkeypatch.setattr(
        download_module,
        "_refund_api_quota_sync",
        lambda username, role, **kwargs: refunds.append((username, role, kwargs)),
    )
    monkeypatch.setattr(download_module, "_cancelled_tasks", {})

    payload = SimpleNamespace(
        tile_url_template="https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=abc",
        bbox=[0.0, 0.0, 1.0, 1.0],
        bbox_crs="EPSG:4326",
        zoom=18,
        resolution_m=None,
        resample_to_target=False,
        clip_to_extent=False,
    )

    asyncio.run(
        download_module._process_download_task(
            "task-418",
            payload,
            str(output_file),
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=1,
        )
    )

    final_update = updates[-1]
    assert final_update["status"] == "failed"
    assert "HTTP 418" in final_update["message"]
    assert refunds == [("alice", "registered", {"amount": 1, "quota_subject": "alice"})]


def test_process_download_task_partial_failure_keeps_success_with_hint(monkeypatch, tmp_path):
    refunds = []
    updates = []
    output_file = tmp_path / "partial.tif"
    output_file.write_bytes(b"real-tiff")

    monkeypatch.setattr(
        download_module,
        "get_task",
        lambda task_id: SimpleNamespace(status="pending", tile_count=20),
    )
    monkeypatch.setattr(
        download_module,
        "update_task",
        lambda task_id, **fields: updates.append(fields),
    )
    monkeypatch.setattr(
        download_module,
        "update_task_if_active",
        lambda task_id, **fields: (updates.append(fields), True)[1],
    )
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, crs: [0.0, 0.0, 1.0, 1.0])
    monkeypatch.setattr(download_module, "estimate_download_cost", lambda count: 1 if count > 0 else 0)

    async def fake_build(*args, **kwargs):
        return {
            "downloaded_tiles": 16,
            "tile_count": 20,
            "failed_tiles": 4,
            "http_error_counts": {429: 4},
            "network_errors": 0,
            "upstream_message": "",
            "resampled": False,
        }

    monkeypatch.setattr(download_module, "build_geotiff_from_tiles", fake_build)
    monkeypatch.setattr(
        download_module,
        "_refund_api_quota_sync",
        lambda username, role, **kwargs: refunds.append((username, role, kwargs)),
    )
    monkeypatch.setattr(download_module, "_cancelled_tasks", {})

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
            "task-partial",
            payload,
            str(output_file),
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=2,
        )
    )

    final_update = updates[-1]
    assert final_update["status"] == "success"
    assert "部分瓦片失败：4 片" in final_update["message"]
    assert "HTTP 429" in final_update["message"]
    assert refunds == [("alice", "registered", {"amount": 1, "quota_subject": "alice"})]
    assert output_file.exists()


def test_fetch_tile_bytes_records_network_error_without_leaking_key(monkeypatch, caplog):
    class _FailingClient:
        async def get(self, url, timeout=None, headers=None):
            raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr(tile_engine, "resolve_public_ips", lambda _host: ["93.184.216.34"])
    stats = tile_engine.TileFetchStats()
    with caplog.at_level("WARNING"):
        content = asyncio.run(
            tile_engine._fetch_tile_bytes(
                _FailingClient(),
                "https://t0.tianditu.gov.cn/img_w/wmts?TILEMATRIX=18&tk=super_secret_tk",
                asyncio.Semaphore(1),
                retries=1,
                timeout=1.0,
                stats=stats,
            )
        )

    assert content is None
    assert stats.network_errors == 1
    assert "super_secret_tk" not in caplog.text
