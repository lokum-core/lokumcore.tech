# lokumrun — Lokum Core yerel ölçüm aracı

Sitenin "yerinde doğrula" vaadinin arkasındaki araç. Tek binary, kurulum yok,
yönetici yetkisi yok. Çıktı bir **Çalıştırma Kanıt Kartı** (JSON).

## Ne ölçer

| Alan | Kaynak |
|---|---|
| GPU adı, VRAM toplam/boş, sürücü, compute capability | `nvidia-smi` / `rocm-smi` / `system_profiler` |
| CPU adı, fiziksel/mantıksal çekirdek | `Win32_Processor` / `/proc/cpuinfo` / `system_profiler` |
| RAM toplam/boş | `Win32_OperatingSystem` / `/proc/meminfo` |
| Model dosyası kimliği | **SHA-256** (tam dosya) |
| Yükleme süresi | gerçek `llama-server` başlatma |
| Tepe VRAM | 200 ms aralıkla `nvidia-smi` örnekleme |
| Üretim hızı (tok/s), prompt hızı | `llama-server /metrics` sayaç farkı |
| OOM | süreç çıkışı + stderr eşleşmesi |

## Ne ölçmez — dürüst sınırlar

- Tarayıcıda VRAM okunamaz; API yok. Bu araç bu yüzden var.
- macOS'ta protokol kaydı `.app` paketi gerektirir; dosya sürükleme kullanın.
- AMD kartlarda `rocm-smi` çıktı biçimi sürüme göre değişir; alan alınamazsa `null` kalır.
- WDDM rezervi ayrıca raporlanmaz; `VRAM.total` sürücünün bildirdiği toplamdır.

## Güvenceler (test ile korunur)

```
go test ./...
```

| Test | Doğruladığı söz |
|---|---|
| `TestVerdictNeverInventsMeasurement` | ölçüm yoksa `not_measured`, sahte sayı yok |
| `TestCardIDParityWithJS` | kart kimliği Go ve tarayıcıda aynı |
| `TestRedactPathHidesHome` | ev klasörü `~` ile gizlenir |
| `TestProofCardHasNoUsername` | kartta kullanıcı adı yok |
| `TestSessionCleanup` | geçici klasör çıkışta silinir |
| `TestDetectDoesNotCrash` | alınamayan alan `null`, çökme yok |
| `TestHumanSummaryNoFakeNumbers` | ölçüm yokken hız satırı basılmaz |

## Kullanım

```bash
lokumrun detect                                  # donanım raporu
lokumrun measure --model model.gguf              # ölçüm + kanıt kartı
lokumrun measure --model m.gguf --open-url       # sonucu tarayıcıya gönder
lokumrun ui                                      # yerel web arayüzü
lokumrun register                                # lokumrun:// protokolü (isteğe bağlı)
lokumrun unregister                              # kaydı kaldır
```

`measure` seçenekleri: `--ctx`, `--kv-k`, `--kv-v`, `--ngl`, `--gpus`,
`--tensor-split`, `--llama-server`, `--out`, `--keep`, `--quiet`.

## Siteyle iki yol

**A — hash dönüşü.** `--open-url` siteyi `#r=<base64url>` ile açar. Sonuç adres
çubuğunda taşınır; sunucuya **hiç gitmez** (tarayıcı hash'i göndermez). Sayfa
okuyunca adres çubuğunu temizler.

**B — dosya bırakma.** Kartı siteye sürükleyin. Protokol kaydı olmayan, kilitli
veya çevrimdışı (air-gapped) makineler için tek yol.

## Derleme

```bash
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o lokumrun.exe .
```

Altı hedef: `windows/{amd64,arm64}`, `darwin/{amd64,arm64}`, `linux/{amd64,arm64}`.
CGO kapalı, tek statik binary (~7 MB).

## İmza durumu

**Çift tıkla çalıştır.** Argümansız açıldığında yerel arayüzü başlatır ve
tarayıcıda `http://127.0.0.1:<port>/` adresini açar; konsol penceresi açık kalır,
kapatmak aracı kapatır. Komut satırından `detect` / `measure` / `ui` çalışmaya
devam eder.

**İmzasız.** Kaynak açık, SHA-256 `SHA256SUMS.txt` içinde. Yönetici istemez,
servis kurmaz, kalıcılık bırakmaz (isteğe bağlı tek `HKCU` protokol anahtarı
hariç, `unregister` ile kaldırılır), telemetri yok. İstemiyorsanız 20 saniyede
kendiniz derleyin: `go build`.
