"""Điều phối bộ đệm vòng và tác vụ cắt Highlight bất đồng bộ cho một máy tại quán."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
import logging
from pathlib import Path
import threading
import time
from typing import Any, Callable
from uuid import uuid4

import numpy as np

from services.highlight.config import HighlightConfig
from services.highlight.exporter import (
    cleanup_expired_clips,
    compute_roi_crop_box,
    export_frames_to_mp4,
    resolve_ffmpeg_binary,
)
from services.highlight.ring_buffer import FrameRingBuffer

logger = logging.getLogger("smartbilliard.highlight")


@dataclass(frozen=True)
class HighlightCaptureResult:
    clip_id: str
    table_id: int
    status: str
    pre_seconds: float
    post_seconds: float


class CooldownError(Exception):
    def __init__(self, retry_after: float):
        super().__init__(f"Vừa cắt Highlight cho bàn này. Thử lại sau {int(retry_after) + 1} giây.")
        self.retry_after = retry_after


class HighlightManager:
    """Quản lý FrameRingBuffer, worker xuất H.264 và dọn dẹp theo TTL/quota."""

    def __init__(
        self,
        config: HighlightConfig,
        clips_dir: Path,
        *,
        zone_provider: Callable[[int], Any | None] | None = None,
        on_complete: Callable[[str, str, dict[str, Any]], None] | None = None,
    ) -> None:
        self.config = config
        self.clips_dir = clips_dir
        self.zone_provider = zone_provider
        self.on_complete = on_complete

        self.enabled = bool(config.enabled)
        self.buffer = FrameRingBuffer(
            buffer_seconds=config.buffer_seconds,
            buffer_fps=config.buffer_fps,
            max_width=config.max_width,
            jpeg_quality=config.jpeg_quality,
        )
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="HighlightExport")
        self._lock = threading.Lock()
        self._last_capture_by_table: dict[int, float] = {}
        self.ffmpeg_bin, self.ffmpeg_source = resolve_ffmpeg_binary(config.ffmpeg_path)
        if self.ffmpeg_bin is None:
            logger.warning("HIGHLIGHT_ENCODER_MISSING: chưa tìm thấy ffmpeg trên PATH hoặc imageio-ffmpeg.")

    @property
    def encoder_ready(self) -> bool:
        return self.ffmpeg_bin is not None

    def set_enabled(self, enabled: bool) -> bool:
        with self._lock:
            self.enabled = bool(enabled)
            if not self.enabled:
                self.buffer.clear()
        return self.enabled

    def push_frame(self, frame: np.ndarray, utc_ts: float | None = None) -> bool:
        if not self.enabled:
            return False
        return self.buffer.push(frame, monotonic_ts=time.monotonic(), utc_ts=utc_ts)

    def status_dict(self) -> dict[str, Any]:
        buf = self.buffer.stats()
        return {
            "enabled": self.enabled,
            "encoder_ready": self.encoder_ready,
            "encoder_source": self.ffmpeg_source,
            "encoder_status": "READY" if self.encoder_ready else "HIGHLIGHT_ENCODER_MISSING",
            "buffer_seconds": self.config.buffer_seconds,
            "default_pre_seconds": self.config.default_pre_seconds,
            "default_post_seconds": self.config.default_post_seconds,
            "cooldown_seconds": self.config.cooldown_seconds,
            "buffer": buf,
        }

    def capture_async(
        self,
        *,
        table_id: int,
        pre_seconds: float | None = None,
        post_seconds: float | None = None,
        clip_id: str | None = None,
        table_name: str | None = None,
    ) -> HighlightCaptureResult:
        if not self.enabled:
            raise RuntimeError("Chức năng Highlight đang tắt.")
        if not self.encoder_ready or self.ffmpeg_bin is None:
            raise RuntimeError("HIGHLIGHT_ENCODER_MISSING: máy chưa có ffmpeg để xuất MP4 H.264.")

        pre = float(pre_seconds if pre_seconds is not None else self.config.default_pre_seconds)
        post = float(post_seconds if post_seconds is not None else self.config.default_post_seconds)
        if pre <= 0 or post < 0 or pre + post > self.config.max_clip_seconds:
            raise ValueError(f"Tổng thời lượng clip (trước + sau) phải <= {self.config.max_clip_seconds:.0f} giây.")

        stats = self.buffer.stats()
        if stats["frame_count"] == 0:
            raise RuntimeError("Bộ đệm khung hình đang trống. Hãy bật nguồn camera/video trước khi lưu Highlight.")

        now_mono = time.monotonic()
        with self._lock:
            last = self._last_capture_by_table.get(table_id)
            if last is not None:
                elapsed = now_mono - last
                if elapsed < self.config.cooldown_seconds:
                    raise CooldownError(self.config.cooldown_seconds - elapsed)
            self._last_capture_by_table[table_id] = now_mono

        cid = clip_id or str(uuid4())
        self._executor.submit(
            self._run_export,
            cid,
            table_id,
            now_mono,
            pre,
            post,
            table_name or f"Ban {table_id}",
        )
        return HighlightCaptureResult(
            clip_id=cid,
            table_id=table_id,
            status="PROCESSING",
            pre_seconds=pre,
            post_seconds=post,
        )

    def _run_export(
        self,
        clip_id: str,
        table_id: int,
        trigger_mono: float,
        pre: float,
        post: float,
        table_name: str,
    ) -> None:
        try:
            if post > 0:
                time.sleep(post)
            frames = self.buffer.slice_window(trigger_mono - pre, trigger_mono + post)
            if not frames:
                raise RuntimeError("Không có khung hình nào trong khoảng thời gian đã chọn.")

            crop_box = None
            if self.config.crop_to_table_roi and self.zone_provider is not None:
                zone = self.zone_provider(table_id)
                if zone is not None:
                    crop_box = compute_roi_crop_box(
                        frames[0].width,
                        frames[0].height,
                        zone,
                        self.config.roi_padding_ratio,
                    )

            mp4_path = self.clips_dir / f"{clip_id}.mp4"
            thumb_path = self.clips_dir / f"{clip_id}.jpg"
            stamp = datetime.now(timezone.utc).strftime("%H:%M UTC")
            label = f"{table_name} - {stamp}"
            assert self.ffmpeg_bin is not None
            exported = export_frames_to_mp4(
                frames,
                mp4_path,
                thumb_path,
                ffmpeg_bin=self.ffmpeg_bin,
                crop_box=crop_box,
                fallback_fps=self.config.buffer_fps,
                label_text=label,
            )
            removed = cleanup_expired_clips(
                self.clips_dir,
                self.config.retention_days,
                self.config.max_storage_mb,
            )
            if self.on_complete:
                self.on_complete(
                    clip_id,
                    "READY",
                    {
                        "size_bytes": exported.size_bytes,
                        "duration_seconds": exported.duration_seconds,
                        "file_name": mp4_path.name,
                        "thumb_name": thumb_path.name,
                        "expired_clip_ids": removed,
                    },
                )
        except Exception as err:
            logger.error("Xuất highlight %s thất bại: %s", clip_id, err)
            if self.on_complete:
                self.on_complete(clip_id, "FAILED", {"error_message": str(err)[:200]})

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False)
