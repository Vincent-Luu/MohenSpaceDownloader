"""生成插件图标：圆角渐变底 + 白色「墨」字（无中文字体时退化为下载箭头）。

用法： python scripts/make-icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(__file__).resolve().parent.parent / "icons"
SIZES = (16, 32, 48, 128)
FONT_CANDIDATES = (
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
)

# Vercel 风格：纯黑圆角方块 + 白色「墨」
TOP = (0, 0, 0)
BOTTOM = (0, 0, 0)


def gradient(size: int) -> Image.Image:
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        color = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3))
        for x in range(size):
            px[x, y] = color
    return img


def rounded_mask(size: int, radius_ratio: float = 0.24) -> Image.Image:
    scale = 4
    big = Image.new("L", (size * scale, size * scale), 0)
    draw = ImageDraw.Draw(big)
    draw.rounded_rectangle(
        (0, 0, size * scale - 1, size * scale - 1),
        radius=int(size * scale * radius_ratio),
        fill=255,
    )
    return big.resize((size, size), Image.LANCZOS)


def load_font(size: int):
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size), True
            except OSError:
                continue
    return None, False


def make_icon(size: int) -> Image.Image:
    base = gradient(size).convert("RGBA")
    base.putalpha(rounded_mask(size))
    draw = ImageDraw.Draw(base)

    font, has_cjk = load_font(int(size * 0.62))
    if has_cjk and font is not None:
        text = "墨"
        box = draw.textbbox((0, 0), text, font=font)
        w, h = box[2] - box[0], box[3] - box[1]
        draw.text(
            ((size - w) / 2 - box[0], (size - h) / 2 - box[1]),
            text,
            font=font,
            fill=(255, 255, 255, 255),
        )
    else:
        # 退化方案：白色下载箭头
        pad = size * 0.26
        draw.rectangle(
            (size * 0.44, pad, size * 0.56, size * 0.58), fill=(255, 255, 255, 255)
        )
        draw.polygon(
            [
                (size * 0.30, size * 0.52),
                (size * 0.70, size * 0.52),
                (size * 0.50, size * 0.76),
            ],
            fill=(255, 255, 255, 255),
        )
    return base


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        icon = make_icon(size)
        target = OUT_DIR / f"icon{size}.png"
        icon.save(target)
        print(f"wrote {target} ({size}x{size})")


if __name__ == "__main__":
    main()
