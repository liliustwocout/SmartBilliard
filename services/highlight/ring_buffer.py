"""Bộ đệm vòng khung hình gọn RAM cho tính năng Cắt Video Highlight."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import threading
import time
from typing import Any

import cv2
import numpy as np


@dataclass(frozen=True)
class BufferedFrame:
    monotonic_ts: float
    utc_ts: float
    jpeg_bytes: bytes
    width: int
    height: int


class FrameRingBuffer:
    """Lưu khung hình JPEG nén (tối đa 720p) theo cửa sổ trượt thời gian và trần RAM."""

    def __init__(
        self,
        *,
        buffer_seconds: float = 45.0,
        buffer_fps: float = 15.0,
        max_width: int = 1280,
        jpeg_quality: int = 80,
        max_memory_bytes: int = 64 * 1024 * 1024,
    ) -> None:
        self.buffer_seconds = max(1.0, float(buffer_seconds))
        self.buffer_fps = max(1.0, float(buffer_fps))
        self.max_width = max(320, int(max_width))
        self.jpeg_quality = max(40, min(95, int(jpeg_quality)))
        self.max_memory_bytes = max(1024 * 1024, int(max_memory_bytes))

        self._min_interval = 1.0 / self.buffer_fps
        self._last_push_mono = float("-inf")
        self._frames: deque[BufferedFrame] = deque()
        self._bytes_used = 0
        self._lock = threading.Lock()

    def push(
        self,
        frame: np.ndarray,
        monotonic_ts: float | None = None,
        utc_ts: float | None = None,
    ) -> bool:
        if frame is None or frame.size == 0:
            return False
        mono = float(monotonic_ts if monotonic_ts is not None else time.monotonic())
        wall = float(utc_ts if utc_ts is not None else time.time())

        with self._lock:
            if mono - self._last_push_mono < self._min_interval * 0.9:
                return False
            self._last_push_mono = mono

        h, w = frame.shape[:2]
        img = frame
        if w > self.max_width:
            scale = self.max_width / w
            new_w = self.max_width - (self.max_width % 2)
            new_h = max(2, int(round(h * scale)) & ~1)
            img = cv2.resize(frame, (new_w, new_h), interpolation=cv2.INTER_AREA)
            h, w = img.shape[:2]

        ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), self.jpeg_quality])
        if not ok:
            return False
        jpeg_bytes = buf.tobytes()

        item = BufferedFrame(
            monotonic_ts=mono,
            utc_ts=wall,
            jpeg_bytes=jpeg_bytes,
            width=w,
            height=h,
        )
        with self._lock:
            self._frames.append(item)
            self._bytes_used += len(jpeg_bytes)
            cutoff = mono - self.buffer_seconds
            while self._frames and (
                self._frames[0].monotonic_ts < cutoff or self._bytes_used > self.max_memory_bytes
            ):
                dropped = self._frames.popleft()
                self._bytes_used -= len(dropped.jpeg_bytes)
        return True

    def slice_window(self, start_mono: float, end_mono: float) -> list[BufferedFrame]:
        with self._lock:
            return [
                f for f in self._frames
                if start_mono <= f.monotonic_ts <= end_mono
            ]

    def clear(self) -> None:
        with self._lock:
            self._frames.clear()
            self._bytes_used = 0
            self._last_push_mono = float("-inf")

    def stats(self) -> dict[str, Any]:
        with self._lock:
            count = len(self._frames)
            if count == 0:
                return {
                    "frame_count": 0,
                    "bytes_used": 0,
                    "span_seconds": 0.0,
                    "oldest_mono": None,
                    "newest_mono": None,
                }
            oldest = self._frames[0].monotonic_ts
            newest = self._frames[-1].monotonic_ts
            return {
                "frame_count": count,
                "bytes_used": self._bytes_used,
                "span_seconds": round(max(0.0, newest - oldest), 2),
                "oldest_mono": oldest,
                "newest_mono": newest,
            }
