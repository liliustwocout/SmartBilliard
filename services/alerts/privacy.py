"""Xử lý ảnh cảnh báo trong RAM: làm mờ đầu/mặt người chơi & cắt gọn theo ROI bàn."""
from __future__ import annotations

from typing import Any


def _to_pixel_coords(x: float, y: float, width: int, height: int) -> tuple[int, int]:
    """Chuyển toạ độ chuẩn hoá [0..1] (hoặc pixel nếu > 1.5) sang pixel ảnh gốc."""
    if x <= 1.5 and y <= 1.5:
        px = int(round(x * width))
        py = int(round(y * height))
    else:
        px = int(round(x))
        py = int(round(y))
    return max(0, min(width, px)), max(0, min(height, py))


def _blur_region(img: Any, cv2_mod: Any, x1: int, y1: int, x2: int, y2: int) -> None:
    h, w = img.shape[:2]
    rx1 = max(0, min(w - 1, x1))
    ry1 = max(0, min(h - 1, y1))
    rx2 = max(rx1 + 1, min(w, x2))
    ry2 = max(ry1 + 1, min(h, y2))
    bw = rx2 - rx1
    bh = ry2 - ry1
    if bw < 2 or bh < 2:
        return
    roi = img[ry1:ry2, rx1:rx2]
    k = max(31, (max(bw, bh) // 2) | 1)
    k = min(k, 99)
    blurred = cv2_mod.GaussianBlur(roi, (k, k), 0)
    img[ry1:ry2, rx1:rx2] = blurred


def prepare_alert_snapshot(
    frame: Any,
    detections: list[Any] | None = None,
    table_zone: Any | None = None,
    *,
    blur_faces: bool = True,
    max_width: int = 960,
    jpeg_quality: int = 75,
) -> bytes | None:
    """Làm mờ đầu/khuôn mặt người chơi và nén JPEG trong RAM (không lưu xuống đĩa)."""
    if frame is None:
        return None
    import cv2
    import numpy as np

    if not isinstance(frame, np.ndarray) or frame.ndim != 3:
        return None
    h, w = frame.shape[:2]
    if h < 4 or w < 4:
        return None

    img = frame.copy()

    # Làm mờ trước khi crop ROI để giữ nguyên hệ toạ độ chuẩn hoá theo khung hình gốc.
    if blur_faces and detections:
        for det in detections:
            if getattr(det, "kind", "person") != "person":
                continue
            keypoints = getattr(det, "keypoints", None)
            head_pts: list[tuple[int, int]] = []
            if keypoints:
                for kp in keypoints[:5]:  # 0..4 = mũi, mắt trái/phải, tai trái/phải
                    if len(kp) >= 3 and float(kp[2]) > 0.2:
                        head_pts.append(_to_pixel_coords(float(kp[0]), float(kp[1]), w, h))

            if head_pts:
                xs = [p[0] for p in head_pts]
                ys = [p[1] for p in head_pts]
                span = max(max(xs) - min(xs), max(ys) - min(ys))
                pad = max(int(round(h * 0.045)), int(round(span * 0.7)), 14)
                _blur_region(img, cv2, min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad)
                continue

            bbox = getattr(det, "bbox", None)
            if bbox and len(bbox) == 4:
                bx1, by1 = _to_pixel_coords(float(bbox[0]), float(bbox[1]), w, h)
                bx2, by2 = _to_pixel_coords(float(bbox[2]), float(bbox[3]), w, h)
                box_h = max(1, by2 - by1)
                head_y2 = by1 + max(12, int(round(box_h * 0.28)))
                _blur_region(img, cv2, bx1, by1, bx2, head_y2)

    if table_zone is not None:
        from services.highlight.exporter import compute_roi_crop_box

        crop = compute_roi_crop_box(w, h, table_zone, padding_ratio=0.2)
        if crop is not None:
            cx1, cy1, cx2, cy2 = crop
            if cx2 - cx1 >= 16 and cy2 - cy1 >= 16:
                img = img[cy1:cy2, cx1:cx2]

    cur_h, cur_w = img.shape[:2]
    if cur_w > max_width and cur_w > 0:
        scale = max_width / float(cur_w)
        new_h = max(4, int(round(cur_h * scale)))
        img = cv2.resize(img, (max_width, new_h), interpolation=cv2.INTER_AREA)

    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)])
    if not ok:
        return None
    return bytes(buf)
