"""Yerel laboratuvar modellerini sinif duzeyinde anonimlestirir.

Sorun: panelde 'Qwen3.8 4B Heretic' / 'Qwen3.5 9B Heretic' gorunuyordu.
Bunlar laboratuvarin held-out genelleme testi icin kullandigi yerel derlemeler;
kamuya acik bir B2B sitesinde ticari marka adi tasimamalari gerekir.

Cozum: sinif adi + not. Dosya adi da notr. sha256 KALIR — olctugumuz tam
artefakti isaretler; dogrulanabilirlik bozulmaz.

Idempotent. Calistir: python scripts/anonymize_lab_models.py
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "data/model_catalog.json"
BUILDER = ROOT / "scripts/build_catalog.py"

LAB = {
    "M1_Qwen2.5_1.5B": ("Qwen 1.5B class (lab)", "lab-qwen-1.5b-q4_k_m.gguf"),
    "M2_Qwen3.8_4B": ("Qwen 4B class (lab)", "lab-qwen-4b-q4_k_m.gguf"),
    "M3_Qwen3.5_9B": ("Qwen 9B class (lab)", "lab-qwen-9b-q8_0.gguf"),
    "M4_Gemma4_12B": ("Gemma 12B class (lab)", "lab-gemma-12b-q8_0.gguf"),
}

# Katalogda metin değil anahtar durur; çeviri i18n/strings.json içinde.
NOTE_KEY = 'note.labProfile'

# build_catalog.py içindeki MEASURED_LOCAL bloğunu da notrle
BUILDER_PAIRS = [
    ('"name": "Qwen2.5 1.5B Instruct",\n        "local_id": "M1_Qwen2.5_1.5B",\n        "file": "qwen2.5-1.5b-instruct-q4_k_m.gguf",',
     '"name": "Qwen 1.5B class (lab)",\n        "local_id": "M1_Qwen2.5_1.5B",\n        "file": "lab-qwen-1.5b-q4_k_m.gguf",'),
    ('"name": "Qwen3.8 4B Heretic",\n        "local_id": "M2_Qwen3.8_4B",\n        "file": "Qwen3.8-4B-Heretic-Q4_K_M.gguf",',
     '"name": "Qwen 4B class (lab)",\n        "local_id": "M2_Qwen3.8_4B",\n        "file": "lab-qwen-4b-q4_k_m.gguf",'),
    ('"name": "Qwen3.5 9B Heretic",\n        "local_id": "M3_Qwen3.5_9B",\n        "file": "Qwen3.5-9B-Heretic-Q8_0.gguf",',
     '"name": "Qwen 9B class (lab)",\n        "local_id": "M3_Qwen3.5_9B",\n        "file": "lab-qwen-9b-q8_0.gguf",'),
    ('"name": "Gemma 4 12B",\n        "local_id": "M4_Gemma4_12B",\n        "file": "gemma-4-12B-it-heretic-Q8_0.gguf",',
     '"name": "Gemma 12B class (lab)",\n        "local_id": "M4_Gemma4_12B",\n        "file": "lab-gemma-12b-q8_0.gguf",'),
]


def main() -> None:
    doc = json.loads(CATALOG.read_text(encoding="utf-8"))
    n = 0
    for m in doc["models"]:
        if m["id"] in LAB:
            name, fname = LAB[m["id"]]
            if m.get("name") != name or m.get("file") != fname or m.get("noteKey") != NOTE_KEY:
                m["name"] = name
                m["file"] = fname
                m["noteKey"] = NOTE_KEY
                n += 1
    CATALOG.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n",
                       encoding="utf-8", newline="\n")

    src = BUILDER.read_text(encoding="utf-8")
    b = 0
    for old, new in BUILDER_PAIRS:
        if new in src:
            continue
        if old in src:
            src = src.replace(old, new, 1)
            b += 1
    if b:
        BUILDER.write_text(src, encoding="utf-8", newline="\n")

    left = sum(1 for m in doc["models"]
               if any(w in (m.get("name", "") + m.get("file", "")).lower()
                      for w in ("heretic", "decensored", "uncensored", "dark-roast", "defiant")))
    print(f"[ok] katalog {n} kayıt, build_catalog.py {b} blok güncellendi")
    print(f"[kontrol] kalan marka sızıntısı: {left}")


if __name__ == "__main__":
    main()
