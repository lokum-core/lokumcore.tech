"""BİGG logosunu koyu zemin için şeffaflaştırır.

Logonun iki mürekkebi var ve beyaz zeminle karışıyor. Alfa, "beyaza uzaklıktan"
değil, gerçek mürekkep paletine göre çözülür: her piksel için hangi mürekkep ve
hangi karışım oranı olduğu en küçük kare hatasıyla bulunur; renk mürekkebin
kendisine sabitlenir. Böylece (233,69,99) gibi sıfır olmayan en küçük kanallı
renkler bozulmaz, kenarlarda beyaz hale kalmaz.
"""
from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from PIL import Image

SRC = Path(r"C:\Users\eren_\.copilot\workspaces\e7401cf2-630d-412c-a165-a24d45eeac4f"
           r"\attachments\82f083f6-06fe-4052-b00d-0639285d2200-3ae3115d-d5c9-4d7b-900a-c19ef2f2dd7f-clipboard.png")
OUT = Path(__file__).resolve().parent.parent / "assets"


def palette(rgb: np.ndarray) -> np.ndarray:
    """Beyaz dışındaki en iki baskin rengi mürekkep paleti olarak döndürür."""
    flat = rgb.reshape(-1, 3)
    uniq, counts = np.unique(flat, axis=0, return_counts=True)
    order = np.argsort(-counts)
    inks = []
    for i in order:
        c = uniq[i].astype(np.float64)
        if counts[i] < 500:
            break
        if np.abs(c - 255.0).max() < 40:  # zemin beyazı mürekkep değildir
            continue
        if not any(np.abs(c - k).max() < 24 for k in inks):
            inks.append(c)
        if len(inks) == 2:
            break
    if len(inks) != 2:
        raise SystemExit(f"beklenmeyen palet: {inks}")
    return np.asarray(inks)


def main() -> int:
    img = Image.open(SRC).convert("RGB")
    print("kaynak:", img.size)
    rgb = np.asarray(img).astype(np.float64)
    inks = palette(rgb)
    print("mürekkepler:", [tuple(int(v) for v in c) for c in inks])

    white = np.array([255.0, 255.0, 255.0])
    best_a = np.zeros(rgb.shape[:2])
    best_err = np.full(rgb.shape[:2], np.inf)
    best_i = np.zeros(rgb.shape[:2], dtype=int)
    for i, ink in enumerate(inks):
        d = ink - white                      # beyazdan mürekkebe yön
        den = float(d @ d)
        t = np.clip(((rgb - white) @ d) / den, 0.0, 1.0)
        res = rgb - (white + t[..., None] * d)
        err = (res ** 2).sum(axis=2)
        m = err < best_err
        best_a[m], best_err[m], best_i[m] = t[m], err[m], i

    color = inks[best_i]
    rgba = np.dstack([color, best_a * 255.0]).astype(np.uint8)
    out = Image.fromarray(rgba, "RGBA").crop(Image.fromarray(rgba, "RGBA").getbbox())

    a = np.asarray(out)[:, :, 3].astype(np.float64) / 255.0
    edge = (a > 0.05) & (a < 0.95)
    print(f"kirkilmis: {out.size}  kenar piksel orani: {edge.mean():.3f}")

    for width in (480, 240):
        h = round(out.height * width / out.width)
        resized = out.resize((width, h), Image.LANCZOS)
        buf = io.BytesIO()
        resized.save(buf, "PNG", optimize=True)
        (OUT / f"bigg-logo-{width}.png").write_bytes(buf.getvalue())
        print(f"yazildi: bigg-logo-{width}.png {width}x{h} {len(buf.getvalue())/1024:.1f} KB")

    got = np.asarray(out)
    op = got[:, :, 3] > 250
    flat = got[:, :, :3][op]
    uniq, counts = np.unique(flat, axis=0, return_counts=True)
    top = uniq[np.argsort(-counts)[:2]]
    print("baskin renkler:", [tuple(int(v) for v in c) for c in top])
    return 0



if __name__ == "__main__":
    raise SystemExit(main())
