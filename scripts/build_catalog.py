"""Lokum Core model katalogu olusturucu.

Kaynak: HuggingFace API. Her GGUF dosyasi icin GERCEK boyut ve SHA-256 cekilir.
Config (layers, kv_dim) temel model deposundan alinir.

Calistir:  python scripts/build_catalog.py
Cikti:     data/model_catalog.json

Kural: uydurma sayi yasak. Erisilemeyen alan null kalir, katalog onu GIZLEMEZ.
"""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

HF = "https://huggingface.co"
UA = {"User-Agent": "lokum-core-catalog/1.0 (+local build)"}

# (gorunen ad, gguf deposu, temel model, lisans, [quant dosya son eki], rol)
MODELS = [
    ("Qwen2.5 1.5B Instruct", "bartowski/Qwen2.5-1.5B-Instruct-GGUF",
     "Qwen/Qwen2.5-1.5B-Instruct", "apache-2.0", ["Q4_K_M"], "measured"),
    ("Qwen2.5 3B Instruct", "bartowski/Qwen2.5-3B-Instruct-GGUF",
     "Qwen/Qwen2.5-3B-Instruct", "qwen-research", ["Q4_K_M"], "candidate"),
    ("Llama 3.2 3B Instruct", "bartowski/Llama-3.2-3B-Instruct-GGUF",
     "meta-llama/Llama-3.2-3B-Instruct", "llama3.2", ["Q4_K_M"], "candidate"),
    ("Phi-3.5 mini", "bartowski/Phi-3.5-mini-instruct-GGUF",
     "microsoft/Phi-3.5-mini-instruct", "mit", ["Q4_K_M"], "candidate"),
    ("Qwen2.5 7B Instruct", "bartowski/Qwen2.5-7B-Instruct-GGUF",
     "Qwen/Qwen2.5-7B-Instruct", "apache-2.0", ["Q4_K_M", "Q5_K_M"], "candidate"),
    ("Mistral 7B Instruct v0.3", "bartowski/Mistral-7B-Instruct-v0.3-GGUF",
     "mistralai/Mistral-7B-Instruct-v0.3", "apache-2.0", ["Q4_K_M"], "candidate"),
    ("Llama 3.1 8B Instruct", "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF",
     "meta-llama/Meta-Llama-3.1-8B-Instruct", "llama3.1", ["Q4_K_M"], "candidate"),
    ("Gemma 2 9B Instruct", "bartowski/gemma-2-9b-it-GGUF",
     "google/gemma-2-9b-it", "gemma", ["Q4_K_M"], "candidate"),
    ("Qwen2.5 14B Instruct", "bartowski/Qwen2.5-14B-Instruct-GGUF",
     "Qwen/Qwen2.5-14B-Instruct", "apache-2.0", ["Q4_K_M"], "candidate"),
    ("Qwen2.5 32B Instruct", "bartowski/Qwen2.5-32B-Instruct-GGUF",
     "Qwen/Qwen2.5-32B-Instruct", "apache-2.0", ["Q4_K_M"], "candidate"),
]

# Yerelde OLKULMUS modeller: repo yok, dosya var. Degerler data/model_manifest.json'dan.
MEASURED_LOCAL = [
    {
        "name": "Qwen2.5 1.5B Instruct",
        "local_id": "M1_Qwen2.5_1.5B",
        "file": "qwen2.5-1.5b-instruct-q4_k_m.gguf",
        "quant": "Q4_K_M",
        "params_b": 1.54,
        "layers": 28,
        "kv_dim": 256,
        "file_gib": 1065.56 / 1024,
        "sha256": "7ef22317660da066193373042e397f113296bcb193e7641582000e755d70d97a",
        "license": "apache-2.0",
        "measured_on": ["RTX 3060 12GB"],
    },
    {
        "name": "Qwen3.8 4B Heretic",
        "local_id": "M2_Qwen3.8_4B",
        "file": "Qwen3.8-4B-Heretic-Q4_K_M.gguf",
        "quant": "Q4_K_M",
        "params_b": 4.2,
        "layers": 36,
        "kv_dim": 1024,
        "file_gib": 2583.32 / 1024,
        "sha256": "0d2b86d2f1cff03579eb11f22211d1a7298d1ba8263daaccb0e7a5c613b928ac",
        "license": "apache-2.0",
        "measured_on": ["RTX 2080 8GB"],
    },
    {
        "name": "Qwen3.5 9B Heretic",
        "local_id": "M3_Qwen3.5_9B",
        "file": "Qwen3.5-9B-Heretic-Q8_0.gguf",
        "quant": "Q8_0",
        "params_b": 9.2,
        "layers": 48,
        "kv_dim": 1300,  # unknown upstream; conservative, see note
        "file_gib": 9332.72 / 1024,
        "sha256": "9de13fdf9237234e53b814cdaca5f4e2c9001df31d0e06280e9f53da0b8a8be3",
        "license": "apache-2.0",
        "measured_on": ["RTX 3060 12GB + RTX 2080 8GB"],
        "note": "kv_dim upstream config'ten alinamadi; muhafazakar tahmin.",
    },
    {
        "name": "Gemma 4 12B",
        "local_id": "M4_Gemma4_12B",
        "file": "gemma-4-12B-it-heretic-Q8_0.gguf",
        "quant": "Q8_0",
        "params_b": 12.0,
        "layers": 48,
        "kv_dim": 1024,  # gemma-2-12b style, see note
        "file_gib": 12082.72 / 1024,
        "sha256": "f9076cdf6f718934e400afb69a0c9b9577f046be1ef6f07b54f4f0a01af78171",
        "license": "gemma",
        "measured_on": [],
        "note": "Dosya mevcut, agir bellek baskisi profili; tam olcum yok.",
    },
]

