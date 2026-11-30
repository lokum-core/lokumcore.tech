"""Lokum Core — görev bazlı doğruluk koşumu (llama-server + HTTP API).

Neden bu betik:
  * Eski laboratuvar yalnız toplam doğru sayısı kaydetti (76/120). McNemar için
    görev bazlı doğru/yanlış şart → her görev JSONL'e yazılır.
  * IFEval görevlerinde yalnız "geçti/kaldı" değil, KISIT BAŞINA sonuç yazılır
    (`ifeval_score.py`). Aynı 20 görevden ~60 ölçüm birimi çıkar.
  * Hız, llama-server /metrics sayaçlarından okunur (HTTP gecikmesi karışmaz).

Kullanım:
  python run_tasks.py --model <gguf> --split heldout --ctx 1024 \
      --kv-k q8_0 --kv-v q4_0 --ngl 99 --gpu 0 --out D:\\lokum-runs\\x.jsonl

Bölünmeler:
  heldout  : phase2 manifestindeki 120 kör görev (MMLU 60 / Belebele 40 / IFEval 20)
  dev      : manifestteki 60 geliştirme görevi
  ifeval_dev: IFEval geliştirme seti (manifest dışı, held-out'tan ayrık)
  all_mc   : MMLU + Belebele tamamı (yalnız teşhis)
"""
from __future__ import annotations

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ifeval_score  # noqa: E402

LLAMA = Path(r"C:\Users\eren_\.unsloth\llama.cpp\build\bin\Release\llama-server.exe")
DATA = Path(r"D:\TurkishDelight\lokum-eval\benchmarks\data\normalized")
MANIFEST = Path(
    r"D:\TurkishDelight\funding-opportunity-discovery\lokum-core-validation-phase2"
    r"\data\quality_split_manifest.json"
)
BENCH_BY_PREFIX = [
    ("MMLU_", "global_mmlu_tr"),
    ("BELEBELE_", "belebele_tr"),
    ("IFEVAL_", "ifeval_tr"),
]


# ------------------------------------------------------------------ altyapı

def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def gpu_used_mib(idx: int = 0) -> float:
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits",
             "-i", str(idx)],
            capture_output=True, text=True, timeout=5,
        )
        return float(out.stdout.strip().splitlines()[0])
    except Exception:
        return -1.0


class VramSampler(threading.Thread):
    def __init__(self, idx: int, interval: float = 0.2):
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


def wait_ready(port: int, timeout: float = 240.0) -> bool:
    url = f"http://127.0.0.1:{port}/health"
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=3) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.7)
    return False


def read_metrics(port: int) -> dict:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/metrics", timeout=5) as r:
            text = r.read().decode("utf-8", "replace")
    except Exception:
        return {}
    out = {}
    for line in text.splitlines():
        if line.startswith("#") or not line.strip():
            continue
        m = re.match(r"^([a-zA-Z0-9_:]+)\s+([-\d.eE+]+)$", line.strip())
        if m:
            try:
                out[m.group(1)] = float(m.group(2))
            except ValueError:
                pass
    return out


def ask(port: int, prompt: str, max_tokens: int, temperature: float = 0.0) -> tuple[str, dict]:
    body = json.dumps({
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens,
        "temperature": temperature,
        "top_p": 1.0,
        "seed": 42,
        "stream": False,
    }).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/chat/completions",
        data=body, headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=600) as r:
        data = json.load(r)
    return data["choices"][0]["message"]["content"] or "", data.get("usage") or {}


# ------------------------------------------------------------------ görevler

def load_bench(name: str) -> list[dict]:
    return json.loads((DATA / name / "tasks.json").read_text(encoding="utf-8"))


