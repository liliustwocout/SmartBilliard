"""Dịch vụ đệm vòng và xuất video Highlight (MP4 H.264 +faststart)."""
from services.highlight.config import HighlightConfig
from services.highlight.exporter import compute_roi_crop_box, resolve_ffmpeg_binary
from services.highlight.manager import HighlightCaptureResult, HighlightManager
from services.highlight.ring_buffer import BufferedFrame, FrameRingBuffer

__all__ = [
    "BufferedFrame",
    "FrameRingBuffer",
    "HighlightCaptureResult",
    "HighlightConfig",
    "HighlightManager",
    "compute_roi_crop_box",
    "resolve_ffmpeg_binary",
]
