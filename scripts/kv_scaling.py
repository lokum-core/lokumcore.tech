"""Bağlam → VRAM büyümesi. Panelin KV denklemini gerçek ölçümle sınar.

Neden: `js/solver.js` içindeki KV formülü 1024 tokenlık eski koşularla
doğrulandı. Bu betik aynı formülü 2048–32768 aralığında ölçer; sapma varsa
panel yanlış marj gösteriyor demektir.

Yöntem: llama-server'ı sabit model + artan ctx ile aç, /metrics ve nvidia-smi'den
tepe VRAM oku, formülle karşılaştır. Model yükleme her zaman aynı olduğu için
fark doğrudan KV'ye aittir.

Kullanım:
  python kv_scaling.py --model <gguf> --ctx 2048 4096 8192 16384 --kv q8_0/q4_0
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

LLAMA = Path(r"C:\Users\eren_\.unsloth\llama.cpp\build\bin\Release\llama-server.exe")
OUT = Path(r"D:\lokum-runs")

# Model mimarisi: KV baytı = katman × ctx × kv_dim × (bitsK+bitsV)/8
# Değerler GGUF başlığından değil, model kartından; formül testi bunun üzerinden yapılır.
KV_BITS = {"f16": 16, "q8_0": 8, "q4_0": 4}


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def gpu_used(idx: int) -> float:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits",
             "-i", str(idx)], capture_output=True, text=True, timeout=5)
        return float(out.stdout.strip().splitlines()[0])
    except Exception:
        return -1.0


class Sampler(threading.Thread):
    def __init__(self, idx: int):
        super().__init__(daemon=True)
        self.idx = idx
        self.peak = 0.0
        self._stop = threading.Event()

    def run(self):
        while not self._stop.is_set():
            v = gpu_used(self.idx)
            if v > self.peak:
                self.peak = v
            self._stop.wait(0.15)

    def stop(self):
        self._stop.set()


def wait_ready(port: int, timeout: float = 300.0) -> bool:
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=3) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.7)
    return False


def warm(port: int) -> bool:
    """Modeli gerçekten çalıştır: KV önbelleğinin ayrılması için bir üretim gerekir."""
    body = json.dumps({
        "messages": [{"role": "user", "content": "Merhaba, kısaca cevap ver."}],
        "max_tokens": 8, "temperature": 0.0, "stream": False,
    }).encode()
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions",
                                     data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=600) as r:
            r.read()
        return True
    except Exception:
        return False


def kv_mib(layers: int, kv_dim: int, ctx: int, kvk: str, kvv: str) -> float:
    bits = KV_BITS[kvk] + KV_BITS[kvv]
    return layers * ctx * kv_dim * bits / 8 / 1048576


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--ctx", type=int, nargs="+", default=[2048, 4096, 8192, 16384, 32768])
    ap.add_argument("--kv-k", default="q8_0")
    ap.add_argument("--kv-v", default="q4_0")
    ap.add_argument("--layers", type=int, required=True, help="model katman sayısı")
    ap.add_argument("--kv-dim", type=int, required=True, help="kv_head × head_dim")
    ap.add_argument("--ngl", type=int, default=99)
    ap.add_argument("--gpu", type=int, default=0)
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    rows = []

    for ctx in args.ctx:
        port = free_port()
        # Her koşumda TAM ctx: llama-server -c değeri ayrılan önbelleği belirler.
        cmd = [str(LLAMA), "-m", args.model,
               "--host", "127.0.0.1", "--port", str(port),
               "-c", str(ctx), "-ngl", str(args.ngl),
               "-ctk", args.kv_k, "-ctv", args.kv_v,
               "-fa", "on", "-b", "512", "-ub", "512", "-np", "1",
               "--no-warmup"]
        env = dict(os.environ)
        env["CUDA_VISIBLE_DEVICES"] = str(args.gpu)

        base = gpu_used(args.gpu)
        samp = Sampler(args.gpu)
        samp.start()
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        try:
            if not wait_ready(port):
                rows.append({"ctx": ctx, "error": "load_failed"})
                print(f"[ctx {ctx}] yüklenemedi", file=sys.stderr)
                continue
            if not warm(port):
                rows.append({"ctx": ctx, "error": "warm_failed"})
                continue
            time.sleep(1.0)  # örnekleyici tepeyi yakalasın
            samp.stop()
            peak = samp.peak
            pred = kv_mib(args.layers, args.kv_dim, ctx, args.kv_k, args.kv_v)
            row = {
                "ctx": ctx,
                "base_vram_mib": round(base, 0),
                "peak_vram_mib": round(peak, 0),
                "delta_vram_mib": round(max(peak - base, 0), 0),
                "predicted_kv_mib": round(pred, 1),
            }
            rows.append(row)
            print(json.dumps(row, ensure_ascii=False), flush=True)
        finally:
            samp.stop()
            try:
                proc.terminate()
                proc.wait(timeout=20)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    # Eğim: delta VRAM'in ctx'e göre doğrusal artışı, KV formülünün eğimiyle karşılaştırılır
    valid = [r for r in rows if "delta_vram_mib" in r]
    if len(valid) >= 2:
        first, last = valid[0], valid[-1]
        d_ctx = last["ctx"] - first["ctx"]
        d_obs = last["delta_vram_mib"] - first["delta_vram_mib"]
        d_pred = last["predicted_kv_mib"] - first["predicted_kv_mib"]
        slope = {
            "observed_mib_per_token": round(d_obs / d_ctx, 6) if d_ctx else None,
            "predicted_mib_per_token": round(d_pred / d_ctx, 6) if d_ctx else None,
            "ratio": round((d_obs / d_ctx) / (d_pred / d_ctx), 3) if d_ctx and d_pred else None,
        }
    else:
        slope = {}

    summary = {
        "model": Path(args.model).name,
        "kv": f"{args.kv_k}/{args.kv_v}",
        "layers": args.layers,
        "kv_dim": args.kv_dim,
        "rows": rows,
        "slope": slope,
    }
    dst = OUT / f"kv_scaling_{Path(args.model).stem}_{args.kv_k}-{args.kv_v}.json"
    dst.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[ok] eğim: {slope}")
    print(f"[ok] özet -> {dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
