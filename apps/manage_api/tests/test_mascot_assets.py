"""Kiểm thử script xử lý tài nguyên sticker linh vật scripts/mascot_assets.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import sys

import pytest

PIL = pytest.importorskip(
    "PIL",
    reason="Pillow chỉ cần cho script tạo ảnh linh vật; CI không cài.",
)

from PIL import Image, ImageDraw  # noqa: E402

SCRIPT_PATH = Path(__file__).resolve().parents[3] / "scripts" / "mascot_assets.py"


def _load_mascot_assets():
    spec = importlib.util.spec_from_file_location("mascot_assets", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


mascot_assets = _load_mascot_assets()


def test_cut_sticker_makes_background_transparent_with_white_outline() -> None:
    img = Image.new("RGB", (100, 100), (255, 255, 255))
    ImageDraw.Draw(img).ellipse((30, 30, 70, 70), fill=(0, 0, 0))

    sticker = mascot_assets.cut_sticker(img)

    assert sticker.mode == "RGBA"
    assert sticker.getpixel((0, 0))[3] == 0

    cx = sticker.width // 2
    cy = sticker.height // 2
    assert sticker.getpixel((cx, cy)) == (0, 0, 0, 255)
    assert sticker.getpixel((cx + 23, cy)) == (255, 255, 255, 255)


def test_cut_sticker_keeps_white_regions_inside_the_outline() -> None:
    img = Image.new("RGB", (120, 120), (255, 255, 255))
    ImageDraw.Draw(img).ellipse((30, 30, 90, 90), outline=(0, 0, 0), width=3)

    sticker = mascot_assets.cut_sticker(img)

    cx = sticker.width // 2
    cy = sticker.height // 2
    assert sticker.getpixel((cx, cy)) == (255, 255, 255, 255)


def test_cut_sticker_drops_specks() -> None:
    clean = Image.new("RGB", (120, 120), (255, 255, 255))
    ImageDraw.Draw(clean).ellipse((40, 40, 80, 80), fill=(0, 0, 0))

    with_speck = clean.copy()
    ImageDraw.Draw(with_speck).rectangle((10, 10, 11, 11), fill=(0, 0, 0))

    assert mascot_assets.cut_sticker(with_speck).size == mascot_assets.cut_sticker(clean).size


def test_head_crop_keeps_top_part() -> None:
    rect = Image.new("RGBA", (40, 100), (100, 150, 200, 255))

    cropped = mascot_assets.head_crop(rect)

    assert cropped.width == 40
    assert 54 <= cropped.height <= 56


def test_head_crop_drops_detached_fragments() -> None:
    img = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    img.paste(Image.new("RGBA", (60, 50), (100, 150, 200, 255)), (0, 0))
    img.paste(Image.new("RGBA", (5, 5), (100, 150, 200, 255)), (90, 10))

    cropped = mascot_assets.head_crop(img, 0.6)

    assert cropped.width == 60


def test_export_writes_all_moods(tmp_path: Path) -> None:
    src_dir = tmp_path / "source"
    out_dir = tmp_path / "out"
    src_dir.mkdir()

    moods = ("wave", "happy", "remind", "guide", "warn", "plead")
    for mood in moods:
        img = Image.new("RGB", (64, 64), (255, 255, 255))
        ImageDraw.Draw(img).ellipse((16, 16, 48, 48), fill=(0, 0, 0))
        img.save(src_dir / f"{mood}.jpg", format="JPEG", quality=95)

    written = mascot_assets.export(src_dir, out_dir)

    expected_names = {*(f"{mood}.webp" for mood in moods), "head.webp"}
    assert len(written) == 7
    assert {path.name for path in written} == expected_names
    assert {path.name for path in out_dir.glob("*.webp")} == expected_names

    for path in written:
        with Image.open(path) as result:
            assert result.mode == "RGBA"
            expected_height = 96 if path.name == "head.webp" else 256
            assert result.height == expected_height
