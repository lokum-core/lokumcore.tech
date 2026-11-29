"""Regresyon kaniti: i18n-html hatasini gecici olarak geri koyar."""
import shutil
import sys
from pathlib import Path

P = Path(__file__).resolve().parent.parent / "js/i18n.js"
BAK = P.with_suffix(".js.bak")

FIX = """    document.querySelectorAll('[data-i18n-html]').forEach(function (el) {
      el.innerHTML = t(el.getAttribute('data-i18n-html'));
    });"""

BROKEN = "    // KASITLI HATA: data-i18n-html hic cevrilmiyor"

if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "break"
    src = P.read_text(encoding="utf-8")
    if mode == "break":
        if not BAK.exists():
            shutil.copy2(P, BAK)
        if FIX in src:
            P.write_text(src.replace(FIX, BROKEN), encoding="utf-8", newline="\n")
            print("[hata geri kondu]")
        else:
            print("[uyarı] düzeltme bulunamadı; zaten bozuk olabilir")
    else:
        if BAK.exists():
            shutil.copy2(BAK, P)
            BAK.unlink()
            print("[düzeltme geri yüklendi]")
        else:
            print("[uyarı] yedek yok")
