"""Xuất video MP4 H.264 (+faststart), crop theo ROI bàn và dọn tệp hết hạn."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
import shutil
import subprocess
from typing import Any

import cv2
import numpy as np

from services.highlight.ring_buffer import BufferedFrame


@dataclass(frozen=True)
class ExportStats:
    size_bytes: int
    duration_seconds: float
    frame_count: int
    width: int
    height: int
    fps: float


def resolve_ffmpeg_binary(configured: str | None = None) -> tuple[str | None, str]:
    """Tìm binary ffmpeg theo thứ tự: config -> PATH -> imageio-ffmpeg -> missing."""
    if configured:
        cfg_path = Path(configured)
        if cfg_path.is_file():
            return str(cfg_path), "configured"
        found = shutil.which(configured)
        if found:
            return found, "configured"

    which = shutil.which("ffmpeg")
    if which:
        return which, "path"

    try:
        import imageio_ffmpeg  # type: ignore[import-not-found]
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).is_file():
            return exe, "imageio_ffmpeg"
    except Exception:
        pass

    return None, "missing"


def compute_roi_crop_box(
    frame_width: int,
    frame_height: int,
    table_zone: Any | None,
    padding_ratio: float = 0.15,
) -> tuple[int, int, int, int] | None:
    """Tính khung cắt pixel (x1, y1, x2, y2) có kích thước chẵn từ ROI bàn chuẩn hoá."""
    if table_zone is None or frame_width < 4 or frame_height < 4:
        return None
    poly = getattr(table_zone, "standing_polygon", None) or getattr(table_zone, "play_polygon", None)
    if not poly or len(poly) < 3:
        return None

    xs = [float(p[0]) * frame_width for p in poly]
    ys = [float(p[1]) * frame_height for p in poly]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    box_w = max(4.0, max_x - min_x)
    box_h = max(4.0, max_y - min_y)

    pad_x = box_w * max(0.0, padding_ratio)
    pad_y = box_h * max(0.0, padding_ratio)

    x1 = max(0, int(min_x - pad_x) & ~1)
    y1 = max(0, int(min_y - pad_y) & ~1)
    x2 = min(frame_width, int(max_x + pad_x))
    y2 = min(frame_height, int(max_y + pad_y))

    w = (x2 - x1) & ~1
    h = (y2 - y1) & ~1
    if w < 16 or h < 16:
        return None
    return x1, y1, x1 + w, y1 + h


def _ensure_even_frame(frame: np.ndarray) -> np.ndarray:
    h, w = frame.shape[:2]
    even_w = w & ~1
    even_h = h & ~1
    if even_w < 2 or even_h < 2:
        raise ValueError("Khung hình quá nhỏ để xuất H.264")
    if even_w != w or even_h != h:
        return frame[:even_h, :even_w]
    return frame


def _draw_watermark(frame: np.ndarray, label_text: str) -> np.ndarray:
    out = frame.copy()
    h = out.shape[0]
    pos = (16, max(28, h - 18))
    cv2.putText(out, label_text, pos, cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 0, 0), 3, cv2.LINE_AA)
    cv2.putText(out, label_text, pos, cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def export_frames_to_mp4(
    frames: list[BufferedFrame],
    output_path: Path,
    thumb_path: Path,
    *,
    ffmpeg_bin: str,
    crop_box: tuple[int, int, int, int] | None = None,
    fallback_fps: float = 15.0,
    label_text: str | None = None,
) -> ExportStats:
    """Giải mã các khung JPEG trong buffer, crop ROI (nếu có) và nén MP4 H.264 +faststart."""
    if not frames:
        raise ValueError("Không có khung hình trong khoảng thời gian yêu cầu")

    decoded: list[np.ndarray] = []
    for item in frames:
        arr = np.frombuffer(item.jpeg_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            continue
        if crop_box is not None:
            x1, y1, x2, y2 = crop_box
            img = img[y1:y2, x1:x2]
        img = _ensure_even_frame(img)
        if label_text:
            img = _draw_watermark(img, label_text)
        decoded.append(img)

    if not decoded:
        raise ValueError("Không giải mã được khung hình nào để xuất video")

    h, w = decoded[0].shape[:2]
    span = max(0.0, frames[-1].monotonic_ts - frames[0].monotonic_ts)
    if len(decoded) >= 2 and span > 0.2:
        fps = max(5.0, min(30.0, (len(decoded) - 1) / span))
    else:
        fps = max(5.0, min(30.0, float(fallback_fps)))
    duration_seconds = round(max(span, len(decoded) / fps), 2)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    thumb_path.parent.mkdir(parents=True, exist_ok=True)

    mid = decoded[len(decoded) // 2]
    ok_thumb, thumb_buf = cv2.imencode(".jpg", mid, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if ok_thumb:
        thumb_path.write_bytes(thumb_buf.tobytes())

    tmp_out = output_path.with_suffix(".tmp.mp4")
    tmp_out.unlink(missing_ok=True)

    cmd = [
        ffmpeg_bin,
        "-loglevel", "error",
        "-y",
        "-f", "rawvideo",
        "-vcodec", "rawvideo",
        "-pix_fmt", "bgr24",
        "-s", f"{w}x{h}",
        "-r", f"{fps:.2f}",
        "-i", "pipe:0",
        "-an",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(tmp_out),
    ]
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin is not None
    try:
        for frame in decoded:
            if frame.shape[1] != w or frame.shape[0] != h:
                frame = cv2.resize(frame, (w, h))
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
    except BrokenPipeError:
        pass

    _, stderr_bytes = proc.communicate(timeout=120)
    if proc.returncode != 0 or not tmp_out.exists() or tmp_out.stat().st_size < 16:
        tmp_out.unlink(missing_ok=True)
        err_tail = stderr_bytes.decode("utf-8", "replace")[-300:] if stderr_bytes else "unknown"
        raise RuntimeError(f"ffmpeg lỗi (mã {proc.returncode}): {err_tail}")

    with tmp_out.open("rb") as fh:
        header = fh.read(16)
    if len(header) < 8 or header[4:8] != b"ftyp":
        tmp_out.unlink(missing_ok=True)
        raise RuntimeError("Tệp xuất ra không đúng định dạng MP4 chuẩn (thiếu ftyp box)")

    tmp_out.replace(output_path)
    return ExportStats(
        size_bytes=output_path.stat().st_size,
        duration_seconds=duration_seconds,
        frame_count=len(decoded),
        width=w,
        height=h,
        fps=round(fps, 2),
    )


def cleanup_expired_clips(
    clips_dir: Path,
    retention_days: int,
    max_storage_mb: int,
    *,
    now: datetime | None = None,
) -> list[str]:
    """Xoá tệp MP4 + thumbnail đã quá hạn TTL hoặc vượt dung lượng lưu trữ."""
    if not clips_dir.exists():
        return []
    now_dt = now or datetime.now(timezone.utc)
    cutoff_ts = (now_dt - timedelta(days=retention_days)).timestamp()
    removed: list[str] = []

    mp4s = [p for p in clips_dir.glob("*.mp4") if p.is_file() and not p.name.endswith(".tmp.mp4")]
    kept: list[tuple[Path, float, int]] = []
    for mp4 in mp4s:
        stat = mp4.stat()
        if stat.st_mtime < cutoff_ts:
            mp4.unlink(missing_ok=True)
            mp4.with_suffix(".jpg").unlink(missing_ok=True)
            removed.append(mp4.stem)
        else:
            kept.append((mp4, stat.st_mtime, stat.st_size))

    max_bytes = max_storage_mb * 1024 * 1024
    total_bytes = sum(item[2] for item in kept)
    if total_bytes > max_bytes:
        kept.sort(key=lambda item: item[1])  # xoá cũ nhất trước
        for mp4, _, sz in kept:
            if total_bytes <= max_bytes:
                break
            mp4.unlink(missing_ok=True)
            mp4.with_suffix(".jpg").unlink(missing_ok=True)
            removed.append(mp4.stem)
            total_bytes -= sz

    return removed
