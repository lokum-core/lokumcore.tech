"""dist/SHA256SUMS.json -> site/data/tool_manifest.json (gercek hash ve boyut).

Idempotent. Calistir: python scripts/sync_tool_manifest.py
"""
from __future__ import annotations

import json
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DIST = Path(r"D:\TurkishDelight\lokumrun\dist")
MANIFEST = SITE / "data/tool_manifest.json"
SUMS = DIST / "SHA256SUMS.json"


def main() -> int:
    if not SUMS.exists():
        print(f"[atlandi] {SUMS} yok — önce build_all.ps1 çalıştır")
        return 0

    src = json.loads(SUMS.read_text(encoding="utf-8-sig"))  # PowerShell BOM yazar
    dst = json.loads(MANIFEST.read_text(encoding="utf-8"))

    by_name = {b["file"]: b for b in src.get("binaries", [])}
    n = 0
    for entry in dst["binaries"]:
        real = by_name.get(entry["file"])
        if not real:
            print(f"  [uyarı] dist'te yok: {entry['file']}")
            continue
        if entry["sha256"] != real["sha256"] or entry["size_bytes"] != real["size_bytes"]:
            entry["sha256"] = real["sha256"]
            entry["size_bytes"] = real["size_bytes"]
            n += 1

    dst["built_at"] = src.get("built_at")
    MANIFEST.write_text(json.dumps(dst, ensure_ascii=False, indent=2) + "\n",
                        encoding="utf-8", newline="\n")
    print(f"[ok] {n} kayıt güncellendi, built_at={dst['built_at']}")
    missing = [e["file"] for e in dst["binaries"] if e["sha256"] == "PLACEHOLDER"]
    if missing:
        print(f"[UYARI] hash eksik: {missing}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
