"""Olculmus kosulari test fiksturune cikarir.

Kaynak: lokum-core-validation-phase2/outputs/heldout/multi_model_heldout_results.json
        (bu depoda YOK — arastirma deposunda durur)
Hedef : data/measured_runs.json

Kaynak bulunamazsa mevcut hedefe DOKUNMAZ ve basariyla cikar. Boylece CI'da
(GitHub Actions) kaynak yol olmadigi icin kirmizi yanmaz; yerelde tazeleme
icin ayni komut calisir.

Calistir: python scripts/make_fixture.py
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DST = ROOT / "data/measured_runs.json"

# Arastirma deposundaki kaynak. Bulunamazsa atlanir.
SRC = pathlib.Path(
    r"D:\TurkishDelight\funding-opportunity-discovery\lokum-core-validation-phase2"
    r"\outputs\heldout\multi_model_heldout_results.json"
)

ARCH = {
    "M1_1.5B": {"file_gib": 1065.56 / 1024, "layers": 28, "kv_dim": 256, "params_b": 1.54},
    "M2_4B": {"file_gib": 2583.32 / 1024, "layers": 36, "kv_dim": 1024, "params_b": 4.2},
}
DEV = {
    "RTX_3060": {"vramGb": 12, "bandwidthGbs": 360, "unified": False, "displayActive": True},
    "RTX_2080": {"vramGb": 8, "bandwidthGbs": 448, "unified": False, "displayActive": False},
}


def main() -> int:
    if not SRC.exists():
        if DST.exists():
            rows = len(json.loads(DST.read_text(encoding="utf-8")))
            print(f"[atlandi] kaynak yok: {SRC}")
            print(f"[korundu] {DST.relative_to(ROOT)} ({rows} kosu) — depoda hazir")
            return 0
        print(f"[HATA] ne kaynak ne hedef bulundu: {SRC}", file=sys.stderr)
        return 1

    runs = json.loads(SRC.read_text(encoding="utf-8"))
    out = []
    for r in runs:
        m = r["memory"]
        out.append({
            "run_id": r["run_id"],
            "model_id": r["model_id"],
            "device_id": r["device"],
            "model": ARCH[r["model_id"]],
            "device": DEV[r["device"]],
            "cfg": {"ctx": 1024, "kvK": r["config"]["ctk"], "kvV": r["config"]["ctv"]},
            "measured": {
                "weights_mib": round(m["model_weights_vram_mib"], 2),
                "kv_mib": round(m["kv_cache_vram_mib"], 2),
                "scratch_mib": round(m["scratch_buffer_mib"], 2),
                "os_reserve_mib": round(m["wddm_os_reservation_mib"], 2),
                "peak_mib": round(m["peak_total_device_mib"], 2),
                "gen_ts": r["gen_ts"],
            },
        })

    DST.parent.mkdir(parents=True, exist_ok=True)
    DST.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[ok] {len(out)} kosu -> {DST.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
