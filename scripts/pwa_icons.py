"""Vẽ icon cài đặt (bi số 8, giống favicon.svg) cho web quản lý. Chạy lại khi đổi nhận diện."""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1] / "apps" / "manage_web" / "public"
FELT, GOLD, CREAM = "#10282a", "#f2c230", "#f6f3ea"
FONT = "arialbd.ttf"  # Windows; đổi nếu chạy trên hệ khác


def icon(size: int, ball: float, background: str | None) -> Image.Image:
    """ball là đường kính viên bi so với cạnh icon; icon maskable cần chừa lề an toàn."""
    scale = 4  # vẽ to rồi thu lại cho mịn
    side = size * scale
    image = Image.new("RGBA", (side, side), background or (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    centre = side / 2

    def circle(radius: float, **style) -> None:
        draw.ellipse((centre - radius, centre - radius, centre + radius, centre + radius), **style)

    radius = side * ball / 2
    circle(radius, fill=FELT, outline=GOLD, width=round(radius / 15))
    circle(radius * 7 / 15, fill=CREAM)
    font = ImageFont.truetype(FONT, round(radius * 0.7))
    draw.text((centre, centre), "8", font=font, fill=FELT, anchor="mm")
    return image.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    icon(192, 0.98, None).save(OUT / "icon-192.png")
    icon(512, 0.98, None).save(OUT / "icon-512.png")
    icon(512, 0.72, "#e9f0ef").save(OUT / "icon-maskable-512.png")
    icon(180, 0.84, "#e9f0ef").save(OUT / "apple-touch-icon.png")  # iPhone không nhận nền trong suốt
