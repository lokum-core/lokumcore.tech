#!/usr/bin/env python3
r"""Yayinlanan JSON'lardan makine izini siler (idempotent).

Sorun: data/runs_summary.json her kosunun `model_path` alaninda laboratuvar
makinesinin tam yerel yolunu tasiyordu (D:\lokum-models\...). Site bu dosyayi
yuklemiyor ama GitHub Pages repodaki her sey gibi onu da yayimliyor; yani
kamuya acik B2B sitemiz kendi disk duzenimizi ve dosya adlandirma politikamizi
ifsa ediyordu.

Kural: olctugumuz seyi isaretleyen seyler (sha256, run_id, sayilar, model
dosya adi) KALIR; makineye ozel olan seyler (mutlak yol, kullanici adi) GIDER.
Dogrulanabilirlik bozulmaz.

Calistir: python scripts/strip_machine_paths.py
Test:    tests/site.test.js -> "yayinlanan verilerde yerel dosya yolu yok"
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

# Kaldirilacak alan adlari (makineye ozel, yayinda islevi yok).
DROP_KEYS = {"model_path", "log_path", "output_path", "workdir", "cwd", "host", "username"}
ABS_PATH = re.compile(r"^[A-Za-z]:[\\/]|^/home/|^/Users/|^/mnt/|^/opt/")


def clean(value):
    """Sozluk/liste icinde mutlak yol gibi duran degerleri ve acik anahtarlari siler."""
    removed = []
    if isinstance(value, dict):
        for key in list(value):
            if key in DROP_KEYS:
                removed.append(f"{key}={value.pop(key)!r}")
            else:
                sub, sub_removed = clean(value[key])
                value[key] = sub
                removed.extend(sub_removed)
    elif isinstance(value, list):
        out = []
        for item in value:
            sub, sub_removed = clean(item)
            out.append(sub)
            removed.extend(sub_removed)
        value = out
    elif isinstance(value, str) and ABS_PATH.match(value):
        removed.append(repr(value))
        value = None
    return value, removed


def main() -> int:
    changed = 0
    for path in sorted(DATA.glob("*.json")):
        raw = path.read_text(encoding="utf-8")
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            print(f"ATLANDI {path.name}: gecersiz JSON ({exc})")
            continue
        cleaned, removed = clean(doc)
        if not removed:
            continue
        text = json.dumps(cleaned, ensure_ascii=False, indent=2) + "\n"
        path.write_text(text, encoding="utf-8")
        changed += 1
        print(f"TEMIZLENDI {path.name}: {len(removed)} alan")
        for r in removed[:6]:
            print(f"   - {r}")
        if len(removed) > 6:
            print(f"   ... +{len(removed) - 6}")
    if changed == 0:
        print("temiz: yayinlanan veride makine izi yok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
