"""tools/*.binary -> tools/SHA256SUMS.txt + tools/SHA256SUMS.json

The site promises "verify the download against SHA256SUMS" (SECURITY.md), so the
checksum file must ship in the same folder as the binaries it describes. The
bytes in tools/ are the source of truth; data/tool_manifest.json and this file
are both derived from them and tests/site.test.js re-checks all three.

    python scripts/write_tool_sums.py
"""
import hashlib
import io
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
MANIFEST = ROOT / "data" / "tool_manifest.json"


def main():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    listed = {b["file"]: b for b in manifest["binaries"]}
    files = sorted(p for p in TOOLS.iterdir() if p.is_file() and not p.name.startswith("SHA256SUMS"))

    rows = []
    for p in files:
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        size = p.stat().st_size
        rows.append({"file": p.name, "size_bytes": size, "sha256": digest})
        entry = listed.get(p.name)
        if entry is None:
            print(f"  ! {p.name}: listedede yok (manifesti guncelle)")
        elif entry["sha256"] != digest:
            print(f"  ! {p.name}: manifest hash bayati -> {digest[:16]}...")
        elif entry["size_bytes"] != size:
            print(f"  ! {p.name}: manifest boyutu bayati -> {size}")
    for name in sorted(set(listed) - {p.name for p in files}):
        print(f"  ! {name}: manifestte var, tools/ yok")

    with io.open(TOOLS / "SHA256SUMS.txt", "w", encoding="utf-8", newline="\n") as fh:
        for r in rows:
            fh.write(f"{r['sha256']}  {r['file']}\n")
    payload = {
        "schema": "lokum.sums/1",
        "tool": manifest["name"],
        "version": manifest["version"],
        "algorithm": "sha256",
        "note": "sha256sum -c SHA256SUMS.txt beklenen cikti: dosya adina gore dogrulanir.",
        "files": rows,
    }
    with io.open(TOOLS / "SHA256SUMS.json", "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print(f"wrote tools/SHA256SUMS.txt + .json for {len(rows)} binaries "
          f"({sum(r['size_bytes'] for r in rows) / 1048576:.1f} MiB)")
    stale = [r["file"] for r in rows
             if r["file"] in listed and listed[r["file"]]["sha256"] != r["sha256"]]
    return 1 if stale else 0


if __name__ == "__main__":
    raise SystemExit(main())
