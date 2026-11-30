# Değerlendirme betikleri

Bu klasör, sitedeki bütün sayıları üreten araçları içerir. Hiçbiri elle yazılmış
sonuç içermez; her biri tekrar çalıştırılabilir.

## Sıra

| Betik | Ne yapar | Çıktı |
|---|---|---|
| `build_catalog.py` | HuggingFace API'den GGUF boyutu + SHA-256 çeker | `data/model_catalog.json` |
| `tag_measured_devices.py` | Hangi model hangi kartta ölçüldü etiketler | aynı dosya |
| `anonymize_lab_models.py` | Lab derlemelerini sınıf adına çevirir | aynı dosya |
| `build_images.py` | og-card + optimize sembol/favicon | `assets/` |
| `make_fixture.py` | Ölçüm kaynağından test fikstürü | `data/measured_runs.json` |
| `sync_tool_manifest.py` | `dist/SHA256SUMS.json` → site manifesti | `data/tool_manifest.json` |
| `inject_i18n.py` | HTML'e `data-i18n` etiketleri | `index.html` |

## Değerlendirme (GPU gerekir)

| Betik | Ne ölçer |
|---|---|
| `run_tasks.py` | Tek konfigürasyon, görev bazlı doğru/yanlış; IFEval'de kısıt bazında |
| `run_matrix.py` | 2 model × 4 KV konfigürasyonu, iki GPU'da paralel |
| `analyze_runs.py` | Wilson GA, McNemar kesin p, kısıt bazında eşleşmiş test |
| `ifeval_score.py` | 24 kısıt türünün programatik denetimi (kendi kendini sınar) |
| `needle.py` | Uzun bağlamda iğne-arama; konum ve ctx'e göre doğruluk |
| `kv_scaling.py` | Bağlam → VRAM büyümesi; KV formülü kalibrasyonu |

## Gerçekleştirilen koşumlar

```
671 görev (531 MC + 140 IFEval), 8 koşum, iki GPU paralel
needle: 2048/4096/8192/16384, 3 konum × 3 tekrar → 36/36
kv_scaling: 2048–32768, 5 nokta → eğim oranı 1.18
```

## Bağımlılıklar

Yalnız Python standart kütüphanesi + `nvidia-smi` + `llama-server`.
Ek paket yok. `build_images.py` Pillow ister, diğerleri istemez.

## Yeniden üretme

```bash
# katalog (ağ gerekir)
python scripts/build_catalog.py

# değerlendirme (GPU + model dosyası gerekir)
python scripts/run_matrix.py extended
python scripts/analyze_runs.py --split extended

# kalibrasyon
python scripts/kv_scaling.py --model <gguf> --layers 28 --kv-dim 256
python scripts/needle.py --model <gguf> --ctx 2048 4096 8192
```

Ölçüm kaynağı (`lokum-core-validation-phase2`) bu depoda yoktur; `make_fixture.py`
onu bulamazsa mevcut fikstüre dokunmaz ve CI kırmızı yanmaz.
