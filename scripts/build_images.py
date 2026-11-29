"""Gorsel uretimi: og-card.png + optimize edilmis sembol.

Calistir: python scripts/build_images.py
Cikti:
  assets/og-card.png        1200x630, LinkedIn/X karti
  assets/symbol-256.webp    amblem, 256 px
  assets/symbol-512.webp    amblem, 512 px
  assets/favicon-64.png     favicon
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
SRC = ASSETS / "source/lokum-core-symbol.png"

BG = (5, 12, 16)
FG = (239, 255, 251)
MUTED = (147, 170, 168)
CYAN = (8, 217, 229)
MINT = (99, 237, 139)
LINE = (28, 48, 58)


def font(size, bold=False):
    """Windows/Linux/macOS'ta bulunan bir yazi tipi dene."""
    cands = [
        "C:/Windows/Fonts/consola.ttf",
        "C:/Windows/Fonts/seguisb.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/System/Library/Fonts/Menlo.ttc",
    ]
    for c in cands:
        try:
            return ImageFont.truetype(c, size)
        except OSError:
            continue
    return ImageFont.load_default()


def build_og():
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # ince izgara — enstruman hissi
    for x in range(0, W, 40):
        d.line([(x, 0), (x, H)], fill=(8, 20, 26))
    for y in range(0, H, 40):
        d.line([(0, y), (W, y)], fill=(8, 20, 26))

    # sol kenar vurgu cizgisi
    d.rectangle([0, 0, 5, H], fill=CYAN)

    # amblem
    if SRC.exists():
        sym = Image.open(SRC).convert("RGBA")
        sym.thumbnail((196, 196), Image.LANCZOS)
        img.paste(sym, (86, 96), sym)

    d.text((300, 96), "LOKUM CORE", font=font(30, bold=True), fill=FG)

    d.text((300, 148), "YEREL YAPAY ZEKA ICIN", font=font(16), fill=MUTED)
    d.text((300, 172), "DONANIM FARKINDALIKLI KARAR MOTORU", font=font(16), fill=MUTED)

    d.text((86, 300), "Donanimi tani.", font=font(58, bold=True), fill=FG)
    d.text((86, 372), "Modeli sec.", font=font(58, bold=True), fill=CYAN)
    d.text((86, 444), "Yerinde dogrula.", font=font(58, bold=True), fill=FG)

    d.line([(86, 530), (W - 86, 530)], fill=LINE)

    d.text((86, 552), "2 GPU mimarisi", font=font(17), fill=MUTED)
    d.text((300, 552), "10 olculmus kosu", font=font(17), fill=MUTED)
    d.text((520, 552), "200 Turkce gorev", font=font(17), fill=MUTED)
    d.text((760, 552), "120 kor smama", font=font(17), fill=MUTED)

    # sag alt: olcum rozeti
    d.rectangle([W - 250, 544, W - 86, 580], outline=MINT, width=1)
    d.text((W - 238, 553), "OLCUM", font=font(15, bold=True), fill=MINT)

    out = ASSETS / "og-card.png"
    img.save(out, "PNG", optimize=True)
    print(f"[ok] {out}  {out.stat().st_size / 1024:.0f} KB")


def build_symbols():
    src = Image.open(SRC).convert("RGBA")

    for size in (256, 512):
        im = src.copy()
        im.thumbnail((size, size), Image.LANCZOS)
        out = ASSETS / f"symbol-{size}.webp"
        im.save(out, "WEBP", quality=88, method=6)
        print(f"[ok] {out}  {out.stat().st_size / 1024:.0f} KB")

    fav = src.copy()
    fav.thumbnail((64, 64), Image.LANCZOS)
    out = ASSETS / "favicon-64.png"
    fav.save(out, "PNG", optimize=True)
    print(f"[ok] {out}  {out.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    build_og()
    build_symbols()
