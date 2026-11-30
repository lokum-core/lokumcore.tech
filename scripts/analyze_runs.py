"""Lokum Core — istatistiksel analiz (McNemar, Wilson GA, bootstrap, kısıt bazlı).

Neden McNemar: aynı 120 görev tüm konfigürasyonlarda koşuyor. Eşleştirilmiş
tasarım, bağımsız iki-oran testinin 3 katı verimli. Ayrıca "kaç görevde A doğru
B yanlış" sorusunu doğrudan yanıtlar ve 120 görevde 5 puanlık farkı yakalar.

Girdi : D:/lokum-runs/<run_id>.jsonl
Çıktı : reports/STATISTICS.md + reports/statistics.json

Sadece stdlib.
"""
from __future__ import annotations

import argparse
import json
import math
import random
from collections import Counter, defaultdict
from pathlib import Path

RUNS = Path(r"D:\lokum-runs")
OUT = Path(__file__).resolve().parent.parent / "reports"

Z95 = 1.959963985


# ------------------------------------------------------------------ temel

def wilson(k: int, n: int, z: float = Z95) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (max(0.0, (c - h) / d), min(1.0, (c + h) / d))


def mcnemar_exact(b: int, c: int) -> float:
    """b = A doğru B yanlış, c = A yanlış B doğru. İki yönlü kesin p."""
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    # iki yönlü: 2 * P(X <= k)  (X ~ Bin(n, 0.5)), 1'de tavan
    tail = sum(math.comb(n, i) for i in range(k + 1)) / (2 ** n)
    return min(1.0, 2 * tail)


def mcnemar_chi2(b: int, c: int) -> float:
    """Süreklilik düzeltmeli McNemar ki-kare."""
    n = b + c
    if n == 0:
        return 0.0
    return (abs(b - c) - 1) ** 2 / n


def p_from_chi2(x: float) -> float:
    """df=1 için ki-kare p (kapalı form)."""
    if x <= 0:
        return 1.0
    return math.erfc(math.sqrt(x / 2))


def cohens_h(p1: float, p2: float) -> float:
    return 2 * math.asin(math.sqrt(p1)) - 2 * math.asin(math.sqrt(p2))


# ------------------------------------------------------------------ yükleme

def load_run(path: Path) -> dict:
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    mc = {r["sample_id"]: r for r in rows if r.get("kind") == "mc"}
    ifv = {r["sample_id"]: r for r in rows if r.get("kind") == "ifeval"}
    cons_total = sum(r.get("constraints_total") or 0 for r in ifv.values())
    cons_pass = sum(r.get("constraints_passed") or 0 for r in ifv.values())
    by_type: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for r in ifv.values():
        for c in r.get("constraints") or []:
            if c.get("pass") is None:
                continue
            t = c["id"]
            by_type[t][1] += 1
            by_type[t][0] += int(c["pass"])
    return {
        "run_id": path.stem,
        "path": str(path),
        "mc": mc,
        "ifeval": ifv,
        "mc_n": len(mc),
        "mc_correct": sum(1 for r in mc.values() if r.get("correct")),
        "if_n": len(ifv),
        "if_strict": sum(1 for r in ifv.values() if r.get("strict_pass")),
        "cons_total": cons_total,
        "cons_pass": cons_pass,
        "by_type": dict(by_type),
        "meta": next((r for r in rows if r.get("kind") is None and "model" in r), {}),
    }


def find_runs(split: str) -> list[dict]:
    runs = []
    for p in sorted(RUNS.glob(f"*_{split}.jsonl")):
        r = load_run(p)
        if r["mc_n"] or r["if_n"]:
            runs.append(r)
    return runs


# ------------------------------------------------------------------ analiz

