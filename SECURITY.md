# Güvenlik Politikası / Security Policy

## Kapsam / Scope

Bu politika aşağıdakiler için geçerlidir:

- `lokumrun` komut satırı aracı ve yerel web arayüzü (yayınlanan tüm platform ikilileri)
- `lokum-core.github.io/lokumcore.tech` üzerindeki statik site ve yayınladığı veriler

Kapsam dışı: üçüncü parti model ağırlıkları, `llama.cpp` gibi harci motorlar, donanım
sürücüleri ve kullanıcının kendi yerel çalıştırma ortamı.

## İndirdiğiniz dosyayı doğrulayın / Verify what you download

Her sürümün SHA-256 özeti bu depoda iki yerde yayımlanır:

- `tools/SHA256SUMS.txt` ve `tools/SHA256SUMS.json`
- sitenin yüklediği `data/tool_manifest.json`

Windows (PowerShell):

```powershell
Get-FileHash .\lokumrun-1.1.0-windows-amd64.exe -Algorithm SHA256
```

Linux / macOS:

```sh
sha256sum lokumrun-1.1.0-linux-amd64
```

Özet, `tools/SHA256SUMS.txt` içindeki değerle **birebir** aynı olmalı. Farklıysa
çalıştırmayın ve bize bildirin.

## Bilinen ve kabul edilmiş sınırlar / Known accepted limits

- **İkili imzası yok.** Windows SmartScreen ve macOS Gatekeeper uyarısı beklenen
  davranıştır; Authenticode/notarization henüz yok. Bu nedenle indirmeyi her zaman
  yukarıdaki SHA-256 kontrolüyle birlikte yapın.
- **Yerel arayüz yalnızca loopback'te.** Arayüz ve ölçüm sunucusu `127.0.0.1` üzerine
  bağlanır; ağ arayüzünden dinlemez.
- **Ölçüm verisi kendiliğinden dışarı çıkmaz.** Aracı, cihazda üretilen hiçbir ölçümü
  kendi başına göndermez. Kanıt paylaşımı, kanıt kartının `base64url` yüklemesinin bir
  bağlantıya konulmasıyla olur; bağlantıyı açma kararı size aittir.
- **Dış trafik yalnızca sizin indirme düğmenizden gelir.** “Ölçüm için gerekenler”
  kartında basmadığınız sürece hiçbir bağlantı kurulmaz. Bastığınızda hedefler
  sabittir (`lokumrun/deps.go`): model kendi sürüm yayımızdan (`model-mirror-v1`),
  `llama.cpp` resmî `ggml-org/llama.cpp` yayınından (`b12887` sabiti) iner. Modelin
  SHA-256 değeri indirildikten sonra hesaplanır ve kataloğun piniyle karşılaştırılır;
  uyuşmazsa arayüz “özet uyuşmadı” der. `llama.cpp` için üst akış sağlama
  yayınlamadığından özet yalnızca raporlanır, “doğrulandı” denmez. İndirilenler
  `lokum-cache/` klasöründe kalır ve “Temizle” ile silinir.
- **Protocol kaydı opts-in ve kullanıcı düzeyinde.** `lokum://` bağlantısı yalnızca siz
  onaylarsanız `HKCU` (yalnızca mevcut kullanıcı, yönetici gerekmez) altına yazılır ve
  kaldırılabilir.

## Zafiyet bildirimi / Reporting a vulnerability

Hassas bilgileri **public issue olarak yazmayın.** Bunun yerine:

1. Bu depoda _Security → Report a vulnerability_ (private vulnerability reporting)
   bağlantısını kullanın, ya da
2. ekibin bilinen iletişim kanalı üzerinden şifreli/özel olarak ulaşın.

Raporu aldıktan sonra **5 iş günü** içinde durum değerlendirmesi, uygun görülen
düzeltme için de bir geri bildirim planı paylaşırız. Düzeltme yayınlandığında
`tools/SHA256SUMS.txt` yeni özetleri içerir; sürüm notlarında belirtilir.

Lütfen rapora dahil edin: platform ve araç sürümü (`lokumrun --version`), tekrar adımları,
etkilenen dosya veya komut, ve mümkünse yama önerisi.

## Zincir doğrulaması / Supply chain

Yayınlanan her ikili, bu depodaki bir commit'ten CI dışında üretilmiş olabilir; bu yüzden
kaynak ile ikili arasındaki bağı **siz** kurun: ikiliyi yayınlayan commit, sürüm
etiketi ve SHA-256 değeri aynı depoda tutulur. Kaynağı kendiniz derlemek isterseniz:

```sh
cd lokumrun && go build -trimpath -ldflags "-s -w" -o lokumrun .
```
