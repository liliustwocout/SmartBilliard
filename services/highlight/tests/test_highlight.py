"""Kiểm thử bộ đệm vòng, crop ROI, resolver ffmpeg và xuất MP4 H.264 Highlight."""
import os
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from services.highlight.config import HighlightConfig
from services.highlight.exporter import (
    cleanup_expired_clips,
    compute_roi_crop_box,
    export_frames_to_mp4,
    resolve_ffmpeg_binary,
)
from services.highlight.ring_buffer import FrameRingBuffer


def _dummy_frame(width: int = 640, height: int = 360, color: tuple[int, int, int] = (20, 120, 40)) -> np.ndarray:
    img = np.zeros((height, width, 3), dtype=np.uint8)
    img[:, :] = color
    cv2.circle(img, (width // 2, height // 2), 20, (255, 255, 255), -1)
    return img


def test_ring_buffer_time_window_and_memory_cap():
    buf = FrameRingBuffer(buffer_seconds=5.0, buffer_fps=10.0, max_width=320, max_memory_bytes=1_024_000)
    frame = _dummy_frame(640, 360)

    # Đẩy khung hình theo thời gian t = 100..108s (những khung < 103s phải tự bị đẩy ra khỏi cửa sổ 5s)
    pushed = 0
    for i in range(40):
        t = 100.0 + i * 0.2
        if buf.push(frame, monotonic_ts=t, utc_ts=1700000000.0 + i * 0.2):
            pushed += 1

    assert pushed >= 35
    stats = buf.stats()
    assert stats["oldest_mono"] >= 102.5
    assert stats["newest_mono"] <= 108.0
    assert stats["bytes_used"] <= 1_024_000

    # Kiểm tra cắt cửa sổ chính xác
    window = buf.slice_window(105.0, 107.0)
    assert len(window) >= 8
    assert all(105.0 <= f.monotonic_ts <= 107.0 for f in window)


def test_roi_crop_box_always_even_and_clamped():
    zone = SimpleNamespace(
        standing_polygon=[[0.11, 0.13], [0.53, 0.13], [0.53, 0.67], [0.11, 0.67]],
        play_polygon=[[0.2, 0.2], [0.4, 0.2], [0.4, 0.5], [0.2, 0.5]],
    )
    box = compute_roi_crop_box(1280, 720, zone, padding_ratio=0.15)
    assert box is not None
    x1, y1, x2, y2 = box
    assert 0 <= x1 < x2 <= 1280
    assert 0 <= y1 < y2 <= 720
    assert (x2 - x1) % 2 == 0
    assert (y2 - y1) % 2 == 0


def test_highlight_config_validation():
    cfg = HighlightConfig()
    assert cfg.enabled is False  # mặc định tắt theo quy tắc an toàn
    with pytest.raises(ValueError):
        HighlightConfig(default_pre_seconds=28.0, default_post_seconds=5.0, max_clip_seconds=30.0)


def test_cleanup_expired_clips(tmp_path):
    old_mp4 = tmp_path / "old-clip.mp4"
    old_jpg = tmp_path / "old-clip.jpg"
    new_mp4 = tmp_path / "new-clip.mp4"
    old_mp4.write_bytes(b"0" * 500)
    old_jpg.write_bytes(b"0" * 100)
    new_mp4.write_bytes(b"1" * 500)

    old_ts = (datetime.now(timezone.utc) - timedelta(days=10)).timestamp()
    os.utime(old_mp4, (old_ts, old_ts))

    removed = cleanup_expired_clips(tmp_path, retention_days=7, max_storage_mb=100)
    assert "old-clip" in removed
    assert not old_mp4.exists()
    assert not old_jpg.exists()
    assert new_mp4.exists()


FFMPEG_EXE, FFMPEG_SRC = resolve_ffmpeg_binary()


@pytest.mark.skipif(FFMPEG_EXE is None, reason="Môi trường CI không có ffmpeg/imageio-ffmpeg")
def test_real_h264_mp4_export_and_decode(tmp_path):
    assert FFMPEG_EXE is not None
    buf = FrameRingBuffer(buffer_seconds=15.0, buffer_fps=10.0, max_width=640)
    for i in range(12):
        frame = _dummy_frame(640, 360, (15 + i * 10, 110, 40))
        buf.push(frame, monotonic_ts=200.0 + i * 0.1, utc_ts=1700000000.0 + i * 0.1)

    frames = buf.slice_window(199.0, 205.0)
    out_mp4 = tmp_path / "real_highlight.mp4"
    out_jpg = tmp_path / "real_highlight.jpg"
    stats = export_frames_to_mp4(
        frames,
        out_mp4,
        out_jpg,
        ffmpeg_bin=FFMPEG_EXE,
        crop_box=(64, 36, 576, 324),
        label_text="Ban 01 - TEST",
    )

    assert out_mp4.exists() and out_jpg.exists()
    assert stats.size_bytes > 500
    assert stats.width == 512 and stats.height == 288
    assert out_mp4.read_bytes()[4:8] == b"ftyp"

    cap = cv2.VideoCapture(str(out_mp4))
    assert cap.isOpened()
    ok, decoded = cap.read()
    cap.release()
    assert ok and decoded is not None and decoded.shape[1] == 512 and decoded.shape[0] == 288