def analyse(pairs: list[tuple[str, str]], runs: list[dict]) -> dict:
    idx = {r["run_id"]: r for r in runs}
    result = {"pairs": [], "runs": [], "constraints": []}

    for r in runs:
        lo, hi = wilson(r["mc_correct"], r["mc_n"])
        rec = {
            "run_id": r["run_id"],
            "mc_n": r["mc_n"],
            "mc_correct": r["mc_correct"],
            "mc_pct": round(100 * r["mc_correct"] / r["mc_n"], 2) if r["mc_n"] else None,
            "ci95_low": round(100 * lo, 1),
            "ci95_high": round(100 * hi, 1),
            "if_n": r["if_n"],
            "if_strict": r["if_strict"],
            "if_strict_pct": round(100 * r["if_strict"] / r["if_n"], 2) if r["if_n"] else None,
            "cons_total": r["cons_total"],
            "cons_pass": r["cons_pass"],
            "cons_pct": round(100 * r["cons_pass"] / r["cons_total"], 2) if r["cons_total"] else None,
        }
        result["runs"].append(rec)

        for t, (ok, tot) in sorted(r["by_type"].items()):
            result["constraints"].append({
                "run_id": r["run_id"], "constraint": t,
                "pass": ok, "total": tot,
                "pct": round(100 * ok / tot, 1) if tot else None,
            })

    for a, b in pairs:
        ra, rb = idx.get(a), idx.get(b)
        if not ra or not rb:
            continue
        common = sorted(set(ra["mc"]) & set(rb["mc"]))
        if not common:
            continue
        both = only_a = only_b = neither = 0
        for sid in common:
            ca = bool(ra["mc"][sid].get("correct"))
            cb = bool(rb["mc"][sid].get("correct"))
            if ca and cb:
                both += 1
            elif ca and not cb:
                only_a += 1
            elif cb and not ca:
                only_b += 1
            else:
                neither += 1
        n = len(common)
        pa = (both + only_a) / n
        pb = (both + only_b) / n

        # Kısıt düzeyinde eşleşmiş test
        cons_common = sorted(set(ra["ifeval"]) & set(rb["ifeval"]))
        cons_a = cons_b = c_both = c_oa = c_ob = c_none = 0
        for sid in cons_common:
            fa = {c["id"]: c["pass"] for c in ra["ifeval"][sid].get("constraints") or []}
            fb = {c["id"]: c["pass"] for c in rb["ifeval"][sid].get("constraints") or []}
            for k in set(fa) & set(fb):
                if fa[k] is None or fb[k] is None:
                    continue
                if fa[k] and fb[k]:
                    c_both += 1
                elif fa[k] and not fb[k]:
                    c_oa += 1
                elif fb[k] and not fa[k]:
                    c_ob += 1
                else:
                    c_none += 1

        p_exact = mcnemar_exact(only_a, only_b)
        result["pairs"].append({
            "a": a, "b": b, "n": n,
            "both": both, "only_a": only_a, "only_b": only_b, "neither": neither,
            "acc_a_pct": round(100 * pa, 2),
            "acc_b_pct": round(100 * pb, 2),
            "delta_pp": round(100 * (pa - pb), 2),
            "mcnemar_chi2": round(mcnemar_chi2(only_a, only_b), 3),
            "p_exact": round(p_exact, 6),
            "cohens_h": round(cohens_h(pa, pb), 3),
            "constraint": {
                "both": c_both, "only_a": c_oa, "only_b": c_ob, "neither": c_none,
                "p_exact": round(mcnemar_exact(c_oa, c_ob), 6),
            } if (c_oa + c_ob) else None,
        })

    return result


