"""Uzun bağlam iğne-arama testi — ürünün çekirdek iddiasını sınar.

Neden: panel "4096 bağlamda OOM yok" diyor. Ama bağlam uzadıkça modelin o bilgiyi
gerçekten KULLANIP kullanamadığı ayrı soru. Bu test ikisini birlikte ölçer:

  1. KV önbelleği bağlamla doğrusal büyür → VRAM baskısı ölçülür
  2. İğne konumu (baş/orta/son) doğruluğu değişir → "lost in the middle" etkisi
  3. Aynı görev, farklı KV tipiyle → asimetrik kuralın uzun bağlamdaki değeri

Tasarım: sentetik ama tekrar üretilebilir. İğne = nadir bir kod + sayı çifti.
Dolgu = sabit tohumlu Türkçe metin karışımı. Cevap tek kelime → kesin skorlama.

Kullanım:
  python needle.py --model <gguf> --ctx 2048 4096 8192 --kv q8_0/q4_0 --gpu 0
Çıktı: D:\\lokum-runs\\needle_<model>_<ctx>_<kv>.jsonl + özet
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

LLAMA = Path(r"C:\Users\eren_\.unsloth\llama.cpp\build\bin\Release\llama-server.exe")
OUT = Path(r"D:\lokum-runs")

# Sabit tohum → her koşumda aynı dolgu metni. Tekrar üretilebilirlik şart.
SEED = 20261130

# Türkçe için muhafazakâr oran: 1.8 karakter ≈ 1 token.
# Üretim payı (max_tokens) ve sohbet şablonu da ctx içinde kalmalı.
CHARS_PER_TOKEN = 1.4

FILLER_SENTENCES = [
    "Sistem kaynakları düzenli olarak izlenmeli ve anormal değerler kayda alınmalıdır.",
    "Yerel çıkarım, verinin cihazdan çıkmamasını gerektiren iş yüklerinde tercih edilir.",
    "Bellek yönetimi, model katmanlarının doğru cihaza yerleştirilmesine bağlıdır.",
    "Sürücü sürümü ile çalışma zamanı sürümü uyumsuz olduğunda hata ayıklama zorlaşır.",
    "Kuantizasyon seviyesi arttıkça dosya küçülür, ancak kalite kaybı riski büyür.",
    "Bağlam uzunluğu arttıkça önbellek bellek tüketimi doğrusal olarak büyür.",
    "Ölçüm yapılmadan verilen kararlar, üretimde sürpriz maliyetlere yol açar.",
    "Çoklu kart yapılandırmalarında yük dengeli dağıtılmalıdır.",
    "Küçük modeller kuantizasyon hatalarına karşı daha kırılgandır.",
    "Tekrarlanabilir raporlama, aynı girdinin aynı çıktıyı vermesini gerektirir.",
    "Grafik belleği işletim sistemi tarafından da kullanıldığı için toplam değer yanıltıcıdır.",
    "Uzun belgelerde erken bölümlerdeki bilgi, geç bölümlerdekilere göre daha kolay bulunur.",
    "Test kümesi ile geliştirme kümesi kesin olarak ayrılmalıdır.",
    "Hız ölçümü ısınma koşumundan sonra yapılmalıdır, aksi halde sonuç düşük çıkar.",
    "Doğruluk ve hız arasındaki ödünleşim, kullanıcının önceliğine göre seçilir.",
]

NEEDLE_CODE = "ZEYTIN-4471"
NEEDLE_VALUE = "137"
QUESTION = (
    "Aşağıdaki metinde geçen {code} kodlu referansın değeri kaçtır? "
    "Yalnızca sayıyı yaz, başka hiçbir şey yazma."
)
NEEDLE_TEMPLATE = (
    "Kayıt notu: {code} kodlu referansın değeri {value} olarak belirlenmiştir."
)


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def gpu_used_mib(idx: int) -> float:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits",
             "-i", str(idx)], capture_output=True, text=True, timeout=5)
        return float(out.stdout.strip().splitlines()[0])
    except Exception:
        return -1.0


class VramSampler(threading.Thread):
    def __init__(self, idx: int, interval: float = 0.25):
        super().__init__(daemon=True)
        self.idx, self.interval = idx, interval
        self.peak = 0.0
        self._stop = threading.Event()

    def run(self):
        while not self._stop.is_set():
            v = gpu_used_mib(self.idx)
            if v > self.peak:
                self.peak = v
            self._stop.wait(self.interval)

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
        time.sleep(0.8)
    return False


def ask(port: int, prompt: str, max_tokens: int = 12) -> tuple[str, dict]:
    body = json.dumps({
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens, "temperature": 0.0, "top_p": 1.0,
        "seed": 42, "stream": False,
    }).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions",
                                 data=body, headers={"Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        data = json.load(r)
    return data["choices"][0]["message"]["content"] or "", {
        "usage": data.get("usage") or {}, "elapsed": time.time() - t0,
    }


def build_context(target_chars: int, needle_pos: float, rng: random.Random) -> tuple[str, int]:
    """Dolgu metni üret ve iğneyi istenen konuma yerleştir. Döner: (metin, iğne_ofseti)."""
    sents = []
    size = 0
    while size < target_chars:
        s = FILLER_SENTENCES[rng.randrange(len(FILLER_SENTENCES))]
        sents.append(s)
        size += len(s) + 1

    insert_at = int(len(sents) * needle_pos)
    needle = NEEDLE_TEMPLATE.format(code=NEEDLE_CODE, value=NEEDLE_VALUE)
    sents.insert(insert_at, needle)

    text = " ".join(sents)
    offset = len(" ".join(sents[:insert_at]))
    return text, offset


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--ctx", type=int, nargs="+", default=[2048, 4096, 8192])
    ap.add_argument("--kv-k", default="q8_0")
    ap.add_argument("--kv-v", default="q4_0")
    ap.add_argument("--ngl", type=int, default=99)
    ap.add_argument("--gpu", type=int, default=0)
    ap.add_argument("--positions", type=float, nargs="+", default=[0.1, 0.5, 0.9])
    ap.add_argument("--reps", type=int, default=3, help="her konum için tekrar")
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    model_name = Path(args.model).stem
    summary_rows = []

    for ctx in args.ctx:
        port = free_port()
        cmd = [str(LLAMA), "-m", args.model,
               "--host", "127.0.0.1", "--port", str(port),
               "-c", str(ctx), "-ngl", str(args.ngl),
               "-ctk", args.kv_k, "-ctv", args.kv_v,
               "-fa", "on", "-b", "512", "-ub", "512", "-np", "1",
               "--no-warmup", "--metrics"]
        env = dict(os.environ)
        env["CUDA_VISIBLE_DEVICES"] = str(args.gpu)

        base = gpu_used_mib(args.gpu)
        sampler = VramSampler(args.gpu)
        sampler.start()
        proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        out_path = OUT / f"needle_{model_name}_{ctx}_{args.kv_k}-{args.kv_v}.jsonl"

        try:
            t0 = time.time()
            if not wait_ready(port):
                print(f"[ctx {ctx}] yüklenemedi", file=sys.stderr)
                summary_rows.append({"ctx": ctx, "error": "load"})
                continue
            load_s = round(time.time() - t0, 2)

            # Isınma
            ask(port, "Merhaba.", 8)

            rng = random.Random(SEED)
            ok = total = 0
            by_pos = {}
            with out_path.open("w", encoding="utf-8") as f:
                for pos in args.positions:
                    for rep in range(args.reps):
                        # Bağlam karakterini token tahminiyle ölçekle (~3.5 karakter/token)
                        target_chars = int(ctx * CHARS_PER_TOKEN)
                        text, off = build_context(target_chars, pos, rng)
                        prompt = text + "\n\n" + QUESTION.format(code=NEEDLE_CODE)
                        resp = meta = None
                        for attempt, factor in enumerate((1.0, 0.7, 0.5)):
                            try:
                                trial_chars = int(target_chars * factor)
                                if attempt:
                                    text, off = build_context(trial_chars, pos, random.Random(SEED + rep))
                                    prompt = text + "\n\n" + QUESTION.format(code=NEEDLE_CODE)
                                resp, meta = ask(port, prompt)
                                break
                            except urllib.error.HTTPError as e:
                                body = e.read().decode("utf-8", "replace")[:200]
                                if attempt == 2:
                                    f.write(json.dumps({
                                        "ctx": ctx, "pos": pos, "rep": rep,
                                        "error": f"HTTP {e.code}: {body}",
                                    }, ensure_ascii=False) + "\n")
                            except Exception as e:
                                if attempt == 2:
                                    f.write(json.dumps({
                                        "ctx": ctx, "pos": pos, "rep": rep,
                                        "error": str(e)[:200],
                                    }, ensure_ascii=False) + "\n")
                        if resp is None:
                            continue
                        hit = NEEDLE_VALUE in re.sub(r"[^\d]", "", resp)[:6]
                        total += 1
                        ok += int(hit)
                        by_pos.setdefault(pos, [0, 0])
                        by_pos[pos][0] += int(hit)
                        by_pos[pos][1] += 1
                        f.write(json.dumps({
                            "ctx": ctx, "pos": pos, "rep": rep,
                            "chars": len(text), "needle_offset": off,
                            "resp": resp[:60], "hit": bool(hit),
                            "prompt_tokens": meta["usage"].get("prompt_tokens"),
                            "elapsed": round(meta["elapsed"], 2),
                        }, ensure_ascii=False) + "\n")

            sampler.stop()
            peak = sampler.peak
            row = {
                "ctx": ctx, "load_s": load_s, "ok": ok, "total": total,
                "acc_pct": round(100 * ok / total, 1) if total else None,
                "by_pos": {f"{k:.1f}": f"{v[0]}/{v[1]}" for k, v in sorted(by_pos.items())},
                "peak_vram": round(peak, 0), "base_vram": round(base, 0),
                "delta_vram": round(max(peak - base, 0), 0),
            }
            summary_rows.append(row)
            print(json.dumps(row, ensure_ascii=False), flush=True)
        finally:
            sampler.stop()
            try:
                proc.terminate()
                proc.wait(timeout=20)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    summary_path = OUT / f"needle_summary_{model_name}_{args.kv_k}-{args.kv_v}.json"
    summary_path.write_text(json.dumps(summary_rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[ok] özet -> {summary_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