def load_split(kind: str) -> list[dict]:
    """Manifest varsa tam özgün görev setini döndürür."""
    if kind == "all_mc":
        return load_bench("global_mmlu_tr") + load_bench("belebele_tr")

    if kind == "ifeval_dev":
        mf = json.loads(MANIFEST.read_text(encoding="utf-8"))["sample_to_split"]
        taken = {k for k in mf if k.startswith("IFEVAL_")}
        pool = [t for t in load_bench("ifeval_tr") if t["sample_id"] not in taken]
        return pool

    if kind == "extended":
        # 600 görev: mevcut 120 held-out + hiç kullanılmamış 480.
        # "Zero-touch" kuralı: manifest'te adı geçen hiçbir görev ikinci kez
        # seçilmez, böylece genişletilmiş set de gerçek kör değerlendirmedir.
        mf = json.loads(MANIFEST.read_text(encoding="utf-8"))["sample_to_split"]
        used = set(mf.keys())

        quota = {"global_mmlu_tr": 240, "belebele_tr": 240, "ifeval_tr": 120}
        pool: list[dict] = []
        for bench, n in quota.items():
            fresh = [t for t in load_bench(bench) if t["sample_id"] not in used]
            # Deterministik seçim: sample_id sıralı, sabit adım
            fresh.sort(key=lambda t: t["sample_id"])
            if len(fresh) <= n:
                picked = fresh
            else:
                step = len(fresh) / n
                picked = [fresh[int(i * step)] for i in range(n)]
            pool.extend(picked)

        # Mevcut held-out'u da ekle (aynı görevler → eşleşmiş tasarım)
        held = [k for k, v in mf.items() if v == "HELD_OUT_TEST"]
        for prefix, bench in BENCH_BY_PREFIX:
            sub = [i for i in held if i.startswith(prefix)]
            if not sub:
                continue
            by_id = {t["sample_id"]: t for t in load_bench(bench)}
            for i in sub:
                if i in by_id:
                    pool.append(by_id[i])
        return pool

    want = "HELD_OUT_TEST" if kind == "heldout" else "DEVELOPMENT"
    mf = json.loads(MANIFEST.read_text(encoding="utf-8"))["sample_to_split"]
    ids = [k for k, v in mf.items() if v == want]

    pool = []
    for prefix, bench in BENCH_BY_PREFIX:
        sub = [i for i in ids if i.startswith(prefix)]
        if not sub:
            continue
        by_id = {t["sample_id"]: t for t in load_bench(bench)}
        for i in sub:
            if i in by_id:
                pool.append(by_id[i])
    return pool


LETTERS = "ABCDEF"


def build_mc_prompt(task: dict) -> str:
    lines = [task["prompt"].strip(), ""]
    for ch in task.get("choices") or []:
        lines.append(f"{ch['label']}) {ch['text']}")
    lines.append("")
    lines.append("Yalnızca doğru seçeneğin harfini yaz. Başka hiçbir şey yazma.")
    return "\n".join(lines)


def extract_choice(text: str) -> str | None:
    t = (text or "").strip()
    if not t:
        return None
    m = re.match(r"^\s*[*_`\"'(\[]*\s*([A-Fa-f])\s*[)*_`\"'\].:—\-]", t)
    if m:
        return m.group(1).upper()
    m = re.match(r"^\s*([A-Fa-f])\s*$", t)
    if m:
        return m.group(1).upper()
    m = re.search(r"\b([A-F])\b", t[:40])
    if m:
        return m.group(1)
    return None


def is_ifeval(task: dict) -> bool:
    return task["sample_id"].startswith("IFEVAL_")