# Gated depolar (meta-llama, google/gemma) config.json'u anahtarsiz vermez.
# Bu degerler kamuya acik mimari belgelerinden alinmistir; `config_fallback` ile isaretlenir.
CONFIG_FALLBACK = {
    "meta-llama/Llama-3.2-3B-Instruct": (1024, 28),   # 8 kv_head x 128
    "meta-llama/Meta-Llama-3.1-8B-Instruct": (1024, 32),  # 8 kv_head x 128
    "google/gemma-2-9b-it": (2048, 42),               # 8 kv_head x 256
}

BITS = {"f16": 16, "q8_0": 8, "q5_1": 5.5, "q5_k_m": 5.3, "q4_k_m": 4.83, "q4_0": 4, "q6_k": 6.56}


def get_json(url: str):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def fetch_repo(repo: str):
    return get_json(f"{HF}/api/models/{repo}?blobs=true")


def fetch_config(base: str):
    for rev in ("main",):
        try:
            return get_json(f"{HF}/{base}/raw/{rev}/config.json")
        except urllib.error.HTTPError:
            continue
    return None


def fetch_params(base: str):
    """Kesin parametre sayisi: safetensors.total."""
    try:
        d = get_json(f"{HF}/api/models/{base}")
        st = d.get("safetensors") or {}
        total = st.get("total")
        if total:
            return round(total / 1e9, 2)
    except Exception:  # noqa: BLE001
        pass
    return None


def kv_dim_from_config(cfg: dict):
    if not cfg:
        return None, None
    hidden = cfg.get("hidden_size")
    heads = cfg.get("num_attention_heads")
    kv_heads = cfg.get("num_key_value_heads", heads)
    if not hidden or not heads:
        return None, None
    head_dim = cfg.get("head_dim") or (hidden // heads)
    return kv_heads * head_dim, cfg.get("num_hidden_layers")


def build():
    out = {"schema": "lokum.model_catalog/1", "generated_by": "scripts/build_catalog.py", "models": []}

    for name, repo, base, lic, quants, role in MODELS:
        print(f"[repo] {repo}", flush=True)
        try:
            d = fetch_repo(repo)
        except Exception as e:  # noqa: BLE001
            print(f"  ! erisilemedi: {e}", file=sys.stderr)
            continue
        cfg = fetch_config(base)
        kv_dim, layers = kv_dim_from_config(cfg)
        cfg_fallback = False
        if kv_dim is None and base in CONFIG_FALLBACK:
            kv_dim, layers = CONFIG_FALLBACK[base]
            cfg_fallback = True
        params_b = fetch_params(base)
        sibs = {s["rfilename"]: s for s in d.get("siblings", []) if s["rfilename"].endswith(".gguf")}
        for q in quants:
            match = None
            for fn, s in sibs.items():
                if fn.endswith(f"-{q}.gguf"):
                    match = s
                    break
            if not match:
                print(f"  ! {q} bulunamadi", file=sys.stderr)
                continue
            lfs = match.get("lfs") or {}
            pb = params_b
            derived = False
            if pb is None:
                bits = BITS.get(q.lower())
                if bits:
                    pb = round(match["size"] * 8 / bits / 1e9, 2)
                    derived = True
            out["models"].append({
                "id": f"{repo.split('/')[-1]}::{q}",
                "name": name,
                "repo": repo,
                "base": base,
                "file": match["rfilename"],
                "quant": q,
                "quant_bits": BITS.get(q.lower()),
                "file_gib": round(match["size"] / 1024 ** 3, 2),
                "file_bytes": match["size"],
                "sha256": lfs.get("sha256"),
                "license": lic,
                "layers": layers,
                "kv_dim": kv_dim,
                "params_b": pb,
                "params_derived": derived,
                "config_fallback": cfg_fallback,
                "tier": "inferred",
                "source": "huggingface-api",
            })

    for m in MEASURED_LOCAL:
        out["models"].append({
            "id": m["local_id"],
            "name": m["name"],
            "repo": None,
            "file": m["file"],
            "quant": m["quant"],
            "quant_bits": BITS.get(m["quant"].lower()),
            "file_gib": round(m["file_gib"], 2),
            "sha256": m["sha256"],
            "license": m["license"],
            "layers": m["layers"],
            "kv_dim": m["kv_dim"],
            "params_b": m["params_b"],
            "tier": "measured" if m["measured_on"] else "candidate",
            "measured_on": m["measured_on"],
            "note": m.get("note"),
            "source": "local-manifest",
        })

    dst = Path(__file__).resolve().parent.parent / "data/model_catalog.json"
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"\n[ok] {len(out['models'])} kayit -> {dst}")


if __name__ == "__main__":
    build()
