"""IFEval kısıt doğrulayıcı — kısıt başına geçme oranı (sürekli metrik).

Neden: görev başına doğru/yanlış (0/1) yerine kısıt başına 0/1 üretmek aynı
görevlerden 2-3 kat daha fazla ölçüm birimi verir. 24 kısıt türünün tamamı
programatik olarak denetlenebilir.

Kaynak tanımlar: Zhou et al. "Instruction-Following Evaluation for Large
Language Models" (IFEval) — Türkçe uyarlaması için `change_case:turkish_*`
varyantları ayrıca ele alınır.

Sadece stdlib. Girdi: görev metadata (instruction_id_list + kwargs) ve model çıktısı.
"""
from __future__ import annotations

import ast
import json
import re
import unicodedata
from typing import Any

# ---------------------------------------------------------------- yardımcılar

TR_LOWER_MAP = str.maketrans({"I": "ı", "İ": "i"})
TR_UPPER_MAP = str.maketrans({"i": "İ", "ı": "I"})


def tr_lower(s: str) -> str:
    return s.replace("I", "ı").replace("İ", "i").lower()


def tr_upper(s: str) -> str:
    return s.replace("i", "İ").replace("ı", "I").upper()


def normalize_ws(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def count_words(s: str) -> int:
    return len([w for w in re.split(r"\s+", (s or "").strip()) if w])


def split_sentences(s: str) -> list[str]:
    parts = re.split(r"(?<=[.!?])\s+", (s or "").strip())
    return [p for p in parts if p.strip()]


def split_paragraphs(s: str) -> list[str]:
    parts = re.split(r"\n\s*\n", (s or "").strip())
    return [p.strip() for p in parts if p.strip()]


def compare(value: int, relation: str | None, target: int | None) -> bool:
    """IFEval relation semantiği."""
    if target is None:
        return False
    rel = (relation or "at least").strip().lower()
    if rel in ("less than", "fewer than"):
        return value < target
    if rel in ("at least", "more than or equal to", ">="):
        return value >= target
    if rel in ("at most", "no more than", "<="):
        return value <= target
    if rel in ("exactly", "equal to"):
        return value == target
    return value >= target


def find_highlights(s: str) -> int:
    """*vurgu* biçimindeki vurguları say (alt çizgi ve ** dahil değil)."""
    return len(re.findall(r"(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)", s or ""))


def count_bullets(s: str) -> int:
    lines = (s or "").splitlines()
    n = 0
    for i, ln in enumerate(lines):
        if re.match(r"^\s*([-*•]|\d+[.)])\s+\S", ln):
            n += 1
        elif re.match(r"^\s*\*\s*$", ln):  # yalnız yıldız
            n += 1
    return n


# ---------------------------------------------------------------- kısıtlar
# Her fonksiyon: (response, kwargs) -> bool | None  (None = değerlendirilemedi)

def c_number_words(resp: str, kw: dict) -> bool:
    return compare(count_words(resp), kw.get("relation"), kw.get("num_words"))


def c_number_sentences(resp: str, kw: dict) -> bool:
    return compare(len(split_sentences(resp)), kw.get("relation"), kw.get("num_sentences"))


def c_number_paragraphs(resp: str, kw: dict) -> bool:
    return compare(len(split_paragraphs(resp)), kw.get("relation"), kw.get("num_paragraphs"))


def c_nth_paragraph_first_word(resp: str, kw: dict) -> bool:
    nth = kw.get("nth_paragraph")
    first = kw.get("first_word")
    paras = split_paragraphs(resp)
    if not nth or nth < 1 or nth > len(paras) or not first:
        return False
    words = paras[nth - 1].split()
    if not words:
        return False
    return tr_lower(words[0].strip(".,;:!?\"'")) == tr_lower(str(first).strip())


def c_no_comma(resp: str, kw: dict) -> bool:
    return "," not in (resp or "")


def c_keyword_frequency(resp: str, kw: dict) -> bool:
    key = kw.get("keyword")
    freq = kw.get("frequency")
    if not key or freq is None:
        return False
    n = len(re.findall(re.escape(key), resp or "", flags=re.IGNORECASE))
    return compare(n, kw.get("relation"), freq)


def c_keyword_existence(resp: str, kw: dict) -> bool:
    keys = kw.get("keywords") or []
    if isinstance(keys, str):
        keys = [keys]
    low = tr_lower(resp or "")
    return all(tr_lower(k) in low for k in keys)


def c_forbidden_words(resp: str, kw: dict) -> bool:
    bad = kw.get("forbidden_words") or []
    if isinstance(bad, str):
        bad = [bad]
    low = tr_lower(resp or "")
    return not any(tr_lower(w) in low for w in bad)


def c_letter_frequency(resp: str, kw: dict) -> bool:
    let = kw.get("letter")
    freq = kw.get("let_frequency")
    if not let or freq is None:
        return False
    target = tr_lower(str(let))
    text = tr_lower(resp or "")
    return compare(text.count(target), kw.get("let_relation"), freq)


def c_highlighted_sections(resp: str, kw: dict) -> bool:
    n = kw.get("num_highlights")
    if n is None:
        return False
    return find_highlights(resp) >= int(n)


def c_bullet_lists(resp: str, kw: dict) -> bool:
    n = kw.get("num_bullets")
    if n is None:
        return False
    return count_bullets(resp) >= int(n)


def c_title(resp: str, kw: dict) -> bool:
    return bool(re.search(r"<<[^<>]+>>", resp or ""))


_CONSTRAINED = {
    "my answer is yes.", "my answer is no.", "my answer is maybe.",
}


def c_constrained_response(resp: str, kw: dict) -> bool:
    low = normalize_ws(resp).lower().rstrip(".")
    return (low + ".") in _CONSTRAINED


def c_json_format(resp: str, kw: dict) -> bool:
    """Yanıtın tamamı (veya kod bloğu içi) geçerli JSON olmalı."""
    t = (resp or "").strip()
    m = re.search(r"```(?:json)?\s*(.+?)```", t, re.S)
    if m:
        t = m.group(1).strip()
    try:
        json.loads(t)
        return True
    except Exception:
        # İlk { ... } veya [ ... ] bloğunu dene
        for pat in (r"\{.*\}", r"\[.*\]"):
            mm = re.search(pat, t, re.S)
            if mm:
                try:
                    json.loads(mm.group(0))
                    return True
                except Exception:
                    pass
        return False


def c_multiple_sections(resp: str, kw: dict) -> bool:
    n = kw.get("num_sections")
    sep = kw.get("section_spliter")
    if n is None:
        return False
    if sep:
        parts = [p for p in (resp or "").split(sep) if p.strip()]
        return len(parts) >= int(n)
    return count_words(resp) > 0


def c_placeholders(resp: str, kw: dict) -> bool:
    n = kw.get("num_placeholders")
    if n is None:
        return False
    return len(re.findall(r"\[[^\[\]]+\]", resp or "")) >= int(n)


def c_postscript(resp: str, kw: dict) -> bool:
    marker = kw.get("postscript_marker") or "P.S."
    return marker.lower() in (resp or "").lower()


def c_startend_quotation(resp: str, kw: dict) -> bool:
    """Yanıt, tırnak işareti içine alınmış olmalı."""
    t = normalize_ws(resp)
    if len(t) < 2:
        return False
    pairs = [('"', '"'), ("'", "'"), ("«", "»"), ("“", "”"), ("‘", "’")]
    return any(t.startswith(a) and t.endswith(b) and len(t) > 2 for a, b in pairs)


def c_startend_end_checker(resp: str, kw: dict) -> bool:
    """Yanıt, verilen ifadeyle bitmeli (büyük/küçük harf duyarsız, noktalama esnek)."""
    phrase = kw.get("end_phrase")
    if not phrase:
        return False
    t = tr_lower(normalize_ws(resp)).rstrip(".!? ")
    p = tr_lower(normalize_ws(str(phrase))).rstrip(".!? ")
    return t.endswith(p)


def c_all_lowercase(resp: str, kw: dict) -> bool:
    """Türkçe küçük harf: ı/i ve İ/I doğru eşlenmeli."""
    t = resp or ""
    letters = [c for c in t if c.isalpha()]
    if not letters:
        return False
    return all(c == tr_lower(c) for c in letters)


def c_all_caps(resp: str, kw: dict) -> bool:
    t = resp or ""
    letters = [c for c in t if c.isalpha()]
    if not letters:
        return False
    return all(c == tr_upper(c) for c in letters)


def c_capital_word_frequency(resp: str, kw: dict) -> bool:
    freq = kw.get("capital_frequency")
    if freq is None:
        return False
    words = re.findall(r"\b[\wçğıöşüÇĞİÖŞÜ]+\b", resp or "")
    caps = [w for w in words if len(w) > 1 and w == tr_upper(w)]
    return compare(len(caps), kw.get("capital_relation"), freq)


def c_repeat_prompt(resp: str, kw: dict) -> bool:
    p = kw.get("prompt_to_repeat")
    if not p:
        return False
    return normalize_ws(tr_lower(p)) in normalize_ws(tr_lower(resp or ""))


def c_two_responses(resp: str, kw: dict) -> bool:
    parts = (resp or "").split("******")
    if len(parts) < 2:
        return False
    a, b = parts[0].strip(), parts[1].strip()
    return bool(a) and bool(b) and normalize_ws(a) != normalize_ws(b)


CHECKS = {
    "length_constraints:number_words": c_number_words,
    "length_constraints:number_sentences": c_number_sentences,
    "length_constraints:number_paragraphs": c_number_paragraphs,
    "length_constraints:nth_paragraph_first_word": c_nth_paragraph_first_word,
    "punctuation:no_comma": c_no_comma,
    "keywords:frequency": c_keyword_frequency,
    "keywords:existence": c_keyword_existence,
    "keywords:forbidden_words": c_forbidden_words,
    "keywords:letter_frequency": c_letter_frequency,
    "detectable_format:number_highlighted_sections": c_highlighted_sections,
    "detectable_format:number_bullet_lists": c_bullet_lists,
    "detectable_format:title": c_title,
    "detectable_format:constrained_response": c_constrained_response,
    "detectable_format:json_format": c_json_format,
    "detectable_format:multiple_sections": c_multiple_sections,
    "detectable_content:number_placeholders": c_placeholders,
    "detectable_content:postscript": c_postscript,
    "change_case:turkish_lowercase": c_all_lowercase,
    "change_case:turkish_capital": c_all_caps,
    "change_case:capital_word_frequency": c_capital_word_frequency,
    "combination:repeat_prompt": c_repeat_prompt,
    "combination:two_responses": c_two_responses,
    "startend:quotation": c_startend_quotation,
    "startend:end_checker": c_startend_end_checker,
}


# ---------------------------------------------------------------- dış arayüz

def parse_meta(task: dict) -> tuple[list[str], list[dict]]:
    meta = task.get("metadata") or {}
    ids = meta.get("instruction_id_list")
    kws = meta.get("kwargs")
    if isinstance(ids, str):
        ids = ast.literal_eval(ids)
    if isinstance(kws, str):
        kws = ast.literal_eval(kws)
    return list(ids or []), list(kws or [])


def score_task(task: dict, response: str) -> dict:
    """Görev için kısıt başına sonuç. `strict` = hepsi geçti."""
    ids, kws = parse_meta(task)
    per: list[dict] = []
    for i, iid in enumerate(ids):
        kw = kws[i] if i < len(kws) else {}
        fn = CHECKS.get(iid)
        if fn is None:
            per.append({"id": iid, "pass": None, "reason": "desteklenmiyor"})
            continue
        try:
            ok = bool(fn(response or "", kw or {}))
        except Exception as e:  # bozuk kwargs modeli suçlamasın
            per.append({"id": iid, "pass": None, "reason": f"hata: {e}"})
            continue
        per.append({"id": iid, "pass": ok})
    scored = [p for p in per if p["pass"] is not None]
    strict = bool(scored) and all(p["pass"] for p in scored)
    return {
        "constraints": per,
        "constraints_total": len(scored),
        "constraints_passed": sum(1 for p in scored if p["pass"]),
        "strict_pass": strict,
    }


def supported_types() -> set[str]:
    return set(CHECKS)


if __name__ == "__main__":
    # Kendi kendini sınama — kısıt denetleyicilerinin doğruluğu
    cases = [
        ({"instruction_id_list": "['punctuation:no_comma']", "kwargs": "[{}]"},
         "Bu cümlede virgül yok", True),
        ({"instruction_id_list": "['punctuation:no_comma']", "kwargs": "[{}]"},
         "Bu cümlede, virgül var", False),
        ({"instruction_id_list": "['length_constraints:number_words']",
          "kwargs": "[{'relation': 'at least', 'num_words': 5}]"},
         "bir iki üç dört beş", True),
        ({"instruction_id_list": "['detectable_format:title']", "kwargs": "[{}]"},
         "<<Başlık>> gövde", True),
        ({"instruction_id_list": "['detectable_format:json_format']", "kwargs": "[{}]"},
         '{"a": 1}', True),
        ({"instruction_id_list": "['detectable_format:json_format']", "kwargs": "[{}]"},
         'bu json değil', False),
        ({"instruction_id_list": "['change_case:turkish_lowercase']", "kwargs": "[{}]"},
         "tamamı küçük harf", True),
        ({"instruction_id_list": "['change_case:turkish_lowercase']", "kwargs": "[{}]"},
         "Tamamı Küçük", False),
        ({"instruction_id_list": "['detectable_content:number_placeholders']",
          "kwargs": "[{'num_placeholders': 2}]"},
         "[bir] ve [iki]", True),
        ({"instruction_id_list": "['combination:two_responses']", "kwargs": "[{}]"},
         "birinci ****** ikinci", True),
    ]
    ok = 0
    for meta, resp, want in cases:
        got = score_task({"metadata": meta}, resp)["strict_pass"]
        status = "OK " if got == want else "FAIL"
        if got == want:
            ok += 1
        print(f"{status} want={want} got={got}  {resp[:34]}")
    print(f"\n{ok}/{len(cases)} geçti")
    print(f"desteklenen kısıt türü: {len(supported_types())}")