# ------------------------------------------------------------------ ana akış

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--split", default="heldout",
                    choices=["heldout", "dev", "ifeval_dev", "all_mc", "extended"])
    ap.add_argument("--n", type=int, default=0, help="0 = hepsi")
    ap.add_argument("--ctx", type=int, default=1024)
    ap.add_argument("--kv-k", default="q8_0")
    ap.add_argument("--kv-v", default="q4_0")
    ap.add_argument("--ngl", type=int, default=99)
    ap.add_argument("--gpu", type=int, default=0)
    ap.add_argument("--out", required=True)
    ap.add_argument("--mc-tokens", type=int, default=24)
    ap.add_argument("--if-tokens", type=int, default=512)
    args = ap.parse_args()

    tasks = load_split(args.split)
    if args.n:
        tasks = tasks[: args.n]
    if not tasks:
        print("görev yok", file=sys.stderr)
        return 1

    port = free_port()
    cmd = [
        str(LLAMA), "-m", args.model,
        "--host", "127.0.0.1", "--port", str(port),
        "-c", str(args.ctx), "-ngl", str(args.ngl),
        "-ctk", args.kv_k, "-ctv", args.kv_v,
        "-fa", "on", "-b", "512", "-ub", "512", "-np", "1",
        "--no-warmup", "--metrics",
    ]
    env = dict(os.environ)
    env["CUDA_VISIBLE_DEVICES"] = str(args.gpu)

    base_before = gpu_used_mib(args.gpu)
    sampler = VramSampler(args.gpu)
    sampler.start()
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        t_load = time.time()
        if not wait_ready(port):
            print("llama-server açılmadı", file=sys.stderr)
            return 3
        load_s = round(time.time() - t_load, 2)
        m0 = read_metrics(port)

        n = correct = cons_total = cons_pass = strict_pass = if_n = 0
        with out_path.open("w", encoding="utf-8") as f:
            for i, task in enumerate(tasks):
                ifeval = is_ifeval(task)
                prompt = task["prompt"] if ifeval else build_mc_prompt(task)
                budget = args.if_tokens if ifeval else args.mc_tokens
                try:
                    text, usage = ask(port, prompt, budget)
                except Exception as e:
                    f.write(json.dumps({"sample_id": task["sample_id"],
                                        "error": str(e)[:200]}, ensure_ascii=False) + "\n")
                    continue

                rec = {
                    "sample_id": task["sample_id"],
                    "subject": task.get("subject"),
                    "completion_tokens": usage.get("completion_tokens"),
                }
                if ifeval:
                    sc = ifeval_score.score_task(task, text)
                    rec.update({
                        "kind": "ifeval",
                        "gold": None,
                        "pred": None,
                        "correct": None,
                        "constraints": sc["constraints"],
                        "constraints_total": sc["constraints_total"],
                        "constraints_passed": sc["constraints_passed"],
                        "strict_pass": sc["strict_pass"],
                        "raw": text[:400],
                    })
                    cons_total += sc["constraints_total"]
                    cons_pass += sc["constraints_passed"]
                    if_n += 1
                    strict_pass += int(sc["strict_pass"])
                else:
                    pred = extract_choice(text)
                    ok = pred == task.get("gold_answer")
                    rec.update({
                        "kind": "mc",
                        "gold": task.get("gold_answer"),
                        "pred": pred,
                        "correct": bool(ok),
                        "raw": text[:200],
                    })
                    correct += int(ok)
                n += 1
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                if (i + 1) % 20 == 0:
                    print(f"  {i+1}/{len(tasks)} mc_dogru={correct} if_kisit={cons_pass}/{cons_total}",
                          file=sys.stderr, flush=True)

        sampler.stop()
        m1 = read_metrics(port)
        d_pred = m1.get("llamacpp:tokens_predicted_total", 0) - m0.get("llamacpp:tokens_predicted_total", 0)
        d_t = m1.get("llamacpp:tokens_predicted_seconds_total", 0) - m0.get("llamacpp:tokens_predicted_seconds_total", 0)
        d_pp = m1.get("llamacpp:prompt_tokens_total", 0) - m0.get("llamacpp:prompt_tokens_total", 0)
        d_ppt = m1.get("llamacpp:prompt_tokens_seconds_total", 0) - m0.get("llamacpp:prompt_tokens_seconds_total", 0)

        mc_n = n - if_n
        summary = {
            "model": Path(args.model).name,
            "model_path": str(args.model),
            "split": args.split,
            "n": n,
            "mc_n": mc_n,
            "mc_correct": correct,
            "mc_accuracy_pct": round(100.0 * correct / mc_n, 2) if mc_n else None,
            "ifeval_n": if_n,
            "ifeval_strict_pass": strict_pass,
            "ifeval_strict_pct": round(100.0 * strict_pass / if_n, 2) if if_n else None,
            "constraints_total": cons_total,
            "constraints_passed": cons_pass,
            "constraint_pass_pct": round(100.0 * cons_pass / cons_total, 2) if cons_total else None,
            "ctx": args.ctx,
            "kv_k": args.kv_k,
            "kv_v": args.kv_v,
            "ngl": args.ngl,
            "gpu_index": args.gpu,
            "gpu_base_used_mib": round(base_before, 1),
            "gpu_peak_used_mib": round(sampler.peak, 1),
            "gpu_peak_delta_mib": round(max(sampler.peak - base_before, 0), 1),
            "load_s": load_s,
            "gen_tps": round(d_pred / d_t, 2) if d_t > 0 else None,
            "prompt_tps": round(d_pp / d_ppt, 2) if d_ppt > 0 else None,
            "tokens_generated": int(d_pred),
            "prompt_tokens": int(d_pp),
        }
        print(json.dumps(summary, ensure_ascii=False, indent=1))
        return 0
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


if __name__ == "__main__":
    sys.exit(main())
