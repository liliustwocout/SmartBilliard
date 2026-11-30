"""Tạo bộ sticker WebP nền trong suốt cho linh vật SmartBilliard từ ảnh gốc nền trắng.

Cách dùng:
    python scripts/mascot_assets.py
    python scripts/mascot_assets.py --src docs/design/mascot/source --out apps/manage_web/src/assets/mascot
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter, ImageOps

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_SRC = "docs/design/mascot/source"
DEFAULT_OUT = "apps/manage_web/src/assets/mascot"
MOODS: tuple[str, ...] = ("wave", "happy", "remind", "guide", "warn", "plead")
STICKER_HEIGHT = 256
HEAD_HEIGHT = 96


def cut_sticker(
    image: Image.Image,
    white_threshold: int = 235,
    outline_px: int = 6,
) -> Image.Image:
    """Tách nền trắng nối biên, giữ vùng trắng bên trong nét vẽ và thêm viền sticker trắng."""
    if outline_px < 0:
        raise ValueError("outline_px must be >= 0")

    rgb = image.convert("RGB")
    width, height = rgb.size
    size = width * height

    # 1. Mặt nạ nét mực: điểm ảnh có ít nhất một kênh < white_threshold.
    r, g, b = rgb.split()
    min_channel = ImageChops.darker(ImageChops.darker(r, g), b)
    ink_lut = [255 if value < white_threshold else 0 for value in range(256)]
    ink = min_channel.point(ink_lut)

    # 2. Bít các khe hở nhỏ trên nét vẽ tay (giữ nguyên nét mực sát biên ảnh).
    sealed = ImageChops.lighter(ink, ink.filter(ImageFilter.MaxFilter(5)))

    # 3. Nền = vùng không thuộc sealed nối thông với biên ảnh qua BFS 4 hướng.
    bg_mark = 128
    work = bytearray(sealed.tobytes())
    queue: deque[int] = deque()

    def enqueue_if_open(idx: int) -> None:
        if work[idx] == 0:
            work[idx] = bg_mark
            queue.append(idx)

    last_row = (height - 1) * width
    for x in range(width):
        enqueue_if_open(x)
        enqueue_if_open(last_row + x)
    for y in range(1, height - 1):
        row_start = y * width
        enqueue_if_open(row_start)
        enqueue_if_open(row_start + width - 1)

    while queue:
        idx = queue.popleft()
        x = idx % width
        y = idx // width
        if x > 0 and work[idx - 1] == 0:
            work[idx - 1] = bg_mark
            queue.append(idx - 1)
        if x + 1 < width and work[idx + 1] == 0:
            work[idx + 1] = bg_mark
            queue.append(idx + 1)
        if y > 0 and work[idx - width] == 0:
            work[idx - width] = bg_mark
            queue.append(idx - width)
        if y + 1 < height and work[idx + width] == 0:
            work[idx + width] = bg_mark
            queue.append(idx + width)

    # 4. Giữ thành phần liên thông 4 hướng lớn nhất của tiền cảnh (loại nhiễu chấm nhỏ).
    unvisited_fg = bytearray(byte != bg_mark for byte in work)
    largest_component: list[int] = []

    for start in range(size):
        if not unvisited_fg[start]:
            continue
        unvisited_fg[start] = 0
        component = [start]
        head = 0
        while head < len(component):
            idx = component[head]
            head += 1
            x = idx % width
            y = idx // width
            if x > 0 and unvisited_fg[idx - 1]:
                unvisited_fg[idx - 1] = 0
                component.append(idx - 1)
            if x + 1 < width and unvisited_fg[idx + 1]:
                unvisited_fg[idx + 1] = 0
                component.append(idx + 1)
            if y > 0 and unvisited_fg[idx - width]:
                unvisited_fg[idx - width] = 0
                component.append(idx - width)
            if y + 1 < height and unvisited_fg[idx + width]:
                unvisited_fg[idx + width] = 0
                component.append(idx + width)
        if len(component) > len(largest_component):
            largest_component = component

    if not largest_component:
        return Image.new("RGBA", (width, height), (0, 0, 0, 0))

    fg_bytes = bytearray(size)
    for idx in largest_component:
        fg_bytes[idx] = 255
    foreground = Image.frombytes("L", (width, height), bytes(fg_bytes))

    # 5. Co lại 2 px do bước 2 đã giãn biên, nhưng không bao giờ xóa điểm ảnh nét mực.
    shrunk = foreground.filter(ImageFilter.MinFilter(5))
    foreground = ImageChops.lighter(shrunk, ImageChops.darker(ink, foreground))

    # 6. Tạo viền sticker trắng, ghép RGBA và khử răng cưa nhẹ trên kênh alpha.
    pad = outline_px + 6
    rgb_padded = ImageOps.expand(rgb, border=pad, fill=(255, 255, 255))
    fg_padded = ImageOps.expand(foreground, border=pad, fill=0)
    if outline_px > 0:
        outline = fg_padded.filter(ImageFilter.MaxFilter(2 * outline_px + 1))
    else:
        outline = fg_padded.copy()

    composed_rgb = Image.new("RGB", fg_padded.size, (255, 255, 255))
    composed_rgb.paste(rgb_padded, (0, 0), fg_padded)
    alpha = outline.filter(ImageFilter.GaussianBlur(1))

    rgba = composed_rgb.convert("RGBA")
    rgba.putalpha(alpha)

    # 7. Cắt theo bounding box của kênh alpha cộng thêm 2 px đệm.
    bbox = alpha.getbbox()
    if bbox is None:
        return Image.new("RGBA", (width, height), (0, 0, 0, 0))
    left, top, right, bottom = bbox
    crop_box = (
        max(0, left - 2),
        max(0, top - 2),
        min(rgba.width, right + 2),
        min(rgba.height, bottom + 2),
    )
    return rgba.crop(crop_box)


def _largest_component_8(mask: bytes | bytearray, width: int, height: int) -> list[int]:
    """Tìm thành phần liên thông 8 hướng lớn nhất trong mặt nạ phẳng (giá trị > 0)."""
    size = width * height
    unvisited = bytearray(mask)
    largest: list[int] = []

    for start in range(size):
        if not unvisited[start]:
            continue
        unvisited[start] = 0
        component = [start]
        head = 0
        while head < len(component):
            idx = component[head]
            head += 1
            x = idx % width
            y = idx // width
            has_left = x > 0
            has_right = x + 1 < width
            if has_left and unvisited[idx - 1]:
                unvisited[idx - 1] = 0
                component.append(idx - 1)
            if has_right and unvisited[idx + 1]:
                unvisited[idx + 1] = 0
                component.append(idx + 1)
            if y > 0:
                up = idx - width
                if unvisited[up]:
                    unvisited[up] = 0
                    component.append(up)
                if has_left and unvisited[up - 1]:
                    unvisited[up - 1] = 0
                    component.append(up - 1)
                if has_right and unvisited[up + 1]:
                    unvisited[up + 1] = 0
                    component.append(up + 1)
            if y + 1 < height:
                down = idx + width
                if unvisited[down]:
                    unvisited[down] = 0
                    component.append(down)
                if has_left and unvisited[down - 1]:
                    unvisited[down - 1] = 0
                    component.append(down - 1)
                if has_right and unvisited[down + 1]:
                    unvisited[down + 1] = 0
                    component.append(down + 1)
        if len(component) > len(largest):
            largest = component

    return largest


def head_crop(sticker: Image.Image, fraction: float = 0.55) -> Image.Image:
    """Cắt phần đầu ở phía trên sticker, giữ thành phần alpha liên thông lớn nhất rồi cắt theo bbox."""
    rgba = sticker.convert("RGBA")
    width, height = rgba.size
    crop_height = min(height, max(1, round(height * fraction)))
    top_part = rgba.crop((0, 0, width, crop_height))
    top_w, top_h = top_part.size
    alpha_bytes = top_part.getchannel("A").tobytes()
    largest = _largest_component_8(alpha_bytes, top_w, top_h)
    if not largest:
        return top_part

    kept_alpha = bytearray(top_w * top_h)
    for idx in largest:
        kept_alpha[idx] = alpha_bytes[idx]

    filtered_alpha = Image.frombytes("L", (top_w, top_h), bytes(kept_alpha))
    top_part.putalpha(filtered_alpha)
    bbox = filtered_alpha.getbbox()
    if bbox is None:
        return top_part
    return top_part.crop(bbox)


def _resize_to_height(image: Image.Image, target_height: int) -> Image.Image:
    width, height = image.size
    target_width = max(1, round(width * target_height / height))
    return image.resize((target_width, target_height), Image.Resampling.LANCZOS)


def _find_mood_source(src_dir: Path, mood: str) -> Path | None:
    for ext in (".jpg", ".png"):
        candidate = src_dir / f"{mood}{ext}"
        if candidate.is_file():
            return candidate
    return None


def export(src_dir: Path, out_dir: Path) -> list[Path]:
    """Xuất toàn bộ bộ sticker cảm xúc (cao 256 px) và ảnh đầu (cao 96 px) dạng WebP."""
    src_path = Path(src_dir)
    out_path = Path(out_dir)

    sources: dict[str, Path] = {}
    for mood in MOODS:
        found = _find_mood_source(src_path, mood)
        if found is None:
            raise FileNotFoundError(
                f"Missing source image for mood '{mood}' in {src_path} "
                f"(expected {mood}.jpg or {mood}.png)"
            )
        sources[mood] = found

    out_path.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    wave_sticker: Image.Image | None = None

    for mood in MOODS:
        with Image.open(sources[mood]) as source_image:
            sticker = cut_sticker(source_image)
        if mood == "wave":
            wave_sticker = sticker
        resized = _resize_to_height(sticker, STICKER_HEIGHT)
        dest = out_path / f"{mood}.webp"
        resized.save(dest, format="WEBP", quality=90, method=6)
        written.append(dest)

    assert wave_sticker is not None
    head = _resize_to_height(head_crop(wave_sticker), HEAD_HEIGHT)
    head_dest = out_path / "head.webp"
    head.save(head_dest, format="WEBP", quality=90, method=6)
    written.append(head_dest)

    return written


def _resolve_repo_path(raw: str) -> Path:
    path = Path(raw)
    return path if path.is_absolute() else REPO_ROOT / path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Xuất bộ sticker WebP nền trong suốt cho linh vật từ ảnh nguồn."
    )
    parser.add_argument(
        "--src",
        default=DEFAULT_SRC,
        help=f"Thư mục ảnh nguồn tương đối theo repo root (mặc định: {DEFAULT_SRC})",
    )
    parser.add_argument(
        "--out",
        default=DEFAULT_OUT,
        help=f"Thư mục xuất WebP tương đối theo repo root (mặc định: {DEFAULT_OUT})",
    )
    args = parser.parse_args(argv)

    written = export(_resolve_repo_path(args.src), _resolve_repo_path(args.out))
    for path in written:
        print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
