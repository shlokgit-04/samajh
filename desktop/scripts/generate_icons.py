"""Generate crisp multi-platform Samajh icons & Android splash using Pillow."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
DESKTOP_RES = ROOT / "desktop" / "resources"
MOBILE_ASSETS = ROOT / "mobile" / "assets"
DESKTOP_RES.mkdir(parents=True, exist_ok=True)
MOBILE_ASSETS.mkdir(parents=True, exist_ok=True)

# Brand palette: warm paper + vermilion rounded square mark matching samajh-icon.svg
BG = (184, 55, 31, 255)      # #B8371F
PAPER = (243, 238, 227, 255) # #F3EEE3
NAVY = (16, 25, 37, 255)     # #101925


def draw_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = int(size * 0.06)
    rad = int(size * 0.22)
    d.rounded_rectangle([pad, pad, size - pad, size - pad], radius=rad, fill=BG)
    # Minimal geometric monogram "S" / open document mark (high legibility down to 16px)
    x0, y0 = int(size * 0.28), int(size * 0.24)
    x1, y1 = int(size * 0.72), int(size * 0.76)
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(size * 0.06), fill=PAPER)
    bar_h = max(2, int(size * 0.06))
    for i, frac in enumerate((0.36, 0.50, 0.64)):
        by = int(size * frac)
        bx1 = int(size * (0.64 if i < 2 else 0.56))
        d.rectangle([int(size * 0.36), by, bx1, by + bar_h], fill=BG if i == 0 else NAVY)
    return img


def main() -> None:
    icon_512 = draw_icon(512)
    icon_512.save(DESKTOP_RES / "icon.png")
    icon_512.save(DESKTOP_RES / "icon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    icon_512.save(MOBILE_ASSETS / "icon.png")

    # Simple calm splash screen (1080x1920)
    splash = Image.new("RGBA", (1080, 1920), PAPER)
    mark = draw_icon(300)
    splash.alpha_composite(mark, ((1080 - 300) // 2, (1920 - 300) // 2))
    splash.convert("RGB").save(MOBILE_ASSETS / "splash.png", quality=92)
    print("Generated icons:", DESKTOP_RES / "icon.ico", DESKTOP_RES / "icon.png", MOBILE_ASSETS / "icon.png", MOBILE_ASSETS / "splash.png")


if __name__ == "__main__":
    main()
