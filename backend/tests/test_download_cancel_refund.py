"""下载任务在后台 worker 启动前被取消时，预扣配额必须退还的回归测试。"""

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from domains.tiles.download import download as download_module


def _payload():
    return SimpleNamespace(
        tile_url_template="https://tiles.example/{z}/{x}/{y}.png",
        bbox_crs="EPSG:4326",
        zoom=10,
        resolution_m=None,
        resample_to_target=False,
    )


def test_cancel_before_worker_start_refunds_pre_deducted_quota(monkeypatch):
    refunds = []
    monkeypatch.setattr(download_module, "get_task", lambda task_id: SimpleNamespace(status="cancelled"))
    monkeypatch.setattr(
        download_module,
        "_refund_api_quota_sync",
        lambda username, role, **kwargs: refunds.append((username, role, kwargs)),
    )
    monkeypatch.setattr(download_module, "_cancelled_tasks", {"task-cancelled": True})

    asyncio.run(
        download_module._process_download_task(
            "task-cancelled",
            _payload(),
            "unused.tif",
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=3,
        )
    )

    assert refunds == [("alice", "registered", {"amount": 3, "quota_subject": "alice"})]
    assert "task-cancelled" not in download_module._cancelled_tasks


def test_cancel_before_worker_start_without_pre_deduction_still_cleans_flag(monkeypatch):
    refunds = []
    monkeypatch.setattr(download_module, "get_task", lambda task_id: SimpleNamespace(status="cancelled"))
    monkeypatch.setattr(
        download_module,
        "_refund_api_quota_sync",
        lambda *args, **kwargs: refunds.append((args, kwargs)),
    )
    monkeypatch.setattr(download_module, "_cancelled_tasks", {"task-zero": True})

    asyncio.run(
        download_module._process_download_task(
            "task-zero",
            _payload(),
            "unused.tif",
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=0,
        )
    )

    assert refunds == []
    assert "task-zero" not in download_module._cancelled_tasks


def test_cancel_during_stitch_still_refunds_without_marking_success(monkeypatch, tmp_path):
    refunds = []
    status_updates = []
    output_file = tmp_path / "out.tif"
    output_file.write_bytes(b"tiff-bytes")

    monkeypatch.setattr(
        download_module,
        "get_task",
        lambda task_id: SimpleNamespace(status="pending", tile_count=10),
    )
    def _record_status(task_id, **fields):
        status_updates.append(fields.get("status"))
        return True

    monkeypatch.setattr(download_module, "update_task", _record_status)
    monkeypatch.setattr(download_module, "update_task_if_active", _record_status)
    monkeypatch.setattr(download_module, "_normalize_bbox", lambda bbox, crs: [0.0, 0.0, 1.0, 1.0])

    async def fake_build(*args, **kwargs):
        # 模拟在瓦片下载结束进入收尾阶段时用户触发取消
        download_module._cancelled_tasks["task-stitch-cancel"] = True
        return {"downloaded_tiles": 10, "tile_count": 10, "resampled": False}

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
            "task-stitch-cancel",
            payload,
            str(output_file),
            current_username="alice",
            user_role="registered",
            quota_subject="alice",
            pre_deducted=5,
        )
    )

    assert "success" not in status_updates
    assert refunds == [("alice", "registered", {"amount": 5, "quota_subject": "alice"})]
    assert not output_file.exists()
