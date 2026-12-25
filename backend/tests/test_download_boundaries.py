"""Backend tile download service boundary tests (W5-A)."""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from domains.tiles.download import download, download_helpers
from domains.tiles.download.download_task import DownloadTask


@pytest.mark.parametrize(
    "bad_template",
    [
        "http://127.0.0.1:8000/{z}/{x}/{y}.png",
        "http://169.254.169.254/latest/meta-data/{z}/{x}/{y}",
        "http://10.0.0.1/tiles/{z}/{x}/{y}.png",
        "file:///etc/passwd/{z}/{x}/{y}",
        "https://tiles.example.com/missing-placeholders.png",
    ],
)
def test_validate_tile_template_rejects_ssrf_and_invalid_schemes(bad_template: str):
    with pytest.raises((HTTPException, ValueError)):
        download_helpers._validate_tile_template(bad_template)


def test_cancel_download_task_enforces_owner_isolation_and_admin_override(monkeypatch):
    task = DownloadTask(id="task_owner_a_001", username="user_alice", status="pending")
    updated: list[tuple[str, dict]] = []
    monkeypatch.setattr(download, "get_task", lambda tid: task if tid == task.id else None)
    monkeypatch.setattr(download, "update_task", lambda tid, **kw: updated.append((tid, kw)))

    with pytest.raises(HTTPException) as exc:
        download.cancel_download_task(task.id, _current_user={"username": "user_bob", "role": "registered"})
    assert exc.value.status_code == 403
    assert task.id not in download._cancelled_tasks
    assert updated == []

    # 伪造非管理员账号名的 admin role 仍必须 403（防角色伪造提权）
    with pytest.raises(HTTPException) as spoof_exc:
        download.cancel_download_task(task.id, _current_user={"username": "root", "role": "admin"})
    assert spoof_exc.value.status_code == 403

    # 真正的管理员允许取消
    monkeypatch.setattr(download, "normalize_role", lambda _role, username: "admin" if username == "admin" else "registered")
    res = download.cancel_download_task(task.id, _current_user={"username": "admin", "role": "admin"})
    assert res == {"task_id": task.id, "status": "cancelled", "cancelled": True}
    assert download._cancelled_tasks.get(task.id) is True
    assert updated[0][1]["status"] == "cancelled"
    download._cancelled_tasks.pop(task.id, None)


def test_cancel_download_task_owner_and_terminal_idempotency(monkeypatch):
    pending = DownloadTask(id="task_owner_cancel_001", username="user_alice", status="running")
    done = DownloadTask(id="task_done_001", username="user_alice", status="success")
    updates: list[dict] = []
    monkeypatch.setattr(
        download,
        "get_task",
        lambda tid: pending if tid == pending.id else (done if tid == done.id else None),
    )
    monkeypatch.setattr(download, "update_task", lambda _tid, **kw: updates.append(kw))

    res_ok = download.cancel_download_task(pending.id, _current_user={"username": "user_alice", "role": "registered"})
    assert res_ok == {"task_id": pending.id, "status": "cancelled", "cancelled": True}
    assert download._cancelled_tasks.get(pending.id) is True
    download.forget_task_metadata([pending.id])
    assert pending.id not in download._cancelled_tasks

    res_done = download.cancel_download_task(done.id, _current_user={"username": "user_alice", "role": "registered"})
    assert res_done == {"task_id": done.id, "status": "success", "cancelled": False}
    assert len(updates) == 1
