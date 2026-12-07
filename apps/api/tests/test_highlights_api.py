"""Kiểm thử API Highlight cục bộ: toggle mặc định tắt, capture 202, Range 206, cooldown 429 và xoá."""
import time
import numpy as np
import pytest
from fastapi.testclient import TestClient

from apps.api.config import Settings
from apps.api.main import create_app
from services.highlight.exporter import resolve_ffmpeg_binary

FFMPEG_EXE, _ = resolve_ffmpeg_binary()


@pytest.fixture
def client(tmp_path):
    cfg = Settings(
        database_url=f"sqlite:///{(tmp_path / 'demo.db').as_posix()}",
        camera_enabled=False,
    )
    with TestClient(create_app(cfg), base_url="http://127.0.0.1") as c:
        yield c


def test_highlight_disabled_by_default_and_toggle(client):
    st = client.get("/api/highlights/status").json()
    assert st["enabled"] is False

    blocked = client.post("/api/highlights/capture", json={"table_id": 1})
    assert blocked.status_code == 409

    toggled = client.post("/api/highlights/toggle", json={"enabled": True}).json()
    assert toggled["enabled"] is True

    # Buffer đang rỗng -> 409
    empty_err = client.post("/api/highlights/capture", json={"table_id": 1})
    assert empty_err.status_code == 409


@pytest.mark.skipif(FFMPEG_EXE is None, reason="Môi trường không có ffmpeg/imageio-ffmpeg")
def test_highlight_capture_range_cooldown_and_delete(client):
    client.post("/api/highlights/toggle", json={"enabled": True})
    mgr = client.app.state.highlight_manager
    frame = np.zeros((360, 640, 3), dtype=np.uint8)
    frame[:, :] = (20, 130, 50)
    for i in range(8):
        mgr.buffer.push(frame, monotonic_ts=time.monotonic() - (0.8 - i * 0.1), utc_ts=time.time())

    resp = client.post("/api/highlights/capture", json={"table_id": 1, "pre_seconds": 5.0, "post_seconds": 0.0})
    assert resp.status_code == 202
    clip_id = resp.json()["id"]

    # Gọi lại ngay trên cùng bàn -> 429 cooldown
    cooldown_resp = client.post("/api/highlights/capture", json={"table_id": 1, "pre_seconds": 5.0, "post_seconds": 0.0})
    assert cooldown_resp.status_code == 429

    # Chờ worker xuất MP4 xong
    ready = None
    for _ in range(40):
        items = client.get("/api/highlights").json()["items"]
        hit = next((x for x in items if x["id"] == clip_id), None)
        if hit and hit["status"] in ("READY", "FAILED"):
            ready = hit
            break
        time.sleep(0.1)

    assert ready is not None and ready["status"] == "READY", ready
    assert ready["size_bytes"] > 500

    # HTTP Range 206 cho tua video trên trình duyệt
    video_range = client.get(f"/api/highlights/{clip_id}/video", headers={"Range": "bytes=0-15"})
    assert video_range.status_code == 206
    assert video_range.content[4:8] == b"ftyp"

    thumb = client.get(f"/api/highlights/{clip_id}/thumb")
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/jpeg"

    # Xoá clip
    deleted = client.delete(f"/api/highlights/{clip_id}")
    assert deleted.status_code == 200 and deleted.json()["deleted"] is True
    assert client.get(f"/api/highlights/{clip_id}/video").status_code == 404
