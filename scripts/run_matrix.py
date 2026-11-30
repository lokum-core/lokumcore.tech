"""Tam deney matrisi — 2 model × 4 konfigürasyon, iki GPU'da paralel.

Model düzeyinde paralellik: M1 → GPU0, M2 → GPU1. Konfigürasyonlar model içinde
sıralı (aynı karta iki llama-server sığmaz).

Çıktı: D:\\lokum-runs\\<model>_<cfg>_<split>.jsonl + summary_<split>.json
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PY = sys.executable
RUNNER = Path(__file__).resolve().parent / "run_tasks.py"
OUT = Path(r"D:\lokum-runs")

CONFIGS = [
    ("P_STRICT", "q8_0", "q8_0"),
    ("P_BALANCED", "q8_0", "q4_0"),
    ("B1_UPSTREAM", "f16", "f16"),
    ("B4_FIXED_Q4", "q4_0", "q4_0"),
]

MODELS = [
    ("M1_15B", Path(r"D:\lokum-models\Qwen2.5-1.5B-Instruct-Q4_K_M.gguf"), 0, 1024),
    ("M2_4B", Path(r"D:\lokum-models\Phi-3.5-mini-instruct-Q4_K_M.gguf"), 1, 1024),
]


def run_one(model_id: str, path: Path, gpu: int, ctx: int, cfg: str,
            ctk: str, ctv: str, split: str) -> dict:
    run_id = f"{model_id}_{cfg}_{split}"
    out = OUT / f"{run_id}.jsonl"
    if out.exists() and out.stat().st_size > 5000:
        print(f"[atla] {run_id} var", flush=True)
        return {"run_id": run_id, "skipped": True}

    cmd = [PY, str(RUNNER),
           "--model", str(path), "--split", split,
           "--ctx", str(ctx), "--kv-k", ctk, "--kv-v", ctv,
           "--ngl", "99", "--gpu", str(gpu), "--out", str(out)]
    print(f"[koşum] {run_id}  ({ctk}/{ctv}, gpu{gpu})", flush=True)
    t0 = time.time()
    p = subprocess.run(cmd, capture_output=True, text=True)
    dt = round(time.time() - t0, 1)
    if p.returncode != 0:
        print(f"  [HATA] {run_id} çıkış {p.returncode}\n{p.stderr[-600:]}", flush=True)
        return {"run_id": run_id, "error": p.returncode, "stderr": p.stderr[-1500:]}
    try:
        summary = json.loads(p.stdout)
    except Exception:
        print(f"  [HATA] {run_id} özet ayrıştırılamadı", flush=True)
        return {"run_id": run_id, "error": "parse", "stdout": p.stdout[-600:]}
    summary["run_id"] = run_id
    summary["wall_s"] = dt
    print(f"  {run_id}: mc={summary.get('mc_accuracy_pct')}%  "
          f"kısıt={summary.get('constraint_pass_pct')}%  "
          f"gen={summary.get('gen_tps')} t/s  ΔVRAM={summary.get('gpu_peak_delta_mib')} MiB  "
          f"{dt}s", flush=True)
    return summary


def run_model(model_id: str, path: Path, gpu: int, ctx: int, split: str) -> list[dict]:
    out = []
    if not path.exists():
        print(f"[atla] model yok: {path}", flush=True)
        return out
    for cfg, ctk, ctv in CONFIGS:
        out.append(run_one(model_id, path, gpu, ctx, cfg, ctk, ctv, split))
    return out


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    split = sys.argv[1] if len(sys.argv) > 1 else "extended"
    results: list[dict] = []
    with ThreadPoolExecutor(max_workers=2) as ex:
        futs = [ex.submit(run_model, mid, path, gpu, ctx, split)
                for mid, path, gpu, ctx in MODELS]
        for f in futs:
            results.extend(f.result())

    dst = OUT / f"summary_{split}.json"
    dst.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    ok = sum(1 for r in results if not r.get("error") and not r.get("skipped"))
    print(f"\n[ok] {ok}/{len(results)} koşum tamam → {dst}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
