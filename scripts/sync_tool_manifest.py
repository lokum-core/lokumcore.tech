"""dist/SHA256SUMS.json -> site/data/tool_manifest.json (gercek hash ve boyut).

Idempotent. Calistir: python scripts/sync_tool_manifest.py
             python scripts/sync_tool_manifest.py --from-tools

--from-tools: D: surucusundeki dist/ klasoru olmadan, depodaki tools/ ikililerinin
kendi baytlarindan hash uretir. CI'da ve depoyu klonlayan bir makinede tek guvenilir
kaynak budur; harici klasore bagimli kalmaz.
"""
from __future__ import annotations

import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DIST = Path(r"D:\TurkishDelight\lokumrun\dist")
TOOLS = SITE / "tools"
MANIFEST = SITE / "data/tool_manifest.json"
SUMS = DIST / "SHA256SUMS.json"


def from_tools() -> tuple[dict, str]:
    """tools/ klasorundeki ikililerin kendi baytlarindan hash/boyut uretir."""
    by_name = {}
    for p in sorted(TOOLS.iterdir()):
        if not p.is_file() or p.name.startswith("SHA256SUMS"):
            continue
        by_name[p.name] = {
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "size_bytes": p.stat().st_size,
        }
    return by_name, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main() -> int:
    if "--from-tools" in sys.argv:
        by_name, built_at = from_tools()
        if not by_name:
            print(f"[hata] {TOOLS} bos — once 6 hedefi derle")
            return 1
    else:
        if not SUMS.exists():
            print(f"[atlandi] {SUMS} yok — once build_all.ps1 ya da --from-tools kullan")
            return 0
        src = json.loads(SUMS.read_text(encoding="utf-8-sig"))  # PowerShell BOM yazar
        by_name = {b["file"]: b for b in src.get("binaries", [])}
        built_at = src.get("built_at")

    dst = json.loads(MANIFEST.read_text(encoding="utf-8"))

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

    dst["built_at"] = built_at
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
