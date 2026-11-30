# Lokum Core — web sitesi, çalışan panel ve ölçüm aracı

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
| Kanıt yuvası | `js/proof.js` + `js/proof-slot.js` — hash dönüşü ve dosya bırakma, şema doğrulamalı |
| Ölçüm aracı | `lokumrun/` — Go, altı hedef, tek binary; ikililer `tools/` altında |
| İstatistik | `data/statistics.json` → `#statistics` bölümü: Wilson GA, McNemar, kısıt bazlı IFEval |
| i18n | TR/EN, `i18n/strings.json`, `?lang=` + localStorage |
| Test | 34 site testi + 16 Go testi |

## Yayın — ne yüklenir, ne yüklenmez

Yayın adresi: `https://lokum-core.github.io/lokumcore.tech/`
Repo: `lokum-core/lokumcore.tech`, dal `main`, klasör `/ (root)`. Dosyalar **repo köküne** gider.

```
YÜKLE                        YÜKLEME
index.html                   node_modules/                  (.gitignore'da)
panel.css  styles.css        assets/source/                 (930 KB master)
app.js                       assets/lokum-core-symbol.png   (952 KB eski)
js/ data/ i18n/ assets/
lokumrun/  tools/            ← tools/ 43 MB, indirme linkleri için gerekli
tests/ scripts/ .github/
package.json  package-lock.json
README.md  LICENSE  .gitignore
```

`tests/` ve `scripts/` yayında kalabilir; tek şart `data/measured_runs.json`
silinmemesi — `#method` tablosu onu okur.

## Ölçüm aracı — `lokumrun/`

Gerçek ölçümün kaynağı. Go, altı hedef, tek statik binary (~7 MB), yönetici
yetkisi istemez. Ayrıntı: [lokumrun/README.md](lokumrun/README.md).

```
lokumrun measure --model model.gguf --open-url   # ölç, kartı siteye gönder
lokumrun ui                                      # yerel arayüz
```

İkililer `tools/` altında, SHA-256 `data/tool_manifest.json` içinde.

## İstatistik — 671 görev, eşleşmiş tasarım

`data/statistics.json`, `lokum-eval/analyze_runs.py` tarafından üretilir.
Site `#statistics` bölümünde Wilson aralığı, McNemar kesin p ve kısıt bazlı
IFEval geçme oranlarını gösterir.

En önemli bulgu: simetrik `q4_0` KV, 1.5B sınıfında doğruluğu %46.5'ten %0.94'e
düşürüyor (p < 1e-6); aynı ayar 4B sınıfında zararsız (p = 0.43).

## Gizlilik ve marka sınırı

Laboratuvarın held-out testinde kullandığı yerel model derlemeleri katalogda
**sınıf adıyla** yer alır (`Qwen 4B class (lab)` gibi), ticari marka adıyla değil.
Dosya adları da nötrdür (`lab-*.gguf`); `sha256` ölçülen tam artefaktı işaretler.
Bu kural testle korunur: `tests/site.test.js` yayınlanan dosyalarda yasaklı
marka sözcüklerini arar.

Ölçüm aracı, kanıt kartına yazdığı yollarda ev klasörünü `~` ile gizler; kartta
kullanıcı adı görünmez (`lokumrun/privacy_test.go`).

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
npm test             # 34 test
cd lokumrun && go test ./...   # 16 test
```

Tarayıcı testleri `puppeteer-core` + kurulu Chrome/Edge kullanır. Tarayıcı yoksa o test atlanır.

## Doğrulanmış bellek denklemi

```
bütçe   = VRAM − WDDM_rezerv − CUDA_bağlam
ağırlık = dosya boyutu
KV      = katman × ctx × kv_dim × (K_bit + V_bit) / 8
tepe    = ağırlık + KV + scratch(192 MiB) + OS rezervi
```

10 ölçülmüş llama.cpp koşusunun tamamını üretir (`data/measured_runs.json`).
Sapma: **0.00 MiB**. Hız tahmini Roofline; etiket her zaman `TAHMİN`, band ±%30.

## Üç rozet — karıştırılmaz

| Rozet | Anlam |
|---|---|
| `TESPİT` | Tarayıcı doğrudan okudu (WebGL `UNMASKED_RENDERER_WEBGL`) |
| `ÇIKARIM` | GPU adı → tablo eşleşmesi. Ölçüm değil. |
| `ÖLÇÜM` | Bu donanımda gerçekten koştu, kanıt kartı var |

Tarayıcıdan VRAM okunamaz — API yok, izin mekanizması yok. Bu yüzden panel
VRAM'i ad üzerinden çıkarır ve rozette açıkça söyler. Gerçek VRAM, boş VRAM,
sürücü ve WDDM rezervi için cihazda ölçüm gerekir; `lokumrun` bunu yapar.

## Katalogları yenileme

```bash
python scripts/build_catalog.py         # HuggingFace API → gerçek boyut + SHA-256
python scripts/make_fixture.py          # ölçüm kaynağı → test fikstürü
python scripts/build_images.py          # og-card.png + optimize sembol/favicon
python scripts/sync_tool_manifest.py    # dist/SHA256SUMS.json → data/tool_manifest.json
```

Katalog üreticisi erişemediği alanı `null` bırakır ve `config_fallback` ile işaretler; uydurmaz.

## Varlık disiplini

- Sayfa varlıkları: tek dosya 300 KB altı, toplam transfer 1.5 MB altı (test edilir)
- `tools/` ikilileri sayfa yüklenirken indirilmez, yalnız tıklanınca
- `prefers-reduced-motion` → tüm animasyon kapanır
- Klavye ile tam gezinme, `:focus-visible`, `aria-live` sonuçlar
- Konsol hatası = 0, her iki dilde (test edilir)
- i18n: TR/EN anahtar kümeleri birebir eşit, EN'de Türkçe sızıntı yok (özel adlar hariç)

## Bilinen sınırlar

- `lokumcore.tech` alan adı **kayıtlı değil**; kartvizite yazılmamalı. Gerçek adres github.io.
- `lokumrun` **imzasız**. Kaynak açık, SHA-256 yayınlı; `go build` ile kendiniz derleyebilirsiniz.
- macOS ve Linux ikilileri derlendi ve birim testleri geçti, ancak **gerçek cihazda koşulmadı**.
- Katalogdaki 15 modelden yalnız 3'ü bu depoda ölçülmüş; `ÖLÇÜLMÜŞ` rozeti olanlar gerçek sayı gösterir.
- AMD kartlarda `rocm-smi` çıktı biçimi sürüme göre değişir; alan alınamazsa `null` kalır.

## Lisans

Site metni, tasarım ve `lokumrun` kaynağı: Lokum Core, tüm hakları saklıdır.
Model ve GPU verileri ilgili kaynakların lisanslarına tabidir
(`model_catalog.json` içinde `license` alanı).
