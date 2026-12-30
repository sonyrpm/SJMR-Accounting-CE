#!/usr/bin/env python3
"""Build NSIS wizard bitmaps from the SJ hex logo."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
SRC_CANDIDATES = (
    ROOT / "desktop" / "SJMR-icon-256.png",
    ROOT / "public" / "sjmr-icon.png",
    ROOT / "attachments" / "SJMR.png",
)
NAVY = (11, 31, 51)
TEAL = (126, 212, 206)
GOLD = (212, 175, 90)
WHITE = (244, 255, 254)
MUTED = (138, 160, 170)


def load_logo() -> Image.Image:
    for path in SRC_CANDIDATES:
        if path.exists() and path.stat().st_size > 1000:
            return Image.open(path).convert("RGBA")
    raise SystemExit("SJ hex logo PNG is missing")


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    names = (
        "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf",
        "LiberationSans-Bold.ttf" if bold else "LiberationSans-Regular.ttf",
        "NotoSans-Bold.ttf" if bold else "NotoSans-Regular.ttf",
    )
    roots = (
        Path("/usr/share/fonts/truetype/dejavu"),
        Path("/usr/share/fonts/truetype/liberation"),
        Path("/usr/share/fonts/truetype/noto"),
        ROOT / "public" / "fonts",
    )
    for r in roots:
        for n in names:
            p = r / n
            if p.exists():
                return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


def fit(img: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    scaled = img.copy()
    scaled.thumbnail((size, size), Image.Resampling.LANCZOS)
    x = (size - scaled.size[0]) // 2
    y = (size - scaled.size[1]) // 2
    canvas.paste(scaled, (x, y), scaled)
    return canvas


def save_bmp(img: Image.Image, path: Path) -> None:
    img.convert("RGB").save(path, "BMP")
    print(f"wrote {path} ({path.stat().st_size} bytes)")


def wizard(logo: Image.Image) -> Image.Image:
    w, h = 164, 314
    im = Image.new("RGB", (w, h), NAVY)
    dr = ImageDraw.Draw(im)
    mark = fit(logo, 108)
    im.paste(mark, ((w - 108) // 2, 28), mark)
    dr.rectangle((28, 148, w - 28, 151), fill=TEAL)
    title = font(22, bold=True)
    sub = font(13, bold=True)
    tiny = font(11)
    dr.text((w // 2, 164), "SJMR", font=title, fill=WHITE, anchor="mt")
    dr.text((w // 2, 192), "Accounting", font=sub, fill=TEAL, anchor="mt")
    dr.rectangle((54, 222, w - 54, 224), fill=GOLD)
    dr.text((w // 2, 238), "Offline books", font=tiny, fill=MUTED, anchor="mt")
    dr.text((w // 2, 256), "on this PC", font=tiny, fill=MUTED, anchor="mt")
    dr.rectangle((0, h - 8, w, h), fill=TEAL)
    return im


def header(logo: Image.Image) -> Image.Image:
    w, h = 150, 57
    im = Image.new("RGB", (w, h), NAVY)
    mark = fit(logo, 44)
    im.paste(mark, (8, 6), mark)
    dr = ImageDraw.Draw(im)
    dr.text((58, 16), "SJMR", font=font(16, bold=True), fill=WHITE, anchor="lt")
    dr.text((58, 36), "Accounting", font=font(11, bold=True), fill=TEAL, anchor="lt")
    return im


def main() -> None:
    logo = load_logo()
    OUT.mkdir(parents=True, exist_ok=True)
    save_bmp(wizard(logo), OUT / "wizard.bmp")
    save_bmp(header(logo), OUT / "header.bmp")


if __name__ == "__main__":
    main()
