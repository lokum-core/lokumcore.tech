"""Katalogda olculen cihazlari makine-okunur hale getirir.

Sorun: 'OLCULMUS' rozeti modele bakiyordu, cihaza degil. RTX 4090 secen kullanici
Qwen 1.5B kartinda 'Olculmus' goruyordu; oysa o olcum 3060'ta yapildi.
Cozum: her modele measured_device_ids ekle; solver cihaz kimligiyle karsilastirir.

Idempotent. Calistir: python scripts/tag_measured_devices.py
"""
from __future__ import annotations

import json
from pathlib import Path

P = Path(__file__).resolve().parent.parent / "data/model_catalog.json"

TAGS = {
    "M1_Qwen2.5_1.5B": ["rtx3060_12"],
    "M2_Qwen3.8_4B": ["rtx2080"],
    "M3_Qwen3.5_9B": ["rtx3060_12", "rtx2080"],
    "M4_Gemma4_12B": [],
}


def main() -> None:
    doc = json.loads(P.read_text(encoding="utf-8"))
    n = 0
    for m in doc["models"]:
        if m["id"] in TAGS:
            ids = TAGS[m["id"]]
            if m.get("measured_device_ids") != ids:
                m["measured_device_ids"] = ids
                n += 1
        elif "measured_device_ids" not in m:
            m["measured_device_ids"] = []
            n += 1
    P.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    tagged = sum(1 for m in doc["models"] if m.get("measured_device_ids"))
    print(f"[ok] {n} kayıt güncellendi, {tagged} modelde cihaz etiketi var")


if __name__ == "__main__":
    main()