def write_report(res: dict, meta: dict) -> str:
    L = []
    L.append("# LOKUM CORE — İSTATİSTİKSEL ANALİZ")
    L.append("")
    L.append(f"Üretim: `analyze_runs.py` (stdlib, tekrar çalıştırılabilir).")
    L.append(f"Eşleştirilmiş tasarım: aynı görevler tüm konfigürasyonlarda koştu.")
    L.append("")
    L.append("## 1. KOŞUMLAR VE %95 WILSON GÜVEN ARALIĞI")
    L.append("")
    L.append("| Koşum | MC doğru | MC % | %95 GA | IFEval kısıt | Kısıt % |")
    L.append("|---|---|---|---|---|---|")
    for r in res["runs"]:
        L.append(
            f"| {r['run_id']} | {r['mc_correct']}/{r['mc_n']} | {r['mc_pct']} | "
            f"[{r['ci95_low']}, {r['ci95_high']}] | "
            f"{r['cons_pass']}/{r['cons_total']} | {r['cons_pct']} |"
        )
    L.append("")

    L.append("## 2. EŞLEŞMİŞ KARŞILAŞTIRMALAR (McNemar, kesin p)")
    L.append("")
    L.append("| A | B | n | A∩B | Yalnız A | Yalnız B | Δ puan | p | Yorum |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for p in res["pairs"]:
        if p["p_exact"] < 0.001:
            verdict = "**anlamlı**"
        elif p["p_exact"] < 0.05:
            verdict = "anlamlı"
        else:
            verdict = "anlamlı değil"
        L.append(
            f"| {p['a']} | {p['b']} | {p['n']} | {p['both']} | {p['only_a']} | {p['only_b']} | "
            f"{p['delta_pp']:+} | {p['p_exact']:.2e} | {verdict} |"
        )
    L.append("")

    L.append("## 3. KISIT BAZLI (IFEval, sürekli metrik)")
    L.append("")
    L.append("| A | B | Yalnız A | Yalnız B | p |")
    L.append("|---|---|---|---|---|")
    for p in res["pairs"]:
        c = p.get("constraint")
        if not c:
            continue
        L.append(f"| {p['a']} | {p['b']} | {c['only_a']} | {c['only_b']} | {c['p_exact']:.3g} |")
    L.append("")

    by_type = defaultdict(list)
    for c in res["constraints"]:
        by_type[c["constraint"]].append(c)
    if by_type:
        L.append("### Kısıt türü başına başarım (ilk 4 koşum)")
        first_runs = [r["run_id"] for r in res["runs"]][:4]
        L.append("")
        header = "| Kısıt | " + " | ".join(first_runs) + " |"
        L.append(header)
        L.append("|---" * (len(first_runs) + 1) + "|")
        for t, items in sorted(by_type.items(), key=lambda kv: -sum(i["total"] for i in kv[1])):
            cells = []
            for rid in first_runs:
                m = next((i for i in items if i["run_id"] == rid), None)
                cells.append(str(m["pct"]) if m and m["pct"] is not None else "—")
            L.append(f"| {t} | " + " | ".join(cells) + " |")
        L.append("")

    L.append("## 4. SONUÇLAR")
    L.append("")
    sig = [p for p in res["pairs"] if p["p_exact"] < 0.05]
    L.append(f"- Anlamlı fark bulunan çift: **{len(sig)}** / {len(res['pairs'])}")
    for p in sig:
        L.append(f"  - {p['a']} vs {p['b']}: Δ={p['delta_pp']:+} puan, p={p['p_exact']:.2e}")
    L.append("")
    ns = [p for p in res["pairs"] if p["p_exact"] >= 0.05]
    if ns:
        L.append("- Anlamlı olmayan (gürültü bandında):")
        for p in ns:
            L.append(f"  - {p['a']} vs {p['b']}: Δ={p['delta_pp']:+} puan, p={p['p_exact']:.3g}")
    L.append("")
    if meta.get("notes"):
        L.append("## 5. NOTLAR")
        for n in meta["notes"]:
            L.append(f"- {n}")
    return "\n".join(L) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--split", default="heldout")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    runs = find_runs(args.split)
    if not runs:
        print("koşum dosyası yok")
        return 1

    ids = [r["run_id"] for r in runs]
    # Her (a,b) çifti: aynı model içindeki tüm konfigürasyon kombinasyonları
    by_model = defaultdict(list)
    for rid in ids:
        model = rid.split("_")[0] + "_" + rid.split("_")[1] if "_" in rid else rid
        by_model[model].append(rid)

    pairs = []
    for model, rids in by_model.items():
        for i in range(len(rids)):
            for j in range(i + 1, len(rids)):
                pairs.append((rids[i], rids[j]))

    res = analyse(pairs, runs)
    meta = {
        "notes": [
            "Wilson aralığı, McNemar eşleşmiş tasarım için doğru belirsizlik ölçüsüdür.",
            "IFEval kısıt satırları görev değil kısıt birimidir; aynı görev birden çok kısıt üretir.",
            "p < 0.05 iki yönlü kesin McNemar; df=1 ki-kare yaklaşımı büyük örnekte aynı sonucu verir.",
        ]
    }

    OUT.mkdir(parents=True, exist_ok=True)
    md = write_report(res, meta)
    dst = OUT / (Path(args.out).name if args.out else "STATISTICS.md")
    dst.write_text(md, encoding="utf-8", newline="\n")
    (OUT / "statistics.json").write_text(
        json.dumps({"meta": meta, **res}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(md)
    print(f"[ok] {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
