#!/usr/bin/env python3
"""Build Windows .ico, favicon and app icons from the SJMR hex logo."""
from __future__ import annotations

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC_CANDIDATES = (
    ROOT / "public" / "sjmr-icon.png",
    ROOT / "attachments" / "SJMR.png",
)
OUT_ICO = ROOT / "desktop" / "SJMR.ico"
OUT_PNG = ROOT / "desktop" / "SJMR-icon-256.png"
FAVICON = ROOT / "public" / "favicon.ico"
APP_PNG = ROOT / "public" / "sjmr-icon.png"


def load_src() -> Image.Image:
    for path in SRC_CANDIDATES:
        if path.exists() and path.stat().st_size > 1000:
            img = Image.open(path).convert("RGBA")
            if img.size[0] < 64 or img.size[1] < 64:
                continue
            return img
    raise SystemExit("SJMR icon PNG is missing")


def fit(img: Image.Image, size: int) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    scaled = img.copy()
    scaled.thumbnail((size, size), Image.Resampling.LANCZOS)
    x = (size - scaled.size[0]) // 2
    y = (size - scaled.size[1]) // 2
    canvas.paste(scaled, (x, y), scaled)
    return canvas


def main() -> None:
    src = load_src()
    APP_PNG.parent.mkdir(parents=True, exist_ok=True)
    src.resize((512, 512), Image.Resampling.LANCZOS).save(APP_PNG, "PNG")

    sizes = (16, 20, 24, 32, 40, 48, 64, 128, 256)
    images = [fit(src, sz) for sz in sizes]
    OUT_ICO.parent.mkdir(parents=True, exist_ok=True)
    images[-1].save(OUT_PNG)
    images[-1].save(
        OUT_ICO,
        format="ICO",
        append_images=images[:-1],
        sizes=[(sz, sz) for sz in sizes],
    )
    FAVICON.parent.mkdir(parents=True, exist_ok=True)
    images[-1].save(
        FAVICON,
        format="ICO",
        append_images=images[:-1],
        sizes=[(sz, sz) for sz in sizes],
    )
    print(f"wrote {OUT_ICO} ({OUT_ICO.stat().st_size} bytes)")
    print(f"wrote {APP_PNG}")
    print(f"wrote {FAVICON}")


if __name__ == "__main__":
    main()
