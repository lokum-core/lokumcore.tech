# Lokum Core — web sitesi ve çalışan panel

Donanım farkındalıklı yerel yapay zekâ model seçimi ve doğrulaması.
Site tek başına statik çalışır; panel tarayıcıda, backend olmadan koşar.

**Yayın:** https://lokum-core.github.io/lokumcore.tech/

---

## Ne var burada

| Katman | İçerik |
|---|---|
| Panel | GPU seç → amaç/bağlam/öncelik → sığan/sığmayan model listesi, marj, risk uyarıları |
| Çözücü | `js/solver.js` — bellek denklemi, 10 ölçülmüş koşuya birebir oturan sabitler |
| Katalog | `data/gpu_catalog.json` (56 GPU + 19 dizüstü varyantı), `data/model_catalog.json` (15 GGUF, gerçek SHA-256) |
| Kanıt | `#method` bölümü: ham ölçüm tablosu + çözücü sapması (0.00), veri `data/measured_runs.json` |
| i18n | TR/EN, `i18n/strings.json`, `?lang=` + localStorage |
| Test | 29 test: çözücü 16, site 13 (tarayıcı dahil) |

## Yayın — ne yüklenir, ne yüklenmez

Yayın adresi: `https://lokum-core.github.io/lokumcore.tech/`
Repo: `lokum-core/lokumcore.tech`, dal `main`, klasör `/ (root)`. Dosyalar **repo köküne** gider, alt klasöre değil.

```
YÜKLE                        YÜKLEME
index.html                   node_modules/        (38 MB, 3494 dosya — .gitignore'da)
panel.css  styles.css        assets/source/       (930 KB master, sayfada kullanılmıyor)
app.js                       assets/lokum-core-symbol.png  (952 KB eski, kullanılmıyor)
js/ data/ i18n/ assets/
tests/ scripts/ .github/
package.json  package-lock.json
README.md  .gitignore  LICENSE
```

`tests/` ve `scripts/` yayında kalabilir; tek şart `data/measured_runs.json`
silinmemesi — `#method` tablosu onu okur.

## Gizlilik ve marka sınırı

Laboratuvarın held-out testinde kullandığı yerel model derlemeleri katalogda
**sınıf adıyla** yer alır (`Qwen 4B class (lab)` gibi), ticari marka adıyla değil.
Dosya adları da nötrdür (`lab-*.gguf`); `sha256` ölçülen tam artefaktı işaretler.
Bu kural testle korunur: `tests/site.test.js` yayınlanan dosyalarda yasaklı
marka sözcüklerini arar.

Bu repoda açık kaynak lisansı yoktur; ticari kullanım için yazılı izin gerekir.
Ayrıntı: `LICENSE`.



## Çalıştırma

```bash
# yerel sunucu (fetch için zorunlu)
python -m http.server 8731 --bind 127.0.0.1

# tarayıcıda
http://127.0.0.1:8731/index.html?lang=tr
```

`file://` ile açılırsa panel katalog okuyamaz; sayfa bunu açıkça söyler ve çökmez.

## Test

```bash
npm install          # ilk sefer
npm test             # 29 test
```

Tarayıcı testleri `puppeteer-core` + kurulu Chrome/Edge kullanır. Tarayıcı yoksa o test atlanır, gerisi koşar.

## Doğrulanmış bellek denklemi

```
bütçe   = VRAM − WDDM_rezerv − CUDA_bağlam
ağırlık = dosya boyutu
KV      = katman × ctx × kv_dim × (K_bit + V_bit) / 8
tepe    = ağırlık + KV + scratch(192 MiB) + OS rezervi
```

10 ölçülmüş llama.cpp koşusunun tamamını üretir (`data/measured_runs.json`,
kaynak: `lokum-core-validation-phase2`). Sapma: **0.00 MiB**.

Hız tahmini Roofline; etiket her zaman `TAHMİN`, band ±%30.

## Üç rozet — karıştırılmaz

| Rozet | Anlam |
|---|---|
| `TESPİT` | Tarayıcı doğrudan okudu (WebGL `UNMASKED_RENDERER_WEBGL`) |
| `ÇIKARIM` | GPU adı → tablo eşleşmesi. Ölçüm değil. |
| `ÖLÇÜM` | Bu donanımda gerçekten koştu, kanıt kartı var |

Tarayıcıdan VRAM okunamaz — API yok, izin mekanizması yok. Bu yüzden panel
VRAM'i ad üzerinden çıkarır ve bunu rozette açıkça söyler. Gerçek VRAM, boş
VRAM, sürücü ve WDDM rezervi için cihazda ölçüm gerekir.

## Katalogları yenileme

```bash
python scripts/build_catalog.py    # HuggingFace API → gerçek boyut + SHA-256
python scripts/make_fixture.py     # ölçüm kaynağı → test fikstürü
python scripts/build_images.py     # og-card.png + optimize sembol/favicon
```

Katalog üreticisi erişemediği alanı `null` bırakır ve `config_fallback` ile işaretler; uydurmaz.

## Varlık disiplini

- Tek dosya 300 KB altı, toplam transfer 1.5 MB altı (test edilir)
- `prefers-reduced-motion` → tüm animasyon kapanır
- Klavye ile tam gezinme, `:focus-visible`, `aria-live` sonuçlar
- Konsol hatası = 0, her iki dilde (test edilir)
- i18n: TR/EN anahtar kümeleri birebir eşit, EN'de Türkçe sızıntı yok (özel adlar hariç)

## Bilinen sınırlar

- `lokumcore.tech` alan adı **kayıtlı değil**; kartvizite yazılmamalı. Gerçek adres github.io.
- Katalogdaki 15 modelden yalnız 3'ü bu depoda ölçülmüş; `ÖLÇÜLMÜŞ` rozeti olanlar gerçek sayı gösterir.
- Panel `ÇIKARIM` sonuçlarını "ölçüm" gibi sunmaz; `m.bandText` her zaman görünür.
- Taşınabilir ölçüm aracı (Go binary) bu depoda değil; sonraki adım.

## Lisans

Site metni ve tasarım: Lokum Core. Model ve GPU verileri ilgili kaynakların lisanslarına tabidir
(`model_catalog.json` içinde `license` alanı).
